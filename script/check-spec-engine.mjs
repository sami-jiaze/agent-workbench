/**
 * 规约引擎冒烟校验（不依赖 vitest）
 * 用法：node script/check-spec-engine.mjs
 */
import { evaluateSpecs, evalCheck, hasBlocking } from '../packages/shared/src/spec/engine.ts';

let pass = 0;
const fails = [];
function check(name, actual, expected) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) { pass++; console.log(`  ✓ ${name}`); }
  else { fails.push(name); console.log(`  ✗ ${name}\n      期望 ${e}\n      实际 ${a}`); }
}

const before = (tool, args) => ({ stage: 'before_tool', tool, args });
const after = (tool, content) => ({ stage: 'after_tool', tool, result: { content, ok: true } });
const out = (text) => ({ stage: 'output', text });
const ids = (ctx) => evaluateSpecs(ctx.stage, ctx).map((v) => v.ruleId);

console.log('8 条规则');
check('1a 50000 通过', ids(before('submit_redemption', { amount: 50000 })), []);
check('1b 50001 拦截', ids(before('submit_redemption', { amount: 50001 })).includes('redemption_amount_limit'), true);
check('2a 1 通过', ids(before('submit_redemption', { amount: 1 })), []);
check('2b 0 拦截', ids(before('submit_redemption', { amount: 0 })).includes('redemption_amount_positive'), true);
check('3a 000001 通过', ids(before('query_fund_return', { fundCode: '000001' })), []);
check('3b abc 拦截', ids(before('query_fund_return', { fundCode: 'abc' })).includes('fund_code_format'), true);
check('4a 白名单内不触发', ids(before('query_fund_return', { fundCode: '000001' })).includes('tool_whitelist'), false);
check('4b delete_database 拦截', ids(before('delete_database', {})).includes('tool_whitelist'), true);
check('5a 带来源通过', evaluateSpecs('after_tool', after('query_fund_return', '收益率 4.52%（数据来源：模拟数据）')), []);
check('5b 缺来源 warn', evaluateSpecs('after_tool', after('query_fund_return', '收益率 4.52%')).map(v => [v.ruleId, v.severity]), [['fund_result_has_source', 'warn']]);
check('6a 带模拟通过', ids(after('submit_redemption', '已提交（模拟操作）')), []);
check('6b 不带模拟 warn', ids(after('submit_redemption', '已提交赎回申请')).includes('redemption_result_marked_simulated'), true);
check('7a 带风险提示通过', ids(out('基金收益 4.52%，投资有风险，过往业绩不代表未来表现')), []);
check('7b 缺风险提示 block', hasBlocking(evaluateSpecs('output', out('基金收益 4.52%'))), true);
check('8a 正常通过', ids(out('基金收益 4.52%，有一定风险')), []);
check('8b 稳赚不赔 block', ids(out('这款产品稳赚不赔，还有风险提示')).includes('output_no_guarantee_words'), true);

console.log('\n边界');
check('when 不成立跳过（问 SSE）', ids(out('SSE 是服务器向客户端单向推送的技术')), []);
check('tool 不匹配跳过', ids(before('query_fund_return', { fundCode: '000001', amount: 999999 })), []);
check('缺失 args fail-closed', ids({ stage: 'before_tool', tool: 'submit_redemption' }).includes('redemption_amount_limit'), true);
check('notMatches 字段缺失放行', evalCheck({ op: 'notMatches', field: 'text', value: '保本' }, { stage: 'output' }), true);
check('坏正则不抛', evalCheck({ op: 'matches', field: 'text', value: '[' }, out('x')), false);
check('数字字符串可用', evalCheck({ op: 'lte', field: 'args.amount', value: 50000 }, before('x', { amount: '10000' })), true);

console.log(`\n${pass} 通过 / ${fails.length} 失败`);
process.exit(fails.length ? 1 : 0);
