import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { createSSEParser } from './sse';

/**
 * 集成测试：用真实抓包数据（一次 DeepSeek 流式对话）按随机大小切片回放。
 * 8 个单元用例都是人造的整齐数据，这个才是"任意网络切分下都能还原"的证明。
 * 注意：raw-output.txt 被 .gitignore 忽略，所以这个测试只在本机跑。
 */
describe('真实数据回放', () => {
  it('9. 31KB 真实流按随机分片喂入，能还原完整正文', () => {
    const raw = new Uint8Array(readFileSync(new URL('../../../raw-output.txt', import.meta.url)));
    const parser = createSSEParser();

    let content = '';
    let events = 0;

    // 固定种子的伪随机：保证每次分片一样，失败可复现
    let seed = 42;
    const rnd = () => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed / 0x7fffffff;
    };

    let i = 0;
    while (i < raw.length) {
      const n = Math.floor(rnd() * 200) + 1; // 1~200 字节随机切
      for (const evt of parser.push(raw.slice(i, i + n))) {
        events++;
        if (evt.data === '[DONE]') continue;
        const json = JSON.parse(evt.data);
        content += json.choices?.[0]?.delta?.content ?? '';
      }
      i += n;
    }
    events += parser.flush().length;

    expect(events).toBe(114);
    expect(content.length).toBe(231);
    expect(content).not.toContain('\uFFFD');
  });
});
