/**
 * 人工确认（HITL, human-in-the-loop）的挂起/唤醒。
 *
 * 高危工具（比如 submit_redemption）执行前，必须由用户点确认。
 * 做法：流式响应挂起在这个 Promise 上，等前端 POST /api/approvals/:id 来唤醒。
 *
 * 三个必须处理的情况：
 * 1. 用户点了"取消" → 不执行
 * 2. 用户一直不点    → 超时，按拒绝处理（不能让请求永远挂着）
 * 3. 客户端断开      → abort，同样按拒绝处理
 */
export type ApprovalDecision = 'approve' | 'deny' | 'timeout';

interface Pending {
  settle: (decision: ApprovalDecision) => void;
}

const pending = new Map<string, Pending>();

export function waitForApproval(
  id: string,
  options: { timeoutMs?: number; signal?: AbortSignal } = {},
): Promise<ApprovalDecision> {
  const { timeoutMs = 120_000, signal } = options;

  return new Promise<ApprovalDecision>((resolve) => {
    let settled = false;
    let timer: NodeJS.Timeout | undefined;

    const settle = (decision: ApprovalDecision) => {
      if (settled) return;
      settled = true;
      pending.delete(id);
      if (timer) clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      resolve(decision);
    };

    const onAbort = () => settle('timeout');

    if (signal?.aborted) {
      settle('timeout');
      return;
    }

    timer = setTimeout(() => settle('timeout'), timeoutMs);
    signal?.addEventListener('abort', onAbort, { once: true });
    pending.set(id, { settle });
  });
}

export function resolveApproval(id: string, decision: ApprovalDecision): boolean {
  const entry = pending.get(id);
  if (!entry) return false;
  entry.settle(decision);
  return true;
}

/** 测试/排查用：当前挂起中的确认数量 */
export function pendingApprovalCount(): number {
  return pending.size;
}
