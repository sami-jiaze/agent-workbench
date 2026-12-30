/**
 * 验证"继续生成"：先用 max_tokens 把输出截断（finish_reason=length），
 * 再对同一条 assistant 续写，检查内容变长、llm_call 变成 2 条（1:N）。
 * 用法：node script/smoke-continue.mjs
 */
import { createSSEParser } from '../packages/shared/src/sse.ts';

const BASE = 'http://localhost:3000';

const stream = async (body) => {
  const res = await fetch(`${BASE}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${await res.text()}`);

  const reader = res.body.getReader();
  const parser = createSSEParser();
  let meta = null;
  let content = '';
  let finish = null;

  const handle = (d) => {
    if (d === '[DONE]') return;
    let j;
    try {
      j = JSON.parse(d);
    } catch {
      return;
    }
    if (j.type === 'meta') meta = j;
    else {
      const c = j.choices?.[0];
      if (c?.delta?.content) content += c.delta.content;
      if (c?.finish_reason) finish = c.finish_reason;
    }
  };

  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    for (const evt of parser.push(value)) handle(evt.data);
  }
  for (const evt of parser.flush()) handle(evt.data);
  return { meta, content, finish };
};

console.log('1) 限制 max_tokens=8，制造一次截断');
const r1 = await stream({
  messages: [{ role: 'user', content: '详细解释 HTTP/2 的多路复用，尽量长' }],
  requestId: crypto.randomUUID(),
  maxTokens: 8,
});
console.log(`   finish_reason=${r1.finish ?? r1.finishReason}  首段长度=${r1.content.length}`);

if (r1.finish !== 'length') {
  console.log('   ! 没有触发 length，继续生成就失去意义了（换更小的 maxTokens 再试）');
}

console.log('\n2) 对同一条 assistant 续写');
const r2 = await stream({
  messages: [],
  conversationId: r1.meta.conversationId,
  continueMessageId: r1.meta.messageId,
  requestId: crypto.randomUUID(),
  maxTokens: 16,
});
console.log(`   续写增量=${r2.content.length} 字符，messageId 是否相同=${r2.meta.messageId === r1.meta.messageId}`);

const convId = r1.meta.conversationId;
const msgs = await (await fetch(`${BASE}/api/conversations/${convId}/messages`)).json();
console.log('\n3) 库里的消息（应该只有 1 条 user + 1 条 assistant，且 assistant 变长了）');
for (const m of msgs.items) {
  console.log(`   [${m.seq}] ${m.role.padEnd(9)} status=${m.status} len=${m.content.length}`);
}

const calls = await (await fetch(`${BASE}/api/conversations/${convId}/llm-calls`)).json();
console.log(`\n4) llm_call 条数 = ${calls.items.length}（应为 2：一次截断 + 一次续写，1:N）`);
for (const c of calls.items) {
  console.log(`   finish=${c.finish_reason} ttft=${c.ttft_ms}ms tokens=${c.completion_tokens}`);
}
