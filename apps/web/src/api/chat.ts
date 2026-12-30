import { createSSEParser } from "@aw/shared";

export type Role = "system" | "user" | "assistant";

export interface ChatMessage {
  role: Role;
  content: string;
}

/**
 * 错误分类：**按"用户能做什么"分，不按 HTTP 码分**。
 * 因为 UI 要给的不是状态码，是"重试 / 换个问法 / 联系管理员 / 继续生成"。
 */
export type StreamErrorKind =
  | "abort" // 用户主动停止（不是错误）
  | "network" // 连不上 BFF
  | "auth" // 401/403，重试没有意义
  | "rate_limit" // 429
  | "server" // 5xx / 上游错误
  | "content_filter" // 被安全策略拦截
  | "ttfb" // 首字节超时
  | "protocol" // 事件格式不对
  | "duplicate"; // 幂等命中（409）

export class StreamError extends Error {
  readonly kind: StreamErrorKind;
  readonly status?: number;
  /** 409 幂等命中时带回来的上下文 */
  readonly payload?: Record<string, unknown>;

  constructor(
    kind: StreamErrorKind,
    message: string,
    status?: number,
    payload?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "StreamError";
    this.kind = kind;
    this.status = status;
    this.payload = payload;
  }
}

/** 只有这几类重发一次可能成功 */
export function isRetryable(err: unknown): boolean {
  return (
    err instanceof StreamError &&
    ["network", "rate_limit", "server", "ttfb"].includes(err.kind)
  );
}

export function errorKindText(kind: StreamErrorKind): string {
  switch (kind) {
    case "auth":
      return "服务配置异常（鉴权失败），请检查 API Key";
    case "rate_limit":
      return "请求太频繁，正在重试…";
    case "content_filter":
      return "内容被安全策略拦截，换个问法试试";
    case "ttfb":
      return "模型响应超时";
    case "network":
      return "网络异常，请检查 BFF 是否已启动";
    case "duplicate":
      return "这次请求已经提交过了";
    case "abort":
      return "已停止";
    default:
      return "服务暂时不可用";
  }
}

function classify(status: number): StreamErrorKind {
  if (status === 401 || status === 403) return "auth";
  if (status === 409) return "duplicate";
  if (status === 429) return "rate_limit";
  return "server";
}

/** BFF 在流开头推的一条元信息 */
export interface StreamMeta {
  type: "meta";
  conversationId: string;
  userMessageId: string;
  messageId: string;
}

interface Chunk {
  type?: string;
  kind?: string;
  message?: string;
  conversationId?: string;
  userMessageId?: string;
  messageId?: string;
  choices?: Array<{
    index: number;
    delta?: {
      role?: string;
      content?: string;
      reasoning_content?: string;
      tool_calls?: Array<{
        index?: number;
        id?: string;
        type?: string;
        function?: { name?: string; arguments?: string };
      }>;
    };
    finish_reason?: string | null;
  }>;
  usage?: {
    prompt_tokens: number;
    completion_tokens: number;
    total_tokens: number;
  };
  error?: { message?: string };
}

export interface StreamHandlers {
  onMeta?: (meta: StreamMeta) => void;
  onDelta: (text: string) => void;
  /** finish_reason 决定 UI：stop 正常收尾 / length 显示"继续生成" / content_filter 换问法 */
  onFinish?: (reason: string | null) => void;
  onUsage?: (usage: NonNullable<Chunk["usage"]>) => void;
  /** 服务端自定义事件：agent_step / tool_call / tool_result / approval_request / stop / warning */
  onEvent?: (event: Record<string, unknown>) => void;
}

export interface StreamOptions {
  messages: ChatMessage[];
  conversationId?: string | null;
  /** 幂等键：同一次"逻辑请求"的所有重试必须复用同一个值 */
  requestId?: string;
  /** 续写：往这条 assistant 消息后面继续生成（撞到长度上限时用） */
  continueMessageId?: string;
  model?: string;
  signal?: AbortSignal;
  /** 首字节超时，默认 15s。只管"到第一个 token 为止"，不管总时长 */
  ttfbMs?: number;
}

function isAbort(err: unknown): boolean {
  return err instanceof DOMException && err.name === "AbortError";
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function streamChat(
  options: StreamOptions,
  handlers: StreamHandlers,
): Promise<void> {
  // 首字节超时：用内部 controller 把自己的超时和用户的手动中止分开
  const ttfbMs = options.ttfbMs ?? 15_000;
  const internal = new AbortController();
  let timedOut = false;

  const onExternalAbort = () => internal.abort();
  if (options.signal) {
    if (options.signal.aborted) internal.abort();
    else
      options.signal.addEventListener("abort", onExternalAbort, { once: true });
  }

  // 一轮 agent 回答里可能有多次模型调用 + 工具执行 + 人工确认，
  // 所以 TTFB 计时器不是一次性的：每进入一个新的模型步就重新计时，
  // 期间收到工具/确认等自定义事件说明服务端在推进，先暂停计时。
  let ttfbTimer: ReturnType<typeof setTimeout> | undefined;
  const armTtfbTimer = () => {
    clearTimeout(ttfbTimer);
    ttfbTimer = setTimeout(() => {
      timedOut = true;
      internal.abort();
    }, ttfbMs);
  };
  armTtfbTimer();

  const cleanup = () => {
    clearTimeout(ttfbTimer);
    options.signal?.removeEventListener("abort", onExternalAbort);
  };

  let res: Response;
  try {
    res = await fetch("/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        messages: options.messages,
        conversationId: options.conversationId ?? undefined,
        model: options.model,
        requestId: options.requestId,
        continueMessageId: options.continueMessageId,
      }),
      signal: internal.signal,
    });
  } catch (err) {
    cleanup();
    if (timedOut)
      throw new StreamError("ttfb", errorKindText("ttfb"), undefined);
    if (isAbort(err)) throw new StreamError("abort", errorKindText("abort"));
    throw new StreamError("network", errorKindText("network"));
  }

  if (!res.ok) {
    cleanup();
    const kind = classify(res.status);
    // 409 的 body 里有 conversationId / messageId，前端要靠它去拉历史
    const payload = await res.json().catch(() => null);
    throw new StreamError(
      kind,
      (payload as { message?: string } | null)?.message ?? errorKindText(kind),
      res.status,
      payload ?? undefined,
    );
  }
  if (!res.body) {
    cleanup();
    throw new StreamError("protocol", "响应没有 body");
  }

  const reader = res.body.getReader();
  const parser = createSSEParser();
  let finishReason: string | null = null;

  const handle = (data: string): boolean => {
    // 每一轮模型调用结束都会收到一次 [DONE]；工具调用场景里后面还会有
    // 工具执行/人工确认/下一轮模型输出，不能把 [DONE] 当成整个流的结束。
    // 真正的结束以服务端关闭流（EOF）为准。
    if (data === "[DONE]") return false;

    let chunk: Chunk;
    try {
      chunk = JSON.parse(data) as Chunk;
    } catch {
      return false; // 半截 JSON 在流式里是常态
    }

    if (chunk.type === "meta") {
      handlers.onMeta?.(chunk as StreamMeta);
      return false;
    }
    if (chunk.type === "error") {
      throw new StreamError("server", chunk.message ?? "生成中断");
    }
    if (typeof chunk.type === "string") {
      if (chunk.type === "agent_step") armTtfbTimer();
      else clearTimeout(ttfbTimer);
      // 自定义事件原样交给上层（工具调用 / 步骤 / 确认请求）
      handlers.onEvent?.(chunk as unknown as Record<string, unknown>);
      return false;
    }

    if (chunk.usage) handlers.onUsage?.(chunk.usage);
    if (chunk.error) {
      throw new StreamError("server", chunk.error.message ?? "模型返回错误");
    }

    const choice = chunk.choices?.[0];
    if (!choice) return false;

    const delta = choice.delta;
    if (delta?.content || delta?.tool_calls?.length || delta?.reasoning_content) {
      clearTimeout(ttfbTimer); // 模型已经有输出（正文/工具意图/思考），不再是首字节超时
    }
    if (delta?.content) {
      handlers.onDelta(delta.content);
    }

    if (choice.finish_reason) finishReason = choice.finish_reason;
    return false;
  };

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      for (const evt of parser.push(value)) {
        if (handle(evt.data)) {
          handlers.onFinish?.(finishReason);
          return;
        }
      }
    }
    for (const evt of parser.flush()) {
      if (handle(evt.data)) break;
    }
    handlers.onFinish?.(finishReason);
  } catch (err) {
    if (timedOut) throw new StreamError("ttfb", errorKindText("ttfb"));
    if (isAbort(err)) throw new StreamError("abort", errorKindText("abort"));
    if (err instanceof StreamError) throw err;
    throw new StreamError(
      "network",
      err instanceof Error ? err.message : "流读取失败",
    );
  } finally {
    cleanup();
    reader.releaseLock();
  }
}

export interface RetryOptions {
  times?: number;
  base?: number;
  onRetry?: (info: {
    attempt: number;
    times: number;
    delay: number;
    error: StreamError;
  }) => void;
}

/**
 * 带重试的流式对话。
 *
 * 铁律：**只在"首 token 之前"重试**。
 * 一旦有内容到了屏幕上，重试就不是重试，而是"重新生成一遍"——
 * 会重复计费，而且已经落库的半截内容会变成孤儿。
 */
export async function streamChatWithRetry(
  options: StreamOptions,
  handlers: StreamHandlers,
  retry: RetryOptions = {},
): Promise<void> {
  const times = retry.times ?? 3;
  const base = retry.base ?? 500;

  for (let attempt = 0; ; attempt++) {
    let gotDelta = false;
    try {
      await streamChat(options, {
        ...handlers,
        onDelta: (text) => {
          gotDelta = true;
          handlers.onDelta(text);
        },
      });
      return;
    } catch (err) {
      const e =
        err instanceof StreamError
          ? err
          : new StreamError("network", String(err));

      if (gotDelta) throw e; // 已经吐过内容，不许重试
      if (!isRetryable(e) || attempt >= times - 1) throw e;

      // 指数退避 + jitter：没有随机因子，所有客户端会在同一刻重试，形成重试风暴
      const delay = Math.round(base * 2 ** attempt * (0.5 + Math.random()));
      retry.onRetry?.({ attempt: attempt + 1, times, delay, error: e });
      await sleep(delay);
    }
  }
}
