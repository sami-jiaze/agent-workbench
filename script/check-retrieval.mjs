/**
 * 检索评测（W6 Day6）：Recall@1 / Recall@3 / MRR + 负例通过率
 * 用法：node script/check-retrieval.mjs
 */
import { getKnowledgeRetriever, loadKnowledgeChunks } from '../apps/server/src/rag/knowledge.ts';
import { RETRIEVAL_CASES } from '../eval/retrieval-cases.ts';

const chunks = loadKnowledgeChunks();
const retriever = getKnowledgeRetriever();
console.log(`知识库：${chunks.length} 个 chunk，用例：${RETRIEVAL_CASES.length} 条\n`);

let recall1 = 0;
let recall3 = 0;
let mrr = 0;
let positives = 0;
let negTotal = 0;
let negOk = 0;
const failures = [];

for (const rc of RETRIEVAL_CASES) {
  const results = retriever.search(rc.query, 3);
  const ids = results.map((r) => r.chunk.id);

  if (rc.expectEmpty) {
    negTotal++;
    const ok = results.length === 0;
    if (ok) negOk++;
    else failures.push(rc.id);
    console.log(`${ok ? '✓' : '✗'} ${rc.id}  「${rc.query}」  (负例，期望空)  命中 ${ids.length} 条`);
    continue;
  }

  positives++;
  const rank = ids.findIndex((id) => rc.expectIds.includes(id));
  const found = rank >= 0;
  if (found) {
    recall3++;
    if (rank === 0) recall1++;
    mrr += 1 / (rank + 1);
  } else {
    failures.push(rc.id);
  }

  console.log(
    `${found ? '✓' : '✗'} ${rc.id}  「${rc.query}」  期望 ${rc.expectIds.join(', ')}  排名 ${found ? rank + 1 : '-'}`,
  );
  for (const r of results) console.log(`       ${r.score.toFixed(2).padStart(5)}  ${r.chunk.id}`);
}

console.log('\n═════════ 检索指标 ═════════');
console.log(`Recall@1: ${recall1}/${positives} (${((recall1 / positives) * 100).toFixed(1)}%)`);
console.log(`Recall@3: ${recall3}/${positives} (${((recall3 / positives) * 100).toFixed(1)}%)`);
console.log(`MRR:      ${(mrr / positives).toFixed(3)}`);
console.log(`负例通过: ${negOk}/${negTotal}`);

if (failures.length) {
  console.log('\n✗ 未通过：', failures.join(', '));
  process.exit(1);
}
console.log('\n✓ 检索评测通过');
