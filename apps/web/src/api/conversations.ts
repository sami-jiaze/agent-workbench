export interface ConversationDto {
  id: string;
  title: string;
  created_at: number;
  updated_at: number;
}

export type MessageStatus = "streaming" | "done" | "aborted" | "error";

export type ToolStatus =
  | "running"
  | "ok"
  | "error"
  | "pending_approval"
  | "denied"
  | "timeout"
  | "interrupted";

export interface ToolInvocationDto {
  id: string;
  name: string;
  arguments: string;
  status: ToolStatus;
  result: string | null;
  ok: boolean | null;
  durationMs: number | null;
  step: number;
  idx: number;
  approvalId: string | null;
}

export interface SpecViolationDto {
  id: string;
  stage: string;
  ruleId: string;
  severity: string;
  message: string;
  tool?: string | null;
  toolCallId?: string | null;
  step?: number | null;
  idx?: number | null;
  createdAt?: number;
}

export interface MessageDto {
  id: string;
  conversation_id: string;
  role: "user" | "assistant" | "system";
  content: string;
  status: MessageStatus;
  seq: number;
  error: string | null;
  created_at: number;
  finished_at: number | null;
  /** 这条回答里模型调用的工具（刷新后恢复步骤流用） */
  tools?: ToolInvocationDto[];
  /** 这条回答触发的规约违规 */
  violations?: SpecViolationDto[];
}

export interface LlmCallDto {
  id: string;
  message_id: string;
  provider: string;
  model: string;
  prompt_tokens: number | null;
  completion_tokens: number | null;
  ttft_ms: number | null;
  duration_ms: number | null;
  finish_reason: string | null;
  error: string | null;
  created_at: number;
}

async function getJson<T>(url: string): Promise<T> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`GET ${url} 失败：${res.status}`);
  return (await res.json()) as T;
}

export async function listConversations(): Promise<ConversationDto[]> {
  const data = await getJson<{ items: ConversationDto[] }>(
    "/api/conversations",
  );
  return data.items;
}

export async function getMessages(
  conversationId: string,
): Promise<MessageDto[]> {
  const data = await getJson<{ items: MessageDto[] }>(
    `/api/conversations/${conversationId}/messages`,
  );
  return data.items;
}

export async function getLlmCalls(
  conversationId: string,
): Promise<LlmCallDto[]> {
  const data = await getJson<{ items: LlmCallDto[] }>(
    `/api/conversations/${conversationId}/llm-calls`,
  );
  return data.items;
}
