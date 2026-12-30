/**
 * 端到端冒烟：走一遍 建会话 → 流式 → 落库 → 读历史 → 看调用记录
 * 用法：node script/smoke-chat.mjs
 */
import { createSSEParser } from '../packages/shared/src/sse.ts';

const BASE = 'http://localhost:3000';

const ask = async (text, conversationId) => {
  const res = await fetch(`${BASE}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      messages: [{ role: 'user', content: text }],
      conversationId,
      requestId: crypto.randomUUID(),
    }),
  });
  if (!res.ok) throw new Error(`chat failed: ${res.status} ${await res.text()}`);

  const reader = res.body.getReader();
  const parser = createSSEParser();
  const dec = new TextDecoder();
  let content = '';
  let meta = null;
  let frames = 0;
  let sawDone = false;

  const handle = (data) => {
    if (data === '[DONE]') {
      sawDone = true;
      return;
    }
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
    if (j.type === 'error') {
      console.log('  ! error event:', j.message);
      return;
    }
    const c = j.choices?.[0];
    if (!c) return;
    if (c.delta?.content) {
      content += c.delta.content;
      frames++;
    }
  };

  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    for (const evt of parser.push(value)) handle(evt.data);
  }
  for (const evt of parser.flush()) handle(evt.data);

  return { meta, content, frames, sawDone };
};

console.log('1) 发起一次对话');
const r1 = await ask('用三句话解释什么是 SSE');
console.log('   meta:', r1.meta);
console.log(`   帧数=${r1.frames} 正文字符数=${r1.content.length} 收到[DONE]=${r1.sawDone}`);
console.log('   正文:', r1.content.slice(0, 60).replace(/\n/g, ' '), '...');

const convId = r1.meta.conversationId;

console.log('\n2) 会话列表');
const convs = await (await fetch(`${BASE}/api/conversations`)).json();
console.log('  ', convs.items.map((c) => ({ id: c.id.slice(0, 8), title: c.title })));

console.log('\n3) 历史消息（刷新后要能拿到的）');
const msgs = await (await fetch(`${BASE}/api/conversations/${convId}/messages`)).json();
for (const m of msgs.items) {
  console.log(`   [${m.seq}] ${m.role.padEnd(9)} status=${m.status.padEnd(9)} len=${m.content.length}`);
}

console.log('\n4) 第二次提问（验证 seq 递增 + 历史复用）');
const r2 = await ask('再给我一个比喻', convId);
console.log(`   帧数=${r2.frames} 正文字符数=${r2.content.length}`);

const msgs2 = await (await fetch(`${BASE}/api/conversations/${convId}/messages`)).json();
for (const m of msgs2.items) {
  console.log(`   [${m.seq}] ${m.role.padEnd(9)} status=${m.status.padEnd(9)} len=${m.content.length}`);
}

console.log('\n5) 调用记录（TTFT / token）');
const calls = await (await fetch(`${BASE}/api/conversations/${convId}/llm-calls`)).json();
for (const c of calls.items) {
  console.log(
    `   model=${c.model} ttft=${c.ttft_ms}ms total=${c.duration_ms}ms ` +
      `tokens=${c.prompt_tokens}/${c.completion_tokens} finish=${c.finish_reason}`,
  );
}
