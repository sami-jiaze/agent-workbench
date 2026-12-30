/**
 * 引用解析与渲染辅助。
 *
 * 工具返回的文本格式约定：
 *   [doc-03#赎回费阶梯] 基金费率说明 · 赎回费阶梯
 *   正文……
 *
 * - parseSources：把 tool_result 的文本解析成 id → {title, text}
 * - linkCitations：把回答里的 [doc-xx#小节] 变成可点击的 <a data-cite="...">
 */

export interface CitationSource {
  id: string;
  title: string;
  text: string;
}

const BLOCK_RE = /^\[([^\]]+)\]\s*(.*)\n([\s\S]+)$/;

/** 从 search_knowledge 的返回文本里解析出引用来源 */
export function parseSources(content: string): Record<string, CitationSource> {
  const out: Record<string, CitationSource> = {};
  if (!content) return out;

  for (const block of content.split(/\n{2,}/)) {
    const m = BLOCK_RE.exec(block.trim());
    if (!m) continue;
    out[m[1]] = { id: m[1], title: m[2].trim(), text: m[3].trim() };
  }
  return out;
}

/**
 * 只能在"文本部分"替换（跳过 <pre> / <code> 内容），
 * 否则代码块里的 [xxx#yyy] 也会被误变成链接。
 */
export function linkCitations(html: string): string {
  return html
    .split(/(<pre[\s\S]*?<\/pre>)/g)
    .map((part, i) => {
      if (i % 2 === 1) return part; // 奇数段是 <pre> 块，跳过
      return part.replace(
        /\[([a-z0-9_-]+#[^\]<>\s]+)\]/gi,
        '<a class="cite" data-cite="$1">[$1]</a>',
      );
    })
    .join('');
}

/** 从回答文本中提取引用 id（评测/统计用） */
export function extractCitationIds(text: string): string[] {
  const ids = new Set<string>();
  const re = /\[([a-z0-9_-]+#[^\]\s]+)\]/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) ids.add(m[1]);
  return [...ids];
}
