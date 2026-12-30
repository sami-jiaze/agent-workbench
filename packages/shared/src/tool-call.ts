/**
 * 流式 tool_calls 聚合器。
 *
 * 真实现象（DeepSeek 实测）：拼一个 30 字符的 JSON 花了 17 帧，每帧 2–4 个字符。
 * 所以：**参数在流式期间永远是半成品，任何中间帧 JSON.parse 都必错。**
 *
 * 正确做法：按 index 累积字符串，只在 finish_reason === 'tool_calls' 时才解析。
 */

export interface ToolCallDelta {
  /** 同一次响应里可能有多个工具调用，用 index 区分 */
  index?: number;
  /** 只在首帧出现 */
  id?: string;
  type?: string;
  function?: {
    /** 可能分片，所以要 += 而不是 = */
    name?: string;
    /** JSON 文本的字符串碎片，不是对象 */
    arguments?: string;
  };
}

/** 流式过程中累积出来的中间态（还没解析） */
export interface ToolCallAccumulatorState {
  index: number;
  id: string;
  type: 'function';
  name: string;
  argumentsText: string;
}

/** 聚合完成后的结果 */
export interface ParsedToolCall {
  id: string;
  name: string;
  /** 解析后的参数；解析失败时为 undefined */
  arguments: unknown;
  /** 原文，排查问题用 */
  argumentsText: string;
  /** 解析失败时的原因（**不抛异常**，交给上层决定怎么处理） */
  error?: string;
}

export function createToolCallAccumulator() {
  const calls = new Map<number, ToolCallAccumulatorState>();

  return {
    get size(): number {
      return calls.size;
    },

    /** 喂一帧 delta.tool_calls（可能为空数组，也可能含多个 index） */
    push(deltas: ToolCallDelta[] | undefined): void {
      if (!deltas?.length) return;

      for (const delta of deltas) {
        const index = delta.index ?? 0;
        let acc = calls.get(index);
        if (!acc) {
          acc = { index, id: '', type: 'function', name: '', argumentsText: '' };
          calls.set(index, acc);
        }
        // 有则更新、无则沿用 —— id/name 只在首帧出现
        if (delta.id) acc.id = delta.id;
        if (delta.type) acc.type = 'function';
        if (delta.function?.name) acc.name += delta.function.name;
        if (delta.function?.arguments) acc.argumentsText += delta.function.arguments;
      }
    },

    /** 给 UI 用：当前正在生成什么（参数还没完整，不能解析） */
    snapshot(): ToolCallAccumulatorState[] {
      return [...calls.values()].sort((a, b) => a.index - b.index);
    },

    /** 只在 finish_reason === 'tool_calls' 时调用 */
    finish(): ParsedToolCall[] {
      return [...calls.values()]
        .sort((a, b) => a.index - b.index)
        .map((acc) => {
          const raw = acc.argumentsText.trim();
          let parsed: unknown;
          let error: string | undefined;

          if (raw === '') {
            // 无参数工具（比如 query_user_position）会拿到空串
            parsed = {};
          } else {
            try {
              parsed = JSON.parse(raw);
            } catch (e) {
              // 模型偶尔会吐非法 JSON：少引号、多逗号。
              // 抛异常 = 整个请求 500 = 用户看到"服务器错误"，这是最差的结果。
              error = e instanceof Error ? e.message : '参数不是合法 JSON';
            }
          }

          return {
            id: acc.id,
            name: acc.name,
            arguments: parsed,
            argumentsText: acc.argumentsText,
            ...(error ? { error } : {}),
          };
        });
    },

    reset(): void {
      calls.clear();
    },
  };
}

export type ToolCallAccumulator = ReturnType<typeof createToolCallAccumulator>;
