import { describe, expect, it } from 'vitest';
import { findPortalLabel } from '@/core/vision/portal-label';

const W = 640;
const H = 291;
const frame = (draw: (set: (x: number, y: number, c: number[]) => void) => void) => {
  const data = new Uint8ClampedArray(W * H * 4);
  for (let i = 0; i < W * H; i++) data.set([90, 120, 70, 255], i * 4);
  draw((x, y, c) => data.set([...c, 255], (y * W + x) * 4));
  return { width: W, height: H, data };
};
/** 一行「文字」：一排小字形（3px 寬筆畫、字距 4px），外圍 1px 黑框（遊戲 _label 的 outline）；outline=false 模擬沒有黑框的粉白物體 */
const text = (set: (x: number, y: number, c: number[]) => void, x0: number, y0: number, chars: number, col: number[], outline = true) => {
  for (let k = 0; k < chars; k++) {
    if (outline) for (let y = y0 - 1; y < y0 + 8; y++) for (let x = x0 + k * 7 - 1; x < x0 + k * 7 + 4; x++) set(x, y, [10, 10, 10]);
    for (let y = y0; y < y0 + 7; y++) for (let x = x0 + k * 7; x < x0 + k * 7 + 3; x++) set(x, y, col);
  }
};

describe('findPortalLabel（MVP 入口 / 出口名稱）', () => {
  it('淡粉白 (255,229,255) 的一行字 → 傳送門在名稱正下方', () => {
    const f = frame((set) => text(set, 400, 55, 8, [255, 229, 255]));
    const p = findPortalLabel(f)!;
    expect(p).not.toBeNull();
    expect(p.x).toBeGreaterThan(0.3); // 在畫面右側
    expect(p.y).toBeCloseTo(62 / H - 0.5 + 0.06, 2);
  });

  it('與外框混色變暗的筆畫也算（比例不變），但要有原色核心', () => {
    const f = frame((set) => {
      text(set, 400, 55, 8, [205, 184, 205]);
      text(set, 400, 55, 1, [255, 229, 255]);
    });
    expect(findPortalLabel(f)).not.toBeNull();
    expect(findPortalLabel(frame((set) => text(set, 400, 55, 8, [205, 184, 205])))).toBeNull();
  });

  it('高 DPR 畫布縮圖：筆畫最亮只到 ~225（沒有 240 的原色）也算', () => {
    // 實機 3136 寬畫布（DPR 2.9）縮到 640：名稱 86 個筆畫像素裡只有 1 個 ≥ 240（前幾亮 243/232/232/220、241/219/217）
    // → 核心不足 3 個、名稱時有時無，入口就在旁邊卻跟其他方向走開，找了 10 分鐘
    const f = frame((set) => {
      text(set, 400, 55, 8, [205, 184, 205]);
      text(set, 400, 55, 1, [225, 203, 225]);
    });
    expect(findPortalLabel(f)).not.toBeNull();
  });

  it('彩繪玻璃（粉白玻璃片＋黑鉛條，夾著藍、橘玻璃片）不算（實機 Thanatos Tower 玫瑰窗被當成入口名稱）', () => {
    // 一條 9px 高的玻璃帶：3×3 玻璃片、1px 黑鉛條，粉白 / 藍 / 橘輪流
    const cols = [[255, 229, 255], [60, 90, 220], [230, 140, 40]];
    const f = frame((set) => {
      for (let y = 54; y < 63; y++)
        for (let x = 380; x < 480; x++) {
          const lead = x % 4 === 0 || y % 4 === 0;
          set(x, y, lead ? [10, 10, 10] : cols[(Math.floor(x / 4) + Math.floor(y / 4)) % 3]!);
        }
    });
    expect(findPortalLabel(f)).toBeNull();
  });

  it('名稱在橘紅熔岩地面上照樣認得（只有暖色、沒有藍）', () => {
    const data = new Uint8ClampedArray(W * H * 4);
    for (let i = 0; i < W * H; i++) data.set([200, 90, 40, 255], i * 4);
    const f = { width: W, height: H, data };
    text((x, y, c) => data.set([...c, 255], (y * W + x) * 4), 400, 55, 8, [255, 229, 255]);
    expect(findPortalLabel(f)).not.toBeNull();
  });

  it('顏色相同但沒有黑框（粉紅催眠漩渦）不算', () => {
    expect(findPortalLabel(frame((set) => text(set, 400, 55, 8, [255, 229, 255], false)))).toBeNull();
  });

  it('純白字（怪物說明）、金色字（因果路線傳送門）不算', () => {
    expect(findPortalLabel(frame((set) => text(set, 400, 55, 8, [255, 255, 255])))).toBeNull();
    expect(findPortalLabel(frame((set) => text(set, 400, 55, 8, [255, 235, 170])))).toBeNull();
  });
  it('旁邊是比例相同的淡紫地面（Niflheim 碎石）→ 不跟地面連成一塊，名稱仍找得到', () => {
    // 實機：地面 (209,195,210) 也符合比例 → 與名稱連成一大塊、高度超過一行字 → 被丟掉，外掛在催眠師旁打轉
    const f = frame((set) => {
      for (let y = 40; y < 120; y++) for (let x = 380; x < 480; x++) if ((x + y) % 3 === 0) set(x, y, [209, 195, 210]);
      text(set, 400, 60, 8, [255, 229, 255]);
    });
    const p = findPortalLabel(f)!;
    expect(p).not.toBeNull();
    // 緊貼外框的地面像素會被算進來、底部略往下（差幾 px），方向正確即可
    expect(p.y).toBeCloseTo(67 / H - 0.5 + 0.06, 1);
  });
});

describe('findPortalLabel（Niflheim 因果路線傳送門名稱）', () => {
  it('紅色名稱 (229,109,122)（實機取樣）→ 找到；傳送門在名稱下方 0.125H', async () => {
    const { NIFLHEIM_LABEL } = await import('@/core/vision/portal-label');
    const f = frame((set) => text(set, 431, 93, 7, [229, 109, 122]));
    const p = findPortalLabel(f, NIFLHEIM_LABEL)!;
    expect(p).not.toBeNull();
    expect(p.x).toBeGreaterThan(0.3);
    expect(p.y).toBeCloseTo(100 / H - 0.5 + 0.125, 2);
    // 出口的認法不會把紅色名稱當成出口
    expect(findPortalLabel(f)).toBeNull();
  });

  it('出口的淡粉白名稱、右側傷害面板的橘色長條不算', async () => {
    const { NIFLHEIM_LABEL } = await import('@/core/vision/portal-label');
    expect(findPortalLabel(frame((set) => text(set, 400, 93, 8, [255, 229, 255])), NIFLHEIM_LABEL)).toBeNull();
    // 傷害面板在 HUD 區（x ≥ 0.85）內，且橘色 (240,140,100) 比例不同
    expect(findPortalLabel(frame((set) => text(set, 300, 150, 8, [240, 140, 100])), NIFLHEIM_LABEL)).toBeNull();
  });
});

describe('findPortalLabel（Valhalla 因果路線傳送門名稱）', () => {
  it('金色名稱 (255,242,189)（原始碼推算）→ 找到；出口、Niflheim 的認法都不會認成自己', async () => {
    const { VALHALLA_LABEL, NIFLHEIM_LABEL } = await import('@/core/vision/portal-label');
    const f = frame((set) => text(set, 431, 93, 7, [255, 242, 189]));
    const p = findPortalLabel(f, VALHALLA_LABEL)!;
    expect(p).not.toBeNull();
    expect(p.y).toBeCloseTo(100 / H - 0.5 + 0.125, 2);
    expect(findPortalLabel(f)).toBeNull();
    expect(findPortalLabel(f, NIFLHEIM_LABEL)).toBeNull();
  });

  it('出口的淡粉白、Niflheim 的紅色名稱不算 Valhalla', async () => {
    const { VALHALLA_LABEL } = await import('@/core/vision/portal-label');
    expect(findPortalLabel(frame((set) => text(set, 400, 93, 8, [255, 229, 255])), VALHALLA_LABEL)).toBeNull();
    expect(findPortalLabel(frame((set) => text(set, 400, 93, 8, [229, 109, 122])), VALHALLA_LABEL)).toBeNull();
  });
});
