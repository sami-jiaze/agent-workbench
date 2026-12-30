/**
 * 验证幂等：同一个 requestId 发两次，第二次应返回 409，且库里只有一对消息。
 * 用法：node script/smoke-idempotency.mjs
 */
import { createSSEParser } from '../packages/shared/src/sse.ts';

const BASE = 'http://localhost:3000';

const payload = {
  messages: [{ role: 'user', content: '幂等测试：说一句你好' }],
  requestId: crypto.randomUUID(),
};

const run = async () => {
  const res = await fetch(`${BASE}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });

  if (res.status === 409) {
    return { duplicate: true, body: await res.json() };
  }

  const reader = res.body.getReader();
  const parser = createSSEParser();
  let meta = null;
  let content = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    for (const evt of parser.push(value)) {
      if (evt.data === '[DONE]') continue;
      let j;
      try {
        j = JSON.parse(evt.data);
      } catch {
        continue;
      }
      if (j.type === 'meta') meta = j;
      else content += j.choices?.[0]?.delta?.content ?? '';
    }
  }
  return { duplicate: false, meta, content };
};

console.log('第一次请求…');
const r1 = await run();
console.log('  meta:', r1.meta, ' 字数:', r1.content?.length);

console.log('\n第二次请求（同 requestId）…');
const r2 = await run();
console.log('  status=409?', r2.duplicate, ' body:', r2.body);

const convId = r1.meta.conversationId;
const msgs = await (await fetch(`${BASE}/api/conversations/${convId}/messages`)).json();
console.log('\n库里消息数:', msgs.items.length);
for (const m of msgs.items) {
  console.log(`  [${m.seq}] ${m.role} status=${m.status} len=${m.content.length}`);
}

const calls = await (await fetch(`${BASE}/api/conversations/${convId}/llm-calls`)).json();
console.log('模型调用次数:', calls.items.length, '（应为 1，说明没重复计费）');
