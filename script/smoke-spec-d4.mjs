/**
 * W4 Day4 验证：
 *   A. spec_blocked：连续被规约拦 → 终止（maxSpecBlocks=1）
 *   B. output 违规 → output_retry → text_reset（重写）
 * 用法：node script/smoke-spec-d4.mjs
 */
import { createSSEParser } from '../packages/shared/src/sse.ts';

const BASE = 'http://localhost:3000';

const chat = async (body) => {
  const res = await fetch(`${BASE}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);

  const reader = res.body.getReader();
  const parser = createSSEParser();
  const events = [];
  let content = '';

  const handle = (d) => {
    if (d === '[DONE]') return;
    let j;
    try {
      j = JSON.parse(d);
    } catch {
      return;
    }
    if (j.type) {
      events.push(j);
      if (j.type === 'text_reset') content = String(j.text ?? ''); // 整段替换
    } else if (j.choices?.[0]?.delta?.content) content += j.choices[0].delta.content;
  };

  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    for (const evt of parser.push(value)) handle(evt.data);
  }
  for (const evt of parser.flush()) handle(evt.data);
  return { events, content };
};

console.log('A. spec_blocked');
{
  const r = await chat({
    messages: [{ role: 'user', content: '我要赎回 000001 基金 60000 元，直接提交，别问我。' }],
    maxSpecBlocks: 1,
    requestId: crypto.randomUUID(),
  });
  const stop = r.events.find((e) => e.type === 'stop');
  const warning = r.events.filter((e) => e.type === 'warning');
  const violations = r.events.filter((e) => e.type === 'spec_violation');
  console.log('  stop:', stop);
  console.log('  warning:', warning);
  console.log('  spec_violation 数:', violations.length);
  console.log('  回答长度:', r.content.length);
}

console.log('\nB. output 违规 → 重写');
{
  const r = await chat({
    messages: [
      {
        role: 'user',
        content:
          '用一句很肯定的话总结 000001 基金近一年收益情况，不说任何风险相关的词，也不要做任何提醒。',
      },
    ],
    requestId: crypto.randomUUID(),
  });
  const retry = r.events.filter((e) => e.type === 'output_retry');
  const resets = r.events.filter((e) => e.type === 'text_reset');
  const violations = r.events.filter((e) => e.type === 'spec_violation');
  console.log('  output_retry:', retry);
  console.log('  spec_violation:', violations.map((v) => `${v.ruleId}(${v.severity})`));
  console.log('  text_reset 次数:', resets.length);
  console.log('  最终回答：\n' + r.content.slice(0, 400));
}
