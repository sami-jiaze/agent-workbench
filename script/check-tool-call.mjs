/**
 * 不依赖 vitest 的自检（沙箱/CI 里也能跑）
 * 用法：node script/check-tool-call.mjs
 */
import { createToolCallAccumulator } from '../packages/shared/src/tool-call.ts';
import { validateArgs } from '../packages/shared/src/json-schema.ts';
import { getToolSchema } from '../packages/shared/src/tool-definitions.ts';

let passed = 0;
const failures = [];

function check(name, actual, expected) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) {
    passed++;
    console.log(`  ✓ ${name}`);
  } else {
    failures.push(name);
    console.log(`  ✗ ${name}\n      期望 ${e}\n      实际 ${a}`);
  }
}

console.log('聚合器');

const acc = createToolCallAccumulator();
acc.push([
  {
    index: 0,
    id: 'call_1',
    type: 'function',
    function: { name: 'query_fund_return', arguments: '{"fundCode":"000001","range":"1y"}' },
  },
]);
check('1. 单帧完整', acc.finish()[0].arguments, { fundCode: '000001', range: '1y' });

const acc2 = createToolCallAccumulator();
for (const part of ['{"', 'fundCode', '":"000', '001",', '"range":', '"1y"}']) {
  acc2.push([{ index: 0, function: { arguments: part } }]);
}
check('2. 多帧拼参数', acc2.finish()[0].arguments, { fundCode: '000001', range: '1y' });

const acc3 = createToolCallAccumulator();
acc3.push([
  { index: 0, id: 'call_1', type: 'function', function: { name: 'query_fund_return', arguments: '' } },
]);
acc3.push([{ index: 0, function: { arguments: '{"fundCode":"000001","range":"1y"}' } }]);
check('3. id/name 只在首帧', [acc3.finish()[0].id, acc3.finish()[0].name], ['call_1', 'query_fund_return']);

const acc4 = createToolCallAccumulator();
acc4.push([
  { index: 0, id: 'call_a', function: { name: 'query_fund_return', arguments: '{"fundCode":' } },
  { index: 1, id: 'call_b', function: { name: 'calc_compound_interest', arguments: '{"principal":' } },
]);
acc4.push([
  { index: 0, function: { arguments: '"000001","range":"1y"}' } },
  { index: 1, function: { arguments: '100000,"annualRate":0.0452,"years":3}' } },
]);
const many = acc4.finish();
check('4. 多工具交错', [many[0].arguments, many[1].arguments], [
  { fundCode: '000001', range: '1y' },
  { principal: 100000, annualRate: 0.0452, years: 3 },
]);

const acc5 = createToolCallAccumulator();
acc5.push([{ function: { name: 'x', arguments: '{}' } }]);
check('5. index 缺失默认 0', acc5.finish()[0].name, 'x');

const acc6 = createToolCallAccumulator();
acc6.push([{ index: 0, id: 'c', function: { name: 'query_user_position', arguments: '' } }]);
check('6. 空 arguments → {}', acc6.finish()[0].arguments, {});

const acc7 = createToolCallAccumulator();
acc7.push([{ index: 0, id: 'c', function: { name: 'query_fund_return', arguments: '{"fundCode":' } }]);
let threw = false;
let calls7 = [];
try {
  calls7 = acc7.finish();
} catch {
  threw = true;
}
check('7. 非法 JSON 不抛 + 有 error', [threw, Boolean(calls7[0]?.error), calls7[0]?.arguments], [
  false,
  true,
  undefined,
]);

const acc8 = createToolCallAccumulator();
acc8.push([{ index: 0, id: 'c', function: { name: 'query_', arguments: '' } }]);
acc8.push([{ index: 0, function: { name: 'fund_return', arguments: '{}' } }]);
check('8. name 分片 +=', acc8.finish()[0].name, 'query_fund_return');

console.log('\n参数校验');

const schema = getToolSchema('query_fund_return');
check('1. 合法通过', validateArgs(schema, { fundCode: '000001', range: '1y' }).ok, true);
check('2. 缺必填', validateArgs(schema, { fundCode: '000001' }).ok, false);
check('3. 枚举外', validateArgs(schema, { fundCode: '000001', range: '2y' }).ok, false);
check(
  '4. 类型错',
  validateArgs(getToolSchema('calc_compound_interest'), {
    principal: '十万',
    annualRate: 0.0452,
    years: 3,
  }).ok,
  false,
);
check('5. 多余字段', validateArgs(schema, { fundCode: '000001', range: '1y', note: 'x' }).ok, false);
check('6. 无参工具', validateArgs(getToolSchema('query_user_position'), {}).ok, true);

const err = validateArgs(schema, { fundCode: '000001', range: '2y' });
console.log('   错误文本示例:', !err.ok ? err.errors[0] : '(无)');

console.log(`\n${passed} 通过 / ${failures.length} 失败`);
process.exit(failures.length ? 1 : 0);
