/**
 * 验证工具调用全链路：模型要工具 → 执行 → 回填 → 最终回答
 * 用法：node script/smoke-tools.mjs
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
        content: '帮我查一下 000001 这只基金最近一年的收益率，然后用 10 万本金、按这个收益率算一下 3 年后大概是多少。',
      },
    ],
    requestId: crypto.randomUUID(),
  }),
});

if (!res.ok) throw new Error(`HTTP ${res.status}: ${await res.text()}`);

const reader = res.body.getReader();
const parser = createSSEParser();

let meta = null;
let content = '';
const toolCalls = [];
const toolResults = [];

const handle = (data) => {
  if (data === '[DONE]') return;
  let j;
  try {
    j = JSON.parse(data);
  } catch {
    return;
  }
  if (j.type === 'meta') {
    meta = j;
    return;
  }
  if (j.type === 'tool_call') {
    toolCalls.push(j);
    return;
  }
  if (j.type === 'tool_result') {
    toolResults.push(j);
    return;
  }
  if (j.type === 'error') {
    console.log('! error event:', j);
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

console.log('meta:', meta);
console.log(`\ntool_calls: ${toolCalls.length}`);
for (const t of toolCalls) console.log(`  - ${t.name}(${t.arguments})`);
console.log(`\ntool_results: ${toolResults.length}`);
for (const r of toolResults) {
  console.log(`  - ${r.name} ok=${r.ok} duration=${r.durationMs}ms`);
  console.log(`    ${r.content}`);
}

console.log('\n最终回答：\n' + content);

const convId = meta?.conversationId;
if (convId) {
  const calls = await (await fetch(`${BASE}/api/conversations/${convId}/llm-calls`)).json();
  console.log(`\nllm_call 条数: ${calls.items.length}`);
  for (const c of calls.items) {
    console.log(
      `  finish=${c.finish_reason} ttft=${c.ttft_ms}ms tokens=${c.prompt_tokens}/${c.completion_tokens}`,
    );
  }
}
