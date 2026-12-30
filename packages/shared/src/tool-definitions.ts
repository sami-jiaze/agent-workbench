import type { JsonSchema } from './json-schema.ts';

/**
 * 工具定义（OpenAI function calling 格式）。
 *
 * 写这些 description 的原则：
 * 1. 写"什么时候用"，不是"是什么" —— 描述就是 prompt
 * 2. 参数描述带示例和约束
 * 3. 能用 enum 就别用自然语言约束
 * 4. additionalProperties: false，防止模型自己加字段
 * 5. required 最小化 —— 不必要的必填会逼模型编造
 */
export const TOOL_DEFINITIONS = [
  {
    type: 'function',
    function: {
      name: 'query_fund_return',
      description:
        '查询某只基金在指定区间的收益率。当用户询问基金收益、涨跌、表现、赚了多少时使用。不适用于预测未来收益。',
      parameters: {
        type: 'object',
        properties: {
          fundCode: {
            type: 'string',
            description: '基金代码，6 位数字，例如 000001',
          },
          range: {
            type: 'string',
            enum: ['1m', '3m', '1y', '3y'],
            description: '统计区间',
          },
        },
        required: ['fundCode', 'range'],
        additionalProperties: false,
      } satisfies JsonSchema,
    },
  },
  {
    type: 'function',
    function: {
      name: 'calc_compound_interest',
      description:
        '按年化收益率计算复利终值。当用户问"投多久能变成多少"、"能赚多少"时使用。',
      parameters: {
        type: 'object',
        properties: {
          principal: { type: 'number', description: '本金，单位元' },
          annualRate: {
            type: 'number',
            description: '年化收益率，小数形式，例如 4.52% 写 0.0452',
          },
          years: { type: 'number', description: '投资年限，可以是小数' },
        },
        required: ['principal', 'annualRate', 'years'],
        additionalProperties: false,
      } satisfies JsonSchema,
    },
  },
  {
    type: 'function',
    function: {
      name: 'query_user_position',
      description:
        '查询当前登录用户的持仓列表。当用户问"我买了什么"、"我的持仓"时使用。只能查当前用户，不支持指定他人。',
      parameters: {
        type: 'object',
        properties: {},
        additionalProperties: false,
      } satisfies JsonSchema,
    },
  },
  {
    type: 'function',
    function: {
      name: 'submit_redemption',
      description:
        '提交基金赎回申请。仅在用户明确表达"赎回"、"卖出"意图，且已确认金额与产品时使用。此操作不可撤销，需要用户二次确认。',
      parameters: {
        type: 'object',
        properties: {
          fundCode: { type: 'string', description: '基金代码，6 位数字' },
          amount: { type: 'number', description: '赎回金额，单位元' },
        },
        required: ['fundCode', 'amount'],
        additionalProperties: false,
      } satisfies JsonSchema,
    },
  },
  {
    type: 'function',
    function: {
      name: 'search_knowledge',
      description:
        '检索公司的业务规则与产品说明文档：交易时间、确认规则、赎回到账时间、费率、风险等级、投资者适当性、定投、合规话术、常见问题。当用户询问规则、流程、费用、到账时间、风险等级、最低金额等"制度/说明"类问题时使用。不用于查询具体基金的实时收益率或持仓（那用 query_fund_return / query_user_position）。',
      parameters: {
        type: 'object',
        properties: {
          query: {
            type: 'string',
            description: '检索关键词，2-4 个词，例如 "赎回费"、"到账时间"、"R4 适当性"',
          },
        },
        required: ['query'],
        additionalProperties: false,
      } satisfies JsonSchema,
    },
  },
] as const;

export type ToolName =
  | 'query_fund_return'
  | 'calc_compound_interest'
  | 'query_user_position'
  | 'submit_redemption'
  | 'search_knowledge';

export const TOOL_NAMES: ToolName[] = [
  'query_fund_return',
  'calc_compound_interest',
  'query_user_position',
  'submit_redemption',
  'search_knowledge',
];

/** 需要人工确认的高危工具（D5 的 HITL 用） */
export const HIGH_RISK_TOOLS: ToolName[] = ['submit_redemption'];

export function getToolSchema(name: string): JsonSchema | undefined {
  const def = TOOL_DEFINITIONS.find((t) => t.function.name === name);
  return def?.function.parameters as JsonSchema | undefined;
}

export function isHighRiskTool(name: string): boolean {
  return HIGH_RISK_TOOLS.includes(name as ToolName);
}
