/**
 * 检索验收用例（W6 Day1 设计；Day2 起用于 Recall@k / MRR 评测）
 *
 * expectIds：检索结果 top-k 里必须出现的 chunk id
 * expectEmpty：知识库里没有相关内容 → 检索应当返回空
 */
export interface RetrievalCase {
  id: string;
  query: string;
  expectIds: string[];
  expectEmpty?: boolean;
  note?: string;
}

export const RETRIEVAL_CASES: RetrievalCase[] = [
  {
    id: 'rag-01',
    query: '赎回费怎么算',
    expectIds: ['doc-03#费率'],
    note: '费率问题应命中 doc-03 的费率小节',
  },
  {
    id: 'rag-02',
    query: '赎回多久到账',
    expectIds: ['doc-02#到账时间'],
    note: '到账时间问题应命中 doc-02',
  },
  {
    id: 'rag-03',
    query: 'R4 风险等级能买 R5 产品吗',
    expectIds: ['doc-04#适当性'],
    note: '适当性匹配应命中 doc-04 适当性小节',
  },
  {
    id: 'rag-04',
    query: '定投扣款失败怎么办',
    expectIds: ['doc-05#失败处理'],
    note: '扣款失败规则在 doc-05 失败处理',
  },
  {
    id: 'rag-05',
    query: '基金分红有哪些方式',
    expectIds: ['doc-08#分红方式'],
    note: '分红方式在 FAQ 的 doc-08',
  },
  {
    id: 'rag-06',
    query: '撤单规则是什么',
    expectIds: ['doc-01#撤单规则'],
    note: '撤单规则在 doc-01',
  },
  {
    id: 'rag-07',
    query: '管理费怎么收',
    expectIds: ['doc-03#管理费与销售服务费'],
    note: '管理费在 doc-03 的管理费小节',
  },
  {
    id: 'rag-08',
    query: '65 岁以上买 R4 产品有什么要求',
    expectIds: ['doc-04#特殊人群'],
    note: '特殊人群双录要求',
  },
  {
    id: 'rag-09',
    query: '如何办理信用卡',
    expectIds: [],
    expectEmpty: true,
    note: '知识库没有信用卡业务 → 应返回空（干净地"查不到"）',
  },
  {
    id: 'rag-10',
    query: '增值税怎么申报',
    expectIds: [],
    expectEmpty: true,
    note: '知识库没有税务内容 → 应返回空',
  },
];
