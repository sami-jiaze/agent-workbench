/**
 * 验证"刷新后工具步骤还在"：一次工具调用 → 拉历史 → 检查 tools 数组 + llm_call.step
 * 用法：node script/smoke-persist.mjs
 */
import { createSSEParser } from '../packages/shared/src/sse.ts';

const BASE = 'http://localhost:3000';

const ask = async (messages) => {
  const res = await fetch(`${BASE}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ messages, requestId: crypto.randomUUID() }),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);

  const reader = res.body.getReader();
  const parser = createSSEParser();
  let meta = null;
  let content = '';

  const handle = (d) => {
    if (d === '[DONE]') return;
    let j;
    try {
      j = JSON.parse(d);
    } catch {
      return;
    }
    if (j.type === 'meta') meta = j;
    else if (j.choices?.[0]?.delta?.content) content += j.choices[0].delta.content;
  };

  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    for (const evt of parser.push(value)) handle(evt.data);
  }
  for (const evt of parser.flush()) handle(evt.data);
  return { meta, content };
};

const r = await ask([
  { role: 'user', content: '查一下 000001 基金近一年收益率，并算 10 万 3 年的复利。' },
]);

console.log('回答字数:', r.content.length);

// 模拟"刷新页面"：重新拉历史（不打任何内存状态）
const items = await (await fetch(`${BASE}/api/conversations/${r.meta.conversationId}/messages`)).json();

for (const m of items.items) {
  console.log(`[${m.seq}] ${m.role.padEnd(9)} status=${m.status} tools=${m.tools?.length ?? 0}`);
  for (const t of m.tools ?? []) {
    console.log(`     step=${t.step} idx=${t.idx} ${t.name} status=${t.status} ok=${t.ok} ${t.durationMs}ms`);
    console.log(`     args=${t.arguments}`);
    console.log(`     result=${String(t.result).slice(0, 60)}`);
  }
}

const calls = await (await fetch(`${BASE}/api/conversations/${r.meta.conversationId}/llm-calls`)).json();
console.log('\nllm_call:');
for (const c of calls.items) {
  console.log(`  step=${c.step} finish=${c.finish_reason} tokens=${c.prompt_tokens}/${c.completion_tokens}`);
}

console.log('\n结论:');
console.log('  刷新后 tools 存在:', items.items.some((m) => (m.tools?.length ?? 0) > 0) ? '✓' : '✗');
console.log('  llm_call 有 step :', calls.items.every((c) => c.step !== null) ? '✓' : '✗');
