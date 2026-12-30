/**
 * 并发池：同时最多跑 concurrency 个任务，结果按传入顺序返回。
 *
 * 用法：
 *   const results = await limit(tasks.map(t => () => doSomething(t)), 3);
 *
 * 为什么不能直接 Promise.all(tasks.map(t => t()))：
 * Promise.all 会**一次性全部发出**。10 个工具就可能同时打 10 个下游请求 ——
 * 限流、连接数、下游容量都会被瞬间打满。
 *
 * 为什么不用 p-limit 这类库：
 * 逻辑只有 20 行，手写能讲清楚"空出一个补一个"是怎么实现的 —— 面试必问。
 */
export async function limit<T>(
  tasks: Array<() => Promise<T>>,
  concurrency: number,
): Promise<T[]> {
  if (tasks.length === 0) return [];

  const max = Math.max(1, Math.min(concurrency, tasks.length));
  const results = new Array<T>(tasks.length);
  let next = 0;

  const worker = async (): Promise<void> => {
    for (;;) {
      const index = next++;
      if (index >= tasks.length) return;
      results[index] = await tasks[index]();
    }
  };

  await Promise.all(Array.from({ length: max }, () => worker()));
  return results;
}
