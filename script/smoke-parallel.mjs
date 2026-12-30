/**
 * 验证并行工具：一句提问里让模型一次调多个工具
 * 用法：node script/smoke-parallel.mjs
 */
import { createSSEParser } from '../packages/shared/src/sse.ts';

const BASE = 'http://localhost:3000';

const res = await fetch(`${BASE}/api/chat`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({
    messages: [
      {
        role: 'user',
        content:
          '请同时查询 000001、110022、161725 这三只基金近一年的收益率，分别列出来。',
      },
    ],
    requestId: crypto.randomUUID(),
  }),
});

if (!res.ok) throw new Error(`HTTP ${res.status}: ${await res.text()}`);

const reader = res.body.getReader();
const parser = createSSEParser();

let step = 0;
const byStep = new Map();
let content = '';
let stop = null;

const handle = (data) => {
  if (data === '[DONE]') return;
  let j;
  try {
    j = JSON.parse(data);
  } catch {
    return;
  }
  if (j.type === 'agent_step') {
    step = j.step;
    return;
  }
  if (j.type === 'tool_call') {
    const list = byStep.get(j.step) ?? [];
    list.push({ name: j.name, arguments: j.arguments, at: Date.now() });
    byStep.set(j.step, list);
    return;
  }
  if (j.type === 'stop') {
    stop = j;
    return;
  }
  const c = j.choices?.[0];
  if (c?.delta?.content) content += c.delta.content;
};

for (;;) {
  const { done, value } = await reader.read();
  if (done) break;
  for (const evt of parser.push(value)) handle(evt.data);
}
for (const evt of parser.flush()) handle(evt.data);

console.log('stop:', stop);
for (const [s, list] of byStep) {
  console.log(`\nstep ${s}: ${list.length} 个工具调用`);
  for (const t of list) console.log(`  - ${t.name}(${t.arguments})`);
}
console.log('\n最终回答：\n' + content);
