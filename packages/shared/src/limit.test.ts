import { describe, it, expect } from 'vitest';
import { limit } from './limit';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('并发池 limit', () => {
  it('1. 结果顺序与任务顺序一致（即使完成顺序不同）', async () => {
    const tasks = [
      async () => {
        await sleep(20);
        return 'a';
      },
      async () => {
        await sleep(5);
        return 'b';
      },
      async () => {
        await sleep(10);
        return 'c';
      },
    ];
    expect(await limit(tasks, 2)).toEqual(['a', 'b', 'c']);
  });

  it('2. 同时在跑的任务数不超过上限', async () => {
    let running = 0;
    let peak = 0;
    const tasks = Array.from({ length: 8 }, () => async () => {
      running++;
      peak = Math.max(peak, running);
      await sleep(10);
      running--;
      return 1;
    });
    await limit(tasks, 3);
    expect(peak).toBeLessThanOrEqual(3);
    expect(peak).toBe(3);
  });

  it('3. 空数组直接返回', async () => {
    expect(await limit([], 3)).toEqual([]);
  });

  it('4. concurrency 大于任务数时不会多跑', async () => {
    const tasks = Array.from({ length: 2 }, () => async () => 1);
    expect(await limit(tasks, 10)).toEqual([1, 1]);
  });

  it('5. 一个任务抛错，整体 reject（调用方自己决定要不要兜）', async () => {
    const tasks = [async () => 1, async () => { throw new Error('boom'); }];
    await expect(limit(tasks, 2)).rejects.toThrow('boom');
  });
});
