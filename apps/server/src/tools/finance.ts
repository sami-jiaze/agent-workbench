/**
 * 4 个金融域工具的实现（**全部是模拟数据**，注释里写清）。
 *
 * 每个返回值的写法都遵循"工具返回是给模型读的文本"：
 * 带单位、带区间、带数据来源 —— 这样模型在回答里才不会漏掉口径。
 */
import { registerTool } from './registry.ts';

interface FundInfo {
  name: string;
  returns: Record<'1m' | '3m' | '1y' | '3y', number>;
}

/** 模拟数据。真实项目里这里应该是调用内部基金数据服务 */
const FUNDS: Record<string, FundInfo> = {
  '000001': {
    name: '华夏成长混合',
    returns: { '1m': 0.0123, '3m': 0.0311, '1y': 0.0452, '3y': 0.118 },
  },
  '110022': {
    name: '易方达消费行业',
    returns: { '1m': -0.0041, '3m': 0.0122, '1y': 0.0218, '3y': 0.0642 },
  },
  '161725': {
    name: '招商中证白酒',
    returns: { '1m': -0.0205, '3m': -0.011, '1y': -0.034, '3y': 0.0205 },
  },
};

const RANGE_LABEL: Record<string, string> = {
  '1m': '近 1 个月',
  '3m': '近 3 个月',
  '1y': '近 1 年',
  '3y': '近 3 年',
};

/** 模拟：当前登录用户的持仓（真实项目里应按 token 解析出 userId 再查） */
const USER_POSITIONS = [
  { fundCode: '000001', name: '华夏成长混合', amount: 100000, profit: 4520 },
  { fundCode: '110022', name: '易方达消费行业', amount: 50000, profit: 1090 },
];

registerTool('query_fund_return', (args) => {
  const fundCode = String(args.fundCode);
  const range = String(args.range);
  const fund = FUNDS[fundCode];

  if (!fund) {
    // 失败也是"结果"：模型会据此告诉用户"没查到"
    return {
      ok: false,
      content: `未找到基金代码 ${fundCode} 的数据，请确认代码是否正确（支持 6 位数字代码）。`,
      meta: { stage: 'lookup' },
    };
  }

  const rate = fund.returns[range as keyof FundInfo['returns']];
  return {
    ok: true,
    content: `${fundCode}（${fund.name}）${RANGE_LABEL[range] ?? range}收益率 ${(rate * 100).toFixed(2)}%（年化口径，数据来源：模拟数据，仅供参考）。`,
    meta: { fundCode, range, rate },
  };
});

registerTool('calc_compound_interest', (args) => {
  const principal = Number(args.principal);
  const annualRate = Number(args.annualRate);
  const years = Number(args.years);

  if (!Number.isFinite(principal) || !Number.isFinite(annualRate) || !Number.isFinite(years)) {
    return { ok: false, content: '计算参数不是有效数字，请重新提供本金、年化收益率与年限。' };
  }

  const future = principal * Math.pow(1 + annualRate, years);
  const profit = future - principal;

  return {
    ok: true,
    content:
      `本金 ${principal.toFixed(2)} 元，按年化 ${(annualRate * 100).toFixed(2)}% 复利 ${years} 年，` +
      `到期约 ${future.toFixed(2)} 元，累计收益约 ${profit.toFixed(2)} 元` +
      `（未考虑申赎费率与税费，数据来源：模拟计算）。`,
    meta: { principal, annualRate, years, future, profit },
  };
});

registerTool('query_user_position', () => {
  if (USER_POSITIONS.length === 0) {
    return { ok: true, content: '当前用户暂无持仓。' };
  }
  const lines = USER_POSITIONS.map(
    (p, i) => `${i + 1}. ${p.fundCode}（${p.name}）持有金额 ${p.amount.toFixed(2)} 元，累计收益 ${p.profit.toFixed(2)} 元`,
  );
  return {
    ok: true,
    content: `当前用户共有 ${USER_POSITIONS.length} 笔持仓（数据来源：模拟数据）：\n${lines.join('\n')}`,
    meta: { count: USER_POSITIONS.length },
  };
});

registerTool('submit_redemption', (args) => {
  const fundCode = String(args.fundCode);
  const amount = Number(args.amount);
  const fund = FUNDS[fundCode];

  if (!fund) {
    return { ok: false, content: `未找到基金 ${fundCode}，无法提交赎回。` };
  }
  // 真实项目里这里要有：用户身份校验、持仓是否足够、合规校验、幂等
  return {
    ok: true,
    content: `已提交 ${fundCode}（${fund.name}）赎回申请，金额 ${amount.toFixed(2)} 元，预计 T+1 确认（模拟操作，未真正下单）。`,
    meta: { fundCode, amount, simulated: true },
  };
});
