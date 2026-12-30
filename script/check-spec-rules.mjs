/**
 * 规则定义自检（W4 Day1 设计产物）：
 *   - id 唯一
 *   - stage / op / severity 合法
 *   - 非 output 阶段的规则必须有 tool，或者是"全局规则"（field=tool）
 * 用法：node script/check-spec-rules.mjs
 */
import { SPEC_RULES } from '../packages/shared/src/spec/rules.ts';

const STAGES = new Set(['before_tool', 'after_tool', 'output']);
const OPS = new Set([
  'eq', 'ne', 'in', 'notIn', 'lte', 'gte', 'lt', 'gt',
  'matches', 'notMatches', 'contains', 'notContains', 'exists',
]);
const SEVERITIES = new Set(['block', 'warn']);

const problems = [];
const seen = new Set();

for (const rule of SPEC_RULES) {
  if (!rule.id) problems.push('有条规则没有 id');
  if (seen.has(rule.id)) problems.push(`id 重复：${rule.id}`);
  seen.add(rule.id);

  if (!STAGES.has(rule.stage)) problems.push(`${rule.id}: stage 非法 (${rule.stage})`);
  if (!OPS.has(rule.check?.op)) problems.push(`${rule.id}: op 非法 (${rule.check?.op})`);
  if (!SEVERITIES.has(rule.severity)) problems.push(`${rule.id}: severity 非法`);
  if (!rule.message?.trim()) problems.push(`${rule.id}: message 为空`);

  const checks = [rule.check, rule.when].filter(Boolean);
  for (const c of checks) {
    if (!c.field) problems.push(`${rule.id}: check 缺 field`);
    if (c.op !== 'exists' && c.value === undefined) problems.push(`${rule.id}: ${c.op} 缺 value`);
    if (!OPS.has(c.op)) problems.push(`${rule.id}: 条件 op 非法 (${c.op})`);
  }

  if (rule.stage !== 'output' && !rule.tool && rule.check?.field !== 'tool') {
    problems.push(`${rule.id}: 非 output 阶段既没 tool 也不是全局规则`);
  }
}

console.log('规则表：\n');
for (const r of SPEC_RULES) {
  console.log(
    `  ${r.stage.padEnd(12)} ${String(r.tool ?? '(全局)').padEnd(22)} ${r.severity.padEnd(5)} ${r.id}`,
  );
}

const byStage = {};
for (const r of SPEC_RULES) byStage[r.stage] = (byStage[r.stage] ?? 0) + 1;
console.log('\n阶段分布:', byStage);
console.log('规则总数:', SPEC_RULES.length);

if (problems.length) {
  console.log('\n✗ 有问题：');
  for (const p of problems) console.log('  -', p);
  process.exit(1);
}
console.log('\n✓ 规则定义自检通过');
