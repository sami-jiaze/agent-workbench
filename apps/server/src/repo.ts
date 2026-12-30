/**
 * 数据访问层。全部预编译语句（better-sqlite3 的 prepare 只做一次）。
 */
import { randomUUID } from "node:crypto";
import { db } from "./db/index.ts";

export type MessageStatus = "streaming" | "done" | "aborted" | "error";
export type Role = "system" | "user" | "assistant";

export interface ConversationRow {
  id: string;
  title: string;
  created_at: number;
  updated_at: number;
}

export interface MessageRow {
  id: string;
  conversation_id: string;
  role: Role;
  content: string;
  status: MessageStatus;
  seq: number;
  error: string | null;
  created_at: number;
  finished_at: number | null;
}

const now = () => Date.now();

/* ---------------- conversation ---------------- */

export function createConversation(title = "新会话"): ConversationRow {
  const id = randomUUID();
  const t = now();
  db.prepare(
    `INSERT INTO conversation (id, title, created_at, updated_at) VALUES (?, ?, ?, ?)`,
  ).run(id, title, t, t);
  return { id, title, created_at: t, updated_at: t };
}

export function getConversation(id: string): ConversationRow | undefined {
  return db.prepare(`SELECT * FROM conversation WHERE id = ?`).get(id) as
    | ConversationRow
    | undefined;
}

export function listConversations(): ConversationRow[] {
  return db
    .prepare(`SELECT * FROM conversation ORDER BY updated_at DESC LIMIT 100`)
    .all() as ConversationRow[];
}

export function touchConversation(id: string): void {
  db.prepare(`UPDATE conversation SET updated_at = ? WHERE id = ?`).run(
    now(),
    id,
  );
}

export function renameConversation(id: string, title: string): void {
  db.prepare(
    `UPDATE conversation SET title = ?, updated_at = ? WHERE id = ?`,
  ).run(title, now(), id);
}

/* ---------------- message ---------------- */

/**
 * 插入一条消息。
 * seq 用 (MAX(seq)+1) 且和 INSERT 在同一条语句里 —— 依赖 SQLite 的单写锁，
 * 天然不会并发拿到同一个 seq（再加上 UNIQUE(conversation_id, seq) 兜底）。
 */
export function insertMessage(input: {
  conversationId: string;
  role: Role;
  content?: string;
  status?: MessageStatus;
  requestId?: string;
}): MessageRow {
  const id = randomUUID();
  const t = now();
  db.prepare(
    `INSERT INTO message (id, conversation_id, request_id, role, content, status, seq, created_at)
     VALUES (
       @id, @conversationId, @requestId, @role, @content, @status,
       (SELECT COALESCE(MAX(seq), 0) + 1 FROM message WHERE conversation_id = @conversationId),
       @createdAt
     )`,
  ).run({
    id,
    conversationId: input.conversationId,
    requestId: input.requestId ?? null,
    role: input.role,
    content: input.content ?? "",
    status: input.status ?? "done",
    createdAt: t,
  });
  touchConversation(input.conversationId);
  return {
    id,
    conversation_id: input.conversationId,
    role: input.role,
    content: input.content ?? "",
    status: input.status ?? "done",
    seq: 0,
    error: null,
    created_at: t,
    finished_at: null,
  };
}

/** 流式快照：整段覆盖（我们手里有完整文本，不需要 SQL 里做字符串拼接） */
export function snapshotContent(messageId: string, content: string): void {
  db.prepare(`UPDATE message SET content = ? WHERE id = ?`).run(
    content,
    messageId,
  );
}

/** 三种终止路径（done / aborted / error）统一入口 */
export function finishMessage(input: {
  id: string;
  status: Exclude<MessageStatus, "streaming">;
  content: string;
  error?: string | null;
}): void {
  db.prepare(
    `UPDATE message SET content = ?, status = ?, error = ?, finished_at = ? WHERE id = ?`,
  ).run(input.content, input.status, input.error ?? null, now(), input.id);
}

export function getMessages(conversationId: string): MessageRow[] {
  return db
    .prepare(
      `SELECT id, conversation_id, role, content, status, seq, error, created_at, finished_at
         FROM message WHERE conversation_id = ? ORDER BY seq ASC`,
    )
    .all(conversationId) as MessageRow[];
}

/** 删除一条消息（幂等"复活"时清掉上一次的失败记录） */ 
export function deleteMessage(id: string): void {
  db.prepare(`DELETE FROM message WHERE id = ?`).run(id);
}

/** 按幂等键查已有的消息（重试去重用） */
export function findMessageByRequestId(
  requestId: string,
): MessageRow | undefined {
  return db
    .prepare(
      `SELECT id, conversation_id, role, content, status, seq, error, created_at, finished_at
         FROM message WHERE request_id = ? ORDER BY created_at DESC LIMIT 1`,
    )
    .get(requestId) as MessageRow | undefined;
}

/** 幂等命中时，顺带把"已有结果在哪条"告诉前端 */
export function findAssistantAfter(
  conversationId: string,
  seq: number,
): MessageRow | undefined {
  return db
    .prepare(
      `SELECT id, conversation_id, role, content, status, seq, error, created_at, finished_at
         FROM message
        WHERE conversation_id = ? AND seq > ? AND role = 'assistant'
        ORDER BY seq ASC LIMIT 1`,
    )
    .get(conversationId, seq) as MessageRow | undefined;
}

/**
 * 启动时把"上次进程死掉时还在 streaming"的消息标成 aborted。
 * 不这么做，重启后这些消息会永远显示"生成中"。
 */
export function recoverStaleStreaming(): number {
  const result = db
    .prepare(
      `UPDATE message SET status = 'aborted', finished_at = ? WHERE status = 'streaming'`,
    )
    .run(now());
  return result.changes;
}

/* ---------------- llm_call ---------------- */

export function insertLlmCall(input: {
  conversationId: string;
  messageId: string;
  provider: string;
  model: string;
  step?: number | null;
  promptTokens?: number | null;
  completionTokens?: number | null;
  ttftMs?: number | null;
  durationMs?: number | null;
  finishReason?: string | null;
  error?: string | null;
}): void {
  db.prepare(
    `INSERT INTO llm_call (id, conversation_id, message_id, provider, model, step,
       prompt_tokens, completion_tokens, ttft_ms, duration_ms, finish_reason, error, created_at)
     VALUES (@id, @conversationId, @messageId, @provider, @model, @step,
       @promptTokens, @completionTokens, @ttftMs, @durationMs, @finishReason, @error, @createdAt)`,
  ).run({
    id: randomUUID(),
    conversationId: input.conversationId,
    messageId: input.messageId,
    provider: input.provider,
    model: input.model,
    step: input.step ?? null,
    promptTokens: input.promptTokens ?? null,
    completionTokens: input.completionTokens ?? null,
    ttftMs: input.ttftMs ?? null,
    durationMs: input.durationMs ?? null,
    finishReason: input.finishReason ?? null,
    error: input.error ?? null,
    createdAt: now(),
  });
}

export function listLlmCalls(conversationId: string) {
  return db
    .prepare(
      `SELECT id, message_id, provider, model, step, prompt_tokens, completion_tokens,
              ttft_ms, duration_ms, finish_reason, error, created_at
         FROM llm_call WHERE conversation_id = ? ORDER BY created_at ASC`,
    )
    .all(conversationId);
}

/* ---------------- 续写（继续生成）用 ---------------- */

export function getMessageById(id: string): MessageRow | undefined {
  return db
    .prepare(
      `SELECT id, conversation_id, role, content, status, seq, error, created_at, finished_at
         FROM message WHERE id = ?`,
    )
    .get(id) as MessageRow | undefined;
}

/** 取某条消息之前的所有消息（严格小于 seq），用来重建上下文 */
export function getMessagesBefore(
  conversationId: string,
  seq: number,
): MessageRow[] {
  return db
    .prepare(
      `SELECT id, conversation_id, role, content, status, seq, error, created_at, finished_at
         FROM message WHERE conversation_id = ? AND seq < ? ORDER BY seq ASC`,
    )
    .all(conversationId, seq) as MessageRow[];
}

/** 续写前把目标消息打回 streaming，让 UI 的表现和首次生成一致 */
export function markStreaming(id: string): void {
  db.prepare(
    `UPDATE message SET status = 'streaming', error = NULL, finished_at = NULL WHERE id = ?`,
  ).run(id);
}

/* ---------------- tool_invocation ---------------- */

export type ToolStatus =
  | 'running'
  | 'ok'
  | 'error'
  | 'pending_approval'
  | 'denied'
  | 'timeout'
  | 'interrupted';

export interface ToolInvocationRow {
  id: string;
  message_id: string;
  tool_call_id: string;
  idx: number;
  step: number;
  name: string;
  arguments: string;
  result: string | null;
  ok: number | null;
  status: ToolStatus;
  duration_ms: number | null;
  approval_id: string | null;
  created_at: number;
  finished_at: number | null;
}

/**
 * 占位-更新：工具**开始执行前**先插一行（status='running'）。
 * 进程如果中途挂了，你至少知道"这个工具被调用过"。
 */
export function createToolInvocation(input: {
  messageId: string;
  toolCallId: string;
  idx: number;
  step: number;
  name: string;
  arguments: string;
}): void {
  db.prepare(
    `INSERT OR IGNORE INTO tool_invocation
       (id, message_id, tool_call_id, idx, step, name, arguments, status, created_at)
     VALUES (@id, @messageId, @toolCallId, @idx, @step, @name, @arguments, 'running', @createdAt)`,
  ).run({
    id: randomUUID(),
    messageId: input.messageId,
    toolCallId: input.toolCallId,
    idx: input.idx,
    step: input.step,
    name: input.name,
    arguments: input.arguments,
    createdAt: now(),
  });
}

export function markToolApprovalPending(toolCallId: string, approvalId: string): void {
  db.prepare(
    `UPDATE tool_invocation SET status = 'pending_approval', approval_id = ? WHERE tool_call_id = ?`,
  ).run(approvalId, toolCallId);
}

export function resolveToolApproval(
  toolCallId: string,
  status: 'running' | 'denied' | 'timeout',
): void {
  db.prepare(`UPDATE tool_invocation SET status = ? WHERE tool_call_id = ?`).run(
    status,
    toolCallId,
  );
}

export function finishToolInvocation(input: {
  toolCallId: string;
  result: string;
  ok: boolean;
  durationMs?: number | null;
}): void {
  // 注意：denied / timeout 是"用户拒绝/超时"的终态，不能被后面的 tool_result 覆盖成 error。
  // （拒绝后我们仍然会回填一条 ok=false 的 tool 结果给模型，但审计上必须区分"失败"和"被拒绝"。）
  db.prepare(
    `UPDATE tool_invocation
        SET result = ?, ok = ?, duration_ms = ?, finished_at = ?,
            status = CASE WHEN status IN ('denied', 'timeout') THEN status ELSE ? END
      WHERE tool_call_id = ?`,
  ).run(
    input.result,
    input.ok ? 1 : 0,
    input.durationMs ?? null,
    now(),
    input.ok ? 'ok' : 'error',
    input.toolCallId,
  );
}

/** 查一个会话里所有工具调用（给历史消息恢复步骤流用） */
export function listToolsByConversation(conversationId: string): ToolInvocationRow[] {
  return db
    .prepare(
      `SELECT ti.id, ti.message_id, ti.tool_call_id, ti.idx, ti.step, ti.name,
              ti.arguments, ti.result, ti.ok, ti.status, ti.duration_ms,
              ti.approval_id, ti.created_at, ti.finished_at
         FROM tool_invocation ti
         JOIN message m ON m.id = ti.message_id
        WHERE m.conversation_id = ?
        ORDER BY ti.step ASC, ti.idx ASC, ti.created_at ASC`,
    )
    .all(conversationId) as ToolInvocationRow[];
}

/** 启动时把"在飞"的工具调用收敛成终态（同 recoverStaleStreaming 的思路） */
export function recoverStaleTools(): number {
  const result = db
    .prepare(
      `UPDATE tool_invocation
          SET status = 'interrupted', ok = 0, finished_at = ?
        WHERE status IN ('running', 'pending_approval')`,
    )
    .run(now());
  return result.changes;
}

/* ---------------- spec_violation ---------------- */

export interface SpecViolationRow {
  id: string;
  conversation_id: string;
  message_id: string;
  stage: string;
  rule_id: string;
  severity: string;
  message: string;
  tool: string | null;
  tool_call_id: string | null;
  step: number | null;
  idx: number | null;
  created_at: number;
}

export function insertSpecViolation(input: {
  conversationId: string;
  messageId: string;
  stage: string;
  ruleId: string;
  severity: string;
  message: string;
  tool?: string | null;
  toolCallId?: string | null;
  step?: number | null;
  idx?: number | null;
}): void {
  db.prepare(
    `INSERT INTO spec_violation
       (id, conversation_id, message_id, stage, rule_id, severity, message,
        tool, tool_call_id, step, idx, created_at)
     VALUES (@id, @conversationId, @messageId, @stage, @ruleId, @severity, @message,
        @tool, @toolCallId, @step, @idx, @createdAt)`,
  ).run({
    id: randomUUID(),
    conversationId: input.conversationId,
    messageId: input.messageId,
    stage: input.stage,
    ruleId: input.ruleId,
    severity: input.severity,
    message: input.message,
    tool: input.tool ?? null,
    toolCallId: input.toolCallId ?? null,
    step: input.step ?? null,
    idx: input.idx ?? null,
    createdAt: now(),
  });
}

export function listSpecViolationsByConversation(
  conversationId: string,
): SpecViolationRow[] {
  return db
    .prepare(
      `SELECT id, conversation_id, message_id, stage, rule_id, severity, message,
              tool, tool_call_id, step, idx, created_at
         FROM spec_violation WHERE conversation_id = ?
        ORDER BY created_at ASC`,
    )
    .all(conversationId) as SpecViolationRow[];
}

/** 规约命中统计：哪条规则拦得最多 —— "规约有没有用"的数字 */
export function specViolationStats(conversationId?: string): Array<{
  rule_id: string;
  stage: string;
  severity: string;
  count: number;
}> {
  const sql = conversationId
    ? `SELECT rule_id, stage, severity, COUNT(*) AS count
         FROM spec_violation WHERE conversation_id = ?
        GROUP BY rule_id, stage, severity
        ORDER BY count DESC, rule_id ASC`
    : `SELECT rule_id, stage, severity, COUNT(*) AS count
         FROM spec_violation
        GROUP BY rule_id, stage, severity
        ORDER BY count DESC, rule_id ASC`;
  return (conversationId ? db.prepare(sql).all(conversationId) : db.prepare(sql).all()) as Array<{
    rule_id: string;
    stage: string;
    severity: string;
    count: number;
  }>;
}

/** 可观测总览：一次回答的"贵不贵、慢不慢、拦了多少" */
export function overviewStats() {
  const llm = db
    .prepare(
      `SELECT COUNT(*) AS calls,
              AVG(ttft_ms) AS avg_ttft_ms,
              AVG(duration_ms) AS avg_duration_ms,
              SUM(prompt_tokens) AS prompt_tokens,
              SUM(completion_tokens) AS completion_tokens
         FROM llm_call`,
    )
    .get() as {
    calls: number;
    avg_ttft_ms: number | null;
    avg_duration_ms: number | null;
    prompt_tokens: number | null;
    completion_tokens: number | null;
  };

  const tools = db
    .prepare(
      `SELECT COUNT(*) AS calls,
              SUM(CASE WHEN ok = 0 THEN 1 ELSE 0 END) AS failures,
              AVG(duration_ms) AS avg_duration_ms
         FROM tool_invocation`,
    )
    .get() as { calls: number; failures: number | null; avg_duration_ms: number | null };

  const spec = db.prepare(`SELECT COUNT(*) AS total FROM spec_violation`).get() as {
    total: number;
  };

  return {
    llm_calls: llm.calls,
    avg_ttft_ms: llm.avg_ttft_ms,
    avg_duration_ms: llm.avg_duration_ms,
    prompt_tokens: llm.prompt_tokens ?? 0,
    completion_tokens: llm.completion_tokens ?? 0,
    tool_invocations: tools.calls,
    tool_failures: tools.failures ?? 0,
    avg_tool_ms: tools.avg_duration_ms,
    spec_violations: spec.total,
    spec_by_rule: specViolationStats(),
  };
}
