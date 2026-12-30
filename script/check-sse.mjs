/**
 * 不依赖 vitest 的冒烟校验（Node 22 原生跑 .ts）
 * 用法：node script/check-sse.mjs
 *
 * 目的：在 CI/沙箱里也能验证解析器，顺便复刻 sse.test.ts 的 8 个用例。
 */
import { readFileSync } from 'node:fs';
import { createSSEParser } from '../packages/shared/src/sse.ts';

const enc = (s) => new TextEncoder().encode(s);

let passed = 0;
const failures = [];

function check(name, actual, expected) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) {
    passed++;
    console.log(`  ✓ ${name}`);
  } else {
    failures.push({ name, actual: a, expected: e });
    console.log(`  ✗ ${name}\n      期望: ${e}\n      实际: ${a}`);
  }
}

console.log('单元用例');

check(
  '1. 单个完整事件',
  createSSEParser().push(enc('data: {"a":1}\n\n')),
  [{ event: 'message', data: '{"a":1}' }],
);

{
  const p = createSSEParser();
  check('2a. 半包·第一段应暂不输出', p.push(enc('data: {"a":')), []);
  check('2b. 半包·第二段补齐后输出', p.push(enc('1}\n\n')), [
    { event: 'message', data: '{"a":1}' },
  ]);
}

check('3. 粘包：一次 push 两个事件', createSSEParser().push(enc('data: 1\n\ndata: 2\n\n')), [
  { event: 'message', data: '1' },
  { event: 'message', data: '2' },
]);

check('4. CRLF 换行', createSSEParser().push(enc('data: 1\r\n\r\n')), [
  { event: 'message', data: '1' },
]);

check('5. 注释/心跳行被忽略', createSSEParser().push(enc(': ping\n\ndata: 1\n\n')), [
  { event: 'message', data: '1' },
]);

check('6. 多行 data 用 \\n 拼接', createSSEParser().push(enc('data: a\ndata: b\n\n')), [
  { event: 'message', data: 'a\nb' },
]);

{
  const p = createSSEParser();
  const full = enc('data: 中\n\n'); // 中 = E4 B8 AD
  p.push(full.slice(0, 8)); // 故意切在多字节字符中间
  const events = p.push(full.slice(8));
  check('7. 中文被 UTF-8 字节劈开', events[0]?.data, '中');
}

{
  const p = createSSEParser();
  p.push(enc('data: tail'));
  check('8. flush 处理末尾残留', p.flush(), [{ event: 'message', data: 'tail' }]);
}

// ---------- 真实数据随机分片回放 ----------
console.log('\n真实数据回放（raw-output.txt）');

let raw;
try {
  raw = readFileSync(new URL('../raw-output.txt', import.meta.url));
} catch {
  console.log('  - 跳过：raw-output.txt 不存在');
  raw = null;
}

if (raw) {
  const bytes = new Uint8Array(raw);
  const p = createSSEParser();
  let content = '';
  let events = 0;

  // 固定种子，保证每次分片一致、可复现
  let seed = 42;
  const rnd = () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed / 0x7fffffff;
  };

  let i = 0;
  let maxChunk = 0;
  while (i < bytes.length) {
    const n = Math.floor(rnd() * 200) + 1; // 1~200 字节随机切
    maxChunk = Math.max(maxChunk, n);
    for (const evt of p.push(bytes.slice(i, i + n))) {
      events++;
      if (evt.data === '[DONE]') continue;
      const json = JSON.parse(evt.data);
      content += json.choices?.[0]?.delta?.content ?? '';
    }
    i += n;
  }
  const tail = p.flush();
  events += tail.length;

  console.log(`  分片总数: ${Math.ceil(bytes.length / 100)} 左右（最大单片 ${maxChunk} 字节）`);
  check('9a. 事件数 = 114（含 [DONE]）', events, 114);
  check('9b. 正文长度 = 231', content.length, 231);
  check('9c. 正文不含替换字符 U+FFFD', content.includes('\uFFFD'), false);
}

console.log(`\n${passed} 通过 / ${failures.length} 失败`);
process.exit(failures.length === 0 ? 0 : 1);
