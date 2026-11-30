import { describe, expect, it } from 'vitest';
import { levelUpAutoPick } from '@/core/vision/pause';
import type { Region } from '@/core/vision/layout';

/** 640×291 白底面板，底部一排［隨機選擇］［累積強化］勾選框（實機 0.445 / 0.518、y 0.843） */
function frame(checkedFirst: boolean) {
  const W = 640, H = 291;
  const data = new Uint8ClampedArray(W * H * 4).fill(245);
  const box = (cx: number, cy: number, rgb: [number, number, number], size = 7) => {
    const x0 = Math.round(cx * W - size / 2), y0 = Math.round(cy * H - size / 2);
    for (let y = y0; y < y0 + size; y++)
      for (let x = x0; x < x0 + size; x++) {
        const i = (y * W + x) * 4;
        data[i] = rgb[0]; data[i + 1] = rgb[1]; data[i + 2] = rgb[2]; data[i + 3] = 255;
      }
  };
  // 勾選框：未勾＝灰方塊、已勾＝深色勾號；後面跟著深色標籤字
  box(0.445, 0.843, checkedFirst ? [40, 40, 40] : [140, 140, 140]);
  for (let k = 0; k < 4; k++) box(0.465 + k * 0.008, 0.843, [60, 60, 60], 3);
  box(0.518, 0.843, [140, 140, 140]);
  for (let k = 0; k < 4; k++) box(0.538 + k * 0.008, 0.843, [60, 60, 60], 3);
  return { width: W, height: H, data };
}

const regions: Region[] = [
  { kind: 'other', x0: 0.244, y0: 0.103, x1: 0.756, y1: 0.893, fill: 0.21, luma: 240 },
  { kind: 'card', x0: 0.255, y0: 0.179, x1: 0.409, y1: 0.794, fill: 0.79, luma: 245 },
  { kind: 'card', x0: 0.425, y0: 0.186, x1: 0.575, y1: 0.787, fill: 0.83, luma: 245 },
  { kind: 'card', x0: 0.592, y0: 0.182, x1: 0.744, y1: 0.787, fill: 0.82, luma: 245 },
];

describe('升級選卡視窗的［隨機選擇］勾選框', () => {
  it('未勾 → 回傳第一個框的位置（實機 Carved Abbey 等級 9）', () => {
    const t = levelUpAutoPick(frame(false), regions)!;
    expect(t).not.toBeNull();
    expect(t.x).toBeCloseTo(0.445, 2);
    expect(t.y).toBeCloseTo(0.843, 1);
    expect(t.checked).toBe(false);
  });

  it('已勾 → checked', () => {
    expect(levelUpAutoPick(frame(true), regions)!.checked).toBe(true);
  });
});
