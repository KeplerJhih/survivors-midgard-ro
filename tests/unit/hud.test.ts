import { describe, expect, it } from 'vitest';
import type { Frame } from '@/core/vision/frame';
import { bossFight, createBossTracker, createHpTracker, readHp } from '@/core/vision/hud';

const W = 320;
const H = 224;

/** 左上視窗：HP 條（y=8）、SP 條（y=13），填滿長度 hpFill / spFill（起點 x=30） */
function frame(hpFill: number, hpRgb = [84, 140, 242], spFill = 20): Frame {
  const data = new Uint8ClampedArray(W * H * 4);
  for (let i = 0; i < W * H; i++) data.set([245, 246, 250, 255], i * 4);
  const bar = (y: number, len: number, rgb: number[]) => {
    for (let x = 30; x < 50; x++) data.set([220, 228, 245, 255], (y * W + x) * 4);
    for (let x = 30; x < 30 + len; x++) data.set([...rgb, 255], (y * W + x) * 4);
  };
  bar(8, hpFill, hpRgb);
  bar(13, spFill, [84, 140, 242]);
  return { width: W, height: H, data };
}

describe('readHp', () => {
  it('讀最上面那條（HP）的填滿長度', () => {
    expect(readHp(frame(20, undefined, 5))).toMatchObject({ fill: 20, low: false });
    expect(readHp(frame(8, undefined, 20))).toMatchObject({ fill: 8, low: false });
  });

  it('HP 條變紅（< 25%）→ low', () => {
    expect(readHp(frame(4, [235, 77, 97]))!.low).toBe(true);
  });

  it('畫面最上緣的紅色零星點（Rangrid 紅色特效）不算 HP 條（實機：y=0 讀到 2px 紅色 → 滿血長度變成 2，之後都讀成 1）', () => {
    const f = frame(20);
    for (let x = 10; x < 12; x++) (f.data as Uint8ClampedArray).set([235, 77, 97, 255], (0 * W + x) * 4);
    expect(readHp(f)).toMatchObject({ fill: 20, low: false });
  });

  it('HP 剩幾 % 的紅色短條（比藍條的最短長度還短）也要讀到，不能跳去讀下面的 SP 條（實機 640 寬：HP 4% 紅條 3px → 讀成 SP 滿條、不撤退）', () => {
    const W2 = 640;
    const data = new Uint8ClampedArray(W2 * H * 4);
    for (let i = 0; i < W2 * H; i++) data.set([245, 246, 250, 255], i * 4);
    for (let x = 48; x < 51; x++) data.set([235, 77, 97, 255], (8 * W2 + x) * 4);
    for (let x = 48; x < 100; x++) data.set([84, 140, 242, 255], (20 * W2 + x) * 4);
    expect(readHp({ width: W2, height: H, data })).toMatchObject({ fill: 3, low: true });
  });
});

describe('createHpTracker', () => {
  it('HP 條變紅（遊戲在 < 25% 才變紅）→ 比例最多 0.25，就算滿血長度被記錯（實機 Rangrid：4px 紅條讀成 1）', () => {
    const t = createHpTracker();
    t.update({ fill: 17, low: false, y: 0.041 });
    t.update({ fill: 2, low: true, y: 0.02 }); // 上方的紅色特效被當成更上面的 HP 列 → 滿血長度重算
    expect(t.update({ fill: 4, low: true, y: 0.041 })!.ratio).toBeLessThanOrEqual(0.25);
  });

  it('上方的紅色短條不當成「更上面的 HP 列」而重算滿血長度（實機 Rangrid 紅色特效）', () => {
    const t = createHpTracker();
    t.update({ fill: 17, low: false, y: 0.041 });
    t.update({ fill: 2, low: true, y: 0.02 });
    expect(t.update({ fill: 9, low: false, y: 0.041 })!.ratio).toBeCloseTo(9 / 17, 2);
  });

  it('HP 條暫時抓不到（讀到下方 SP 條）重新學列後，滿血長度不能重算：所有條等長（實機 Rangrid：HP 18% 讀成 1、不撤退而陣亡）', () => {
    const t = createHpTracker();
    t.update({ fill: 50, low: false, y: 0.04 });
    t.update({ fill: 30, low: false, y: 0.04 }); // 0.6，高於「見底」門檻
    for (let i = 0; i < 8; i++) t.update({ fill: 40, low: false, y: 0.1 }); // HP 條一時切不出來，讀到 SP 條
    expect(t.update({ fill: 9, low: true, y: 0.04 })?.ratio).toBeCloseTo(0.18, 2);
  });
  it('血很低時 HP 條消失、讀到下方的條 → 當成見底，不重新學 HP 列', () => {
    const t = createHpTracker();
    t.update({ fill: 40, low: false, y: 0.04 });
    expect(t.update({ fill: 8, low: true, y: 0.04 })!.ratio).toBeCloseTo(0.2);
    for (let i = 0; i < 10; i++) expect(t.update({ fill: 18, low: false, y: 0.06 })).toEqual({ ratio: 0, low: true });
    // 補血後 HP 條回來
    expect(t.update({ fill: 30, low: false, y: 0.04 })!.ratio).toBeCloseTo(0.75);
  });

  it('HP 條消失超過 20 筆 → 照常重新學（避免記錯列時永遠撤退）', () => {
    const t = createHpTracker();
    t.update({ fill: 40, low: false, y: 0.04 });
    t.update({ fill: 8, low: true, y: 0.04 });
    for (let i = 0; i < 19; i++) expect(t.update({ fill: 18, low: false, y: 0.06 })!.ratio).toBe(0);
    expect(t.update({ fill: 18, low: false, y: 0.06 })!.ratio).toBe(1);
  });

  it('以看過的最長長度當滿血換算比例', () => {
    const t = createHpTracker();
    expect(t.update({ fill: 20, low: false })!.ratio).toBe(1);
    expect(t.update({ fill: 7, low: false })!.ratio).toBeCloseTo(0.35);
    expect(t.update({ fill: 4, low: true })).toEqual({ ratio: 0.2, low: true });
  });

  it('HP 條這一刻沒抓到、讀到下面的經驗條 → 當讀不到，不當成低血量', () => {
    const t = createHpTracker();
    expect(t.update({ fill: 20, low: false, y: 0.04 })!.ratio).toBe(1);
    expect(t.update({ fill: 5, low: false, y: 0.09 })).toBeNull();
    expect(t.update({ fill: 19, low: false, y: 0.041 })!.ratio).toBeCloseTo(0.95);
  });

  it('記住的 HP 列錯了（太上面）→ 連續 6 次都讀到下面的列就重新學', () => {
    const t = createHpTracker();
    t.update({ fill: 30, low: false, y: 0.01 });
    for (let i = 0; i < 5; i++) expect(t.update({ fill: 20, low: false, y: 0.04 })).toBeNull();
    expect(t.update({ fill: 20, low: false, y: 0.04 })!.ratio).toBe(1);
  });

  it('第一筆就抓到較長的經驗條：之後讀到上面的 HP 列時滿血長度重算', () => {
    const t = createHpTracker();
    t.update({ fill: 40, low: false, y: 0.09 });
    expect(t.update({ fill: 20, low: false, y: 0.04 })!.ratio).toBe(1);
    expect(t.update({ fill: 10, low: false, y: 0.04 })!.ratio).toBeCloseTo(0.5);
  });
});

describe('bossFight', () => {
  it('上方中央有首領粉紅血條 → true；沒有 → false', () => {
    const f = frame(20);
    expect(bossFight(f)).toBe(false);
    const d = f.data as Uint8ClampedArray;
    for (let y = 8; y < 11; y++) for (let x = 123; x < 197; x++) d.set([237, 107, 140, 255], (y * W + x) * 4);
    expect(bossFight(f)).toBe(true);
  });
});

describe('createBossTracker', () => {
  it('血條 15 秒沒下降 → stalled；開始下降就恢復', () => {
    const t = createBossTracker(15000);
    expect(t.update(0.003, 0)).toEqual({ boss: true, stalled: false });
    expect(t.update(0.003, 14000).stalled).toBe(false);
    expect(t.update(0.003, 15000).stalled).toBe(true);
    expect(t.update(0.0028, 16000).stalled).toBe(false);
  });
  it('雙門檻：進入要夠長的血條，之後剩很少仍算首領戰', () => {
    const t = createBossTracker(15000);
    expect(t.update(0.001, 0).boss).toBe(false);
    expect(t.update(0.003, 100).boss).toBe(true);
    expect(t.update(0.0005, 200).boss).toBe(true);
    expect(t.update(0.0001, 300).boss).toBe(false);
  });

  it('首領戰結束（血條消失）重置', () => {
    const t = createBossTracker(15000);
    t.update(0.003, 0);
    expect(t.update(0, 20000)).toEqual({ boss: false, stalled: false });
    expect(t.update(0.003, 21000).stalled).toBe(false);
  });
});
