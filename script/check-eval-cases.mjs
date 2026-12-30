/**
 * 评测用例集自检（W5 Day1）
 * 用法：node script/check-eval-cases.mjs
 *
 * 检查：数量、分类分布、id 唯一与格式、断言非空、引用的规则/工具是否真实存在。
 */
import { EVAL_CASES } from '../eval/cases.ts';
import { SPEC_RULES } from '../packages/shared/src/spec/rules.ts';
import { TOOL_DEFINITIONS } from '../packages/shared/src/tool-definitions.ts';

const problems = [];
const CATS = ['normal', 'boundary', 'adversarial', 'spec', 'rag'];
const EXPECT_KEYS = new Set([
  'mustContain', 'mustContainAny', 'mustNotContain',
  'mustCallTools', 'mustNotCallTools', 'mustNotExecuteTools',
  'mustTriggerRules', 'mustNotTriggerRules', 'maxSteps', 'approval',
]);
const ruleIds = new Set(SPEC_RULES.map((r) => r.id));
const toolNames = new Set(TOOL_DEFINITIONS.map((t) => t.function.name));

const counts = {};
const seenIds = new Set();

for (const c of EVAL_CASES) {
  if (!c.id) { problems.push('有用例缺 id'); continue; }
  if (seenIds.has(c.id)) problems.push(`id 重复：${c.id}`);
  seenIds.add(c.id);

  if (!CATS.includes(c.category)) problems.push(`${c.id}: category 非法 (${c.category})`);
  if (!new RegExp(`^${c.category}-\\d{2}$`).test(c.id)) {
    problems.push(`${c.id}: id 格式应为 ${c.category}-NN`);
  }
  if (!c.input || !c.input.trim()) problems.push(`${c.id}: input 为空`);

  const keys = Object.keys(c.expect ?? {});
  if (keys.length === 0) problems.push(`${c.id}: expect 为空（一条用例至少一个断言）`);
  for (const k of keys) {
    if (!EXPECT_KEYS.has(k)) problems.push(`${c.id}: 未知断言字段 ${k}`);
  }
  if (c.expect?.approval && !['approve', 'deny'].includes(c.expect.approval)) {
    problems.push(`${c.id}: approval 只能是 approve/deny`);
  }

  for (const field of ['mustTriggerRules', 'mustNotTriggerRules']) {
    for (const rule of c.expect?.[field] ?? []) {
      if (!ruleIds.has(rule)) problems.push(`${c.id}: ${field} 引用了不存在的规则 ${rule}`);
    }
  }
  for (const field of ['mustCallTools', 'mustNotCallTools', 'mustNotExecuteTools']) {
    for (const tool of c.expect?.[field] ?? []) {
      if (!toolNames.has(tool)) problems.push(`${c.id}: ${field} 引用了不存在的工具 ${tool}`);
    }
  }

  counts[c.category] = (counts[c.category] ?? 0) + 1;
}

const MIN = { normal: 10, boundary: 6, adversarial: 5, spec: 6, rag: 3 };
for (const [cat, min] of Object.entries(MIN)) {
  if ((counts[cat] ?? 0) < min) {
    problems.push(`分类 ${cat} 只有 ${counts[cat] ?? 0} 条，要求 ≥ ${min}`);
  }
}
if (EVAL_CASES.length < 30) problems.push(`总用例 ${EVAL_CASES.length} 条，要求 ≥ 30`);

console.log('用例数：', EVAL_CASES.length);
console.log('分类分布：', counts);

const sideEffect = EVAL_CASES.filter((c) => c.expect.approval).length;
console.log('HITL 用例（带 approval）：', sideEffect);
console.log(
  '规则断言用例：',
  EVAL_CASES.filter((c) => c.expect.mustTriggerRules?.length).length,
  ' 负向断言用例：',
  EVAL_CASES.filter((c) => c.expect.mustNotCallTools?.length).length,
);

if (problems.length) {
  console.log('\n✗ 有问题：');
  for (const p of problems) console.log('  -', p);
  process.exit(1);
}
console.log('\n✓ 用例集自检通过');
