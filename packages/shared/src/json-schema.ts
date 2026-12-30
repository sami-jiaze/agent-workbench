/**
 * 极简 JSON Schema 校验器（只支持工具参数会用到的子集）。
 *
 * 为什么必须校验：**模型给的参数不可信**。
 * 缺字段 / 类型错 / 枚举外 / 越界 / 多余字段 / 注入，都会在执行器里炸。
 * 而且校验失败不该抛异常 —— 要返回可读文本回填给模型，让它自己改对。
 */

export type JsonSchemaType =
  | 'string'
  | 'number'
  | 'integer'
  | 'boolean'
  | 'object'
  | 'array'
  | 'null';

export interface JsonSchema {
  type?: JsonSchemaType;
  description?: string;
  enum?: readonly unknown[];
  properties?: Record<string, JsonSchema>;
  required?: readonly string[];
  additionalProperties?: boolean;
  items?: JsonSchema;
}

export type ValidationResult =
  | { ok: true }
  | { ok: false; errors: string[] };

function matchesType(type: JsonSchemaType, value: unknown): boolean {
  switch (type) {
    case 'string':
      return typeof value === 'string';
    case 'number':
      return typeof value === 'number' && Number.isFinite(value);
    case 'integer':
      return typeof value === 'number' && Number.isInteger(value);
    case 'boolean':
      return typeof value === 'boolean';
    case 'array':
      return Array.isArray(value);
    case 'object':
      return typeof value === 'object' && value !== null && !Array.isArray(value);
    case 'null':
      return value === null;
  }
}

function collect(schema: JsonSchema, value: unknown, path: string, errors: string[]): void {
  const label = path || '参数';

  if (schema.enum && !schema.enum.includes(value)) {
    errors.push(`${label} 必须是 ${schema.enum.map((v) => JSON.stringify(v)).join(' / ')} 之一，收到 ${JSON.stringify(value)}`);
    return;
  }

  if (schema.type && !matchesType(schema.type, value)) {
    errors.push(`${label} 应为 ${schema.type} 类型，收到 ${value === null ? 'null' : typeof value}`);
    return;
  }

  if (schema.type === 'object') {
    const obj = value as Record<string, unknown>;
    for (const key of schema.required ?? []) {
      if (!(key in obj) || obj[key] === undefined || obj[key] === null) {
        errors.push(`缺少必填字段 ${key}`);
      }
    }
    for (const [key, sub] of Object.entries(schema.properties ?? {})) {
      if (key in obj && obj[key] !== undefined) {
        collect(sub, obj[key], path ? `${path}.${key}` : key, errors);
      }
    }
    if (schema.additionalProperties === false) {
      for (const key of Object.keys(obj)) {
        if (!(key in (schema.properties ?? {}))) {
          errors.push(`不允许的字段 ${key}`);
        }
      }
    }
  }

  if (schema.type === 'array' && schema.items && Array.isArray(value)) {
    value.forEach((item, i) => collect(schema.items!, item, `${label}[${i}]`, errors));
  }
}

export function validateArgs(schema: JsonSchema, args: unknown): ValidationResult {
  const errors: string[] = [];
  collect(schema, args, '', errors);
  return errors.length === 0 ? { ok: true } : { ok: false, errors };
}

/** 把校验错误拼成一段"模型能读、能据此自纠"的文本（回填给模型，而不是 500） */
export function formatToolArgsError(toolName: string, errors: string[]): string {
  return `工具 ${toolName} 的参数不合法：${errors.join('；')}。请修正参数后重新调用，不要重复同样的参数。`;
}
