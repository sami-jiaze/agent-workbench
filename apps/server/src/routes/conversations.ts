import { Hono } from "hono";
import * as repo from "../repo.ts";

export const conversationRoutes = new Hono();

conversationRoutes.get("/api/conversations", (c) => {
  return c.json({ items: repo.listConversations() });
});

conversationRoutes.post("/api/conversations", async (c) => {
  const payload = await c.req.json().catch(() => ({}) as { title?: string });
  const conversation = repo.createConversation(payload?.title);
  return c.json(conversation, 201);
});

conversationRoutes.get("/api/conversations/:id/messages", (c) => {
  const id = c.req.param("id");
  if (!repo.getConversation(id)) {
    return c.json({ code: 404, message: "会话不存在" }, 404);
  }

  // 一次查出所有工具调用，按 message_id 分组（不要每条消息查一次 = N+1）
  const toolsByMessage = new Map<string, unknown[]>();
  for (const tool of repo.listToolsByConversation(id)) {
    const list = toolsByMessage.get(tool.message_id) ?? [];
    list.push({
      id: tool.tool_call_id,
      name: tool.name,
      arguments: tool.arguments,
      status: tool.status,
      result: tool.result,
      ok: tool.ok === null ? null : tool.ok === 1,
      durationMs: tool.duration_ms,
      step: tool.step,
      idx: tool.idx,
      approvalId: tool.approval_id,
    });
    toolsByMessage.set(tool.message_id, list);
  }

  // 同上：规约违规也一次查完分组
  const violationsByMessage = new Map<string, unknown[]>();
  for (const v of repo.listSpecViolationsByConversation(id)) {
    const list = violationsByMessage.get(v.message_id) ?? [];
    list.push({
      id: v.id,
      stage: v.stage,
      ruleId: v.rule_id,
      severity: v.severity,
      message: v.message,
      tool: v.tool,
      toolCallId: v.tool_call_id,
      step: v.step,
      idx: v.idx,
      createdAt: v.created_at,
    });
    violationsByMessage.set(v.message_id, list);
  }

  return c.json({
    items: repo.getMessages(id).map((m) => ({
      ...m,
      tools: toolsByMessage.get(m.id) ?? [],
      violations: violationsByMessage.get(m.id) ?? [],
    })),
  });
});

/** 调试用：看一次回答背后的调用记录（token / TTFT / finish_reason） */
conversationRoutes.get("/api/conversations/:id/llm-calls", (c) => {
  return c.json({ items: repo.listLlmCalls(c.req.param("id")) });
});

/** 规约违规明细（可带 conversationId 过滤） */
conversationRoutes.get("/api/spec-violations", (c) => {
  const conversationId = c.req.query("conversationId");
  if (conversationId) {
    return c.json({ items: repo.listSpecViolationsByConversation(conversationId) });
  }
  return c.json({ items: [] });
});

/** 规约命中统计：哪条规则拦得最多 —— "规约有没有用"的数字 */
conversationRoutes.get("/api/spec-violations/stats", (c) => {
  const conversationId = c.req.query("conversationId") || undefined;
  return c.json({ items: repo.specViolationStats(conversationId) });
});

/** 可观测总览：llm_call / tool_invocation / spec_violation 的聚合 */
conversationRoutes.get("/api/stats/overview", (c) => {
  return c.json(repo.overviewStats());
});
