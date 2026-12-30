/**
 * 知识库自检（W6 Day1）
 * 用法：node script/check-knowledge.mjs
 *
 * 检查：
 * - 6~8 篇 doc-NN.md，每篇有标题、≥2 个 ## 小节
 * - 每块正文 ≤ 500 字
 * - 没有重复块、没有模糊表述（通常/可能/大概）
 * - 检索用例引用的 chunk id 真实存在
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { RETRIEVAL_CASES } from '../eval/retrieval-cases.ts';

const DIR = fileURLToPath(new URL('../knowledge/', import.meta.url));
const VAGUE = /通常|可能|大概/;

const files = readdirSync(DIR)
  .filter((f) => /^doc-\d+\.md$/.test(f))
  .sort();

const problems = [];
const chunks = [];
const seenText = new Map();

if (files.length < 6 || files.length > 8) {
  problems.push(`文档数 ${files.length}，应在 6~8 之间`);
}

for (const file of files) {
  const docId = file.replace(/\.md$/, '');
  const raw = readFileSync(join(DIR, file), 'utf8');
  const lines = raw.split(/\r?\n/);

  const titleLine = lines.find((l) => /^#\s+/.test(l));
  const title = titleLine ? titleLine.replace(/^#\s+/, '').trim() : '';
  if (!title) problems.push(`${file}: 缺少 # 标题`);

  const sections = [];
  let current = null;
  for (const line of lines) {
    const m = /^##\s+(.*)$/.exec(line);
    if (m) {
      if (current) sections.push(current);
      current = { section: m[1].trim(), lines: [] };
      continue;
    }
    if (current) current.lines.push(line);
  }
  if (current) sections.push(current);

  if (sections.length < 2) problems.push(`${file}: 小节数 ${sections.length}，至少 2 个`);

  for (const s of sections) {
    const text = s.lines.join('\n').trim();
    if (!text) {
      problems.push(`${file}#${s.section}: 正文为空`);
      continue;
    }
    const id = `${docId}#${s.section}`;
    if (text.length > 500) {
      problems.push(`${id}: 正文 ${text.length} 字，超过 500`);
    }
    if (VAGUE.test(text)) {
      problems.push(`${id}: 出现模糊表述（通常/可能/大概）`);
    }
    if (seenText.has(text)) {
      problems.push(`${id}: 与 ${seenText.get(text)} 正文完全重复`);
    }
    seenText.set(text, id);
    chunks.push({ id, docId, title, section: s.section, text });
  }
}

const ids = new Set(chunks.map((c) => c.id));

for (const rc of RETRIEVAL_CASES) {
  for (const id of rc.expectIds) {
    if (!ids.has(id)) problems.push(`检索用例 ${rc.id}: 期望命中的 chunk 不存在 → ${id}`);
  }
}

console.log(`文档数：${files.length}`);
console.log(`分块数：${chunks.length}`);
console.log('chunk ids：');
for (const c of chunks) console.log(`  ${c.id.padEnd(24)} ${c.text.length} 字`);

if (problems.length) {
  console.log('\n✗ 有问题：');
  for (const p of problems) console.log('  -', p);
  process.exit(1);
}
console.log('\n✓ 知识库自检通过');
