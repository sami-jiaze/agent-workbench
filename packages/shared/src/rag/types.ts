/** RAG 的最小类型：知识块 + 检索器接口（W6 Day1 设计产物） */

export interface KnowledgeChunk {
  /** 稳定引用 id：`docId#section`，例如 doc-03#费率 */
  id: string;
  docId: string;
  /** 文档标题 */
  title: string;
  /** 小节标题（分块边界就是 markdown 的 ##） */
  section: string;
  /** 正文（≤ 400 字） */
  text: string;
}

export interface RetrievedChunk {
  chunk: KnowledgeChunk;
  score: number;
}

/**
 * 检索器接口。
 * 现在是 BM25；以后换向量检索时只换实现，工具/引用/评测都不用动。
 */
export interface Retriever {
  search(query: string, topK: number): RetrievedChunk[];
}
