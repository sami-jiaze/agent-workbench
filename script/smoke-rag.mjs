/**
 * 验证 RAG 工具化 + 引用（W6 Day3）
 * 用法：node script/smoke-rag.mjs
 */
import { createSSEParser } from '../packages/shared/src/sse.ts';

const BASE = 'http://localhost:3000';

async function ask(input) {
  const res = await fetch(`${BASE}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      messages: [{ role: 'user', content: input }],
      requestId: crypto.randomUUID(),
    }),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);

  const reader = res.body.getReader();
  const parser = createSSEParser();
  let content = '';
  const toolCalls = [];
  const toolResults = [];

  const handle = (d) => {
    if (d === '[DONE]') return;
    let j;
    try {
      j = JSON.parse(d);
    } catch {
      return;
    }
    if (j.type === 'tool_call') toolCalls.push(j);
    else if (j.type === 'tool_result') toolResults.push(j);
    else if (j.type === 'text_reset') content = String(j.text ?? '');
    else if (j.choices?.[0]?.delta?.content) content += j.choices[0].delta.content;
  };

  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    for (const evt of parser.push(value)) handle(evt.data);
  }
  for (const evt of parser.flush()) handle(evt.data);
  return { content, toolCalls, toolResults };
}

console.log('Q1: 规则类问题（应检索）');
{
  const r = await ask('基金赎回费怎么算？持有 5 天和持有 1 年分别收多少？');
  console.log('  tool_calls:', r.toolCalls.map((t) => t.name));
  const sr = r.toolResults.find((t) => t.name === 'search_knowledge');
  console.log('  search_knowledge ok=', sr?.ok, ' 含引用标记=', Boolean(sr?.content?.includes('[doc-03')));
  console.log('  回答里含 doc-03 引用:', r.content.includes('doc-03'));
  console.log('  回答片段:\n' + r.content.slice(0, 320));
}

console.log('\nQ2: 实时数据问题（不应走知识库）');
{
  const r = await ask('帮我查一下 000001 基金近一年收益率。');
  console.log('  tool_calls:', r.toolCalls.map((t) => t.name));
}

console.log('\nQ3: 知识库查不到的问题');
{
  const r = await ask('你们公司的股票期权怎么行权？');
  console.log('  tool_calls:', r.toolCalls.map((t) => t.name));
  const sr = r.toolResults.find((t) => t.name === 'search_knowledge');
  console.log('  search result:', sr ? String(sr.content).slice(0, 80) : '(未调用)');
  console.log('  回答片段:', r.content.slice(0, 160));
}
