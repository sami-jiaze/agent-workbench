import { describe, it, expect } from 'vitest';
import { createToolCallAccumulator, type ToolCallDelta } from './tool-call';

describe('tool_calls 流式聚合器', () => {
  it('1. 单帧完整', () => {
    const acc = createToolCallAccumulator();
    acc.push([
      {
        index: 0,
        id: 'call_1',
        type: 'function',
        function: { name: 'query_fund_return', arguments: '{"fundCode":"000001","range":"1y"}' },
      },
    ]);
    const calls = acc.finish();
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      id: 'call_1',
      name: 'query_fund_return',
      arguments: { fundCode: '000001', range: '1y' },
    });
  });

  it('2. 多帧拼参数（真实抓包：17 帧拼一个 JSON）', () => {
    const acc = createToolCallAccumulator();
    for (const part of ['{"', 'fundCode', '":"000', '001",', '"range":', '"1y"}']) {
      acc.push([{ index: 0, function: { arguments: part } }]);
    }
    expect(acc.finish()[0].arguments).toEqual({ fundCode: '000001', range: '1y' });
  });

  it('3. id / name 只在首帧出现，后续帧不能覆盖掉', () => {
    const acc = createToolCallAccumulator();
    acc.push([
      {
        index: 0,
        id: 'call_1',
        type: 'function',
        function: { name: 'query_fund_return', arguments: '' },
      },
    ]);
    acc.push([{ index: 0, function: { arguments: '{"fundCode":"000001","range":"1y"}' } }]);

    const call = acc.finish()[0];
    expect(call.id).toBe('call_1');
    expect(call.name).toBe('query_fund_return');
    expect(call.arguments).toEqual({ fundCode: '000001', range: '1y' });
  });

  it('4. 多个工具调用交错到达（index 0,1,0,1）', () => {
    const acc = createToolCallAccumulator();
    const frames: ToolCallDelta[][] = [
      [
        { index: 0, id: 'call_a', function: { name: 'query_fund_return', arguments: '{"fundCode":' } },
        { index: 1, id: 'call_b', function: { name: 'calc_compound_interest', arguments: '{"principal":' } },
      ],
      [
        { index: 0, function: { arguments: '"000001","range":"1y"}' } },
        { index: 1, function: { arguments: '100000,"annualRate":0.0452,"years":3}' } },
      ],
    ];
    for (const f of frames) acc.push(f);

    const calls = acc.finish();
    expect(calls).toHaveLength(2);
    expect(calls[0].id).toBe('call_a');
    expect(calls[0].arguments).toEqual({ fundCode: '000001', range: '1y' });
    expect(calls[1].id).toBe('call_b');
    expect(calls[1].arguments).toEqual({ principal: 100000, annualRate: 0.0452, years: 3 });
  });

  it('5. index 缺失时默认归到 0', () => {
    const acc = createToolCallAccumulator();
    acc.push([{ function: { name: 'x', arguments: '{}' } }]);
    const calls = acc.finish();
    expect(calls).toHaveLength(1);
    expect(calls[0].name).toBe('x');
  });

  it('6. 空 arguments 解析成空对象（无参工具）', () => {
    const acc = createToolCallAccumulator();
    acc.push([{ index: 0, id: 'c', function: { name: 'query_user_position', arguments: '' } }]);
    expect(acc.finish()[0].arguments).toEqual({});
  });

  it('7. 非法 JSON 不抛异常，返回 error 字段', () => {
    const acc = createToolCallAccumulator();
    acc.push([{ index: 0, id: 'c', function: { name: 'query_fund_return', arguments: '{"fundCode":' } }]);

    let calls: ReturnType<typeof acc.finish> | undefined;
    expect(() => {
      calls = acc.finish();
    }).not.toThrow();
    expect(calls![0].error).toBeTruthy();
    expect(calls![0].arguments).toBeUndefined();
    expect(calls![0].argumentsText).toBe('{"fundCode":');
  });

  it('8. name 被分片时用 += 拼接', () => {
    const acc = createToolCallAccumulator();
    acc.push([{ index: 0, id: 'c', function: { name: 'query_', arguments: '' } }]);
    acc.push([{ index: 0, function: { name: 'fund_return', arguments: '{}' } }]);
    expect(acc.finish()[0].name).toBe('query_fund_return');
  });
});
