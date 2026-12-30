/**
 * MCP stdio server 入口。
 *
 * 启动：node --env-file-if-exists=../../.env src/mcp/stdio.ts
 * 协议：stdin/stdout 上按行传输 JSON-RPC 2.0（每行一个消息，不能有内嵌换行）。
 *
 * 注意：stdout 只能输出协议消息，日志必须走 stderr，否则会污染协议。
 */
import { createInterface } from 'node:readline';
import { handleMessage, type JsonRpcMessage } from './handler.ts';

process.stderr.write('[mcp] agent-workbench MCP server started (stdio)\n');

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });

rl.on('line', (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;

  let msg: JsonRpcMessage;
  try {
    msg = JSON.parse(trimmed) as JsonRpcMessage;
  } catch {
    process.stdout.write(
      JSON.stringify({
        jsonrpc: '2.0',
        id: null,
        error: { code: -32700, message: 'Parse error' },
      }) + '\n',
    );
    return;
  }

  handleMessage(msg)
    .then((response) => {
      if (response) process.stdout.write(JSON.stringify(response) + '\n');
    })
    .catch((err: unknown) => {
      if (msg.id !== undefined && msg.id !== null) {
        process.stdout.write(
          JSON.stringify({
            jsonrpc: '2.0',
            id: msg.id,
            error: { code: -32603, message: String(err) },
          }) + '\n',
        );
      }
    });
});

rl.on('close', () => {
  process.stderr.write('[mcp] stdin closed, exiting\n');
  process.exit(0);
});
