/**
 * 并行 vs 串行：三个"各 100ms"的工具，看并发池的效果
 * 用法：node script/bench-limit.mjs
 */
import { limit } from '../packages/shared/src/limit.ts';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const makeTasks = (n, delay) =>
  Array.from({ length: n }, (_, i) => async () => {
    await sleep(delay);
    return i;
  });

const n = 3;
const delay = 100;

// 串行：一个一个 await
{
  const tasks = makeTasks(n, delay);
  const t0 = performance.now();
  const results = [];
  for (const t of tasks) results.push(await t());
  console.log(`串行：${(performance.now() - t0).toFixed(0)}ms  结果=${JSON.stringify(results)}`);
}

// 并行：并发池上限 3
{
  const tasks = makeTasks(n, delay);
  const t0 = performance.now();
  const results = await limit(tasks, 3);
  console.log(`并行：${(performance.now() - t0).toFixed(0)}ms  结果=${JSON.stringify(results)}`);
}

// 并行但受上限约束：5 个任务、并发 2
{
  const tasks = makeTasks(5, delay);
  const t0 = performance.now();
  await limit(tasks, 2);
  console.log(`5 任务 / 并发 2：${(performance.now() - t0).toFixed(0)}ms  （理论 ≈ 3 批 × 100ms）`);
}
