-- 会话
CREATE TABLE IF NOT EXISTS conversation (
  id         TEXT PRIMARY KEY,
  title      TEXT NOT NULL DEFAULT '新会话',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

-- 消息：用户看到的那一条
CREATE TABLE IF NOT EXISTS message (
  id              TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES conversation(id) ON DELETE CASCADE,
  -- 客户端传入的幂等键 用来识别超时重发 用户手抖重发，避免重复落库、重复计费
  request_id      TEXT,
  role            TEXT NOT NULL,
  content         TEXT NOT NULL DEFAULT '',
  status          TEXT NOT NULL DEFAULT 'done',
  -- 每个会话从 1 开始，单调递增
  seq             INTEGER NOT NULL,
  error           TEXT,
  created_at      INTEGER NOT NULL,
  finished_at     INTEGER
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_message_conv_seq
  ON message (conversation_id, seq);

CREATE INDEX IF NOT EXISTS idx_message_request
  ON message (request_id);

-- 一次模型调用：一条 message 可能对应多次（重试 / 继续生成 / 工具多轮）
CREATE TABLE IF NOT EXISTS llm_call (
  id                TEXT PRIMARY KEY,
  conversation_id   TEXT NOT NULL,
  message_id        TEXT NOT NULL REFERENCES message(id) ON DELETE CASCADE,
  provider          TEXT NOT NULL,
  model             TEXT NOT NULL,
  prompt_tokens     INTEGER,
  completion_tokens INTEGER,
  ttft_ms           INTEGER,
  duration_ms       INTEGER,
  finish_reason     TEXT,
  error             TEXT,
  created_at        INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_llm_call_msg ON llm_call (message_id);

-- 一次工具调用：一条 assistant 消息可能对应 N 次（多工具 / 多轮 / 重试）
CREATE TABLE IF NOT EXISTS tool_invocation (
  id            TEXT PRIMARY KEY,
  message_id    TEXT NOT NULL REFERENCES message(id) ON DELETE CASCADE,
  tool_call_id  TEXT NOT NULL,
  idx           INTEGER NOT NULL,      -- 同一轮里的顺序
  step          INTEGER NOT NULL,      -- 第几轮 Agent 循环
  name          TEXT NOT NULL,
  arguments     TEXT NOT NULL,         -- 模型给的原始 JSON 字符串（保留原文，审计用）
  result        TEXT,
  ok            INTEGER,               -- NULL=未结束 / 1=成功 / 0=失败
  status        TEXT NOT NULL,         -- running|ok|error|denied|timeout|interrupted
  duration_ms   INTEGER,
  approval_id   TEXT,
  created_at    INTEGER NOT NULL,
  finished_at   INTEGER
);

CREATE INDEX IF NOT EXISTS idx_tool_msg
  ON tool_invocation (message_id, step, idx);

CREATE UNIQUE INDEX IF NOT EXISTS idx_tool_call_id
  ON tool_invocation (tool_call_id);

-- 规约违规记录：哪条规则、在哪个切点、拦了什么
CREATE TABLE IF NOT EXISTS spec_violation (
  id              TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL,
  message_id      TEXT NOT NULL REFERENCES message(id) ON DELETE CASCADE,
  stage           TEXT NOT NULL,       -- before_tool | after_tool | output
  rule_id         TEXT NOT NULL,
  severity        TEXT NOT NULL,       -- block | warn
  message         TEXT NOT NULL,
  tool            TEXT,
  tool_call_id    TEXT,
  step            INTEGER,
  idx             INTEGER,
  created_at      INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_spec_violation_msg
  ON spec_violation (message_id);

CREATE INDEX IF NOT EXISTS idx_spec_violation_conv
  ON spec_violation (conversation_id, created_at);
