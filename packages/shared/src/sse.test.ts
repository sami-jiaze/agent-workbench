import { describe, it, expect } from "vitest";
import { createSSEParser } from "./sse";

const enc = (s: string) => new TextEncoder().encode(s);

describe("SSE 解析器", () => {
  it("1. 单个完整事件", () => {
    const p = createSSEParser();
    expect(p.push(enc('data: {"a":1}\n\n'))).toEqual([
      { event: "message", data: '{"a":1}' },
    ]);
  });

  it("2. 半包：一个事件被拆成两次 push", () => {
    const p = createSSEParser();
    expect(p.push(enc('data: {"a":'))).toEqual([]); // ← 关键：这里必须是空数组
    expect(p.push(enc("1}\n\n"))).toEqual([
      { event: "message", data: '{"a":1}' },
    ]);
  });

  it("3. 粘包：一次 push 里有两个事件", () => {
    const p = createSSEParser();
    expect(p.push(enc("data: 1\n\ndata: 2\n\n"))).toEqual([
      { event: "message", data: "1" },
      { event: "message", data: "2" },
    ]);
  });

  it("4. CRLF 换行", () => {
    const p = createSSEParser();
    expect(p.push(enc("data: 1\r\n\r\n"))).toEqual([
      { event: "message", data: "1" },
    ]);
  });

  it("5. 注释/心跳行被忽略", () => {
    const p = createSSEParser();
    expect(p.push(enc(": ping\n\ndata: 1\n\n"))).toEqual([
      { event: "message", data: "1" },
    ]);
  });

  it("6. 多行 data 用 \\n 拼接", () => {
    const p = createSSEParser();
    expect(p.push(enc("data: a\ndata: b\n\n"))).toEqual([
      { event: "message", data: "a\nb" },
    ]);
  });

  it("7. 中文被 UTF-8 字节劈开", () => {
    const p = createSSEParser();
    const full = enc("data: 中\n\n"); // 中 = E4 B8 AD，占 3 字节
    const cut = 8; // 故意切在多字节字符中间
    p.push(full.slice(0, cut));
    const events = p.push(full.slice(cut));
    expect(events[0].data).toBe("中"); // 不是 '�'
  });

  it("8. flush 处理末尾残留（服务端最后一帧不带空行）", () => {
    const p = createSSEParser();
    p.push(enc("data: tail")); // 没有结尾空行
    expect(p.flush()).toEqual([{ event: "message", data: "tail" }]);
  });
});
