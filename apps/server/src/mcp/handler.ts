/**
 * MCP Server 的消息处理（纯函数，便于测试）。
 *
 * 实现 MCP stdio 传输上的最小协议子集（JSON-RPC 2.0）：
 *   initialize → tools/list → tools/call
 * 工具定义来自 TOOL_DEFINITIONS（OpenAI function calling 的那一份），
 * 执行走同一个 executeTool（注册表 + 参数校验 + 错误处理都在里面）。
 *
 * 也就是说：**同一套工具，既给 function calling 用，也通过 MCP 暴露给外部 Client。**
 */
import { TOOL_DEFINITIONS, type JsonSchema } from '@aw/shared';
import { executeTool } from '../tools/index.ts';

export interface JsonRpcMessage {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

const SERVER_INFO = { name: 'agent-workbench-mcp', version: '0.1.0' };
const SUPPORTED_PROTOCOL_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'];

/** MCP tools/list 的格式：inputSchema 就是 JSON Schema */
export const MCP_TOOLS = TOOL_DEFINITIONS.map((t) => ({
  name: t.function.name,
  description: t.function.description,
  inputSchema: t.function.parameters as JsonSchema,
}));

export async function handleMessage(msg: JsonRpcMessage): Promise<object | null> {
  // 通知（没有 id）不需要响应
  if (msg.id === undefined || msg.id === null) return null;

  const ok = (result: unknown) => ({ jsonrpc: '2.0', id: msg.id, result });
  const fail = (code: number, message: string) => ({
    jsonrpc: '2.0',
    id: msg.id,
    error: { code, message },
  });

  switch (msg.method) {
    case 'initialize': {
      const requested = msg.params?.protocolVersion;
      const protocolVersion =
        typeof requested === 'string' && SUPPORTED_PROTOCOL_VERSIONS.includes(requested)
          ? requested
          : SUPPORTED_PROTOCOL_VERSIONS[0];
      return ok({
        protocolVersion,
        capabilities: { tools: { listChanged: false } },
        serverInfo: SERVER_INFO,
      });
    }

    case 'ping':
      return ok({});

    case 'tools/list':
      return ok({ tools: MCP_TOOLS });

    case 'tools/call': {
      const name = msg.params?.name;
      const args = msg.params?.arguments;

      if (typeof name !== 'string' || !name) {
        return fail(-32602, '缺少 tool name');
      }

      const result = await executeTool(name, args ?? {});
      return ok({
        content: [{ type: 'text', text: result.content }],
        isError: !result.ok,
      });
    }

    default:
      return fail(-32601, `Method not found: ${msg.method}`);
  }
}
