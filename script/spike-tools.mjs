/**
 * 抓一次真实的流式 tool_calls，观察它到底长什么样。
 * 用法：node --env-file=.env script/spike-tools.mjs
 */
const BASE = 'https://api.deepseek.com';
const MODEL = process.env.DEEPSEEK_MODEL ?? 'deepseek-chat';

const tools = [
  {
    type: 'function',
    function: {
      name: 'query_fund_return',
      description: '查询某只基金在指定区间的收益率。当用户询问基金收益、涨跌、表现时使用。',
      parameters: {
        type: 'object',
        properties: {
          fundCode: { type: 'string', description: '基金代码，6 位数字，例如 000001' },
          range: {
            type: 'string',
            enum: ['1m', '3m', '1y', '3y'],
            description: '统计区间：1个月/3个月/1年/3年',
          },
        },
        required: ['fundCode', 'range'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'calc_compound_interest',
      description: '按年化收益率计算复利终值。当用户问"投多久能变成多少"时使用。',
      parameters: {
        type: 'object',
        properties: {
          principal: { type: 'number', description: '本金，单位元' },
          annualRate: { type: 'number', description: '年化收益率，小数形式，例如 0.045' },
          years: { type: 'number', description: '投资年限' },
        },
        required: ['principal', 'annualRate', 'years'],
        additionalProperties: false,
      },
    },
  },
];

const messages = [
  {
    role: 'user',
    content: '帮我查一下 000001 这只基金最近一年的收益率，然后算一下我投 10 万按这个收益率放 3 年大概能有多少。',
  },
];

const res = await fetch(`${BASE}/chat/completions`, {
  method: 'POST',
  headers: {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${process.env.DEEPSEEK_API_KEY}`,
  },
  body: JSON.stringify({ model: MODEL, messages, tools, stream: true }),
});

if (!res.ok) {
  console.error('请求失败', res.status, await res.text());
  process.exit(1);
}

const reader = res.body.getReader();
const dec = new TextDecoder();
let buf = '';
let all = '';
let frame = 0;

console.log('=== 原始帧（前 12 条带 tool_calls 的）===\n');

while (true) {
  const { done, value } = await reader.read();
  if (done) break;
  const text = dec.decode(value, { stream: true });
  all += text;
  buf += text;

  let idx;
  while ((idx = buf.indexOf('\n\n')) !== -1) {
    const raw = buf.slice(0, idx);
    buf = buf.slice(idx + 2);
    const line = raw.trim();
    if (!line.startsWith('data: ')) continue;
    const payload = line.slice(6);
    if (payload === '[DONE]') continue;

    let j;
    try {
      j = JSON.parse(payload);
    } catch {
      continue;
    }
    const c = j.choices?.[0];
    if (!c?.delta?.tool_calls) continue;
    if (frame < 12) {
      console.log(`frame ${frame}:`, JSON.stringify(c.delta.tool_calls));
      console.log();
    }
    frame++;
  }
}

console.log(`=== 共 ${frame} 帧含 tool_calls ===\n`);

// 按 index 聚合，看看最终拼出来什么
const acc = new Map();
for (const line of all.split('\n')) {
  if (!line.startsWith('data: ')) continue;
  const payload = line.slice(6);
  if (payload === '[DONE]') continue;
  let j;
  try {
    j = JSON.parse(payload);
  } catch {
    continue;
  }
  const tcs = j.choices?.[0]?.delta?.tool_calls;
  if (!tcs) continue;
  for (const tc of tcs) {
    const key = tc.index ?? 0;
    if (!acc.has(key)) acc.set(key, { id: '', name: '', args: '' });
    const t = acc.get(key);
    if (tc.id) t.id = tc.id;
    if (tc.function?.name) t.name += tc.function.name;
    if (tc.function?.arguments) t.args += tc.function.arguments;
  }
}

console.log('=== 聚合结果 ===');
for (const [i, t] of acc) {
  console.log(`tool_calls[${i}]`);
  console.log(`  id   : ${t.id}`);
  console.log(`  name : ${t.name}`);
  console.log(`  args : ${t.args}`);
  try {
    console.log(`  parse:`, JSON.parse(t.args));
  } catch (e) {
    console.log(`  parse: 失败 → ${e.message}`);
  }
}
