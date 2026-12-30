import { Hono } from "hono";
import { serve } from "@hono/node-server";
import { chatRoutes } from "./routes/chat.ts";
import { conversationRoutes } from "./routes/conversations.ts";
import { approvalRoutes } from "./routes/approvals.ts";
import { recoverStaleStreaming, recoverStaleTools } from "./repo.ts";

// 进程重启后，上次"写了一半"的消息会永远卡在 streaming，
// "在飞"的工具调用会卡在 running / pending_approval。
// 启动时统一收敛成终态 —— 这就是"状态必须落库"的意义。
const recovered = recoverStaleStreaming();
if (recovered > 0) {
  console.log(`[db] ${recovered} 条未完成的 streaming 消息已标记为 aborted`);
}
const recoveredTools = recoverStaleTools();
if (recoveredTools > 0) {
  console.log(`[db] ${recoveredTools} 条未完成的工具调用已标记为 interrupted`);
}

const app = new Hono();

app.get("/api/health", (c) => c.json({ ok: true, ts: Date.now() }));
app.route("/", chatRoutes);
app.route("/", conversationRoutes);
app.route("/", approvalRoutes);

serve({ fetch: app.fetch, port: 3000 }, (info) => {
  console.log(`BFF listening on http://localhost:${info.port}`);
});
