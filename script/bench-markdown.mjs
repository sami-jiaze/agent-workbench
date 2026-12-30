/**
 * 流式 Markdown 渲染基准：量化"每帧全量解析"和"分段缓存"的差距。
 * 用法：node script/bench-markdown.mjs
 *
 * 两个指标一起看：
 *   - 累计重新解析的**块数**（结构性指标，和文本长度、库的开销无关）
 *   - 耗时（绝对值和渲染器实现强相关，自己写的极简渲染很快，换 marked 会放大 10~50 倍）
 */
import {
  createIncrementalRenderer,
  renderBlock,
  splitBlocks,
} from '../apps/web/src/lib/markdown.ts';

const PARA = `## SSE 为什么适合做流式

SSE 是建立在 HTTP 之上的单向推送协议。它和 WebSocket 的区别在于：**只需要服务器到客户端**这一个方向。

主要特点：

- 基于普通 HTTP，不需要协议升级
- 自带断线重连（EventSource）
- 只能传文本

一个最小的服务端实现：

\`\`\`ts
const headers = {
  'Content-Type': 'text/event-stream',
  'Cache-Control': 'no-cache',
};

function send(res: Response, data: string) {
  res.write(\`data: \${data}\\n\\n\`);
}

// 结束时发送哨兵
send(res, '[DONE]');
\`\`\`

需要注意的地方：

1. 空行才是事件分隔符，不是换行
2. 冒号开头是注释行，用来做心跳
3. 生产环境要关掉反向代理的缓冲

最后补充一点：**流式不是把结果切开再发**，而是模型逐 token 生成过程的自然外化。
`;

// 拼到 ~2000 字，接近一次真实长回答
const SAMPLE = PARA + '\n' + PARA.replace(/##/g, '###') + '\n' + PARA;

function naiveRender(full) {
  const blocks = splitBlocks(full);
  let html = '';
  for (const block of blocks) html += renderBlock(block) + '\n';
  return html;
}

const CHARS_PER_FRAME = 2;
const frames = [];
for (let i = CHARS_PER_FRAME; i <= SAMPLE.length; i += CHARS_PER_FRAME) {
  frames.push(SAMPLE.slice(0, i));
}

console.log(`样本 ${SAMPLE.length} 字符，每帧 ${CHARS_PER_FRAME} 字符 → ${frames.length} 帧\n`);

// --- 基线：每帧全量解析 ---
let naiveBlocks = 0;
{
  const t0 = performance.now();
  for (const text of frames) {
    naiveBlocks += splitBlocks(text).length;
    naiveRender(text);
  }
  const total = performance.now() - t0;
  console.log(`全量解析：${total.toFixed(1)} ms / ${frames.length} 帧`);
  console.log(`           累计解析块数 ${naiveBlocks}`);
}

// --- 优化：分段缓存 ---
{
  const renderer = createIncrementalRenderer();
  let parsed = 0;
  const t0 = performance.now();
  for (const text of frames) {
    parsed += renderer.render(text).parsedBlocks;
  }
  const total = performance.now() - t0;
  console.log(`分段缓存：${total.toFixed(1)} ms / ${frames.length} 帧`);
  console.log(`           累计解析块数 ${parsed}`);
  console.log(
    `\n块解析次数下降：${((1 - parsed / naiveBlocks) * 100).toFixed(1)}%  （${naiveBlocks} → ${parsed}）`,
  );
}

// --- 再优化一层：帧合并 ---
// 块数已经压到 1 了，剩下的成本全在"尾块每帧重算"。
// 真实场景里 token 到达频率（几百/秒）远高于屏幕刷新率（60fps），
// 所以每帧渲染一次是浪费 —— 用 rAF 合并，一帧最多渲染一次。
{
  const renderer = createIncrementalRenderer();
  const RENDER_EVERY = 4; // token 速率 ≈ 240/s ÷ 60fps ≈ 每 4 帧渲染一次
  let parsed = 0;
  let renders = 0;
  const t0 = performance.now();
  for (let i = 0; i < frames.length; i++) {
    if (i % RENDER_EVERY !== 0) continue;
    parsed += renderer.render(frames[i]).parsedBlocks;
    renders++;
  }
  renderer.render(SAMPLE, { final: true });
  const total = performance.now() - t0;
  console.log(`帧合并后：${total.toFixed(1)} ms / ${renders} 次渲染`);
  console.log(`           累计解析块数 ${parsed}`);
}

// --- 正确性：流式跑完 + final 后，必须和一次性全量渲染完全一致 ---
{
  const renderer = createIncrementalRenderer();
  for (const text of frames) renderer.render(text);
  const streamed = renderer.render(SAMPLE, { final: true }).html;
  const oneShot = renderOneShotFinal(SAMPLE);
  console.log(`\n流式结果 === 一次性结果：${streamed === oneShot ? '✓' : '✗'}`);
  if (streamed !== oneShot) {
    console.log('  长度', streamed.length, 'vs', oneShot.length);
  }
}

function renderOneShotFinal(full) {
  const r = createIncrementalRenderer();
  return r.render(full, { final: true }).html;
}

// --- 三个坑的验证 ---
{
  const half = SAMPLE.slice(0, SAMPLE.indexOf('```ts') + 60);
  const during = createIncrementalRenderer().render(half).html;
  const after = createIncrementalRenderer().render(half, { final: true }).html;
  console.log(`\n未闭合代码块能渲染：${during.includes('<pre class="code"') ? '✓' : '✗'}`);
  console.log(`生成中不含高亮 span：${during.includes('tok-kw') ? '✗ 有' : '✓ 没有'}`);
  console.log(`结束后含高亮 span：${after.includes('tok-kw') ? '✓ 有' : '✗ 没有'}`);

  const withBlankInFence = '```ts\nconst a = 1;\n\nconst b = 2;\n```';
  const blocks = splitBlocks(withBlankInFence);
  console.log(
    `代码块内空行不被切开：${blocks.length === 1 ? '✓' : `✗ 被切成了 ${blocks.length} 块`}`,
  );
}
