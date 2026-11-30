import { describe, expect, it } from 'vitest';
import { preserveWebglBuffer } from '@/core/display/preserve';

describe('preserveWebglBuffer', () => {
  it('WebGL context 一律帶 preserveDrawingBuffer: true，其他 context 不動', () => {
    const calls: [string, unknown][] = [];
    const proto = { getContext: (type: string, attrs?: unknown) => (calls.push([type, attrs]), null) };
    preserveWebglBuffer(proto as never);
    proto.getContext('webgl2', { alpha: false });
    proto.getContext('2d', { willReadFrequently: true });
    expect(calls[0]).toEqual(['webgl2', { alpha: false, preserveDrawingBuffer: true }]);
    expect(calls[1]).toEqual(['2d', { willReadFrequently: true }]);
  });
});
