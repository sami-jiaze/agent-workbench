/**
 * 工具注册表。
 *
 * 一次工具调用的完整流程：
 *   查工具 → 校验参数（模型给的参数不可信）→ 执行 → 返回人类可读文本
 *
 * 三条规则：
 * 1. 参数不合法 **不抛异常** —— 返回可读文本，让模型自己改
 * 2. 工具不存在 / 执行失败 —— 同样返回文本，不要 500
 * 3. 返回值是给模型读的**文本**，不是 JSON dump（口径、单位、区间要写清）
 */
import { formatToolArgsError, getToolSchema, validateArgs } from '@aw/shared';

export interface ToolResult {
  ok: boolean;
  /** 回填给模型的文本 */
  content: string;
  /** 给日志/UI 用的结构化信息 */
  meta?: Record<string, unknown>;
  durationMs?: number;
}

export type ToolExecutor = (
  args: Record<string, unknown>,
) => Promise<ToolResult> | ToolResult;

const executors = new Map<string, ToolExecutor>();

export function registerTool(name: string, exec: ToolExecutor): void {
  executors.set(name, exec);
}

export function listRegisteredTools(): string[] {
  return [...executors.keys()];
}

export async function executeTool(name: string, args: unknown): Promise<ToolResult> {
  const schema = getToolSchema(name);
  if (!schema) {
    return {
      ok: false,
      content: `工具 ${name} 不存在。可用工具：${listRegisteredTools().join('、')}`,
    };
  }

  const exec = executors.get(name);
  if (!exec) {
    return { ok: false, content: `工具 ${name} 尚未实现。` };
  }

  // ① 先校验，再执行 —— 模型可能给缺字段 / 类型错 / 枚举外的值
  const checked = validateArgs(schema, args);
  if (!checked.ok) {
    return {
      ok: false,
      content: formatToolArgsError(name, checked.errors),
      meta: { stage: 'validation', errors: checked.errors },
    };
  }

  const startedAt = Date.now();
  try {
    const result = await exec(args as Record<string, unknown>);
    return { ...result, durationMs: Date.now() - startedAt };
  } catch (e) {
    // ② 执行失败也返回文本：模型可以据此告诉用户"我没查到"
    return {
      ok: false,
      content: `工具 ${name} 执行失败：${e instanceof Error ? e.message : String(e)}`,
      meta: { stage: 'execute' },
      durationMs: Date.now() - startedAt,
    };
  }
}
