/**
 * BM25 检索（中文用 bigram 切分）。
 *
 * 为什么先上 BM25 而不是向量：
 * - 不要 embedding 服务、不要向量库；
 * - 可解释（命中了哪些词一目了然）；
 * - 中文术语明确（"赎回费""到账""风险等级"），词面匹配够用。
 * 接口是 Retriever，以后换向量实现不动上层。
 */
import type { KnowledgeChunk, RetrievedChunk, Retriever } from './types.ts';

/** 中英文混排都能处理的 bigram 切分：只保留字母数字和汉字 */
export function tokenize(text: string): string[] {
  const clean = text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
  if (!clean) return [];
  if (clean.length === 1) return [clean];
  const tokens: string[] = [];
  for (let i = 0; i < clean.length - 1; i++) tokens.push(clean.slice(i, i + 2));
  return tokens;
}

export interface BM25Options {
  k1?: number;
  b?: number;
}

export function createBM25Retriever(
  chunks: KnowledgeChunk[],
  options: BM25Options = {},
): Retriever {
  const k1 = options.k1 ?? 1.5;
  const b = options.b ?? 0.75;

  // 标题、小节也进索引：用户问"赎回费"时，小节名本身就是强信号
  const docs = chunks.map((chunk) => {
    const tokens = tokenize(`${chunk.section} ${chunk.title} ${chunk.text}`);
    const tf = new Map<string, number>();
    for (const t of tokens) tf.set(t, (tf.get(t) ?? 0) + 1);
    return { chunk, tf, length: tokens.length };
  });

  const df = new Map<string, number>();
  for (const d of docs) for (const t of d.tf.keys()) df.set(t, (df.get(t) ?? 0) + 1);

  const N = docs.length;
  const avgdl = docs.reduce((sum, d) => sum + d.length, 0) / Math.max(1, N);

  return {
    search(query: string, topK = 3): RetrievedChunk[] {
      const qTokens = [...new Set(tokenize(query))];
      if (qTokens.length === 0) return [];

      const scored = docs.map((d) => {
        let score = 0;
        for (const q of qTokens) {
          const n = df.get(q) ?? 0;
          if (n === 0) continue;
          const tf = d.tf.get(q) ?? 0;
          if (tf === 0) continue;
          const idf = Math.log(1 + (N - n + 0.5) / (n + 0.5));
          score += (idf * (tf * (k1 + 1))) / (tf + k1 * (1 - b + (b * d.length) / avgdl));
        }
        return { chunk: d.chunk, score };
      });

      return scored
        .filter((s) => s.score > 0)
        .sort((x, y) => y.score - x.score)
        .slice(0, topK);
    },
  };
}
