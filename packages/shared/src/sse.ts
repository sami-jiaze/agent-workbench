/**
 * SSE（Server-Sent Events）流式解析器
 *
 * 设计要点：
 * 1. 入参是 Uint8Array 而不是 string —— 解码必须在解析器内部完成，
 *    这样才能用一个有状态的 TextDecoder 处理"多字节字符被网络切分"的问题。
 * 2. push 返回数组 —— 一次 read() 可能读到 0 个、1 个或多个完整事件（粘包）。
 * 3. buffer 放在闭包里 —— 没读完的半截必须留到下一次 push（半包）。
 */

export type SSEEvent = { event: string; data: string; id?: string };

export interface SSEParser {
  /** 喂一段字节，返回其中解析出的完整事件（0 个或多个） */
  push(chunk: Uint8Array): SSEEvent[];
  /** 流结束时调用，处理 buffer 里残留的一个事件 */
  flush(): SSEEvent[];
}

/** 事件分隔：空行。规范允许 CRLF / LF / CR 三种换行混用 */
const EVENT_SEPARATOR = /\r?\n\r?\n/;
const LINE_BREAK = /\r?\n/;

export function createSSEParser(): SSEParser {
  let buffer = '';
  // 有状态的解码器：不完整的 UTF-8 序列会被它留在内部，等下一段字节补上。
  // 每次 push 都 new TextDecoder() 就会失忆，中文必然偶发乱码。
  const decoder = new TextDecoder('utf-8');

  /** 把"一个完整事件块"解析成对象；没有 data 字段的块（纯心跳）返回 null */
  function parseBlock(block: string): SSEEvent | null {
    if (block === '') return null;

    let event = 'message';
    let id: string | undefined;
    const dataLines: string[] = [];

    for (const line of block.split(LINE_BREAK)) {
      // 空行（连续分隔符产生的空块）直接跳过
      if (line === '') continue;
      // ':' 开头是注释，通常用于心跳，客户端必须忽略
      if (line.startsWith(':')) continue;

      const colon = line.indexOf(':');
      const field = colon === -1 ? line : line.slice(0, colon);
      let value = colon === -1 ? '' : line.slice(colon + 1);

      // 规范原文是 "remove a single leading space"，不是 trim()。
      // 用 trim 会吞掉 content 里合法且有意义的缩进（Markdown 缩进代码块就靠它）。
      if (value.startsWith(' ')) value = value.slice(1);

      if (field === 'data') dataLines.push(value);
      else if (field === 'event') event = value;
      else if (field === 'id') id = value;
      // retry 等其他字段本项目用不到，忽略即可
    }

    // 没有 data 的事件不往外抛（否则心跳会把调用方污染成空消息）
    if (dataLines.length === 0) return null;

    const result: SSEEvent = { event, data: dataLines.join('\n') };
    if (id !== undefined) result.id = id;
    return result;
  }

  return {
    push(chunk: Uint8Array): SSEEvent[] {
      // stream: true —— 告诉解码器"还有后续字节，不完整的字符先别吐成 �"
      buffer += decoder.decode(chunk, { stream: true });

      const events: SSEEvent[] = [];

      // 必须是循环：一次 read 可能带回多个事件（粘包）
      for (;;) {
        const match = EVENT_SEPARATOR.exec(buffer);
        if (!match) break;

        // match.index 匹配文本在原字符串中的起始下标
        const block = buffer.slice(0, match.index);
        // 切掉的这部分要还回去 —— 少这一行就是半包 bug
        buffer = buffer.slice(match.index + match[0].length);

        const evt = parseBlock(block);
        if (evt) events.push(evt);
      }

      return events;
    },

    flush(): SSEEvent[] {
      // `decoder.decode()` 不传任何参数 = 「没有新字节要喂了,把内部攒着的残留字节收尾吐出来」。
      // 冲掉解码器里可能残留的不完整字节（正常结束不会有，异常断流时才出现）
      buffer += decoder.decode();

      const rest = buffer;
      buffer = ''; // 保证幂等：连续调两次 flush 不该产出两次

      if (rest === '') return [];
      const evt = parseBlock(rest);
      return evt ? [evt] : [];
    },
  };
}
