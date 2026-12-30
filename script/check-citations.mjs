/**
 * 验证引用解析（W6 Day4）
 * 用法：node script/check-citations.mjs
 */
import { linkCitations, parseSources } from '../packages/shared/src/rag/citations.ts';

const BASE = 'http://localhost:3000';

// 1) 从真实历史里找一条 search_knowledge 的 tool_result，解析来源
const convs = await (await fetch(`${BASE}/api/conversations`)).json();
let found = null;
for (const c of convs.items.slice(0, 10)) {
  const msgs = await (await fetch(`${BASE}/api/conversations/${c.id}/messages`)).json();
  for (const m of msgs.items) {
    const t = (m.tools ?? []).find((x) => x.name === 'search_knowledge' && x.result);
    if (t) {
      found = { convId: c.id, content: m.content, result: t.result };
      break;
    }
  }
  if (found) break;
}

if (!found) {
  console.log('✗ 没找到带 search_knowledge 的历史消息，请先跑 script/smoke-rag.mjs');
  process.exit(1);
}

const sources = parseSources(found.result);
console.log(`解析到来源 ${Object.keys(sources).length} 条：`);
for (const s of Object.values(sources)) {
  console.log(`  ${s.id}  ${s.title}`);
}

// 2) linkCitations：只处理文本、跳过 <pre>
const html = '<p>费率见 [doc-03#赎回费阶梯]。</p><pre><code>[doc-03#费率] 不要变</code></pre>';
const linked = linkCitations(html);
console.log('\nlinkCitations 输出：');
console.log(linked);

const ok =
  Object.keys(sources).length > 0 &&
  linked.includes('data-cite="doc-03#赎回费阶梯"') &&
  linked.includes('<code>[doc-03#费率] 不要变</code>');

console.log(ok ? '\n✓ 引用解析与渲染辅助通过' : '\n✗ 失败');
process.exit(ok ? 0 : 1);
