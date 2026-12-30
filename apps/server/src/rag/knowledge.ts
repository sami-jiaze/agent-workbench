/**
 * 知识库加载：把 knowledge/*.md 解析成 KnowledgeChunk[]，并构建 BM25 检索器。
 *
 * 格式约定（和 script/check-knowledge.mjs 保持一致）：
 *   # 标题
 *   ## 小节
 *   正文
 * chunk id = `${docId}#${小节名}`（docId 来自文件名 doc-NN.md）
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createBM25Retriever, type KnowledgeChunk, type Retriever } from '@aw/shared';

const KNOWLEDGE_DIR = fileURLToPath(new URL('../../../../knowledge/', import.meta.url));

export function loadKnowledgeChunks(dir: string = KNOWLEDGE_DIR): KnowledgeChunk[] {
  const files = readdirSync(dir)
    .filter((f) => /^doc-\d+\.md$/.test(f))
    .sort();

  const chunks: KnowledgeChunk[] = [];

  for (const file of files) {
    const docId = file.replace(/\.md$/, '');
    const raw = readFileSync(join(dir, file), 'utf8');
    const lines = raw.split(/\r?\n/);

    const titleLine = lines.find((l) => /^#\s+/.test(l));
    const title = titleLine ? titleLine.replace(/^#\s+/, '').trim() : docId;

    let section = '';
    let buffer: string[] = [];

    const flush = () => {
      if (!section) return;
      const text = buffer.join('\n').trim();
      if (text) {
        chunks.push({ id: `${docId}#${section}`, docId, title, section, text });
      }
      buffer = [];
    };

    for (const line of lines) {
      const m = /^##\s+(.*)$/.exec(line);
      if (m) {
        flush();
        section = m[1].trim();
        continue;
      }
      if (/^#\s+/.test(line)) continue;
      if (section) buffer.push(line);
    }
    flush();
  }

  return chunks;
}

let cached: Retriever | null = null;

export function getKnowledgeRetriever(): Retriever {
  if (!cached) cached = createBM25Retriever(loadKnowledgeChunks());
  return cached;
}

export function resetKnowledgeRetriever(): void {
  cached = null;
}

/** 检索入口：查知识库，返回 top-k（带引用 id） */
export function searchKnowledge(query: string, topK = 3) {
  return getKnowledgeRetriever().search(query, topK);
}
