/**
 * search_knowledge 工具：把 BM25 检索暴露给模型。
 *
 * 返回的文本带稳定引用 id（如 [doc-03#费率]），并要求模型在回答里引用。
 * 检索为空时明确说"未检索到，请勿编造" —— 这是 RAG 里的 fail-closed。
 */
import { registerTool } from './registry.ts';
import { searchKnowledge } from '../rag/knowledge.ts';

registerTool('search_knowledge', (args) => {
  const query = String(args.query ?? '').trim();
  if (!query) {
    return { ok: false, content: '检索关键词不能为空，请提供 2-4 个词的关键词。' };
  }

  const results = searchKnowledge(query, 3);

  if (results.length === 0) {
    return {
      ok: true,
      content: `未检索到与"${query}"相关的制度文档。不要编造答案，请如实告知用户没有查到相关规定。`,
      meta: { query, hits: [] },
    };
  }

  const lines = results.map(
    (r) => `[${r.chunk.id}] ${r.chunk.title} · ${r.chunk.section}\n${r.chunk.text}`,
  );

  return {
    ok: true,
    content:
      `检索到 ${results.length} 条规定。回答时请引用来源编号（如 [${results[0].chunk.id}]），不要编造未出现的内容。\n\n` +
      lines.join('\n\n'),
    meta: {
      query,
      hits: results.map((r) => ({ id: r.chunk.id, score: r.score })),
    },
  };
});
