import { Hono } from 'hono';
import { resolveApproval, type ApprovalDecision } from '../approvals.ts';

export const approvalRoutes = new Hono();

/** 前端点"确认/取消"后调用这里，唤醒挂起的流式响应 */
approvalRoutes.post('/api/approvals/:id', async (c) => {
  const id = c.req.param('id');

  let body: { decision?: string };
  try {
    body = await c.req.json();
  } catch {
    return c.json({ code: 400, message: '请求体不是合法 JSON' }, 400);
  }

  const decision = body.decision;
  if (decision !== 'approve' && decision !== 'deny') {
    return c.json({ code: 400, message: 'decision 必须是 approve 或 deny' }, 400);
  }

  const ok = resolveApproval(id, decision as ApprovalDecision);
  if (!ok) {
    return c.json({ code: 404, message: '该确认已失效（可能已超时或被处理过）' }, 404);
  }

  return c.json({ ok: true });
});
