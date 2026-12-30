/**
 * 规约引擎 —— 纯函数，不碰数据库、不发请求，可以随便单测。
 *
 * 一条规则是否生效，三个条件依次判断：
 *   1. stage 匹配（before_tool / after_tool / output）
 *   2. tool 匹配（规则绑定了工具的话）
 *   3. when 成立（适用条件，防误拦）
 * 然后 check 不成立 → 产出 violation。
 *
 * 失败语义（fail-closed）：除了 notX 类的"否定断言"，
 * 字段缺失 / 类型不对一律视为"不通过"——宁可拦，不可漏。
 */
import type {
  SpecCheck,
  SpecContext,
  SpecRule,
  SpecStage,
  SpecViolation,
} from './types.ts';
import { SPEC_RULES } from './rules.ts';

/** 点路径取值：args.amount / result.content / text / tool */
export function resolveField(ctx: SpecContext, path: string): unknown {
  if (!path) return undefined;
  const parts = path.split('.');
  let current: unknown = ctx;
  for (const part of parts) {
    if (current === null || typeof current !== 'object') return undefined;
    current = (current as Record<string, unknown>)[part];
  }
  return current;
}

function deepEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  return JSON.stringify(a) === JSON.stringify(b);
}

/** 数字：接受 number 或纯数字字符串（模型偶尔会把它写成 "10000"） */
function asNumber(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' && /^-?\d+(\.\d+)?$/.test(value.trim())) {
    return Number(value);
  }
  return null;
}

function safeRegex(pattern: unknown, text: string): boolean {
  if (typeof pattern !== 'string') return false;
  try {
    return new RegExp(pattern).test(text);
  } catch {
    return false; // 正则写错了不抛异常：当作"不匹配"
  }
}

export function evalCheck(check: SpecCheck, ctx: SpecContext): boolean {
  const actual = resolveField(ctx, check.field);

  switch (check.op) {
    case 'exists':
      return actual !== undefined && actual !== null;

    case 'eq':
      return deepEqual(actual, check.value);
    case 'ne':
      return !deepEqual(actual, check.value);

    case 'in':
      return Array.isArray(check.value) && check.value.some((v) => deepEqual(actual, v));
    case 'notIn':
      return Array.isArray(check.value) && !check.value.some((v) => deepEqual(actual, v));

    case 'lt':
    case 'lte':
    case 'gt':
    case 'gte': {
      const left = asNumber(actual);
      const right = asNumber(check.value);
      if (left === null || right === null) return false; // 缺字段/类型不对 → 不通过（fail-closed）
      if (check.op === 'lt') return left < right;
      if (check.op === 'lte') return left <= right;
      if (check.op === 'gt') return left > right;
      return left >= right;
    }

    case 'matches':
      return typeof actual === 'string' && safeRegex(check.value, actual);
    case 'notMatches':
      // 缺失/非字符串 → 视为"没有违禁内容"（放行），否则会把正常回答也拦掉
      return typeof actual === 'string' ? !safeRegex(check.value, actual) : true;

    case 'contains':
      return (
        typeof actual === 'string' &&
        typeof check.value === 'string' &&
        actual.includes(check.value)
      );
    case 'notContains':
      return !(
        typeof actual === 'string' &&
        typeof check.value === 'string' &&
        actual.includes(check.value)
      );

    default:
      return false; // 未知操作符：不通过
  }
}

/**
 * 执行某一层的所有规则。
 * @returns 违规列表（空数组 = 通过）。block / warn 由调用方决定怎么处理。
 */
export function evaluateSpecs(
  stage: SpecStage,
  ctx: SpecContext,
  rules: SpecRule[] = SPEC_RULES,
): SpecViolation[] {
  const violations: SpecViolation[] = [];

  for (const rule of rules) {
    if (rule.stage !== stage) continue;
    if (rule.tool && rule.tool !== ctx.tool) continue;
    if (rule.when && !evalCheck(rule.when, ctx)) continue;
    if (!evalCheck(rule.check, ctx)) {
      violations.push({
        ruleId: rule.id,
        severity: rule.severity,
        message: rule.message,
      });
    }
  }

  return violations;
}

export function hasBlocking(violations: SpecViolation[]): boolean {
  return violations.some((v) => v.severity === 'block');
}
