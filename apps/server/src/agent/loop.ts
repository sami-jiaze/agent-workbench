/**
 * Agent 循环 + 并行工具执行。
 *
 * 三件事：
 * 1. 循环什么时候停（四个出口：stop / max_steps / too_many_failures / duplicate_calls）
 * 2. 同一轮模型要调多个工具时，**并行**执行、**按 index 顺序**回填
 * 3. 工具失败也是"结果"（返回文本，不抛异常）
 * 
 */
import {
  createSSEParser,
  createToolCallAccumulator,
  evaluateSpecs,
  hasBlocking,
  isHighRiskTool,
  limit,
  TOOL_DEFINITIONS,
  type SSEEvent,
  type SpecStage,
  type SpecViolation,
} from '@aw/shared';
import { executeTool } from '../tools/index.ts';

export type ModelMessage = {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | null;
  tool_calls?: Array<{
    id: string;
    type: 'function';
    function: { name: string; arguments: string };
  }>;
  tool_call_id?: string;
};

interface ChunkLike {
  choices?: Array<{
    delta?: {
      content?: string;
      tool_calls?: Array<{
        index?: number;
        id?: string;
        type?: string;
        function?: { name?: string; arguments?: string };
      }>;
    };
    finish_reason?: string | null;
  }>;
  usage?: { prompt_tokens?: number; completion_tokens?: number };
  error?: { message?: string };
}

export interface StepStats {
  step: number;
  finishReason: string | null;
  promptTokens?: number;
  completionTokens?: number;
  ttftMs: number | null;
  /** 本轮模型调用的耗时（不含工具执行） */
  durationMs: number;
  /** 本轮工具执行的耗时（并行时 ≈ 最慢那个） */
  toolDurationMs: number;
  toolCalls: number;
  toolFailures: number;
}

export type StopReason =
  | 'stop'
  | 'max_steps'
  | 'too_many_failures'
  | 'duplicate_calls'
  | 'spec_blocked'
  | 'length';

export type AgentEvent =
  | { type: 'step_start'; step: number }
  | { type: 'raw'; chunk: Uint8Array }
  | { type: 'text'; text: string }
  | { type: 'tool_call'; step: number; idx: number; id: string; name: string; arguments: string }
  | {
      type: 'tool_result';
      step: number;
      idx: number;
      id: string;
      name: string;
      ok: boolean;
      content: string;
      durationMs: number | null;
    }
  | { type: 'step_end'; stats: StepStats }
  | { type: 'stop'; reason: StopReason; steps: number }
  | { type: 'approval_request'; step: number; idx: number; id: string; name: string; arguments: string }
  | {
      type: 'approval_result';
      step: number;
      idx: number;
      id: string;
      name: string;
      decision: 'approve' | 'deny' | 'timeout';
    }
  | {
      type: 'spec_violation';
      stage: SpecStage;
      ruleId: string;
      severity: 'block' | 'warn';
      message: string;
      tool?: string;
      toolCallId?: string;
      step?: number;
      idx?: number;
    }
  | { type: 'output_retry'; ruleIds: string[] }
  | { type: 'text_reset'; text: string };

export interface AgentLoopOptions {
  model: string;
  messages: ModelMessage[];
  signal: AbortSignal;
  onEvent: (event: AgentEvent) => void;
  maxSteps?: number;
  maxConsecutiveFailures?: number;
  /** 同一轮最多并行执行几个工具 */
  maxToolConcurrency?: number;
  maxTokens?: number;
  /** 连续被规约拦截几次后终止（防模型反复撞墙） */
  maxSpecBlocks?: number;
  /** output 违规后允许重写几次（默认 1） */
  maxOutputRetries?: number;
  /** 审计用：当前会话 id */
  conversationId?: string;
  /**
   * 高危工具执行前的人工确认。
   * 返回 'approve' 才执行；'deny' / 'timeout' 都不执行。
   * 不传这个函数 = 不做人工确认（测试用）。
   */
  requestApproval?: (info: {
    callId: string;
    step: number;
    name: string;
    arguments: string;
  }) => Promise<'approve' | 'deny' | 'timeout'>;
}

export interface AgentResult {
  content: string;
  steps: number;
  stopReason: StopReason;
  /** 最终文本在 output 阶段被规约拦了（D4 会接"打回重生成"） */
  outputViolations: SpecViolation[];
}

const BASE = process.env.DEEPSEEK_BASE_URL ?? 'https://api.deepseek.com';

/** 同样的参数换个空格/字段顺序，算不算重复调用？算 */
function normalizeArgs(text: string): string {
  try {
    return JSON.stringify(JSON.parse(text));
  } catch {
    return text.trim();
  }
}

interface ToolCallLike {
  id: string;
  name: string;
  argumentsText: string;
  arguments: unknown;
  error?: string;
}

/** 非流式重写：output 违规后用，一次请求拿回完整文本 */
async function rewriteOnce(
  model: string,
  messages: ModelMessage[],
  signal: AbortSignal,
): Promise<string | null> {
  const res = await fetch(`${BASE}/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${process.env.DEEPSEEK_API_KEY}`,
    },
    body: JSON.stringify({ model, messages, stream: false }),
    signal,
  });
  if (!res.ok) return null;
  const json = (await res.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  const text = json.choices?.[0]?.message?.content;
  return typeof text === 'string' ? text : null;
}

export async function runAgentLoop(options: AgentLoopOptions): Promise<AgentResult> {
  const {
    model,
    signal,
    onEvent,
    maxSteps = 5,
    maxConsecutiveFailures = 3,
    maxToolConcurrency = 3,
    maxTokens,
    maxSpecBlocks = 3,
    maxOutputRetries = 1,
    requestApproval,
    conversationId,
  } = options;

  const messages: ModelMessage[] = [...options.messages];

  let content = '';
  let steps = 0;
  let stopReason: StopReason = 'stop';
  let consecutiveFailures = 0;
  let duplicateRounds = 0;
  /** 连续被规约拦截的次数（工具成功一次就清零） */
  let specBlocks = 0;

  /** 已执行过的 (工具 + 参数) → 结果，用来检测死循环 */
  const executed = new Map<string, string>();

  for (let step = 1; step <= maxSteps; step++) {
    steps = step;
    onEvent({ type: 'step_start', step });

    const startedAt = Date.now();
    let stepTtftMs: number | null = null;
    let stepFinishReason: string | null = null;
    let stepUsage: ChunkLike['usage'] | null = null;
    let stepText = '';

    const upstream = await fetch(`${BASE}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${process.env.DEEPSEEK_API_KEY}`,
      },
      body: JSON.stringify({
        model,
        messages,
        stream: true,
        tools: TOOL_DEFINITIONS,
        ...(maxTokens ? { max_tokens: maxTokens } : {}),
      }),
      signal,
    });

    if (!upstream.ok || !upstream.body) {
      const detail = await upstream.text().catch(() => '');
      throw new Error(`上游 ${upstream.status}: ${detail.slice(0, 200)}`);
    }

    const reader = upstream.body.getReader();
    const parser = createSSEParser();
    const accumulator = createToolCallAccumulator();

    const handleEvent = (evt: SSEEvent): void => {
      if (evt.data === '[DONE]') return;

      let chunk: ChunkLike;
      try {
        chunk = JSON.parse(evt.data) as ChunkLike;
      } catch {
        return;
      }

      if (chunk.usage) stepUsage = chunk.usage;
      if (chunk.error) throw new Error(chunk.error.message ?? '模型返回错误');

      const choice = chunk.choices?.[0];
      if (!choice) return;

      if (choice.delta?.tool_calls) accumulator.push(choice.delta.tool_calls);

      const delta = choice.delta?.content;
      if (delta) {
        stepText += delta;
        content += delta;
        if (stepTtftMs === null) stepTtftMs = Date.now() - startedAt;
        onEvent({ type: 'text', text: delta });
      }

      if (choice.finish_reason) stepFinishReason = choice.finish_reason;
    };

    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        onEvent({ type: 'raw', chunk: value });
        for (const evt of parser.push(value)) handleEvent(evt);
      }
      for (const evt of parser.flush()) handleEvent(evt);
    } finally {
      try {
        reader.releaseLock();
      } catch {
        /* ignore */
      }
    }

    const modelDurationMs = Date.now() - startedAt;
    const usageNow = stepUsage as ChunkLike['usage'] | null;
    const toolCalls: ToolCallLike[] =
      stepFinishReason === 'tool_calls' ? accumulator.finish() : [];

    let stepToolFailures = 0;
    let toolDurationMs = 0;

    if (toolCalls.length > 0) {
      // 先把"模型要调的这些工具"作为一条 assistant 消息回填（完整形态，不是增量）
      messages.push({
        role: 'assistant',
        content: stepText || null,
        tool_calls: toolCalls.map((call) => ({
          id: call.id,
          type: 'function' as const,
          function: { name: call.name, arguments: call.argumentsText },
        })),
      });

      const toolStartedAt = Date.now();

      // ── 预检：重复检测必须在并行之前做完（轮内重复、跨轮重复）──
      const roundKeys = new Set<string>();
      let roundHasDuplicate = false;
      const prepared = toolCalls.map((call) => {
        const key = `${call.name}:${normalizeArgs(call.argumentsText)}`;
        const duplicate = !call.error && (executed.has(key) || roundKeys.has(key));
        if (!duplicate) roundKeys.add(key);
        else roundHasDuplicate = true;
        return { call, key, duplicate };
      });

      // ── 并行执行，结果按 toolCalls 顺序返回 ──
      const results = await limit(
        prepared.map(({ call, key, duplicate }, idx) => async () => {
          onEvent({
            type: 'tool_call',
            step,
            idx,
            id: call.id,
            name: call.name,
            arguments: call.argumentsText,
          });

          let result: { ok: boolean; content: string; durationMs?: number; meta?: Record<string, unknown>; blockedBySpec?: boolean };
          let executedTool = false;

          // ── 切点 1：before_tool（领域约束）──
          // 必须在 HITL 和执行之前：金额超限这种，连"要不要问用户"都不该走到。
          const beforeViolations = call.error
            ? []
            : evaluateSpecs('before_tool', {
                stage: 'before_tool',
                tool: call.name,
                args: (call.arguments ?? {}) as Record<string, unknown>,
                conversationId,
              });
          const blockedBySpec = hasBlocking(beforeViolations);
          const preWarnings = beforeViolations.filter((v) => v.severity === 'warn');

          for (const v of beforeViolations) {
            onEvent({
              type: 'spec_violation',
              stage: 'before_tool',
              ruleId: v.ruleId,
              severity: v.severity,
              message: v.message,
              tool: call.name,
              toolCallId: call.id,
              step,
              idx,
            });
          }

          if (call.error) {
            // 参数根本不是合法 JSON：让它自己重写
            result = {
              ok: false,
              content: `工具 ${call.name} 的参数不是合法 JSON（${call.error}），请重新生成合法 JSON。`,
            };
          } else if (duplicate) {
            // ── 出口 3：同工具 + 同参数，已经执行过了 ──
            result = {
              ok: false,
              content: `该工具与参数已经执行过，不要重复调用。已有结果：${
                executed.get(key) ?? '（本轮内已调用过同一工具与参数）'
              }`,
            };
          } else if (blockedBySpec) {
            // 规约拦截：**不执行** executeTool，把拦截文本当 tool 结果回填，让模型自己改
            result = {
              ok: false,
              content: `【规约拦截】${beforeViolations
                .filter((v) => v.severity === 'block')
                .map((v) => v.message)
                .join(' ')}（${call.name} 未执行）`,
              blockedBySpec: true,
            };
          } else if (isHighRiskTool(call.name) && requestApproval) {
            // ── 高危工具：先问人，再执行 ──
            onEvent({
              type: 'approval_request',
              step,
              idx,
              id: call.id,
              name: call.name,
              arguments: call.argumentsText,
            });
            const decision = await requestApproval({
              callId: call.id,
              step,
              name: call.name,
              arguments: call.argumentsText,
            });
            onEvent({
              type: 'approval_result',
              step,
              idx,
              id: call.id,
              name: call.name,
              decision,
            });

            if (decision === 'approve') {
              result = await executeTool(call.name, call.arguments);
              executedTool = true;
              if (result.ok) executed.set(key, result.content);
            } else {
              result = {
                ok: false,
                content:
                  decision === 'timeout'
                    ? `人工确认超时，未执行 ${call.name}。请告知用户操作已取消。`
                    : `用户已取消 ${call.name} 操作，未执行。请告知用户操作已取消，不要重复尝试。`,
              };
            }
          } else {
            result = await executeTool(call.name, call.arguments);
            executedTool = true;
            if (result.ok) executed.set(key, result.content);
          }

          // ── 切点 2：after_tool（执行校验）──
          // 只对"真的执行过"的结果校验：被拦/被取消/重复调用都不是工具产出，
          // 对它们再套"结果必须带来源"之类的断言没有意义。
          if (executedTool) {
            const afterViolations = evaluateSpecs('after_tool', {
              stage: 'after_tool',
              tool: call.name,
              result: {
                content: result.content,
                ok: result.ok,
                meta: result.meta,
              },
              conversationId,
            });

            for (const v of afterViolations) {
              onEvent({
                type: 'spec_violation',
                stage: 'after_tool',
                ruleId: v.ruleId,
                severity: v.severity,
                message: v.message,
                tool: call.name,
                toolCallId: call.id,
                step,
                idx,
              });
            }

            if (hasBlocking(afterViolations)) {
              const blocks = afterViolations.filter((v) => v.severity === 'block');
              result = {
                ...result,
                ok: false,
                content: `【结果校验未通过】${blocks.map((v) => v.message).join(' ')}（原始结果：${result.content}）`,
              };
            } else if (afterViolations.length > 0) {
              // warn：放行，但把提示附在文本后 —— 模型看到提示才会在回答里补上
              result = {
                ...result,
                content: `${result.content}\n（校验提示：${afterViolations
                  .map((v) => v.message)
                  .join(' ')}）`,
              };
            }
          }

          if (preWarnings.length > 0) {
            result = {
              ...result,
              content: `${result.content}\n（校验提示：${preWarnings
                .map((v) => v.message)
                .join(' ')}）`,
            };
          }

          onEvent({
            type: 'tool_result',
            step,
            idx,
            id: call.id,
            name: call.name,
            ok: result.ok,
            content: result.content,
            durationMs: result.durationMs ?? null,
          });

          return result;
        }),
        maxToolConcurrency,
      );

      toolDurationMs = Date.now() - toolStartedAt;

      // 回填顺序 = 模型请求顺序（不是完成顺序）——
      // tool 消息必须紧跟在 tool_calls 之后，且各自带 tool_call_id
      for (let i = 0; i < toolCalls.length; i++) {
        const result = results[i];
        if (result.ok) {
          consecutiveFailures = 0;
          specBlocks = 0; // 只要有一个工具成功，就说明模型在按规则推进
        } else {
          consecutiveFailures++;
          stepToolFailures++;
          if (result.blockedBySpec) specBlocks++;
        }
        messages.push({
          role: 'tool',
          tool_call_id: toolCalls[i].id,
          content: result.content,
        });
      }

      if (roundHasDuplicate) duplicateRounds++;
      else duplicateRounds = 0;
    } else {
      duplicateRounds = 0;
    }

    onEvent({
      type: 'step_end',
      stats: {
        step,
        finishReason: stepFinishReason,
        promptTokens: usageNow?.prompt_tokens,
        completionTokens: usageNow?.completion_tokens,
        ttftMs: stepTtftMs,
        durationMs: modelDurationMs,
        toolDurationMs,
        toolCalls: toolCalls.length,
        toolFailures: stepToolFailures,
      },
    });

    // ── 出口 1：这轮没有工具调用 → 模型给出最终回答 ──
    if (toolCalls.length === 0) {
      stopReason = stepFinishReason === 'length' ? 'length' : 'stop';
      break;
    }

    // ── 出口 2：工具连续失败达到阈值 ──
    if (consecutiveFailures >= maxConsecutiveFailures) {
      stopReason = 'too_many_failures';
      break;
    }

    // ── 出口 3：连续两轮都在要重复的工具调用 ──
    if (duplicateRounds >= 2) {
      stopReason = 'duplicate_calls';
      break;
    }

    // ── 出口 4：连续被规约拦截（模型反复撞同一堵墙）──
    if (specBlocks >= maxSpecBlocks) {
      stopReason = 'spec_blocked';
      break;
    }

    if (step === maxSteps) {
      stopReason = 'max_steps';
      break;
    }
  }

  // ── 切点 3：output（业务规则）──
  const emitViolations = (violations: SpecViolation[]) => {
    for (const v of violations) {
      onEvent({
        type: 'spec_violation',
        stage: 'output',
        ruleId: v.ruleId,
        severity: v.severity,
        message: v.message,
      });
    }
  };

  let outputViolations = evaluateSpecs('output', {
    stage: 'output',
    text: content,
    conversationId,
  });
  emitViolations(outputViolations);

  const outputBlocks = outputViolations.filter((v) => v.severity === 'block');

  // 输出不合规 → 打回重写一次（D4 的闭环）
  if (outputBlocks.length > 0 && maxOutputRetries > 0) {
    onEvent({ type: 'output_retry', ruleIds: outputBlocks.map((v) => v.ruleId) });

    const retryMessages: ModelMessage[] = [
      ...messages,
      { role: 'assistant', content },
      {
        role: 'user',
        content: `你上一条回答违反了以下规则：\n${outputBlocks
          .map((v) => `- ${v.message}`)
          .join('\n')}\n请重写回答，严格遵守上述规则。只输出重写后的最终回答，不要解释修改过程。`,
      },
    ];

    const rewritten = await rewriteOnce(model, retryMessages, signal);
    if (rewritten !== null) {
      content = rewritten;
      onEvent({ type: 'text_reset', text: rewritten });

      outputViolations = evaluateSpecs('output', {
        stage: 'output',
        text: content,
        conversationId,
      });
      emitViolations(outputViolations);

      // 重写后仍然不合规 → 降级成安全文案（fail-closed），不能再把违规内容展示给用户
      if (hasBlocking(outputViolations)) {
        content =
          '抱歉，这个回答没有通过合规校验，我无法展示该内容。请换个角度提问，或咨询持牌专业顾问。';
        onEvent({ type: 'text_reset', text: content });
      }
    }
  }

  onEvent({ type: 'stop', reason: stopReason, steps });
  return { content, steps, stopReason, outputViolations };
}
