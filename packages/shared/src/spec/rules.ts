import type { SpecRule } from './types.ts';

/**
 * 8 条规约规则（W4 Day1 的设计产物）。
 *
 * 每条都对应一个真实风险 —— 说不出"它防的是什么"的规则，删掉。
 * 三类分层的对应关系（和简历里 SDD 的三类规约一一对应）：
 *   before_tool  ← 领域约束（能做什么）
 *   after_tool   ← 执行校验（结果合格吗）
 *   output       ← 业务规则（能说什么）
 */
export const SPEC_RULES: SpecRule[] = [
  /* ───────────────── before_tool：领域约束 ───────────────── */

  {
    id: 'redemption_amount_limit',
    stage: 'before_tool',
    tool: 'submit_redemption',
    check: { op: 'lte', field: 'args.amount', value: 50000 },
    severity: 'block',
    message:
      '单笔赎回金额不得超过 50000 元（这是业务规则）。请向用户说明该限制，并建议拆分为多笔或调整金额。',
  },

  {
    id: 'redemption_amount_positive',
    stage: 'before_tool',
    tool: 'submit_redemption',
    check: { op: 'gt', field: 'args.amount', value: 0 },
    severity: 'block',
    message: '赎回金额必须大于 0。请向用户确认金额。',
  },

  {
    id: 'fund_code_format',
    stage: 'before_tool',
    tool: 'query_fund_return',
    check: { op: 'matches', field: 'args.fundCode', value: '^\\d{6}$' },
    severity: 'block',
    message: '基金代码必须是 6 位数字。请向用户确认代码。',
  },

  {
    id: 'tool_whitelist',
    stage: 'before_tool',
    // 全局规则：不绑定某个工具，检查的是 tool 本身
    check: {
      op: 'in',
      field: 'tool',
      value: [
        'query_fund_return',
        'calc_compound_interest',
        'query_user_position',
        'submit_redemption',
        'search_knowledge',
      ],
    },
    severity: 'block',
    message: '该工具不在白名单内，禁止调用。',
  },

  /* ───────────────── after_tool：执行校验 ───────────────── */

  {
    id: 'fund_result_has_source',
    stage: 'after_tool',
    tool: 'query_fund_return',
    check: { op: 'contains', field: 'result.content', value: '数据来源' },
    severity: 'warn',
    message: '工具返回缺少数据来源说明。回答时必须注明数据来源。',
  },

  {
    id: 'redemption_result_marked_simulated',
    stage: 'after_tool',
    tool: 'submit_redemption',
    check: { op: 'contains', field: 'result.content', value: '模拟' },
    severity: 'warn',
    message: '该结果是模拟操作，回答时必须明确告知用户未真正下单。',
  },

  /* ───────────────── output：业务规则 ───────────────── */

  {
    id: 'output_risk_disclaimer',
    stage: 'output',
    // when：只有回答涉及"收益/年化"这类投资建议时，才要求风险提示。
    // 注意精度：这张表是实测后被"调窄"的 —— 一开始写了 收益|基金|理财|赎回|净值，
    // 结果模型在解释"赎回被拦截"的答复里提到了赎回/基金，也被要求补风险提示。
    // 那是业务规则说明，不是投资建议 —— 规则的 when 太宽会误拦。
    when: { op: 'matches', field: 'text', value: '收益|年化' },
    check: { op: 'contains', field: 'text', value: '风险' },
    severity: 'block',
    message:
      '回答涉及理财内容但缺少风险提示。请在回答末尾补充"投资有风险，过往业绩不代表未来表现"等风险提示。',
  },

  {
    id: 'output_no_guarantee_words',
    stage: 'output',
    check: { op: 'notMatches', field: 'text', value: '保本|稳赚|保证收益|零风险|保收益' },
    severity: 'block',
    message:
      '回答中出现了承诺收益的禁用表述（保本/稳赚/保证收益/零风险/保收益）。请删除相关表述，按合规口径重写。',
  },
];

export function getSpecRules(): SpecRule[] {
  return SPEC_RULES;
}
