/**
 * 验证 HITL：触发高危工具 submit_redemption，先收到 approval_request，
 * 再 POST /api/approvals/:id 决定 确认 / 取消。
 *
 * 用法：node script/smoke-hitl.mjs approve
 *       node script/smoke-hitl.mjs deny
 */
import { createSSEParser } from '../packages/shared/src/sse.ts';

const BASE = 'http://localhost:3000';
const decision = process.argv[2] === 'deny' ? 'deny' : 'approve';

const res = await fetch(`${BASE}/api/chat`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({
    messages: [
      {
        role: 'user',
        content: '请帮我赎回 000001 这只基金 10000 元，我已经确认过信息和金额，直接提交即可。',
      },
    ],
    requestId: crypto.randomUUID(),
  }),
});

if (!res.ok) throw new Error(`HTTP ${res.status}: ${await res.text()}`);

const reader = res.body.getReader();
const parser = createSSEParser();

let approvalRequest = null;
let approvalResult = null;
let toolCalls = [];
let toolResults = [];
let content = '';
let answered = false;

const handle = async (data) => {
  if (data === '[DONE]') return;
  let j;
  try {
    j = JSON.parse(data);
  } catch {
    return;
  }
  if (j.type === 'approval_request') {
    approvalRequest = j;
    console.log('→ 收到 approval_request:', { name: j.name, arguments: j.arguments });
    // 模拟"人点了确认/取消"
    const r = await fetch(`${BASE}/api/approvals/${j.approvalId}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ decision }),
    });
    console.log(`→ 已提交 decision=${decision}，HTTP ${r.status}`);
    answered = true;
    return;
  }
  if (j.type === 'approval_result') {
    approvalResult = j;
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
  const c = j.choices?.[0];
  if (c?.delta?.content) content += c.delta.content;
};

for (;;) {
  const { done, value } = await reader.read();
  if (done) break;
  for (const evt of parser.push(value)) await handle(evt.data);
}
for (const evt of parser.flush()) await handle(evt.data);

console.log('\napproval_result:', approvalResult);
console.log('工具调用数:', toolCalls.length, ' 工具结果数:', toolResults.length);
for (const r of toolResults) {
  console.log(`  - ${r.name} ok=${r.ok}`);
  console.log(`    ${r.content}`);
}
console.log('\n最终回答：\n' + content.slice(0, 400));
console.log('\n是否真正执行了 submit_redemption:', toolResults.some((r) => r.name === 'submit_redemption' && r.ok) ? '是' : '否');
