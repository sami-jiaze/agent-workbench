<script setup lang="ts">
import { computed, nextTick, onMounted, ref } from 'vue';
import {
  errorKindText,
  StreamError,
  streamChatWithRetry,
  type ChatMessage,
  type StreamMeta,
} from './api/chat';
import {
  getMessages,
  listConversations,
  type ConversationDto,
  type MessageStatus,
} from './api/conversations';
import { createIncrementalRenderer } from './lib/markdown';
import { linkCitations, parseSources, type CitationSource } from '@aw/shared';

/** 一次工具执行的 UI 状态（步骤流用） */
type ToolRun = {
  id: string;
  name: string;
  arguments: string;
  status: 'running' | 'ok' | 'error' | 'pending_approval' | 'denied' | 'timeout' | 'interrupted';
  result?: string;
  durationMs?: number | null;
  approvalId?: string;
};

type UIMessage = {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  status: MessageStatus;
  error: string | null;
  /** 上一次生成被长度上限截断了 → 显示"继续生成" */
  canContinue?: boolean;
  /** 渲染后的 HTML（assistant 用 v-html） */
  html?: string;
  /** 累计渲染耗时 / 次数 —— 用来证明优化有效，不是玄学 */
  renderMs?: number;
  frames?: number;
  /** 待渲染标记（rAF 合并用） */
  dirty?: boolean;
  /** 本轮回答里模型调用的工具（步骤流） */
  tools?: ToolRun[];
  /** 本轮回答触发的规约违规（审计） */
  violations?: Array<{ ruleId: string; stage: string; severity: string; message: string }>;
  /** 被终止条件截断时的原因（max_steps / duplicate_calls / ...） */
  warning?: string;
  /** 引用来源：id → {title, text}（从 search_knowledge 的返回里解析） */
  sources?: Record<string, CitationSource>;
};

/** 每条消息一个渲染器（缓存不能跨消息共享，否则块会串） */
const renderers = new Map<string, ReturnType<typeof createIncrementalRenderer>>();

function renderMessage(msg: UIMessage, final = false) {
  let renderer = renderers.get(msg.id);
  if (!renderer) {
    renderer = createIncrementalRenderer();
    renderers.set(msg.id, renderer);
  }
  const t0 = performance.now();
  msg.html = linkCitations(renderer.render(msg.content, { final }).html);
  msg.renderMs = (msg.renderMs ?? 0) + (performance.now() - t0);
  msg.frames = (msg.frames ?? 0) + 1;
}

/**
 * 帧合并：token 到达频率（几百/秒）远高于屏幕刷新率（60fps），
 * 每来一个 token 就渲染一次是纯浪费。用 rAF 合并成"一帧最多渲染一次"。
 */
let renderRaf = 0;

function scheduleRender(index: number) {
  const msg = messages.value[index];
  if (!msg) return;
  msg.dirty = true;
  if (renderRaf) return;
  renderRaf = requestAnimationFrame(() => {
    renderRaf = 0;
    for (const m of messages.value) {
      if (m.dirty) {
        m.dirty = false;
        renderMessage(m);
      }
    }
  });
}

/** 收尾：取消挂起的合并渲染，强制渲染一次（并带上 final 高亮） */
function flushRender(index: number) {
  if (renderRaf) {
    cancelAnimationFrame(renderRaf);
    renderRaf = 0;
  }
  for (const m of messages.value) m.dirty = false;
  const msg = messages.value[index];
  if (msg) renderMessage(msg, true);
}

const conversations = ref<ConversationDto[]>([]);
const currentId = ref<string | null>(null);
const messages = ref<UIMessage[]>([]);
const input = ref('');
// 待命 执行中 完成 中断 错误
const status = ref<'idle' | 'streaming' | 'done' | 'aborted' | 'error'>('idle');
const errorText = ref('');
const retryHint = ref('');
const listEl = ref<HTMLElement | null>(null);

let controller: AbortController | null = null;
let seq = 0; // 仅用于本地临时 id

const busy = computed(() => status.value === 'streaming');

const statusText = computed(() => {
  if (retryHint.value) return retryHint.value;
  switch (status.value) {
    case 'streaming':
      return '生成中…';
    case 'done':
      return '完成';
    case 'aborted':
      return '已停止';
    case 'error':
      return errorText.value || '出错了';
    default:
      return '';
  }
});

async function refreshConversations() {
  conversations.value = await listConversations();
}

/**
 * 滚动锚定。
 * 顺序是关键：**先判断"用户是不是在底部"，再改内容**。
 * 内容一改 scrollHeight 就变了，反过来判断永远是错的。
 */
const atBottom = ref(true);
let rafId = 0;

function onScroll() {
  const el = listEl.value;
  if (!el) return;
  atBottom.value = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
}

function scrollToBottom(force = false) {
  if (!force && !atBottom.value) return; // 用户在上翻 → 不抢滚动条
  cancelAnimationFrame(rafId);
  rafId = requestAnimationFrame(() => {
    const el = listEl.value;
    if (el) el.scrollTo({ top: el.scrollHeight });
  });
}

function toUI(items: Awaited<ReturnType<typeof getMessages>>): UIMessage[] {
  return items.map((m) => {
    const msg: UIMessage = {
      id: m.id,
      role: m.role === 'user' ? 'user' : 'assistant',
      content: m.content,
      status: m.status,
      error: m.error,
    };
    if (msg.role === 'assistant' && msg.content) {
      // 历史消息直接一次性渲染（不需要高亮动画，也不用缓存）
      const renderer = createIncrementalRenderer();
      msg.html = linkCitations(renderer.render(msg.content, { final: true }).html);
    }
    // 刷新后恢复步骤流：历史里的 pending_approval 早已失效，显示成超时
    if (m.role === 'assistant' && m.tools?.length) {
      msg.tools = m.tools.map((t) => ({
        id: t.id,
        name: t.name,
        arguments: t.arguments,
        status: t.status === 'pending_approval' ? 'timeout' : t.status,
        result: t.result ?? undefined,
        durationMs: t.durationMs,
      }));
      // 刷新后：从历史 tool_result 里恢复来源
      const sources: Record<string, CitationSource> = {};
      for (const t of msg.tools) {
        if (t.name === 'search_knowledge' && t.result) {
          Object.assign(sources, parseSources(t.result));
        }
      }
      if (Object.keys(sources).length) msg.sources = sources;
    }
    if (m.role === 'assistant' && m.violations?.length) {
      msg.violations = m.violations.map((v) => ({
        ruleId: v.ruleId,
        stage: v.stage,
        severity: v.severity,
        message: v.message,
      }));
    }
    return msg;
  });
}

async function selectConversation(id: string) {
  if (busy.value) return;
  currentId.value = id;
  status.value = 'idle';
  errorText.value = '';
  messages.value = toUI(await getMessages(id));
  await nextTick();
  atBottom.value = true;
  scrollToBottom(true);
}

function newConversation() {
  if (busy.value) return;
  currentId.value = null;
  messages.value = [];
  status.value = 'idle';
  errorText.value = '';
}

/**
 * 处理服务端推来的自定义事件：工具调用 / 结果 / 人工确认请求。
 * 注意：事件顺序 ≠ 调用顺序（并行的工具完成顺序不定），所以一律按 id 匹配，
 * 不要按"第几个 result 对应第几个 call"。
 */
function handleAgentEvent(index: number, event: Record<string, unknown>) {
  const msg = messages.value[index];
  if (!msg) return;
  const type = event.type;

  if (type === 'tool_call') {
    if (!msg.tools) msg.tools = [];
    msg.tools.push({
      id: String(event.id),
      name: String(event.name),
      arguments: String(event.arguments ?? ''),
      status: 'running',
    });
    return;
  }

  if (type === 'tool_result') {
    const tool = msg.tools?.find((t) => t.id === event.id);
    if (tool) {
      // 用户取消/确认超时的结果也是 ok:false，但状态已经由 approval_result 确定，
      // 不能让 tool_result 把它覆盖成普通的“失败”。
      if (tool.status !== 'denied' && tool.status !== 'timeout') {
        tool.status = event.ok ? 'ok' : 'error';
      }
      tool.result = String(event.content ?? '');
      tool.durationMs = (event.durationMs as number | null) ?? null;
    }
    // 检索结果里带 [doc-xx#小节] → 解析成来源，供引用面板使用
    if (event.name === 'search_knowledge' && event.ok) {
      const parsed = parseSources(String(event.content ?? ''));
      if (Object.keys(parsed).length) {
        msg.sources = { ...(msg.sources ?? {}), ...parsed };
      }
    }
    return;
  }

  if (type === 'approval_request') {
    const tool = msg.tools?.find((t) => t.id === event.toolCallId);
    if (tool) {
      tool.status = 'pending_approval';
      tool.approvalId = String(event.approvalId);
    }
    return;
  }

  if (type === 'approval_result') {
    const tool = msg.tools?.find((t) => t.id === event.toolCallId);
    if (tool) {
      if (event.decision === 'approve') tool.status = 'running';
      else tool.status = event.decision === 'timeout' ? 'timeout' : 'denied';
    }
    return;
  }

  if (type === 'spec_violation') {
    if (!msg.violations) msg.violations = [];
    msg.violations.push({
      ruleId: String(event.ruleId),
      stage: String(event.stage),
      severity: String(event.severity),
      message: String(event.message ?? ''),
    });
    return;
  }

  if (type === 'warning') {
    msg.warning = String(event.reason ?? '');
    return;
  }

  if (type === 'output_retry') {
    msg.warning = '输出未通过合规校验，已自动重写';
    return;
  }

  if (type === 'text_reset') {
    // 服务端整段替换（output 违规重写 / 降级文案）：覆盖已渲染内容，清掉块缓存
    msg.content = String(event.text ?? '');
    renderers.get(msg.id)?.reset();
    renderMessage(msg, true);
    scrollToBottom();
  }
}

/** 前端点"确认/取消"→ 唤醒服务端挂起的流 */
async function respondApproval(approvalId: string, decision: 'approve' | 'deny') {
  await fetch(`/api/approvals/${approvalId}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ decision }),
  });
}

/** 当前打开的引用来源（点回答里的 [doc-xx#小节] 时出现） */
const activeSource = ref<{ id: string; title: string; text: string } | null>(null);

function onCitationClick(e: MouseEvent, msg: UIMessage) {
  const el = (e.target as HTMLElement | null)?.closest('a.cite') as HTMLElement | null;
  if (!el) return;
  e.preventDefault();
  const id = el.dataset.cite;
  if (!id) return;
  const src = msg.sources?.[id];
  activeSource.value = src ?? {
    id,
    title: '未找到来源',
    text: '这条引用没有对应的来源文本（可能来自历史消息或知识库已变更）。',
  };
}

async function send() {
  const text = input.value.trim();
  if (!text || busy.value) return;

  input.value = '';
  errorText.value = '';

  // 历史快照：只取这条新提问之前的内容
  const history: ChatMessage[] = messages.value
    .filter((m) => m.role === 'user' || m.role === 'assistant')
    .map((m) => ({ role: m.role, content: m.content }));

  messages.value.push({
    id: `local-u-${seq++}`,
    role: 'user',
    content: text,
    status: 'done',
    error: null,
  });

  const index = messages.value.push({
    id: `local-a-${seq++}`,
    role: 'assistant',
    content: '',
    status: 'streaming',
    error: null,
  }) - 1;

  status.value = 'streaming';
  retryHint.value = '';
  controller = new AbortController();

  try {
    await streamChatWithRetry(
      {
        messages: [...history, { role: 'user', content: text }],
        conversationId: currentId.value,
        requestId: crypto.randomUUID(),
        signal: controller.signal,
      },
      {
        onMeta: (meta: StreamMeta) => {
          // 服务端分配的 id：用真实 id 替换临时 id，后面刷新才能对上
          if (currentId.value === null) currentId.value = meta.conversationId;
          messages.value[index].id = meta.messageId;
          const userMsg = messages.value[index - 1];
          if (userMsg) userMsg.id = meta.userMessageId;
          void refreshConversations();
        },
        onDelta: (delta) => {
          // 走代理：messages.value[index] 是响应式代理，改它才会触发视图更新
          const msg = messages.value[index];
          msg.content += delta;
          scheduleRender(index); // 增量渲染 + rAF 合并成一帧一次
          scrollToBottom();
        },
        onFinish: (reason) => {
          // 结束后整段重渲染一次（唯一一次全量），把代码高亮补上
          flushRender(index);
          // 只有撞到长度上限才给"继续生成"。正常 stop 显示了，用户点了会让它啰嗦一遍。
          if (reason === 'length') {
            messages.value[index].canContinue = true;
          }
        },
        onEvent: (event) => handleAgentEvent(index, event),
      },
      {
        times: 3,
        base: 500,
        onRetry: ({ attempt, times, delay }) => {
          retryHint.value = `第 ${attempt}/${times} 次重试（${delay}ms 后）`;
        },
      },
    );
    retryHint.value = '';
    messages.value[index].status = 'done';
    status.value = 'done';
  } catch (err) {
    retryHint.value = '';
    if (err instanceof StreamError && err.kind === 'abort') {
      // 用户主动停的：不是错误，保留已生成内容
      messages.value[index].status = 'aborted';
      status.value = 'aborted';
    } else if (err instanceof StreamError && err.kind === 'duplicate') {
      // 幂等命中：这次请求服务端已经处理过了，直接把历史拉回来，不要当成失败
      const cid =
        (err.payload?.conversationId as string | undefined) ?? currentId.value;
      if (cid) {
        currentId.value = cid;
        messages.value = toUI(await getMessages(cid));
      }
      status.value = 'idle';
    } else {
      const kind = err instanceof StreamError ? err.kind : 'server';
      messages.value[index].status = 'error';
      messages.value[index].error =
        err instanceof Error ? err.message : errorKindText(kind);
      status.value = 'error';
      errorText.value = messages.value[index].error ?? '';
    }
  } finally {
    controller = null;
    void refreshConversations();
  }
}

function stop() {
  controller?.abort();
}

/**
 * 继续生成：不是"重新生成"，是往同一条 assistant 消息后面接着写。
 * - 不新增 user 消息（服务端从库里重建上下文）
 * - 必须用**新的 requestId**（这是另一次逻辑生成，复用会命中幂等返回 409）
 */
async function continueGeneration(index: number) {
  const msg = messages.value[index];
  if (!msg || msg.role !== 'assistant' || busy.value) return;
  if (msg.id.startsWith('local-')) return; // 还没拿到服务端 id，不能续写

  status.value = 'streaming';
  errorText.value = '';
  msg.status = 'streaming';
  msg.canContinue = false;
  controller = new AbortController();

  try {
    await streamChatWithRetry(
      {
        messages: [], // 续写时服务端从库里重建上下文，这里不用传
        conversationId: currentId.value,
        requestId: crypto.randomUUID(),
        continueMessageId: msg.id,
        signal: controller.signal,
      },
      {
        onDelta: (delta) => {
          const msg = messages.value[index];
          msg.content += delta;
          scheduleRender(index);
          scrollToBottom();
        },
        onFinish: (reason) => {
          flushRender(index);
          if (reason === 'length') messages.value[index].canContinue = true;
        },
        onEvent: (event) => handleAgentEvent(index, event),
      },
      { times: 3, base: 500 },
    );
    messages.value[index].status = 'done';
    status.value = 'done';
  } catch (err) {
    if (err instanceof StreamError && err.kind === 'abort') {
      messages.value[index].status = 'aborted';
      status.value = 'aborted';
    } else {
      messages.value[index].status = 'error';
      messages.value[index].error = err instanceof Error ? err.message : '续写失败';
      status.value = 'error';
      errorText.value = messages.value[index].error ?? '';
    }
  } finally {
    controller = null;
    void refreshConversations();
  }
}

function onKeydown(e: KeyboardEvent) {
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault();
    void send();
  }
}

onMounted(async () => {
  await refreshConversations();
});
</script>

<template>
  <div class="layout">
    <aside>
      <button class="new" @click="newConversation">+ 新会话</button>
      <ul>
        <li v-for="c in conversations" :key="c.id" :class="{ active: c.id === currentId }"
          @click="selectConversation(c.id)">
          {{ c.title }}
        </li>
      </ul>
    </aside>

    <main class="app">
      <header>
        <h1>Agent 对话工作台</h1>
        <span class="status" :data-status="status">{{ statusText }}</span>
      </header>

      <div ref="listEl" class="list" @scroll="onScroll">
        <p v-if="messages.length === 0" class="empty">输入点什么开始</p>
        <div v-for="(m, i) in messages" :key="m.id" class="msg" :data-role="m.role">
          <span class="role">{{ m.role === 'user' ? '我' : 'AI' }}</span>
          <pre v-if="m.role === 'user'" class="content">{{ m.content }}</pre>
          <div v-else class="md" v-html="m.html" @click="onCitationClick($event, m)"></div>
          <div v-if="m.tools?.length" class="steps">
            <div v-for="t in m.tools" :key="t.id" class="tool" :data-status="t.status">
              <span class="dot" />
              <span class="tname">{{ t.name }}</span>
              <code class="targs">{{ t.arguments }}</code>
              <span class="tstatus">
                <template v-if="t.status === 'running'">执行中…</template>
                <template v-else-if="t.status === 'ok'">✓ {{ t.durationMs ?? 0 }}ms</template>
                <template v-else-if="t.status === 'error'">✗ 失败</template>
                <template v-else-if="t.status === 'pending_approval'">等待确认</template>
                <template v-else-if="t.status === 'denied'">已取消</template>
                <template v-else-if="t.status === 'timeout'">确认超时</template>
                <template v-else-if="t.status === 'interrupted'">已中断</template>
              </span>
              <div v-if="t.status === 'pending_approval'" class="approval">
                <span class="warn">高危操作，需要你确认</span>
                <button class="approve" @click="respondApproval(t.approvalId!, 'approve')">确认执行</button>
                <button class="deny" @click="respondApproval(t.approvalId!, 'deny')">取消</button>
              </div>
              <div v-if="t.result" class="tresult">{{ t.result }}</div>
            </div>
          </div>
          <div class="meta">
            <span v-if="m.status === 'aborted'" class="tag aborted">已中断</span>
            <span v-if="m.status === 'error'" class="tag error">{{ m.error ?? '出错了' }}</span>
            <span v-if="m.warning" class="tag warning">{{ m.warning }}</span>
            <span v-if="m.violations?.length" class="tag blocked">
              规约违规 {{ m.violations.length }} 次
            </span>
            <span v-if="m.frames" class="stats">
              {{ m.frames }} 次渲染 · 累计 {{ (m.renderMs ?? 0).toFixed(1) }}ms
            </span>
          </div>
          <div v-if="m.violations?.length" class="violations">
            <div v-for="v in m.violations" :key="v.ruleId + v.stage" class="violation">
              <span class="vstage">{{ v.stage }}</span>
              <b>{{ v.ruleId }}</b>
              <span :class="v.severity === 'block' ? 'vblock' : 'vwarn'">{{ v.severity }}</span>
              <div class="vmsg">{{ v.message }}</div>
            </div>
          </div>
          <details v-if="m.sources && Object.keys(m.sources).length" class="sources">
            <summary>参考来源（{{ Object.keys(m.sources).length }}）</summary>
            <ul>
              <li v-for="s in Object.values(m.sources)" :key="s.id">
                <b>{{ s.id }}</b>
                <span class="stitle">{{ s.title }}</span>
                <p>{{ s.text }}</p>
              </li>
            </ul>
          </details>
          <button v-if="m.canContinue" class="continue" :disabled="busy" @click="continueGeneration(i)">
            输出被截断，继续生成
          </button>
        </div>
      </div>

      <button v-if="!atBottom" class="to-bottom" @click="scrollToBottom(true)">
        ↓ 回到底部
      </button>

      <div v-if="activeSource" class="source-panel">
        <button class="sp-close" @click="activeSource = null">×</button>
        <div class="sp-id">{{ activeSource.id }}</div>
        <div class="sp-title">{{ activeSource.title }}</div>
        <div class="sp-text">{{ activeSource.text }}</div>
      </div>

      <footer>
        <textarea v-model="input" :disabled="busy" placeholder="Enter 发送，Shift+Enter 换行" @keydown="onKeydown" />
        <button v-if="busy" class="stop" @click="stop">停止</button>
        <button v-else :disabled="!input.trim()" @click="send">发送</button>
      </footer>
    </main>
  </div>
</template>

<style scoped>
/* 覆盖 Vite 脚手架模板给 #app 的展示型布局（1126px 居中 + 居中文字） */
:global(#app) {
  width: 100%;
  max-width: none;
  margin: 0;
  border-inline: none;
  text-align: left;
}

.layout {
  display: flex;
  height: 100vh;
  font-family: system-ui, sans-serif;
}

aside {
  width: 200px;
  flex: 0 0 200px;
  border-right: 1px solid #e5e7eb;
  display: flex;
  flex-direction: column;
  padding: 8px;
  gap: 8px;
  overflow-y: auto;
}

aside .new {
  width: 100%;
  padding: 6px;
  border: 1px dashed #d1d5db;
  border-radius: 6px;
  background: #fff;
  cursor: pointer;
  font: inherit;
}

aside ul {
  list-style: none;
  margin: 0;
  padding: 0;
}

aside li {
  padding: 6px 8px;
  border-radius: 6px;
  cursor: pointer;
  font-size: 13px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

aside li:hover {
  background: #f3f4f6;
}

aside li.active {
  background: #e0e7ff;
}

.app {
  flex: 1;
  display: flex;
  flex-direction: column;
  min-width: 0;
  position: relative;
}

.to-bottom {
  position: absolute;
  bottom: 96px;
  left: 50%;
  transform: translateX(-50%);
  width: auto;
  padding: 4px 12px;
  font-size: 12px;
  border-radius: 999px;
  background: #111827;
  color: #fff;
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.2);
}

.continue {
  width: auto;
  margin-top: 6px;
  padding: 3px 10px;
  font-size: 12px;
  background: #fff;
  color: #2563eb;
  border: 1px solid #bfdbfe;
  border-radius: 6px;
}

header {
  display: flex;
  align-items: baseline;
  gap: 12px;
  padding: 12px 16px;
  border-bottom: 1px solid #e5e7eb;
}

header h1 {
  font-size: 16px;
  margin: 0;
}

.status {
  font-size: 12px;
  color: #6b7280;
}

.status[data-status='error'] {
  color: #dc2626;
}

.status[data-status='aborted'] {
  color: #b45309;
}

.list {
  flex: 1;
  overflow-y: auto;
  padding: 16px;
}

.empty {
  color: #9ca3af;
  text-align: center;
  margin-top: 40px;
}

.msg {
  margin-bottom: 16px;
}

.role {
  font-size: 12px;
  color: #6b7280;
}

.msg[data-role='assistant'] .role {
  color: #2563eb;
}

.content {
  white-space: pre-wrap;
  word-break: break-word;
  margin: 4px 0 0;
  font-family: inherit;
  line-height: 1.6;
}

.tag {
  display: inline-block;
  margin-top: 4px;
  font-size: 12px;
  padding: 1px 6px;
  border-radius: 4px;
}

.meta {
  display: flex;
  gap: 8px;
  align-items: center;
}
.stats {
  font-size: 11px;
  color: #9ca3af;
  margin-top: 4px;
}

/* ── 工具调用步骤流 ── */
.steps {
  margin: 8px 0;
  padding: 6px 8px;
  border-left: 2px solid #e5e7eb;
  background: #fafafa;
  border-radius: 4px;
  font-size: 12px;
}
.tool {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  padding: 3px 0;
}
.dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: #9ca3af;
}
.tool[data-status='running'] .dot {
  background: #2563eb;
}
.tool[data-status='ok'] .dot {
  background: #16a34a;
}
.tool[data-status='error'] .dot {
  background: #dc2626;
}
.tool[data-status='pending_approval'] .dot {
  background: #f59e0b;
}
.tname {
  font-weight: 600;
  color: #111827;
}
.targs {
  color: #6b7280;
  font-size: 11px;
  max-width: 320px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.tstatus {
  color: #6b7280;
  margin-left: auto;
}
.tool[data-status='ok'] .tstatus {
  color: #16a34a;
}
.tool[data-status='error'] .tstatus {
  color: #dc2626;
}
.approval {
  flex-basis: 100%;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 0 2px;
}
.warn {
  color: #b45309;
}
.approval button,
.continue {
  width: auto;
  padding: 2px 10px;
  font-size: 12px;
  border-radius: 4px;
  border: 1px solid transparent;
  cursor: pointer;
}
.approval .approve {
  background: #16a34a;
  color: #fff;
}
.approval .deny {
  background: #fff;
  color: #dc2626;
  border-color: #fca5a5;
}
.tresult {
  flex-basis: 100%;
  color: #4b5563;
  font-size: 11px;
  white-space: pre-wrap;
  padding: 2px 0 4px 12px;
}

/* v-html 的内容不在 scoped 作用域内，必须用 :deep() */
.md {
  line-height: 1.7;
  font-size: 14px;
}
.md :deep(p) {
  margin: 6px 0;
}
.md :deep(h1),
.md :deep(h2),
.md :deep(h3) {
  margin: 14px 0 6px;
  font-size: 15px;
}
.md :deep(ul),
.md :deep(ol) {
  margin: 6px 0;
  padding-left: 20px;
}
.md :deep(li) {
  margin: 2px 0;
}
.md :deep(blockquote) {
  margin: 6px 0;
  padding: 4px 10px;
  border-left: 3px solid #d1d5db;
  color: #4b5563;
  background: #f9fafb;
}
.md :deep(code.inline) {
  padding: 1px 4px;
  border-radius: 4px;
  background: #f3f4f6;
  font-size: 13px;
}
.md :deep(pre.code) {
  position: relative;
  margin: 8px 0;
  padding: 10px 12px;
  border-radius: 6px;
  background: #0f172a;
  color: #e2e8f0;
  overflow-x: auto;
  font-size: 13px;
  line-height: 1.5;
}
.md :deep(pre.code::before) {
  content: attr(data-lang);
  position: absolute;
  top: 4px;
  right: 8px;
  font-size: 10px;
  color: #64748b;
  text-transform: uppercase;
}
.md :deep(.tok-kw) {
  color: #7dd3fc;
}

.tag.aborted {
  background: #fef3c7;
  color: #b45309;
}

.tag.error {
  background: #fee2e2;
  color: #b91c1c;
}

.tag.warning {
  background: #e0e7ff;
  color: #3730a3;
}

.tag.blocked {
  background: #fee2e2;
  color: #b91c1c;
}

.violations {
  margin-top: 6px;
  padding: 6px 8px;
  border-left: 2px solid #fca5a5;
  background: #fef2f2;
  border-radius: 4px;
  font-size: 12px;
}
.violation + .violation {
  margin-top: 6px;
  padding-top: 6px;
  border-top: 1px dashed #fecaca;
}
.vstage {
  font-size: 11px;
  color: #6b7280;
  margin-right: 6px;
}
.vblock {
  color: #b91c1c;
  margin-left: 4px;
  font-size: 11px;
}
.vwarn {
  color: #b45309;
  margin-left: 4px;
  font-size: 11px;
}
.vmsg {
  color: #7f1d1d;
  margin-top: 2px;
  line-height: 1.5;
}

/* 引用角标 */
.md :deep(a.cite) {
  display: inline-block;
  padding: 0 4px;
  margin: 0 2px;
  border-radius: 4px;
  background: #eff6ff;
  color: #2563eb;
  font-size: 11px;
  cursor: pointer;
  text-decoration: none;
  border-bottom: 1px dashed #93c5fd;
}
.md :deep(a.cite:hover) {
  background: #dbeafe;
}

/* 来源列表 */
.sources {
  margin-top: 6px;
  font-size: 12px;
  color: #4b5563;
  border-left: 2px solid #bfdbfe;
  padding-left: 8px;
}
.sources summary {
  cursor: pointer;
  color: #2563eb;
}
.sources ul {
  list-style: none;
  margin: 6px 0 0;
  padding: 0;
}
.sources li {
  padding: 4px 0;
  border-top: 1px dashed #e5e7eb;
}
.sources li p {
  margin: 2px 0 0;
  color: #6b7280;
  white-space: pre-wrap;
}
.stitle {
  color: #6b7280;
  margin-left: 6px;
}

/* 引用来源面板 */
.source-panel {
  position: absolute;
  right: 16px;
  bottom: 96px;
  width: 360px;
  max-height: 50vh;
  overflow-y: auto;
  background: #fff;
  border: 1px solid #e5e7eb;
  border-radius: 8px;
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.12);
  padding: 12px;
  font-size: 12px;
  z-index: 10;
}
.sp-close {
  position: absolute;
  top: 6px;
  right: 8px;
  width: auto;
  background: transparent;
  color: #6b7280;
  border: none;
  cursor: pointer;
  font-size: 16px;
}
.sp-id {
  font-weight: 600;
  color: #2563eb;
}
.sp-title {
  color: #6b7280;
  margin: 2px 0 8px;
}
.sp-text {
  color: #374151;
  line-height: 1.6;
  white-space: pre-wrap;
}

footer {
  display: flex;
  gap: 8px;
  padding: 12px 16px;
  border-top: 1px solid #e5e7eb;
}

textarea {
  flex: 1;
  height: 64px;
  resize: none;
  padding: 8px;
  font: inherit;
  border: 1px solid #d1d5db;
  border-radius: 6px;
}

button {
  width: 72px;
  border: none;
  border-radius: 6px;
  background: #2563eb;
  color: #fff;
  font: inherit;
  cursor: pointer;
}

button.stop {
  background: #dc2626;
}

button:disabled {
  background: #9ca3af;
  cursor: not-allowed;
}
</style>
