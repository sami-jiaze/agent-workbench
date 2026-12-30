/**
 * POST /api/chat —— 流式对话 + 落库 + 工具调用
 *
 * 路由只负责"协议和持久化"，循环逻辑在 agent/loop.ts：
 *   1. 校验 + 幂等检查
 *   2. 落 user 消息 + assistant 占位
 *   3. 先推 meta（messageId / conversationId）
 *   4. 跑 Agent 循环：模型 → 工具 → 回填 → 再问，直到四个终止条件之一
 *   5. 三条终止路径（done / aborted / error）统一收尾
 */
import { Hono } from "hono";
import { randomUUID } from "node:crypto";
import type { ModelMessage } from "../agent/loop.ts";
import { runAgentLoop } from "../agent/loop.ts";
import { waitForApproval } from "../approvals.ts";
import * as repo from "../repo.ts";

const DEFAULT_MODEL = process.env.DEEPSEEK_MODEL ?? "deepseek-chat";

/** 快照节奏：500ms 或 32 帧，谁先到算谁。最多丢半秒内容。 */
const SNAPSHOT_MS = 500;
const SNAPSHOT_FRAMES = 32;

/** 续写时追加的指令。必须显式要求"不要重复前文"，否则模型经常从头再来一遍 */
const CONTINUE_PROMPT =
  "请从中断处继续输出，不要重复前文，不要加任何解释性开头。";

const encoder = new TextEncoder();
// 注释便于理解 只改表述不删！
// 补 SSE 帧格式（`data: ...\n\n`）
// 把字符串编成 UTF-8 字节（`Uint8Array格式`）
const encodeSSE = (payload: unknown) =>
  encoder.encode(`data: ${JSON.stringify(payload)}\n\n`);
const SSE_HEADERS = {
  "Content-Type": "text/event-stream",
  "Cache-Control": "no-cache",
  Connection: "keep-alive",
  "X-Accel-Buffering": "no",
};

export const chatRoutes = new Hono();

chatRoutes.post("/api/chat", async (c) => {
  let body: {
    messages?: ModelMessage[];
    conversationId?: string;
    model?: string;
    requestId?: string;
    continueMessageId?: string;
    maxTokens?: number;
    /** 测试/调试用：限制循环步数（不传就用 agent 里的默认值 5） */
    maxSteps?: number;
    /** 测试/调试用：连续被规约拦截几次后终止 */
    maxSpecBlocks?: number;
  };
  try {
    body = await c.req.json();
  } catch {
    return c.json({ code: 400, message: "请求体不是合法 JSON" }, 400);
  }

  const messages: ModelMessage[] = Array.isArray(body.messages)
    ? body.messages
    : [];
  const lastUser = [...messages].reverse().find((m) => m.role === "user");
  if (!body.continueMessageId && (!lastUser || !lastUser.content?.trim())) {
    return c.json(
      { code: 400, message: "messages 里没有有效的 user 消息" },
      400,
    );
  }
  const userText = lastUser?.content ?? "";
  const model = body.model ?? DEFAULT_MODEL;

  // 幂等：同一个 requestId = 同一次逻辑请求的重发，不能再落库、再计费
  if (body.requestId) {
    const existing = repo.findMessageByRequestId(body.requestId);
    if (existing) {
      const assistant = repo.findAssistantAfter(
        existing.conversation_id,
        existing.seq,
      );
      if (assistant?.status === "error") {
        repo.deleteMessage(assistant.id);
        repo.deleteMessage(existing.id);
      } else {
        return c.json(
          {
            code: 409,
            message: "重复请求（幂等命中）",
            conversationId: existing.conversation_id,
            requestId: body.requestId,
            userMessageId: existing.id,
            messageId: assistant?.id ?? null,
            status: assistant?.status ?? null,
          },
          409,
        );
      }
    }
  }

  let conversation = body.conversationId
    ? (repo.getConversation(body.conversationId) ?? repo.createConversation())
    : repo.createConversation();

  let messagesForModel: ModelMessage[] = messages;
  let assistantRow: repo.MessageRow;
  let userRow: repo.MessageRow | null = null;
  let initialContent = "";

  if (body.continueMessageId) {
    const target = repo.getMessageById(body.continueMessageId);
    if (!target || target.role !== "assistant") {
      return c.json(
        { code: 400, message: "continueMessageId 不是一条 assistant 消息" },
        400,
      );
    }
    const conv = repo.getConversation(target.conversation_id);
    if (!conv) return c.json({ code: 404, message: "会话不存在" }, 404);

    conversation = conv;
    const before = repo.getMessagesBefore(conv.id, target.seq);
    messagesForModel = [
      ...before
        .filter((m) => m.role === "user" || m.role === "assistant")
        .map((m) => ({
          role: m.role as "user" | "assistant",
          content: m.content,
        })),
      { role: "assistant", content: target.content },
      { role: "user", content: CONTINUE_PROMPT },
    ];
    assistantRow = target;
    initialContent = target.content;
    repo.markStreaming(target.id);
  } else {
    userRow = repo.insertMessage({
      conversationId: conversation.id,
      role: "user",
      content: userText,
      status: "done",
      requestId: body.requestId,
    });

    if (messages.filter((m) => m.role === "user").length === 1) {
      repo.renameConversation(conversation.id, userText.slice(0, 24));
    }

    assistantRow = repo.insertMessage({
      conversationId: conversation.id,
      role: "assistant",
      content: "",
      status: "streaming",
    });
  }

  let content = initialContent;
  let frames = 0;
  let lastSnapshotAt = Date.now();
  let finalized = false;

  const snapshot = (force = false) => {
    if (
      !force &&
      Date.now() - lastSnapshotAt < SNAPSHOT_MS &&
      frames < SNAPSHOT_FRAMES
    )
      return;
    repo.snapshotContent(assistantRow.id, content);
    frames = 0;
    lastSnapshotAt = Date.now();
  };

  const finalize = (status: "done" | "aborted" | "error", error?: string) => {
    if (finalized) return;
    finalized = true;
    repo.finishMessage({
      id: assistantRow.id,
      status,
      content,
      error: error ?? null,
    });
  };

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const safeEnqueue = (chunk: Uint8Array): boolean => {
        try {
          controller.enqueue(chunk);
          return true;
        } catch {
          return false;
        }
      };

      try {
        safeEnqueue(
          encodeSSE({
            type: "meta",
            conversationId: conversation.id,
            userMessageId: userRow?.id ?? "",
            messageId: assistantRow.id,
          }),
        );

        const result = await runAgentLoop({
          model,
          messages: messagesForModel,
          signal: c.req.raw.signal,
          conversationId: conversation.id,
          maxTokens: body.maxTokens,
          maxSteps: body.maxSteps,
          maxSpecBlocks: body.maxSpecBlocks,
          // 高危工具执行前的人工确认：挂起 SSE，等前端 POST /api/approvals/:id
          requestApproval: async ({ callId, name, arguments: args }) => {
            const approvalId = randomUUID();
            repo.markToolApprovalPending(callId, approvalId);
            safeEnqueue(
              encodeSSE({
                type: "approval_request",
                approvalId,
                toolCallId: callId,
                name,
                arguments: args,
              }),
            );
            const decision = await waitForApproval(approvalId, {
              signal: c.req.raw.signal,
            });
            repo.resolveToolApproval(
              callId,
              decision === "approve" ? "running" : decision === "deny" ? "denied" : "timeout",
            );
            safeEnqueue(
              encodeSSE({
                type: "approval_result",
                approvalId,
                toolCallId: callId,
                name,
                decision,
              }),
            );
            return decision;
          },
          onEvent: (event) => {
            switch (event.type) {
              case "raw":
                safeEnqueue(event.chunk);
                break;
              case "text":
                content += event.text;
                frames++;
                snapshot();
                break;
              case "step_start":
                safeEnqueue(
                  encodeSSE({ type: "agent_step", step: event.step }),
                );
                break;
              case "tool_call":
                // 占位：工具开始执行前先落一行（进程挂了也知道它被调用过）
                repo.createToolInvocation({
                  messageId: assistantRow.id,
                  toolCallId: event.id,
                  idx: event.idx,
                  step: event.step,
                  name: event.name,
                  arguments: event.arguments,
                });
                safeEnqueue(
                  encodeSSE({
                    type: "tool_call",
                    step: event.step,
                    idx: event.idx,
                    id: event.id,
                    name: event.name,
                    arguments: event.arguments,
                  }),
                );
                break;
              case "tool_result":
                repo.finishToolInvocation({
                  toolCallId: event.id,
                  result: event.content,
                  ok: event.ok,
                  durationMs: event.durationMs,
                });
                safeEnqueue(
                  encodeSSE({
                    type: "tool_result",
                    step: event.step,
                    idx: event.idx,
                    id: event.id,
                    name: event.name,
                    ok: event.ok,
                    content: event.content,
                    durationMs: event.durationMs,
                  }),
                );
                break;
              case "step_end":
                repo.insertLlmCall({
                  conversationId: conversation.id,
                  messageId: assistantRow.id,
                  provider: "deepseek",
                  model,
                  step: event.stats.step,
                  promptTokens: event.stats.promptTokens,
                  completionTokens: event.stats.completionTokens,
                  ttftMs: event.stats.ttftMs,
                  durationMs: event.stats.durationMs,
                  finishReason: event.stats.finishReason,
                });
                break;
              case "stop":
                safeEnqueue(
                  encodeSSE({
                    type: "stop",
                    reason: event.reason,
                    steps: event.steps,
                  }),
                );
                break;
              case "spec_violation":
                // 审计：哪条规则、哪个切点、拦了什么（"规约有没有用"的数字来源）
                repo.insertSpecViolation({
                  conversationId: conversation.id,
                  messageId: assistantRow.id,
                  stage: event.stage,
                  ruleId: event.ruleId,
                  severity: event.severity,
                  message: event.message,
                  tool: event.tool ?? null,
                  toolCallId: event.toolCallId ?? null,
                  step: event.step ?? null,
                  idx: event.idx ?? null,
                });
                safeEnqueue(
                  encodeSSE({
                    type: "spec_violation",
                    stage: event.stage,
                    ruleId: event.ruleId,
                    severity: event.severity,
                    message: event.message,
                    tool: event.tool,
                    toolCallId: event.toolCallId,
                    step: event.step,
                    idx: event.idx,
                  }),
                );
                break;
              case "output_retry":
                safeEnqueue(
                  encodeSSE({ type: "output_retry", ruleIds: event.ruleIds }),
                );
                break;
              case "text_reset":
                // 整段替换：覆盖之前流出去的内容（output 违规重写 / 降级文案）
                content = event.text;
                safeEnqueue(encodeSSE({ type: "text_reset", text: event.text }));
                break;
            }
          },
        });

        snapshot(true);

        if (result.stopReason !== "stop") {
          // 比如 max_steps / duplicate_calls：让前端知道"是被截断的"，不是正常结束
          safeEnqueue(
            encodeSSE({
              type: "warning",
              reason: result.stopReason,
              message: "达到终止条件，已停止生成",
            }),
          );
        }

        finalize("done");
        try {
          controller.close();
        } catch {
          /* 已断开 */
        }
      } catch (err) {
        const aborted = err instanceof Error && err.name === "AbortError";
        if (aborted) {
          finalize("aborted");
        } else {
          finalize("error", err instanceof Error ? err.message : String(err));
          safeEnqueue(
            encodeSSE({ type: "error", kind: "stream", message: "生成中断" }),
          );
        }
        try {
          controller.close();
        } catch {
          /* 已断开 */
        }
      }
    },

    cancel() {
      finalize("aborted");
    },
  });

  return new Response(stream, { headers: SSE_HEADERS });
});
