/**
 * 上下文增长观测（W6 Day6）：同一会话连续 3 轮，看 prompt tokens 怎么涨
 * 用法：node script/check-context-growth.mjs
 */
import { createSSEParser } from '../packages/shared/src/sse.ts';

const BASE = 'http://localhost:3000';
const history = [];
let conversationId = null;

/** 发一轮：带上完整历史（这就是服务端 messagesForModel 的来源） */
async function ask(text) {
  const messages = [...history, { role: 'user', content: text }];
  const res = await fetch(`${BASE}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ messages, conversationId, requestId: crypto.randomUUID() }),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);

  const reader = res.body.getReader();
  const parser = createSSEParser();
  let content = '';

  const handle = (d) => {
    if (d === '[DONE]') return;
    let j;
    try {
      j = JSON.parse(d);
    } catch {
      return;
    }
    if (j.type === 'meta') conversationId = j.conversationId;
    else if (j.type === 'text_reset') content = String(j.text ?? '');
    else if (j.choices?.[0]?.delta?.content) content += j.choices[0].delta.content;
  };

  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    for (const evt of parser.push(value)) handle(evt.data);
  }
  for (const evt of parser.flush()) handle(evt.data);

  history.push({ role: 'user', content: text });
  history.push({ role: 'assistant', content });
  return content;
}

const questions = [
  '帮我查一下 000001 这只基金近一年的收益率。',
  '再帮我算一下 10 万本金按这个收益率复利 3 年大概多少。',
  '那 110022 近一年的收益率呢？',
];

let seenCalls = 0;
const rows = [];

for (let t = 0; t < questions.length; t++) {
  const answer = await ask(questions[t]);
  const calls = await (await fetch(`${BASE}/api/conversations/${conversationId}/llm-calls`)).json();
  const fresh = calls.items.slice(seenCalls);
  seenCalls = calls.items.length;

  console.log(`\n第 ${t + 1} 轮：「${questions[t]}」  回答 ${answer.length} 字`);
  for (const c of fresh) {
    console.log(`   step=${c.step} prompt=${c.prompt_tokens} completion=${c.completion_tokens} finish=${c.finish_reason}`);
    rows.push({ turn: t + 1, step: c.step, prompt: c.prompt_tokens });
  }
}

console.log('\n═════════ 上下文增长 ═════════');
const firstOfTurn = rows.filter((r) => r.step === 1 || r.turn > 1);
for (const r of rows) console.log(`turn ${r.turn} step ${r.step}: prompt ${r.prompt}`);
console.log('每轮第一次模型调用的 prompt tokens：', rows.filter((r) => r.step === 1).map((r) => r.prompt).join(' → '));
