# Agent Workbench

> 一个面向 AI 应用工程实践的全栈 LLM Agent 对话工作台：流式输出、工具调用与并行、人工确认（HITL）、规约校验、RAG、MCP、持久化与评测闭环。

`Vue 3 + TypeScript + Vite` · `Node 22 + Hono + SQLite (better-sqlite3)` · `DeepSeek Chat Completions（OpenAI 兼容）` · `pnpm workspace`

除了调用大模型本身，项目尽量**手写核心能力**：SSE 解析器、流式 Markdown 增量渲染、BM25 检索、规约引擎、并发池、MCP 协议子集、评测 runner 都在仓库内实现，方便阅读、调试和讲清楚每一层。

> ⚠️ 这是一个个人学习 / 作品展示项目：金融数据全部是**模拟数据**，不构成投资建议；工具与规则用于演示 Agent 工程化能力，不适用于生产金融场景。

---

## 目录

- [功能特性](#功能特性)
- [架构总览](#架构总览)
- [一次请求的生命周期](#一次请求的生命周期)
- [快速开始](#快速开始)
- [核心模块详解](#核心模块详解)
- [数据模型](#数据模型)
- [HTTP API 与 SSE 事件](#http-api-与-sse-事件)
- [目录结构](#目录结构)
- [测试与验证](#测试与验证)
- [设计亮点](#设计亮点)
- [已知限制与后续计划](#已知限制与后续计划)

---

## 功能特性

| 模块 | 做了什么 | 关键实现 |
|---|---|---|
| **流式对话** | 模型逐 token 输出，逐帧渲染 | 手写有状态 SSE 解析器（半包 / 粘包 / 多字节字符截断）；BFF 原样透传字节并旁路解析；前端 `fetch + ReadableStream + AbortController` |
| **流式 Markdown** | 标题、加粗、列表、代码块、引用实时渲染 | 代码围栏感知切块 + 块级缓存（只重算增长的尾块）+ `rAF` 合并渲染 + 结束后统一高亮；滚动锚定（贴底跟随，上翻不抢滚动条） |
| **工具调用** | 模型调用真实函数、多轮 Agent 循环 | 5 个工具；`tool_calls` 流式聚合（按 `index` 拼 `arguments` 碎片，只在 `finish_reason=tool_calls` 时 `JSON.parse`） |
| **并行工具执行** | 同一轮多个工具并发执行 | 手写并发池 `limit(tasks, 3)`，结果按**请求顺序**回填、`tool_call_id` 对齐；当前步数上限 5、连续失败上限 3、重复调用检测 |
| **HITL 人工确认** | 高危工具（`submit_redemption`）执行前等用户点确认 | SSE 流挂起在 `Promise` 上 → 前端 POST `/api/approvals/:id` 唤醒；支持 approve / deny / 120s 超时 / 断开；挂起期间不执行工具 |
| **规约引擎** | `before_tool` / `after_tool` / `output` 三阶段规则 | 8 条金融域规则（金额上限、金额为正、基金代码格式、工具白名单、数据来源、模拟标记、风险提示、禁用收益承诺）；违规 `block`/`warn` 分级；输出违规自动重写一次，仍违规则安全降级 |
| **RAG 知识库** | 规则类问题先查制度文档，回答带引用 | 8 篇 Markdown → 22 个 chunk；BM25（中文 bigram 分词）；`search_knowledge` 工具；`[doc-03#费率]` 引用解析 + 点击查看来源面板 |
| **MCP Server** | 同一套工具暴露给外部 MCP 客户端 | `stdio` + JSON-RPC 2.0：`initialize → tools/list → tools/call`；提供官方 SDK 版与手写版两个入口；工具定义和执行器与 function calling 共用 |
| **持久化与恢复** | 刷新不丢历史、崩溃后收敛状态 | SQLite 5 张表；消息内容 500ms/32 帧快照；启动时 `streaming → aborted`、`running/pending_approval → interrupted`；历史接口返回工具步骤与规约违规 |
| **续写** | 输出被 `max_tokens` 截断后继续写 | 复用同一条 assistant 消息，从库里重建上下文，再请求模型；`finish_reason=length` 时前端出现“继续生成” |
| **幂等与重试** | 超时重发不重复落库/计费 | 客户端生成 `requestId`，同键重试复用；服务端同键返回 409；错误分类后对 `network/rate_limit/server/ttfb` 做**有界指数退避 + 随机抖动**，且只在首 token 之前重试 |
| **评测体系** | 固定用例、自动判分、对比基线 | 33 条端到端用例（normal / boundary / adversarial / spec / rag）+ 10 条检索用例；确定性断言；失败分类；baseline 保存与对比 |
| **可观测** | 看调用记录、工具失败、规约命中 | `llm_call` / `tool_invocation` / `spec_violation` 三张记录表；`GET /api/stats/overview` 聚合统计 |

---

## 架构总览

```mermaid
flowchart LR
  subgraph WEB["apps/web · Vue 3"]
    UI["会话 / 消息 / 工具步骤<br/>审批按钮 / 引用来源"]
    STREAM["api/chat.ts<br/>fetch + ReadableStream"]
    MD["lib/markdown.ts<br/>增量 Markdown 渲染"]
  end

  subgraph API["apps/server · Hono BFF :3000"]
    ROUTES["routes/chat.ts<br/>协议 + 持久化"]
    LOOP["agent/loop.ts<br/>Agent 循环"]
    TOOLS["tools/registry.ts<br/>executeTool"]
    RAG["rag/knowledge.ts<br/>BM25 检索"]
    APPROVALS["approvals.ts<br/>HITL 挂起 / 唤醒"]
    MCP["mcp/server.ts<br/>MCP stdio"]
    DB["SQLite<br/>5 张业务表"]
  end

  LLM["DeepSeek Chat Completions"]
  KB["knowledge/*.md"]
  CLIENT["外部 MCP Client"]
  EVAL["eval/run.mjs"]

  UI --> STREAM
  STREAM -->|"POST /api/chat（SSE）"| ROUTES
  STREAM --> MD
  ROUTES --> LOOP
  LOOP -->|"messages + tools"| LLM
  LLM -->|"SSE 字节流"| LOOP
  LOOP --> TOOLS
  TOOLS --> RAG
  RAG --> KB
  LOOP --> APPROVALS
  ROUTES --> APPROVALS
  LOOP --> DB
  ROUTES --> DB
  CLIENT -->|"JSON-RPC / stdio"| MCP
  MCP --> TOOLS
  EVAL -->|"HTTP + 自动应答审批"| ROUTES
```

**两个进程入口**：

- `pnpm dev`（`apps/server`）：HTTP BFF，监听 `:3000`，给浏览器、评测脚本和 curl 用；
- `pnpm mcp`（`apps/server`）：MCP stdio 进程，不监听端口，由 MCP 客户端按需拉起；与 `pnpm dev` 互不依赖。

**一套共享代码**（`packages/shared`）：SSE 解析、`tool_calls` 聚合、JSON Schema 校验、并发池、规约引擎、BM25/引用、工具定义，前后端和 MCP 共用。

---

## 一次请求的生命周期

```mermaid
sequenceDiagram
  autonumber
  participant B as 浏览器
  participant H as BFF routes/chat.ts
  participant L as agent/loop.ts
  participant M as DeepSeek API
  participant T as tools/registry.ts
  participant D as SQLite

  B->>H: POST /api/chat {messages, conversationId, requestId}
  H->>D: 幂等检查 / 落 user + assistant(streaming)
  H-->>B: SSE meta（conversationId / userMessageId / messageId）
  loop 最多 5 轮模型调用
    L->>M: chat.completions（stream:true + tools）
    M-->>L: SSE 字节流
    L-->>B: 原始字节透传
    L->>D: 流中快照；step_end 写 llm_call
    alt finish_reason = tool_calls
      L->>L: 聚合参数 / before_tool 规约 / 查重
      opt 高危工具
        L-->>B: approval_request（流挂起）
        B->>L: POST /api/approvals/:id → approve/deny
      end
      L->>T: 并发执行工具（≤3）
      T-->>L: ToolResult
      L->>D: 写 tool_invocation / spec_violation
      L-->>B: tool_call / tool_result
      L->>L: 回填 assistant(tool_calls) + tool 消息
    else 最终回答
      L-->>B: 文本增量
    end
  end
  L->>L: output 规约；违规 → 重写 / 降级
  H->>D: finalize message（done/aborted/error）
  H-->>B: text_reset / warning / stop / 关闭流
```

文字版：

1. 用户发送消息，前端先插入用户消息和一个**空 assistant 气泡**，生成 `requestId`（幂等键）和 `AbortController`。
2. `POST /api/chat` 经 Vite 代理打到 BFF。BFF 校验请求；同一 `requestId` 重复发送时返回 409，不重复落库/计费。
3. BFF 先落 user 消息与 assistant 占位（`status='streaming'`），并立刻推一条 `meta` 帧把 `messageId` / `conversationId` 告诉前端。
4. **Agent 循环**（最多 5 步）：每一步把 `messages` 和 5 个工具的 `tools` 定义发给模型；上游 SSE 字节**原样透传**给浏览器，同时旁路解析累积 `content`、`usage`、`finish_reason` 和 `tool_calls`。每一步结束写一条 `llm_call`。
5. 若 `finish_reason=tool_calls`：按 `index` 聚合参数 → 参数校验 → `before_tool` 规约 → 重复检测 → 高危工具走 HITL → 并发执行（≤3）→ `after_tool` 规约 → 写入 `tool_invocation` / `spec_violation` → 把 `assistant(tool_calls)` 和 `tool(tool_call_id)` 消息回填，进入下一轮。
6. 循环结束（模型给出最终回答，或命中步数/连续失败/重复/规约拦截等出口）后，对**最终文本**做 `output` 规约：有 `block` 违规就发一次非流式请求重写；重写后仍违规则替换成安全兜底文案，并推 `text_reset` 整段替换前端已渲染的内容。
7. `finalize` 写消息终态，关闭流。前端随后展示工具步骤、审批状态、规约违规列表和引用来源——这些数据同时都已落库，刷新后通过历史接口恢复。

> 注意：多轮工具调用时，上游**每一步**结束时都会发一次 `data: [DONE]`；前端不能把它当成整个 HTTP 响应的结束，必须以服务端关闭流（EOF）为准，否则会错过工具事件、审批请求和后续回答。

---

## 快速开始

### 前置条件

- **Node.js ≥ 22**（开发时使用 22.21.1；服务端直接用 Node 原生 TypeScript 类型剥离运行，无需构建步骤）
- **pnpm ≥ 10**
- 一个 DeepSeek API Key（或任何 OpenAI 兼容的 `chat/completions` 端点）

### 1. 安装依赖

```bash
git clone https://github.com/sami-jiaze/agent-workbench.git
cd agent-workbench
pnpm install
```

### 2. 配置环境变量

在**仓库根目录**创建 `.env`（该文件已被 `.gitignore` 忽略）：

```dotenv
DEEPSEEK_API_KEY=sk-your-key-here
```

可选配置：

| 变量 | 默认值 | 说明 |
|---|---|---|
| `DEEPSEEK_BASE_URL` | `https://api.deepseek.com` | 上游地址（可切代理 / 兼容网关） |
| `DEEPSEEK_MODEL` | `deepseek-chat` | 默认模型 |
| `DB_PATH` | `apps/server/data/app.db` | SQLite 数据库路径（相对路径以 `apps/server` 为基准） |
| `EVAL_BASE` | `http://localhost:3000` | 评测 runner 请求的 BFF 地址 |

### 3. 启动开发环境

需要两个终端（完整页面）：BFF + 前端。

```bash
# 终端 1：BFF（:3000）
cd apps/server
pnpm dev

# 终端 2：前端（:5173）
cd apps/web
pnpm dev
```

打开 `http://localhost:5173`。Vite 把 `/api` 代理到 `http://localhost:3000`，所以浏览器只访问同源地址，没有 CORS，前端代码里也不出现后端地址。

> 只跑 API / 评测脚本 / `curl` 时，只需要 `apps/server` 的 `pnpm dev`，不需要开前端。

### 4. 启动 MCP Server（可选）

```bash
cd apps/server
pnpm mcp       # 官方 @modelcontextprotocol/sdk 版（src/mcp/server.ts）
pnpm mcp:raw   # 手写 JSON-RPC 协议版（src/mcp/stdio.ts）
```

它是 **stdio 传输**：不监听端口，由 MCP 客户端按配置启动，不需要和 BFF 同时运行：

```json
{
  "mcpServers": {
    "agent-workbench": {
      "command": "node",
      "args": ["<仓库绝对路径>/apps/server/src/mcp/server.ts"]
    }
  }
}
```

两大入口暴露的是同一套 5 个工具（定义来自 `TOOL_DEFINITIONS`，执行走同一个 `executeTool`）。

### 5. 查看数据

数据库默认在 `apps/server/data/app.db`（被 gitignore）。BFF 运行时可以直接看接口：

| 地址 | 内容 |
|---|---|
| `GET /api/stats/overview` | 全局统计：模型调用、耗时、token、工具失败、规约命中 |
| `GET /api/conversations` | 会话列表 |
| `GET /api/conversations/:id/messages` | 消息 + 每条的 `tools` 与 `violations` |
| `GET /api/conversations/:id/llm-calls` | 该会话每次模型调用记录 |
| `GET /api/spec-violations/stats` | 规约违规按规则聚合 |

或者用 SQLite 工具（DB Browser / `better-sqlite3` 只读脚本）打开 `app.db`；五张表见[数据模型](#数据模型)。注意最新数据可能在 `app.db-wal` 中，备份/复制时三个文件一起带上。

---

## 核心模块详解

### 1. 流式 SSE 与中断

- **上游协议**：模型返回 `text/event-stream`，每帧一行 `data: {...}`，空行分隔事件；`[DONE]` 是字符串哨兵，不是 JSON。
- **手写解析器**（`packages/shared/src/sse.ts`）：
  - 入参是 `Uint8Array`，内部用**有状态的 `TextDecoder(..., { stream: true })`**，处理中文被网络切半；
  - `buffer` 留在闭包里处理**半包**，`for(;;)` 循环处理**粘包**；
  - 只去掉冒号后的**一个**前导空格（不 `trim()`，避免吃掉 Markdown 缩进）；支持 CRLF / LF；注释行（心跳）忽略；`flush()` 处理末尾没有空行的最后一帧。
- **BFF 透传**：`new Response(body$)` 的字节流原样转发，旁路解析只用于累积内容 / 工具调用 / 统计，**不在 BFF 里重新打包协议**。
- **前端消费**（`apps/web/src/api/chat.ts`）：
  - `AbortController` 同时控制用户「停止」和首字节超时；`agent_step` 事件到达时重新开始计时，工具 / 确认事件到达时暂停计时，不会把等待人工确认误判成模型超时；
  - 按“用户能做什么”分类错误：`abort / network / auth / rate_limit / server / content_filter / ttfb / protocol / duplicate`；
  - **指数退避重试**：只重试 `network / rate_limit / server / ttfb`，默认最多 3 次，延迟 `500ms × 2^attempt × (0.5~1.5)`（随机抖动），且**只在首 token 之前**重试；重试复用同一个 `requestId`，配合服务端幂等去重。
  - 自定义事件（`tool_call`、`approval_request`、`spec_violation`、`text_reset` 等）统一通过 `onEvent` 交给 `App.vue` 处理。

### 2. 流式 Markdown 增量渲染

`apps/web/src/lib/markdown.ts`：

- 按空行切块，但**代码围栏内部空行不切**；
- 块级缓存：已完成块缓存 HTML，只重算仍增长的**最后一块**；
- `requestAnimationFrame` 把一帧内到达的多个 delta 合并成一次渲染；
- 代码块生成中用 `padFences` 补齐未闭合围栏（只影响渲染，不改原文）；语法高亮/关键字着色**只在流结束后**做一次，避免闪烁；
- 渲染的是先 `escapeHtml` 再拼接 HTML，模型输出无法注入标签；`v-html` 的内容用 `:deep()` 上样式。

实测基准（`node script/bench-markdown.mjs`，合成样本 1446 字符 / 723 帧）：

- 块解析次数 **10513 → 723（-93.1%）**；
- 再加 `rAF` 帧合并：渲染次数 **723 → 181**；
- 计时与机器相关，脚本可复现相对收益。

### 3. Agent 循环与工具

`apps/server/src/agent/loop.ts` 是核心状态机：

- **循环出口**：无工具调用（`stop` / `length`）、`max_steps`、`too_many_failures`、`duplicate_calls`、`spec_blocked`；
- **默认预算**：最多 5 步模型调用、连续失败 3 次、同一轮并发 3 个工具、连续 3 次规约拦截、输出重写 1 次；
- **流式 tool_calls 聚合**（`packages/shared/src/tool-call.ts`）：按 `index` 分桶，`id` / `name` 只在首帧出现，`arguments` 是逐帧到来的字符串碎片；只在 `finish_reason === 'tool_calls'` 时 `finish()` 做一次 `JSON.parse`；非法 JSON 不抛异常，作为错误文本回填给模型让它重写；
- **并行**（`packages/shared/src/limit.ts`）：固定数量 worker + 共享游标，`results[index]` 保序；工具失败返回 `ok:false` 的文本结果，不会让整批失败；
- **重复检测**：执行前先做（不能放在并发任务里，否则会竞态）；同工具 + 同参数（跨轮/轮内）不再执行，把已有结果或提示返回给模型；
- **参数校验**（`json-schema.ts`）：执行器前先校验类型 / 必填 / 枚举 / `additionalProperties`；
- **每步可观测**：`step_end` 写一条 `llm_call`（`step`、token、`ttft_ms`、`duration_ms`、`finish_reason`），一次回答 : N 次调用。

工具清单（`packages/shared/src/tool-definitions.ts`）：

| 工具 | 用途 | 数据 |
|---|---|---|
| `query_fund_return` | 查基金区间收益率 | 模拟数据 |
| `calc_compound_interest` | 复利计算 | 纯计算 |
| `query_user_position` | 查当前用户持仓 | 模拟数据 |
| `search_knowledge` | 检索业务规则 / 产品说明知识库 | 本地 Markdown 知识库 |
| `submit_redemption` | 提交赎回申请（**高危，需 HITL 确认**） | 模拟操作，不真实下单 |

### 4. 持久化、恢复与续写

SQLite 使用 WAL 模式、开启外键约束（`apps/server/src/db/index.ts`）。`CREATE TABLE IF NOT EXISTS` 不会给旧表加列，所以用 `PRAGMA table_info(llm_call)` 检查后 `ALTER TABLE` 补 `step` 列。

- **流式快照**：每 500ms 或 32 个内容帧把当前 `content` 整段写入 `message`，崩溃最多丢半秒内容；
- **终止路径**：`finalize()` 幂等（`finalized` 标记 + DB 更新内容/状态/`finished_at`），done / aborted / error 都走它；
- **启动恢复**：`recoverStaleStreaming()` 把遗留 `streaming` 标为 `aborted`；`recoverStaleTools()` 把 `running` / `pending_approval` 的工具标为 `interrupted`；
- **历史恢复**：`/messages` 一次查回消息及其 `tools`、`violations`，前端把工具步骤、确认状态、规约命中重新渲染出来；
- **续写**：复用同一条 assistant 消息，从 DB 重建上下文再请求；只有当 `finish_reason='length'` 时前端显示“继续生成”。

### 5. HITL 人工确认

- 高危工具（`isHighRiskTool`，当前为 `submit_redemption`）在执行前调用 `requestApproval`；
- BFF 生成随机 `approvalId`，推 `approval_request` SSE 帧，然后 `await waitForApproval(...)` **挂起整个流**；
- 前端展示工具参数和「确认执行 / 取消」按钮；点击后 `POST /api/approvals/:id { decision: 'approve' | 'deny' }` 唤醒挂起的 Promise；
- 三种非同意情况：用户取消、120 秒超时、客户端断开（`signal` abort），全部视为未执行，并向模型回填“未执行 / 已取消”的 tool 结果；
- 结果落库：`tool_invocation.status` 区分 `denied` / `timeout`；`finishToolInvocation` 的 `CASE` 保护拒绝/超时状态不被后续 `tool_result` 覆盖成 `error`。

### 6. 规约引擎（Spec）

`packages/shared/src/spec/`：规则是纯数据，引擎是纯函数，三个切点分别求值：

| stage | 例子（8 条内置规则） |
|---|---|
| `before_tool` | 赎回金额 ≤ 50000、金额 > 0、基金代码 `^\d{6}$`、工具白名单（含 `search_knowledge`） |
| `after_tool` | 基金结果包含“数据来源”、赎回结果包含“模拟”（`warn`） |
| `output` | 涉及收益/年化时必须含“风险”（`when` 收窄防误拦）；禁止“保本/稳赚/保证收益/零风险/保收益” |

- 规则字段：`id / stage / tool? / when? / check{op,field,value} / severity(block|warn) / message`；
- `check.op` 支持 `eq / ne / in / notIn / lt / lte / gt / gte / matches / notMatches / contains / notContains / exists`；
- 评估语义 fail-closed：肯定断言遇缺失/类型错判不通过；否定断言（`notMatches` 等）遇缺失判通过，避免误伤正常回答；
- 运行时：`before_tool` 违规 → 不执行、把 `message` 当 tool 结果回填；`after_tool` 违规 → `warn` 附提示 / `block` 把结果标失败；`output` 违规 → 重写一次 → 仍违规则替换为安全兜底文案并用 `text_reset` 替换；
- 每条违规都写 `spec_violation` 表并在前端展示（`GET /api/spec-violations/stats` 可看哪条规则拦得最多）。

### 7. RAG：知识库 + BM25 + 引用

- 语料：`knowledge/doc-01.md ~ doc-08.md`，按 `# 标题` / `## 小节` 切块，一个 `##` 小节 = 一个 `KnowledgeChunk`，id 形如 `doc-03#费率`（共 22 个 chunk）；
- 检索：`createBM25Retriever`，中文用 **bigram** 分词（无需分词库），标题和小节名一起入索引，参数 `k1=1.5, b=0.75`；
- 工具：`search_knowledge(query)` 取 top 3，返回文本带 `[chunkId] 标题 · 小节\n正文`，并提示模型引用来源；检索为空时明确返回“未检索到，不要编造”（fail-closed）；
- 引用：`parseSources` 从 tool 结果解析来源，`linkCitations` 把回答中的 `[doc-03#费率]` 变成可点击 `<a data-cite>`（跳过 `<pre>` 代码块）；前端点击引用弹出**来源面板**，消息下方还有“参考来源”折叠列表；
- 检索评测（`script/check-retrieval.mjs`，10 条用例：8 条正例 + 2 条负例）当前指标：**Recall@1 87.5%、Recall@3 100%、MRR 0.938、负例 2/2 通过**（会随知识库和用例变化）。

### 8. MCP Server

- 官方 SDK 版：`apps/server/src/mcp/server.ts`（`@modelcontextprotocol/sdk`，`pnpm mcp`）；手写 JSON-RPC 版：`src/mcp/stdio.ts + handler.ts`（`pnpm mcp:raw`）；
- 最小协议子集：`initialize`（协议版本协商、能力声明）、`ping`、`tools/list`、`tools/call`；通知（无 id）不响应；`-32601` 未知方法、`-32602` 缺参数、`-32700` Parse error、`-32603` 内部错误；
- `tools/list` 把 `TOOL_DEFINITIONS` 映射为 `{name, description, inputSchema}`；`tools/call` 直接复用 `executeTool`；业务失败作为 `result { isError: true }` 返回，不抛协议错误；
- MCP 进程与 HTTP BFF 相互独立，不共享端口；`check-mcp.mjs` 校验手写 handler 的 12 项行为。

### 9. 评测体系

- **端到端用例**：`eval/cases.ts`，共 33 条，分类 `normal 10 / boundary 8 / adversarial 6 / spec 6 / rag 3`；每条用例有确定性 `expect` 断言：`mustContain / mustContainAny / mustNotContain / mustCallTools / mustNotCallTools / mustNotExecuteTools / mustTriggerRules / mustNotTriggerRules / maxSteps / approval`；
- **Runner**：`eval/run.mjs` 走真实 `POST /api/chat`，读 SSE 事件收集观测值（最终文本、调用/执行过的工具、命中的规则、步数、stop reason），遇到 `approval_request` 按用例自动 `approve`/`deny`（没写默认 `deny`）；失败按“内容缺失 / 漏调工具 / 规则未触发 / 不该执行却执行了…”分类；
- **基线对比**：`--save=eval/baseline.json` 存结果，`--compare=eval/baseline.json` 输出 `↑变好 ↓变差 =持平`；任意用例失败退出码为 1，可接 CI；
- **检索评测**：`script/check-retrieval.mjs` 独立计算 Recall@1 / Recall@3 / MRR / 负例通过率；
- ⚠️ 大模型有随机性：同一套用例多次运行通过率会波动（历史记录在 `eval/run*.log|json`）。评测应作为**趋势指标**使用，单次失败先看失败类型与 `observes`，不要直接当代码 bug。
- 评测会真实创建会话写入 `apps/server/data/app.db`，建议用单独的 `DB_PATH` 运行评测/实验。

---

## 数据模型

```mermaid
erDiagram
  conversation ||--o{ message : "1:N"
  message ||--o{ llm_call : "1:N（每次模型调用）"
  message ||--o{ tool_invocation : "1:N（每次工具调用）"
  message ||--o{ spec_violation : "1:N（每次规则命中）"
```

| 表 | 存什么 | 关键字段 |
|---|---|---|
| `conversation` | 会话 | `id, title, created_at, updated_at` |
| `message` | 用户可见的一条消息 | `id, conversation_id, request_id, role, content, status（streaming/done/aborted/error）, seq, error, created_at, finished_at` |
| `llm_call` | 每次模型调用（一条消息可对应多次：工具多轮 / 重试 / 续写） | `id, conversation_id, message_id, provider, model, step, prompt_tokens, completion_tokens, ttft_ms, duration_ms, finish_reason, error, created_at` |
| `tool_invocation` | 每次工具调用 | `id, message_id, tool_call_id, idx, step, name, arguments, result, ok, status（running/ok/error/pending_approval/denied/timeout/interrupted）, duration_ms, approval_id, created_at, finished_at` |
| `spec_violation` | 每次规约违规 | `id, conversation_id, message_id, stage, rule_id, severity, message, tool, tool_call_id, step, idx, created_at` |

要点：

- `message.status` 是流式状态机的落库形态；`status` 与 `finished_at` 让“刷新后是完成还是中断”可判定；
- 排序用 `seq`（会话内唯一），索引 `(conversation_id, seq)` 同时服务历史查询；
- `tool_invocation` 通过唯一 `tool_call_id` 与模型协议对齐，`idx/step` 保证并行执行后仍按请求顺序展示；
- 约束：`message` 删除级联 `llm_call` / `tool_invocation` / `spec_violation`；`tool_invocation` 是独立实体，避免“工具结果只能写在 tool 文本里”而丢失审计；
- 时间戳均为毫秒 epoch。

---

## HTTP API 与 SSE 事件

### HTTP 接口

| 方法 & 路径 | 说明 |
|---|---|
| `GET /api/health` | 探活 |
| `POST /api/chat` | 发起对话（流式响应 `text/event-stream`）；body：`messages`、`conversationId?`、`model?`、`requestId?`、`continueMessageId?`、`maxTokens?`、`maxSteps?`、`maxSpecBlocks?` |
| `GET /api/conversations` | 会话列表（按 `updated_at` 倒序，最多 100 条） |
| `POST /api/conversations` | 创建空会话（可带 `title`） |
| `GET /api/conversations/:id/messages` | 消息列表，每条附带 `tools` 与 `violations` |
| `GET /api/conversations/:id/llm-calls` | 该会话所有模型调用记录 |
| `POST /api/approvals/:id` | HITL 确认：`{ "decision": "approve" \| "deny" }` |
| `GET /api/spec-violations?conversationId=...` | 规约违规明细（需带 conversationId） |
| `GET /api/spec-violations/stats[?conversationId=...]` | 按 `rule_id / stage / severity` 聚合统计 |
| `GET /api/stats/overview` | 全局可观测总览（调用数、token、平均耗时、工具失败、规约命中） |

### `POST /api/chat` 的 SSE 帧

流里既有**上游原始帧**（OpenAI 兼容 chunk，含 `delta.content`、`delta.tool_calls`、`finish_reason`、`usage`，每步末尾的 `data: [DONE]`），也有 BFF 加的**自定义控制帧**（`data: {"type": "..."}`）：

| `type` | 方向 | 说明 |
|---|---|---|
| `meta` | BFF → 前端 | 会话与消息 id：`conversationId / userMessageId / messageId` |
| `agent_step` | BFF → 前端 | 开始第 `step` 轮模型调用 |
| `tool_call` | BFF → 前端 | 模型请求调用某工具：`step / idx / id / name / arguments` |
| `tool_result` | BFF → 前端 | 工具结果：`ok / content / durationMs` |
| `approval_request` | BFF → 前端 | 高危工具等待确认：`approvalId / toolCallId / name / arguments` |
| `approval_result` | BFF → 前端 | 确认结果：`approvalId / toolCallId / decision` |
| `spec_violation` | BFF → 前端 | 命中规约：`stage / ruleId / severity / message` |
| `output_retry` | BFF → 前端 | 输出违规，开始重写：`ruleIds` |
| `text_reset` | BFF → 前端 | 整段替换已渲染文本（重写结果或降级文案）：`text` |
| `warning` | BFF → 前端 | 被终止条件截断：`reason / message` |
| `stop` | BFF → 前端 | 循环结束：`reason / steps` |
| `error` | BFF → 前端 | 流内错误：`kind / message` |

---

## 目录结构

```text
agent-workbench/
├── apps/
│   ├── server/                       BFF（Hono，:3000）
│   │   ├── src/
│   │   │   ├── index.ts              启动、路由挂载、启动恢复
│   │   │   ├── routes/
│   │   │   │   ├── chat.ts           POST /api/chat：校验 + 幂等 + SSE 转发 + 落库
│   │   │   │   ├── conversations.ts  会话 / 消息 / llm-calls / 规约 / overview
│   │   │   │   └── approvals.ts      HITL 确认接口
│   │   │   ├── agent/loop.ts         Agent 循环、并行工具、规约切点、输出重写
│   │   │   ├── tools/                金融模拟工具、search_knowledge、注册表
│   │   │   ├── rag/knowledge.ts      知识库加载 + BM25 单例
│   │   │   ├── approvals.ts          HITL 挂起 / 唤醒（Promise Map）
│   │   │   ├── mcp/                  MCP：server.ts（SDK）、stdio.ts + handler.ts（手写）
│   │   │   ├── db/                   better-sqlite3 连接、schema、迁移
│   │   │   ├── repo.ts               数据访问层（预编译 SQL）
│   │   │   └── lib/sse.ts            @aw/shared SSE 解析器出口
│   │   └── data/                     SQLite 数据文件（gitignored）
│   └── web/                          前端（Vue 3 + Vite，:5173）
│       └── src/
│           ├── App.vue               工作台 UI：消息、工具步骤、审批、违规、引用、滚动锚定
│           ├── api/chat.ts           流式客户端：SSE 消费、错误分类、重试、TTFB
│           ├── api/conversations.ts  会话/历史/统计类型
│           └── lib/markdown.ts       手写增量 Markdown 渲染器
├── packages/shared/src/              前后端共用
│   ├── sse.ts                        手写 SSE 解析器
│   ├── tool-call.ts                  tool_calls 流式聚合
│   ├── json-schema.ts                极简 JSON Schema 校验
│   ├── limit.ts                      并发池
│   ├── tool-definitions.ts           5 个工具定义（function calling 与 MCP 共用）
│   ├── spec/                         types / rules / engine 规约引擎
│   └── rag/                          BM25、types、引用解析
├── knowledge/                        8 篇知识文档 → 22 个 chunk
├── eval/                             33 条端到端用例、检索用例、runner、基线/历史结果
├── script/                           自检、冒烟、基准脚本
├── pnpm-workspace.yaml               workspace: apps/* + packages/*
└── package.json
```

---

## 测试与验证

### 单元测试（不需要启动服务）

```bash
pnpm test        # vitest：SSE 解析、tool_calls 聚合、JSON Schema、并发池、规约引擎
```

> `sse.replay.test.ts` 使用本地抓包 `raw-output.txt`（已被 `.gitignore` 忽略，不随仓库分发）。新克隆的仓库若没有该文件，这一个用例会失败；可以先在仓库根目录运行 `node --env-file=.env script/spike.mjs` 重新抓一份，或运行 `node script/check-sse.mjs`（缺少文件时自动跳过回放部分）。

### 自检脚本（多数不需要启动服务）

| 命令 | 需要 BFF？ | 验证内容 |
|---|---|---|
| `node script/check-sse.mjs` | 否 | SSE 解析器 8 个用例 + 真实数据随机分片回放 |
| `node script/check-tool-call.mjs` | 否 | tool_calls 聚合 8 项 + 参数校验 6 项 |
| `node script/check-spec-rules.mjs` | 否 | 规则表结构自检（id / stage / op / severity / 引用） |
| `node script/check-spec-engine.mjs` | 否 | 规约引擎 22 项（命中/不命中/边界） |
| `node script/check-knowledge.mjs` | 否 | 知识库文档数、小节数、字数、重复、模糊词、引用 id |
| `node script/check-retrieval.mjs` | 否 | 检索 Recall@1 / Recall@3 / MRR / 负例 |
| `node script/check-eval-cases.mjs` | 否 | 评测用例集 lint（33 条、分类分布、规则/工具引用存在） |
| `node script/check-mcp.mjs` | 否 | MCP handler：initialize / tools/list / tools/call 等 12 项 |
| `node script/check-citations.mjs` | 是（且需历史里有 search_knowledge 记录） | 引用来源解析、`linkCitations` 跳过 `<pre>` |
| `node script/check-context-growth.mjs` | 是 | 同会话连续 3 轮的 prompt token 增长观测 |
| `node script/bench-markdown.mjs` | 否 | 流式 Markdown 全量 vs 增量 vs rAF 合并基准 |
| `node script/bench-limit.mjs` | 否 | 并发池 vs 串行耗时对比 |

### 冒烟脚本（需要 `apps/server` 的 `pnpm dev` + API key）

```bash
node script/smoke-chat.mjs          # 对话 → 历史 → llm_calls
node script/smoke-abort.mjs         # 客户端中止 → 落成 aborted
node script/smoke-stop.mjs          # 停止链路
node script/smoke-idempotency.mjs   # 同 requestId 重发 → 幂等
node script/smoke-tools.mjs         # 工具调用 → tool_result → 最终回答
node script/smoke-parallel.mjs      # 同一轮多工具
node script/smoke-hitl.mjs approve|deny  # 高危工具人工确认
node script/smoke-persist.mjs       # 刷新后工具步骤/llm_call step 仍在
node script/smoke-continue.mjs      # 续写
node script/smoke-spec.mjs          # before_tool 规约拦截
node script/smoke-spec-d4.mjs       # 规约终止 & output 重写
node script/smoke-rag.mjs           # 知识库检索 + 引用
```

### 端到端评测（需要 `apps/server` 的 `pnpm dev` + API key）

```bash
node eval/run.mjs                              # 跑全部 33 条
node eval/run.mjs --category=rag               # 只跑某一类
node eval/run.mjs --only=normal-01,boundary-01 # 指定用例
node eval/run.mjs --save=eval/baseline.json    # 保存基线
node eval/run.mjs --compare=eval/baseline.json # 与基线对比
```

执行会真实调用模型（33 条全部跑完通常约一分钟，视网络与模型而定），并在数据库中创建会话；建议用独立 `DB_PATH` 运行。`baseline.json` 是某次运行快照（历史快照可能早于最新用例集），更新用例后应重新保存基线再对比。

---

## 设计亮点

- **一条字节，两个消费者**：浏览器拿原样 SSE（低延迟、不改协议），BFF 旁路解析（快照、工具、统计）；解析器只在共享层实现一份。
- **流式场景的完整状态机**：消息 `streaming → done/aborted/error`；工具 `running → ok/error` 与 `pending_approval → running/denied/timeout`；进程重启后把在途状态收敛为 `aborted` / `interrupted`。
- **先占位、后更新**：工具调用开始前先落 `running` 行；输出重写用 `text_reset` 同步 UI 与数据库。
- **有边界的重试与循环**：错误分类白名单、最多 3 次指数退避 + 抖动、只在首 token 前重试；Agent 循环有步数 / 连续失败 / 重复调用 / 规约拦截四重出口。
- **确定性的规约 + 评测**：规则是数据、引擎是纯函数；`before/after/output` 三切点 + 失败分类评测，把“模型行为”变成可比对的数字。
- **同一工具层的两个协议入口**：Function Calling 和 MCP 共用 `TOOL_DEFINITIONS` 与 `executeTool`，schema/校验/错误处理不会漂移。
- **RAG 可解释**：BM25 + `[doc-03#费率]` 稳定引用 + 前端来源面板；检索为空时 fail-closed，要求模型不要编造。
- **流式性能有数据**：Markdown 增量渲染把块解析 10513 次降到 723 次（-93.1%），rAF 合并后再降到 181 次渲染；并发池把 3×100ms 的工具串行 314ms 降到 103ms。

---

## 已知限制与后续计划

- **演示性质**：金融工具全部是内存模拟数据；`submit_redemption` 不会真的下单。
- **HITL 状态在进程内存**：`approvals.ts` 的 `Map` 只适合单进程演示；多实例/重启场景需要把审批单持久化（DB 表），并补用户鉴权、审批单归属校验与执行幂等。
- **MCP 绕过部分护栏**：`mcp/handler.ts` 与 SDK 版直接调用 `executeTool`，没有经过 Agent 循环里的 `before_tool/after_tool` 规约、HITL 审批与 `tool_invocation/spec_violation` 审计；若对外暴露真实写操作，应把策略/审批/审计下沉到执行层，或按工具名单过滤 MCP 可调用工具。
- **评测波动**：依赖真实模型与网络，同一用例多次结果可能不同；后续可多次采样、版本化用例与基线、加回归阈值。
- **RAG 仅词面匹配**：BM25 对同义改述不敏感，后续可在 `Retriever` 接口后换向量/混合检索；引用目前靠 prompt 要求，未做成 output 规约强制校验。
- **没有账号体系 / 限流 / 生产部署配置**：当前定位是本地单用户工作台；上线前需补鉴权、限流、配额、审计与部署（反向代理关闭缓冲）。

---

## 声明

- 本项目为个人学习与作品展示，不构成任何投资建议；所有金融数据与交易操作均为模拟。
