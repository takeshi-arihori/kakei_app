import { describe, expect, it, vi } from 'vitest';
import { OperationId } from './operation-id';

const setup = () => {
  let count = 0;
  const generate = vi.fn(() => `operation-${++count}`);
  return { operationId: new OperationId(generate), generate };
};

describe('冪等Mutationの操作IDの寿命', () => {
  it('意図が始まるまで生成しない', () => {
    expect(setup().generate).not.toHaveBeenCalled();
  });

  it('破棄するまで同じ値を返し、1回だけ生成する', () => {
    const { operationId, generate } = setup();
    expect([operationId.acquire(), operationId.acquire()]).toEqual([
      'operation-1',
      'operation-1',
    ]);
    expect(generate).toHaveBeenCalledTimes(1);
  });

  it('破棄した後は、次の意図のために新しい値を作る', () => {
    const { operationId } = setup();
    operationId.acquire();
    operationId.discard();
    operationId.discard();
    expect(operationId.acquire()).toBe('operation-2');
  });
});
