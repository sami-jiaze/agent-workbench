/**
 * 验证 MCP handler（W6 Day5）：initialize → tools/list → tools/call
 * 用法：node script/check-mcp.mjs
 */
import { handleMessage } from '../apps/server/src/mcp/handler.ts';

let passed = 0;
const failures = [];
function check(name, cond, extra = '') {
  if (cond) {
    passed++;
    console.log(`  ✓ ${name}`);
  } else {
    failures.push(name);
    console.log(`  ✗ ${name} ${extra}`);
  }
}

console.log('MCP handler 检查');

const init = await handleMessage({
  jsonrpc: '2.0',
  id: 1,
  method: 'initialize',
  params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } },
});
check('initialize 返回 protocolVersion', init?.result?.protocolVersion === '2025-06-18', JSON.stringify(init));
check('initialize 声明 tools 能力', Boolean(init?.result?.capabilities?.tools));
check('initialize 返回 serverInfo', Boolean(init?.result?.serverInfo?.name));

const list = await handleMessage({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
const names = (list?.result?.tools ?? []).map((t) => t.name);
check('tools/list 含 5 个工具', names.length === 5, JSON.stringify(names));
check('含 search_knowledge', names.includes('search_knowledge'));
const sk = list?.result?.tools?.find((t) => t.name === 'search_knowledge');
check('inputSchema 是 JSON Schema', sk?.inputSchema?.type === 'object' && Boolean(sk?.inputSchema?.properties?.query));

const call = await handleMessage({
  jsonrpc: '2.0',
  id: 3,
  method: 'tools/call',
  params: { name: 'search_knowledge', arguments: { query: '赎回费怎么算' } },
});
const text = call?.result?.content?.[0]?.text ?? '';
check('tools/call 返回文本内容', text.length > 0);
check('检索结果带引用标记 [doc-03', text.includes('[doc-03'));
check('isError=false', call?.result?.isError === false);

const bad = await handleMessage({
  jsonrpc: '2.0',
  id: 4,
  method: 'tools/call',
  params: { name: 'no_such_tool', arguments: {} },
});
check('未知工具返回 isError=true', bad?.result?.isError === true);

const nf = await handleMessage({ jsonrpc: '2.0', id: 5, method: 'tools/nope' });
check('未知方法返回 -32601', nf?.error?.code === -32601);

const notify = await handleMessage({ jsonrpc: '2.0', method: 'notifications/initialized' });
check('通知不返回响应', notify === null);

console.log(`\n${passed} 通过 / ${failures.length} 失败`);
process.exit(failures.length ? 1 : 0);
