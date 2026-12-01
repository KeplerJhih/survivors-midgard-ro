import { describe, expect, it } from 'vitest';
import { createFrameKeeper, createTrace } from '@/core/debug/trace';

describe('除錯操作紀錄', () => {
  it('連續相同合併計數、超過上限丟最舊', () => {
    const tr = createTrace(2);
    tr.add(1, 'key:left');
    tr.add(2, 'key:left');
    tr.add(3, 'tap:hub');
    tr.add(4, 'key:enter');
    expect(tr.list()).toEqual([
      { t: 3, what: 'tap:hub', n: 1 },
      { t: 4, what: 'key:enter', n: 1 },
    ]);
  });
  it('畫面：同一判斷間隔內只留一張，判斷改變就留', () => {
    const k = createFrameKeeper<number>(3, 1000);
    k.add(0, 'result', 1);
    k.add(500, 'result', 2);
    k.add(600, 'dialog', 3);
    k.add(1700, 'dialog', 4);
    expect(k.list().map((x) => x.frame)).toEqual([1, 3, 4]);
  });
});
