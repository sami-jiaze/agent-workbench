/**
 * MCP Server（官方 SDK 版本，v1.32.3）。
 *
 * 和手写版（stdio.ts + handler.ts）干的是一件事：
 *   initialize → tools/list → tools/call
 * 区别只在于协议层用 SDK 实现：
 *   - 协议版本协商、JSON-RPC 校验、错误码、生命周期都由 SDK 处理
 *   - 我们只负责注册"有哪些工具 / 每个工具怎么执行"
 *
 * 工具定义复用 TOOL_DEFINITIONS，执行复用 executeTool —— 与 function calling 共用同一套。
 */
import { Server } from '@modelcontextprotocol/sdk/server';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { executeTool } from '../tools/index.ts';
import { MCP_TOOLS } from './handler.ts';

const server = new Server(
  { name: 'agent-workbench-mcp', version: '0.1.0' },
  { capabilities: { tools: {} } },
);

// tools/list：把 OpenAI function calling 的工具定义转成 MCP 的 tools（都是 JSON Schema）
server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: MCP_TOOLS.map((t) => ({
    name: t.name,
    description: t.description,
    inputSchema: t.inputSchema as {
      type: 'object';
      properties?: Record<string, object>;
      required?: string[];
    },
  })),
}));

// tools/call：和 function calling 走同一个 executeTool（注册表 + 校验 + 错误处理）
server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const { name, arguments: args } = request.params;
  const result = await executeTool(name, args ?? {});
  return {
    content: [{ type: 'text', text: result.content }],
    isError: !result.ok,
  };
});

const transport = new StdioServerTransport();
await server.connect(transport);
console.error('[mcp] agent-workbench MCP server (SDK) started on stdio');
