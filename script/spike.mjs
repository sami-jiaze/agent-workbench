// # node --env-file=.env script/spike.mjs

const res = await fetch("https://api.deepseek.com/chat/completions", {
  method: "POST",
  headers: {
    "Content-Type": "application/json",
    Authorization: `Bearer ${process.env.DEEPSEEK_API_KEY}`,
  },
  body: JSON.stringify({
    model: "deepseek-chat",
    stream: true,
    messages: [{ role: "user", content: "用三句话解释什么是SSE" }],
  }),
});
console.log("状态码:", res.status);
console.log("响应头:", res.headers.get("content-type"));

const reader = res.body.getReader();
const dec = new TextDecoder();
let all = "";
while (true) {
  const { done, value } = await reader.read();
  if (done) break;
  const s = dec.decode(value, { stream: true });
  all += s;
  process.stdout.write(s); // 原样打印，不解析
}
// 存一份原文
const fs = await import("node:fs/promises");
await fs.writeFile("raw-output.txt", all);
