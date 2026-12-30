/**
 * SSE 解析器的统一出口。
 *
 * 实现只有一份，放在 `@aw/shared`（packages/shared/src/sse.ts），
 * 前端和后端共用同一份解析逻辑，避免出现两套实现后行为漂移。
 *
 * 这里刻意用「具名 re-export」而不是 `export *`：
 * 保持本文件对外暴露的符号和桥接时期完全一致（createSSEParser / SSEEvent），
 * 将来 @aw/shared 新增导出时不会无意间泄漏成 server 的公共 API。
 */
export { createSSEParser, type SSEEvent } from "@aw/shared";
