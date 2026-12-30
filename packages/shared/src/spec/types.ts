/**
 * 规约（Spec）的类型定义 —— 这就是"把能说什么/能做什么/什么算合格"写成机器可判定的规则"。
 *
 * 设计要点：
 * 1. 三层（stage）对应三个执行切点：
 *      before_tool  领域约束 —— 能阻止副作用
 *      after_tool   执行校验 —— 结果合不合格
 *      output       业务规则 —— 最终能说什么
 * 2. 规则是纯数据（可序列化、可配置、可审计），引擎是纯函数（可单测）。
 * 3. field 是「相对上下文的点路径」：args.amount / result.content / text / tool。
 */

export type SpecStage = 'before_tool' | 'after_tool' | 'output';

/**
 * 判定操作符。语义以 engine.ts 的 evalCheck 为准：
 * 除 notX 类"否定断言"外，字段缺失 / 类型不对一律判为"不通过"（fail-closed，宁可拦不可漏）。
 */
export type SpecOp =
  /** 深相等（对象/数组按 JSON 比较），如 args.fundCode eq "000001" */
  | 'eq'
  /** 深不等（eq 取反） */
  | 'ne'
  /** 字段值在 value 数组内（value 必须是数组），如工具白名单 */
  | 'in'
  /** 字段值不在 value 数组内（in 取反） */
  | 'notIn'
  /** 数值 ≤ value；number 或纯数字字符串都接受，缺失/非数字 → 不通过 */
  | 'lte'
  /** 数值 ≥ value；同上 */
  | 'gte'
  /** 数值 < value；同上 */
  | 'lt'
  /** 数值 > value；同上 */
  | 'gt'
  /** 字符串匹配正则（value 为正则源码）；字段非字符串、正则写错 → 不通过 */
  | 'matches'
  /** 字符串不匹配正则；字段缺失/非字符串视为"没有违禁内容"而放行 */
  | 'notMatches'
  /** 字符串包含子串（value 必须是字符串）；字段非字符串 → 不通过 */
  | 'contains'
  /** 字符串不包含子串；字段缺失/非字符串视为不包含而放行 */
  | 'notContains'
  /** 字段存在且不为 null / undefined，不需要 value */
  | 'exists';

export interface SpecCheck {
  op: SpecOp;
  /**
   * 点路径，相对 SpecContext：
   *   - before_tool: args.amount / args.fundCode / tool
   *   - after_tool : result.content / result.ok / result.meta.xxx / tool
   *   - output     : text
   */
  field: string;
  /** exists 不需要 value */
  value?: unknown;
}

export type SpecSeverity = 'block' | 'warn';

export interface SpecRule {
  /** 唯一 id：审计记录、回注文案都用它定位 */
  id: string;
  stage: SpecStage;
  /** 只对某个工具生效；不填 = 全局规则（比如工具白名单） */
  tool?: string;
  /**
   * 适用条件（可选）：不满足时这条规则**不检查**。
   * 没有它，像"回答涉及理财必须带风险提示"这种规则会把"什么是 SSE"也拦了。
   */
  when?: SpecCheck;
  check: SpecCheck;
  /** block = 拦截（工具不执行 / 输出打回）；warn = 放行但附警告 */
  severity: SpecSeverity;
  /** 违反时回注给模型的纠正说明，同时也是审计文本 */
  message: string;
}

/** 每个 stage 传进来的上下文不同——字段少给，规则就不会引用不存在的字段 */
export interface SpecContext {
  stage: SpecStage;
  tool?: string;
  args?: Record<string, unknown>;
  result?: {
    content: string;
    ok: boolean;
    meta?: Record<string, unknown>;
  };
  /** output 阶段：assistant 的完整文本 */
  text?: string;
  conversationId?: string;
}

export interface SpecViolation {
  ruleId: string;
  severity: SpecSeverity;
  message: string;
}
