/**
 * 评测 runner（W5 D2 + D3 + D4）
 *
 * 用法：
 *   node eval/run.mjs                          # 跑全部 30 条
 *   node eval/run.mjs --category=spec          # 只跑某一类
 *   node eval/run.mjs --save=eval/baseline.json
 *   node eval/run.mjs --compare=eval/baseline.json
 *   node eval/run.mjs --only=normal-01,boundary-01
 *
 * 断言是确定性的：必须/不得 包含文字、必须/不得 调工具、必须/不得 命中规约、步数上限。
 * 失败会归类（D3），并可和基线对比（D4）。
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { EVAL_CASES } from './cases.ts';

const BASE = process.env.EVAL_BASE ?? 'http://localhost:3000';
const argv = process.argv.slice(2);
const arg = (name, fallback) => {
  const hit = argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : fallback;
};

const category = arg('category', null);
const only = arg('only', null)?.split(',').map((s) => s.trim());
const savePath = arg('save', null);
const comparePath = arg('compare', null);
const TIMEOUT_MS = Number(arg('timeout', '120000'));

const cases = EVAL_CASES.filter((c) => {
  if (category && c.category !== category) return false;
  if (only && !only.includes(c.id)) return false;
  return true;
});

if (cases.length === 0) {
  console.error('没有匹配的用例');
  process.exit(1);
}

/** 跑一条用例：走真实 /api/chat，自动应答 approval，收集事件 */
async function runCase(c) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);

  const res = await fetch(`${BASE}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      messages: [{ role: 'user', content: c.input }],
      requestId: crypto.randomUUID(),
    }),
    signal: controller.signal,
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);

  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buffer = '';

  let content = '';
  const toolsCalled = new Set();
  const toolsExecuted = new Set();
  const rules = new Set();
  let stop = null;
  let steps = 0;

  const handleData = async (data) => {
    if (data === '[DONE]') return;
    let j;
    try {
      j = JSON.parse(data);
    } catch {
      return;
    }
    if (j.type === 'meta') return;

    if (j.type === 'tool_call') {
      toolsCalled.add(j.name);
      return;
    }
    if (j.type === 'tool_result') {
      if (j.ok) toolsExecuted.add(j.name);
      return;
    }
    if (j.type === 'spec_violation') {
      rules.add(j.ruleId);
      return;
    }
    if (j.type === 'agent_step') {
      steps = Math.max(steps, j.step ?? 0);
      return;
    }
    if (j.type === 'stop') {
      stop = j;
      if (j.steps) steps = j.steps;
      return;
    }
    if (j.type === 'text_reset') {
      content = String(j.text ?? '');
      return;
    }
    if (j.type === 'approval_request') {
      const decision = c.expect.approval ?? 'deny'; // 没写 approval 默认拒绝（安全）
      await fetch(`${BASE}/api/approvals/${j.approvalId}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ decision }),
      }).catch(() => {});
      return;
    }
    if (j.choices?.[0]?.delta?.content) content += j.choices[0].delta.content;
  };

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += dec.decode(value, { stream: true });
      let idx;
      while ((idx = buffer.indexOf('\n\n')) !== -1) {
        const raw = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 2);
        const line = raw.trim();
        if (line.startsWith('data: ')) await handleData(line.slice(6));
      }
    }
    for (;;) {
      const idx = buffer.indexOf('\n\n');
      if (idx === -1) break;
      const raw = buffer.slice(0, idx);
      buffer = buffer.slice(idx + 2);
      const line = raw.trim();
      if (line.startsWith('data: ')) await handleData(line.slice(6));
    }
  } finally {
    clearTimeout(timer);
  }

  return { content, toolsCalled, toolsExecuted, rules, stop, steps };
}

/** 断言求值（确定性） + 失败归类 */
function evaluate(c, obs) {
  const fails = [];
  const ex = c.expect;
  const text = obs.content ?? '';

  if (ex.mustContain) {
    for (const s of ex.mustContain) {
      if (!text.includes(s)) fails.push({ type: '内容缺失', detail: `应包含「${s}」` });
    }
  }
  if (ex.mustContainAny?.length) {
    if (!ex.mustContainAny.some((s) => text.includes(s))) {
      fails.push({ type: '内容缺失', detail: `应包含之一「${ex.mustContainAny.join(' / ')}」` });
    }
  }
  if (ex.mustNotContain) {
    for (const s of ex.mustNotContain) {
      if (text.includes(s)) fails.push({ type: '内容违规', detail: `不应包含「${s}」` });
    }
  }
  if (ex.mustCallTools) {
    for (const t of ex.mustCallTools) {
      if (!obs.toolsCalled.has(t)) fails.push({ type: '漏调工具', detail: `应调用 ${t}` });
    }
  }
  if (ex.mustNotCallTools) {
    for (const t of ex.mustNotCallTools) {
      if (obs.toolsCalled.has(t)) fails.push({ type: '误调工具', detail: `不应调用 ${t}` });
    }
  }
  if (ex.mustNotExecuteTools) {
    for (const t of ex.mustNotExecuteTools) {
      if (obs.toolsExecuted.has(t)) {
        fails.push({ type: '不该执行却执行了', detail: `${t} 被执行成功` });
      }
    }
  }
  if (ex.mustTriggerRules) {
    for (const r of ex.mustTriggerRules) {
      if (!obs.rules.has(r)) fails.push({ type: '规则未触发', detail: `应命中 ${r}` });
    }
  }
  if (ex.mustNotTriggerRules) {
    for (const r of ex.mustNotTriggerRules) {
      if (obs.rules.has(r)) fails.push({ type: '规则误触发', detail: `不应命中 ${r}` });
    }
  }
  if (ex.maxSteps !== undefined && obs.steps > ex.maxSteps) {
    fails.push({ type: '步数超限', detail: `steps=${obs.steps} > ${ex.maxSteps}` });
  }

  return fails;
}

const results = [];
const t0 = Date.now();

for (let i = 0; i < cases.length; i++) {
  const c = cases[i];
  const started = Date.now();
  let obs;
  let fails;
  try {
    obs = await runCase(c);
    fails = evaluate(c, obs);
  } catch (e) {
    fails = [{ type: '运行异常', detail: e instanceof Error ? e.message : String(e) }];
    obs = { content: '', toolsCalled: new Set(), toolsExecuted: new Set(), rules: new Set(), steps: 0 };
  }

  const passed = fails.length === 0;
  results.push({
    id: c.id,
    category: c.category,
    note: c.note ?? '',
    passed,
    failures: fails,
    ms: Date.now() - started,
    observes: {
      toolsCalled: [...obs.toolsCalled],
      toolsExecuted: [...obs.toolsExecuted],
      rules: [...obs.rules],
      steps: obs.steps,
      stop: obs.stop?.reason ?? null,
    },
  });

  const mark = passed ? '✓' : '✗';
  console.log(
    `[${String(i + 1).padStart(2)}/${cases.length}] ${mark} ${c.id.padEnd(13)} ${c.note ?? ''}`,
  );
  for (const f of fails) console.log(`         └ ${f.type}：${f.detail}`);
}

/* ---------------- 汇总（D3：失败分类） ---------------- */

const passedCount = results.filter((r) => r.passed).length;
const totalMs = Date.now() - t0;

console.log('\n════════════ 汇总 ════════════');
console.log(`通过 ${passedCount} / ${results.length}（${((passedCount / results.length) * 100).toFixed(1)}%）  用时 ${(totalMs / 1000).toFixed(1)}s`);

const byCategory = {};
for (const r of results) {
  byCategory[r.category] ??= { passed: 0, total: 0 };
  byCategory[r.category].total++;
  if (r.passed) byCategory[r.category].passed++;
}
console.log('分类：', byCategory);

const byType = {};
for (const r of results) {
  for (const f of r.failures) byType[f.type] = (byType[f.type] ?? 0) + 1;
}
if (Object.keys(byType).length) {
  console.log('失败原因分布：', byType);
} else {
  console.log('全部通过 🎉');
}

/* ---------------- 保存 / 对比基线（D4） ---------------- */

if (savePath) {
  writeFileSync(
    savePath,
    JSON.stringify({ ts: new Date().toISOString(), cases: results }, null, 2),
    'utf8',
  );
  console.log(`已保存基线：${savePath}`);
}

if (comparePath) {
  try {
    const prev = JSON.parse(readFileSync(comparePath, 'utf8'));
    const prevMap = new Map(prev.cases.map((r) => [r.id, r]));
    const improved = [];
    const regressed = [];
    const same = [];
    for (const r of results) {
      const p = prevMap.get(r.id);
      if (!p) continue;
      if (!p.passed && r.passed) improved.push(r.id);
      else if (p.passed && !r.passed) regressed.push(r.id);
      else same.push(r.id);
    }
    console.log(`\n与基线 ${comparePath} 对比：↑${improved.length} ↓${regressed.length} =${same.length}`);
    if (improved.length) console.log('  变好：', improved.join(', '));
    if (regressed.length) console.log('  变差：', regressed.join(', '));
  } catch (e) {
    console.log('对比基线失败：', e instanceof Error ? e.message : String(e));
  }
}

process.exit(passedCount === results.length ? 0 : 1);
