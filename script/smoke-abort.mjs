/**
 * 验证中止路径：客户端 abort 后，服务端应把消息落成 status='aborted'（而不是永远 streaming）
 * 用法：node script/smoke-abort.mjs
 */
import { createSSEParser } from '../packages/shared/src/sse.ts';

const BASE = 'http://localhost:3000';

const ac = new AbortController();
let conversationId = null;
let messageId = null;

const res = await fetch(`${BASE}/api/chat`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({
    messages: [{ role: 'user', content: '写一篇 800 字的文章介绍 HTTP/2 多路复用' }],
    requestId: crypto.randomUUID(),
  }),
  signal: ac.signal,
});

const reader = res.body.getReader();
const parser = createSSEParser();
let received = 0;

// 400ms 后中止，保证已经收到 meta 和一部分正文
setTimeout(() => ac.abort(), 400);

try {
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
      if (j.type === 'meta') {
        conversationId = j.conversationId;
        messageId = j.messageId;
      } else if (j.choices?.[0]?.delta?.content) {
        received++;
      }
    }
  }
} catch (err) {
  console.log('客户端已中止：', err.name);
}

console.log(`中止前收到 ${received} 帧，conversation=${conversationId?.slice(0, 8)}`);

// 等服务端收尾
await new Promise((r) => setTimeout(r, 1200));

const msgs = await (await fetch(`${BASE}/api/conversations/${conversationId}/messages`)).json();
for (const m of msgs.items) {
  console.log(`[${m.seq}] ${m.role.padEnd(9)} status=${m.status.padEnd(9)} len=${m.content.length}`);
}

const target = msgs.items.find((m) => m.id === messageId);
console.log('\n结果：', target?.status === 'aborted' ? '✓ 正确落成 aborted' : `✗ 期望 aborted，实际 ${target?.status}`);
console.log('正文是否保留：', (target?.content.length ?? 0) > 0 ? '✓ 已保留' : '✗ 空');
