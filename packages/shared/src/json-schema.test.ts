import { describe, it, expect } from 'vitest';
import { validateArgs, formatToolArgsError } from './json-schema';
import { TOOL_DEFINITIONS, getToolSchema } from './tool-definitions';

describe('参数校验', () => {
  const schema = getToolSchema('query_fund_return')!;

  it('1. 合法参数通过', () => {
    expect(validateArgs(schema, { fundCode: '000001', range: '1y' })).toEqual({ ok: true });
  });

  it('2. 缺少必填字段', () => {
    const r = validateArgs(schema, { fundCode: '000001' });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.some((e) => e.includes('range'))).toBe(true);
  });

  it('3. 枚举外的值', () => {
    const r = validateArgs(schema, { fundCode: '000001', range: '2y' });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors[0]).toContain('1m');
  });

  it('4. 类型错误', () => {
    const r = validateArgs(getToolSchema('calc_compound_interest')!, {
      principal: '十万',
      annualRate: 0.0452,
      years: 3,
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.some((e) => e.includes('number') || e.includes('数字'))).toBe(true);
  });

  it('5. additionalProperties=false 时多余字段被拒', () => {
    const r = validateArgs(schema, { fundCode: '000001', range: '1y', note: 'hi' });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.some((e) => e.includes('note'))).toBe(true);
  });

  it('6. 无参数工具接受空对象', () => {
    expect(validateArgs(getToolSchema('query_user_position')!, {})).toEqual({ ok: true });
  });

  it('7. 校验错误能拼成回填给模型的文本', () => {
    const text = formatToolArgsError('query_fund_return', ['range 必须是 ...']);
    expect(text).toContain('query_fund_return');
    expect(text).toContain('range');
  });

  it('8. 四个工具定义的 required 字段都在 properties 里（定义自检）', () => {
    for (const def of TOOL_DEFINITIONS) {
      const params = def.function.parameters as {
        required?: string[];
        properties?: Record<string, unknown>;
      };
      for (const key of params.required ?? []) {
        expect(Object.keys(params.properties ?? {})).toContain(key);
      }
    }
  });
});
