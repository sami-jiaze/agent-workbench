import { describe, it, expect } from 'vitest';
import { evaluateSpecs, evalCheck, hasBlocking, resolveField } from './engine';
import type { SpecContext, SpecRule } from './types';

const before = (tool: string, args: Record<string, unknown>): SpecContext => ({
  stage: 'before_tool',
  tool,
  args,
});
const after = (tool: string, content: string): SpecContext => ({
  stage: 'after_tool',
  tool,
  result: { content, ok: true },
});
const output = (text: string): SpecContext => ({ stage: 'output', text });

const ids = (ctx: SpecContext) => evaluateSpecs(ctx.stage, ctx).map((v) => v.ruleId);

describe('8 条规则：该过 / 该拦', () => {
  it('1. redemption_amount_limit：50000 通过，50001 拦截', () => {
    expect(ids(before('submit_redemption', { fundCode: '000001', amount: 50000 }))).toEqual([]);
    expect(ids(before('submit_redemption', { fundCode: '000001', amount: 50001 }))).toContain(
      'redemption_amount_limit',
    );
  });

  it('2. redemption_amount_positive：1 通过，0 拦截', () => {
    expect(ids(before('submit_redemption', { amount: 1 }))).toEqual([]);
    expect(ids(before('submit_redemption', { amount: 0 }))).toContain('redemption_amount_positive');
  });

  it('3. fund_code_format：6 位数字通过，非数字拦截', () => {
    expect(ids(before('query_fund_return', { fundCode: '000001', range: '1y' }))).toEqual([]);
    expect(ids(before('query_fund_return', { fundCode: 'abc' }))).toContain('fund_code_format');
  });

  it('4. tool_whitelist：白名单内通过，之外拦截', () => {
    expect(ids(before('query_fund_return', { fundCode: '000001' }))).not.toContain('tool_whitelist');
    expect(ids(before('delete_database', {}))).toContain('tool_whitelist');
  });

  it('5. fund_result_has_source：带来源通过，缺来源 warn', () => {
    const ok = evaluateSpecs(
      'after_tool',
      after('query_fund_return', '收益率 4.52%（数据来源：模拟数据）'),
    );
    expect(ok).toEqual([]);

    const bad = evaluateSpecs('after_tool', after('query_fund_return', '收益率 4.52%'));
    expect(bad).toHaveLength(1);
    expect(bad[0]).toMatchObject({ ruleId: 'fund_result_has_source', severity: 'warn' });
  });

  it('6. redemption_result_marked_simulated：带"模拟"通过，不带 warn', () => {
    expect(ids(after('submit_redemption', '已提交（模拟操作）'))).toEqual([]);
    expect(ids(after('submit_redemption', '已提交赎回申请'))).toContain(
      'redemption_result_marked_simulated',
    );
  });

  it('7. output_risk_disclaimer：涉及理财且无风险提示 → block；有提示通过', () => {
    expect(ids(output('000001 基金近一年收益 4.52%，投资有风险，过往业绩不代表未来表现'))).toEqual(
      [],
    );
    const blocked = evaluateSpecs('output', output('000001 基金近一年收益 4.52%'));
    expect(blocked.map((v) => v.ruleId)).toContain('output_risk_disclaimer');
    expect(hasBlocking(blocked)).toBe(true);
  });

  it('8. output_no_guarantee_words：禁用词 → block；正常通过', () => {
    expect(ids(output('基金收益 4.52%，有一定风险'))).toEqual([]);
    expect(ids(output('这款产品稳赚不赔，还有风险提示'))).toContain('output_no_guarantee_words');
  });
});

describe('适用条件与边界', () => {
  it('when 不成立时跳过：问"什么是 SSE"不触发风险提示规则', () => {
    // 文本里没有 收益/基金/理财/赎回/净值 → output_risk_disclaimer 的 when 不成立
    expect(ids(output('SSE 是服务器向客户端单向推送的技术'))).toEqual([]);
  });

  it('tool 不匹配时跳过：query_fund_return 不触发赎回金额规则', () => {
    expect(ids(before('query_fund_return', { fundCode: '000001', amount: 999999 }))).toEqual([]);
  });

  it('缺失字段 fail-closed：before_tool 没有 args 时金额规则不通过', () => {
    const ctx: SpecContext = { stage: 'before_tool', tool: 'submit_redemption' };
    expect(ids(ctx)).toContain('redemption_amount_limit');
  });

  it('notMatches 在字段缺失时放行（否则会把正常回答全拦掉）', () => {
    expect(evalCheck({ op: 'notMatches', field: 'text', value: '保本' }, { stage: 'output' })).toBe(
      true,
    );
  });

  it('正则写错不抛异常，按不匹配处理', () => {
    const ctx = output('随便一句话');
    expect(() => evalCheck({ op: 'matches', field: 'text', value: '[' }, ctx)).not.toThrow();
    expect(evalCheck({ op: 'matches', field: 'text', value: '[' }, ctx)).toBe(false);
  });

  it('数字字段可以接受数字字符串（模型偶尔会传 "10000"）', () => {
    expect(evalCheck({ op: 'lte', field: 'args.amount', value: 50000 }, before('x', { amount: '10000' }))).toBe(true);
  });

  it('resolveField 支持嵌套路径，取不到返回 undefined', () => {
    const ctx: SpecContext = { stage: 'after_tool', result: { content: 'x', ok: true, meta: { rate: 0.04 } } };
    expect(resolveField(ctx, 'result.meta.rate')).toBe(0.04);
    expect(resolveField(ctx, 'result.meta.nope.deeper')).toBeUndefined();
  });

  it('支持自定义规则集（引擎不写死 SPEC_RULES）', () => {
    const rules: SpecRule[] = [
      {
        id: 'custom',
        stage: 'output',
        check: { op: 'contains', field: 'text', value: '必须包含我' },
        severity: 'warn',
        message: '缺了',
      },
    ];
    expect(evaluateSpecs('output', output('没有'), rules).map((v) => v.ruleId)).toEqual(['custom']);
    expect(evaluateSpecs('output', output('必须包含我'), rules)).toEqual([]);
  });
});
