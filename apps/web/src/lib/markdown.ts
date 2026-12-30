/**
 * 极简 Markdown 渲染器 + 流式增量渲染器。
 *
 * 为什么自己写而不直接用 marked：
 * 1. 这里要解决的核心问题是"**增量渲染**"，库只暴露一个 `render(全文)`，
 *    每帧全量重算，正是我们要优化的东西。
 * 2. 自己写才能把"块级缓存"这件事讲清楚。
 *
 * 生产项目直接换 marked / markdown-it：把 renderBlock 的实现替换掉，
 * createIncrementalRenderer 的缓存策略可以原样保留（这是真正的价值所在）。
 */

// 原始 markdown 块 ──escapeHtml──▶ 安全的纯文本 ──(仅 final) highlightCode──▶ 只含"我们自己插入的 span"的 HTML


const ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

// 输入: <img src=x onerror="alert(1)"> & 'a'
// 输出: &lt;img src=x onerror=&quot;alert(1)&quot; &amp; &#39;a&#39;
export function escapeHtml(input: string): string {
  return input.replace(/[&<>"']/g, (ch) => ESCAPES[ch] ?? ch);
}

/** 生成中代码块可能没闭合：渲染前补一个收尾（**只用于渲染，不改原文**） */
export function padFences(markdown: string): string {
  const fences = (markdown.match(/^\s*```/gm) ?? []).length;
  return fences % 2 === 1 ? `${markdown}\n\`\`\`` : markdown;
}

/**
 * 按空行切块，但**跳过代码块内部的空行**。
 *
 * 这是最容易写错的一步：直接 `text.split('\n\n')` 会把带空行的代码块劈成两半，
 * 渲染出两个残破的代码框。
 */
export function splitBlocks(text: string): string[] {
  const lines = text.split('\n');
  const blocks: string[] = [];
  let current: string[] = [];
  let inFence = false;

  for (const line of lines) {
    // 匹配行首可能带有空白、后面紧跟三个反引号
    // 解析md代码块
    if (/^\s*```/.test(line)) inFence = !inFence;

    if (!inFence && line.trim() === '') {
      if (current.length > 0) {
        blocks.push(current.join('\n'));
        current = [];
      }
      continue;
    }
    current.push(line);
  }
  if (current.length > 0) blocks.push(current.join('\n'));
  return blocks;
}

const KEYWORD_RE =
  /\b(const|let|var|function|return|if|else|for|while|class|new|await|async|import|export|from|try|catch|finally|throw|typeof|instanceof|interface|type|extends|implements|null|undefined|true|false)\b/g;

/** 只做关键字高亮。注意：入参必须是**已经 escape 过**的文本 */
function highlightCode(escapedCode: string, lang: string): string {
  if (!/^(js|jsx|ts|tsx|javascript|typescript)$/i.test(lang)) return escapedCode;
  return escapedCode.replace(KEYWORD_RE, '<span class="tok-kw">$1</span>');
}

function renderInline(text: string): string {
  return (
    text
      // 行内代码先占位，避免里面的 * 被当成强调
      .replace(/`([^`]+)`/g, '<code class="inline">$1</code>')
      // 加粗要在斜体之前，否则 **a** 会被斜体先吃掉一层
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
      .replace(/(^|[^*])\*([^*]+)\*/g, '$1<em>$2</em>')
  );
}

/**
 * 渲染一个块。
 * @param opts.final 流式结束才算 true —— 结束后才做语法高亮
 */
export function renderBlock(raw: string, opts: { final?: boolean } = {}): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';

  // 代码块
  const fence = /^\s*```([\w-]*)\n?([\s\S]*?)\n?\s*```?\s*$/.exec(padFences(trimmed));
  if (fence) {
    const lang = fence[1] || 'text';
    const code = fence[2] ?? '';
    const body = opts.final
      ? highlightCode(escapeHtml(code), lang)
      : escapeHtml(code); // 生成中不高亮：省掉每帧一次高亮，且残缺代码高亮结果会跳
    return `<pre class="code" data-lang="${escapeHtml(lang)}"><code>${body}</code></pre>`;
  }

  // 标题
  const heading = /^(#{1,6})\s+(.*)$/.exec(trimmed);
  if (heading) {
    const level = heading[1].length;
    return `<h${level}>${renderInline(escapeHtml(heading[2]))}</h${level}>`;
  }

  // 无序列表
  if (/^[-*]\s+/.test(trimmed)) {
    const items = trimmed
      .split('\n')
      .filter((l) => /^[-*]\s+/.test(l))
      .map((l) => `<li>${renderInline(escapeHtml(l.replace(/^[-*]\s+/, '')))}</li>`)
      .join('');
    return `<ul>${items}</ul>`;
  }

  // 有序列表
  if (/^\d+\.\s+/.test(trimmed)) {
    const items = trimmed
      .split('\n')
      .filter((l) => /^\d+\.\s+/.test(l))
      .map((l) => `<li>${renderInline(escapeHtml(l.replace(/^\d+\.\s+/, '')))}</li>`)
      .join('');
    return `<ol>${items}</ol>`;
  }

  // 引用
  if (/^>\s?/.test(trimmed)) {
    const body = trimmed
      .split('\n')
      .map((l) => l.replace(/^>\s?/, ''))
      .join('\n');
    return `<blockquote>${renderInline(escapeHtml(body))}</blockquote>`;
  }

  // 段落：块内单个换行 → <br>
  const html = trimmed
    .split('\n')
    .map((l) => renderInline(escapeHtml(l)))
    .join('<br>');
  return `<p>${html}</p>`;
}

export interface RenderResult {
  html: string;
  /** 本帧真正重新解析的块数（缓存命中则不加） */
  parsedBlocks: number;
}

/**
 * 增量渲染器：按块缓存，只重解析"还在增长的最后一块"。
 *
 * 朴素做法是每帧 `render(全文)`：文本越长、帧数越多，成本是平方级上升。
 * 这里把已完成块缓存起来，帧成本降到"一个块"的量级。
 */
export function createIncrementalRenderer() {
  let cache: Array<{ raw: string; html: string }> = [];

  return {
    render(full: string, opts: { final?: boolean } = {}): RenderResult {
      // 流式结束时整段重渲染一次：因为流式期间缓存的块都是"未高亮"版本，
      // 只重算变化的块会漏掉高亮。这一次性全量解析是可以接受的开销。
      if (opts.final) cache = [];

      const blocks = splitBlocks(full);
      const html: string[] = [];
      let parsedBlocks = 0;

      for (let i = 0; i < blocks.length; i++) {
        const raw = blocks[i];
        const isLast = i === blocks.length - 1;
        const cached = cache[i];

        // 最后一块还在增长，必须重算；其余块命中缓存
        const canReuse = cached && cached.raw === raw && !(isLast && !opts.final);
        if (canReuse) {
          html.push(cached.html);
          continue;
        }

        const rendered = renderBlock(raw, opts);
        cache[i] = { raw, html: rendered };
        // 量化优化的效果
        parsedBlocks++;
        html.push(rendered);
      }

      cache.length = blocks.length;
      return { html: html.join('\n'), parsedBlocks };
    },

    reset() {
      cache = [];
    },
  };
}
