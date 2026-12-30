/**
 * 验证终止条件：把 maxSteps 设成 1，看它是否在"还需继续调工具"时正确停下。
 * 用法：node script/smoke-stop.mjs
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
          '先查 000001 基金近一年收益率，再用 10 万本金按这个收益率算 3 年复利。必须两个都做。',
      },
    ],
    maxSteps: 1,
    requestId: crypto.randomUUID(),
  }),
});

if (!res.ok) throw new Error(`HTTP ${res.status}: ${await res.text()}`);

const reader = res.body.getReader();
const parser = createSSEParser();
let stop = null;
let warning = null;
let toolCalls = 0;
let content = '';

const handle = (data) => {
  if (data === '[DONE]') return;
  let j;
  try {
    j = JSON.parse(data);
  } catch {
    return;
  }
  if (j.type === 'stop') stop = j;
  else if (j.type === 'warning') warning = j;
  else if (j.type === 'tool_call') toolCalls++;
  else if (j.choices?.[0]?.delta?.content) content += j.choices[0].delta.content;
};

for (;;) {
  const { done, value } = await reader.read();
  if (done) break;
  for (const evt of parser.push(value)) handle(evt.data);
}
for (const evt of parser.flush()) handle(evt.data);

console.log('stop event:', stop);
console.log('warning   :', warning);
console.log('tool_calls:', toolCalls);
console.log('content len:', content.length);
