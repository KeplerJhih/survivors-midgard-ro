import { describe, expect, it } from 'vitest';
import type { Frame } from '@/core/vision/frame';
import { createScreenHandler, detectScreen, lightRatio, pickRarestCard } from '@/core/vision/screens';

type RGB = [number, number, number];
const W = 160;
const H = 112;

/** 用一連串矩形（0~1 座標）畫出合成畫面，後畫的蓋前面 */
function paint(bg: RGB, rects: { x0: number; y0: number; x1: number; y1: number; rgb: RGB }[]): Frame {
  const data = new Uint8ClampedArray(W * H * 4);
  for (let i = 0; i < W * H; i++) data.set([...bg, 255], i * 4);
  for (const r of rects) {
    for (let y = Math.floor(r.y0 * H); y < Math.ceil(r.y1 * H); y++)
      for (let x = Math.floor(r.x0 * W); x < Math.ceil(r.x1 * W); x++) data.set([...r.rgb, 255], (y * W + x) * 4);
  }
  return { width: W, height: H, data };
}

const GRASS: RGB = [95, 125, 60];
const PANEL: RGB = [251, 251, 252]; // 實機取樣
const BLUE_BORDER: RGB = [84, 113, 200]; // 實機取樣（主要按鈕框）
const BUTTON: RGB = [235, 240, 255];
const SHADE: RGB = [50, 55, 30]; // 草地被 55% 遮罩壓暗
const LEGEND: RGB = [217, 107, 13]; // LEGENDARY_COLOR

describe('detectScreen：結算頁藍框橫跨很寬', () => {
  it('藍框散在整排物品格上（帶物品後焦點移到格子）→ 算出的點擊位置不能超出畫面', () => {
    // 實機 Rachel Sanctuary：藍色像素分布 0.33~0.83 → 舊算法「右緣 + 0.6 寬」= 1.12，點到畫面外
    const f = paint(GRASS, [
      { x0: 0.05, y0: 0.02, x1: 0.95, y1: 0.98, rgb: PANEL },
      { x0: 0.33, y0: 0.86, x1: 0.35, y1: 0.9, rgb: BLUE_BORDER },
      { x0: 0.81, y0: 0.86, x1: 0.83, y1: 0.9, rgb: BLUE_BORDER },
    ]);
    const a = detectScreen(f);
    expect(a === null || (a.x >= 0 && a.x <= 1)).toBe(true);
  });
});

describe('detectScreen', () => {
  it('結算頁：點主要按鈕（選擇目的地）右邊那顆（再玩一次）', () => {
    const f = paint(GRASS, [
      { x0: 0.04, y0: 0.01, x1: 0.96, y1: 0.99, rgb: PANEL },
      { x0: 0.31, y0: 0.93, x1: 0.38, y1: 0.97, rgb: BLUE_BORDER },
      { x0: 0.315, y0: 0.935, x1: 0.375, y1: 0.965, rgb: BUTTON },
    ]);
    expect(lightRatio(f)).toBeGreaterThan(0.5);
    const a = detectScreen(f)!;
    expect(a.kind).toBe('result');
    expect(a.x).toBeGreaterThan(0.38); // 在主要按鈕右側
    expect(a.x).toBeLessThan(0.46);
    expect(a.y).toBeCloseTo(0.95, 1);
  });

  it('腐化寶箱：點右側 Valhalla 卡片底部的「選擇這條路」（不選 Hel）', () => {
    const f = paint(GRASS, [
      { x0: 0.1, y0: 0.12, x1: 0.9, y1: 0.88, rgb: [242, 243, 246] }, // 視窗面板
      { x0: 0.18, y0: 0.47, x1: 0.49, y1: 0.85, rgb: [255, 249, 247] }, // Hel 卡身
      { x0: 0.18, y0: 0.47, x1: 0.49, y1: 0.54, rgb: [247, 224, 224] }, // Hel 標題（實機）
      { x0: 0.51, y0: 0.47, x1: 0.82, y1: 0.85, rgb: [246, 249, 255] }, // Valhalla 卡身
      { x0: 0.51, y0: 0.47, x1: 0.82, y1: 0.54, rgb: [222, 235, 255] }, // Valhalla 標題（實機）
    ]);
    const a = detectScreen(f)!;
    expect(a.kind).toBe('corrupt');
    expect(a.x).toBeGreaterThan(0.6);
    expect(a.x).toBeLessThan(0.72);
    expect(a.y).toBeGreaterThan(0.75);
    expect(a.y).toBeLessThan(0.88);
  });

  it('選地圖：右側面板，點右下的「選擇」', () => {
    const f = paint([60, 80, 50], [
      { x0: 0.62, y0: 0.17, x1: 0.99, y1: 0.86, rgb: PANEL },
      { x0: 0.87, y0: 0.805, x1: 0.98, y1: 0.812, rgb: BLUE_BORDER },
    ]);
    const a = detectScreen(f)!;
    expect(a.kind).toBe('map-select');
    expect(a.x).toBeGreaterThan(0.87);
    expect(a.y).toBeGreaterThan(0.81);
    expect(a.y).toBeLessThan(0.86);
  });

  it('新卡片等置中視窗（背景不壓暗）：點底部主要按鈕「繼續」', () => {
    const f = paint(GRASS, [
      { x0: 0.31, y0: 0.2, x1: 0.68, y1: 0.82, rgb: PANEL },
      { x0: 0.33, y0: 0.768, x1: 0.66, y1: 0.776, rgb: BLUE_BORDER }, // 縮圖後只剩上緣
    ]);
    const a = detectScreen(f)!;
    expect(a.kind).toBe('modal');
    expect(a.x).toBeCloseTo(0.495, 1);
    expect(a.y).toBeGreaterThan(0.776);
    expect(a.y).toBeLessThan(0.82);
  });

  it('置中寬主要按鈕優先（MVP 卡的金框與傳說色相近也不誤判成升級；卡圖偏暗也點得到）', () => {
    const f = paint([40, 45, 30], [
      { x0: 0.31, y0: 0.2, x1: 0.68, y1: 0.3, rgb: PANEL },
      { x0: 0.41, y0: 0.28, x1: 0.59, y1: 0.62, rgb: [255, 199, 56] }, // 金色卡框（實機）
      { x0: 0.42, y0: 0.3, x1: 0.58, y1: 0.6, rgb: [90, 70, 50] }, // 暗色卡圖
      { x0: 0.33, y0: 0.768, x1: 0.67, y1: 0.776, rgb: BLUE_BORDER },
    ]);
    const a = detectScreen(f)!;
    expect(a.kind).toBe('modal');
    expect(a.x).toBeCloseTo(0.5, 1);
  });

  it('確認框：背景被壓暗、中央亮色視窗 → 點右下角（實機約占畫面 27%×11%）', () => {
    const f = paint(SHADE, [{ x0: 0.36, y0: 0.44, x1: 0.64, y1: 0.56, rgb: PANEL }]);
    const a = detectScreen(f)!;
    expect(a.kind).toBe('dialog');
    expect(a.x).toBeGreaterThan(0.58);
    expect(a.y).toBeGreaterThan(0.52);
  });

  it('初始技能：點「上次選擇」色帶下方的卡片', () => {
    const f = paint(SHADE, [
      { x0: 0.18, y0: 0.13, x1: 0.82, y1: 0.78, rgb: PANEL },
      { x0: 0.25, y0: 0.2, x1: 0.32, y1: 0.24, rgb: LEGEND },
    ]);
    const a = detectScreen(f)!;
    expect(a.kind).toBe('start-skill');
    expect(a.x).toBeCloseTo(0.285, 1);
    expect(a.y).toBeGreaterThan(0.24);
  });

  it('一般遊玩畫面（四角 HUD 面板、零星白字）不觸發', () => {
    const f = paint(GRASS, [
      { x0: 0, y0: 0, x1: 0.22, y1: 0.14, rgb: PANEL }, // 左上資訊
      { x0: 0.86, y0: 0, x1: 1, y1: 0.27, rgb: PANEL }, // 右上小地圖
      { x0: 0.86, y0: 0.42, x1: 1, y1: 0.56, rgb: PANEL }, // 右側傷害
      { x0: 0.42, y0: 0.9, x1: 0.67, y1: 1, rgb: PANEL }, // 下方技能列
      { x0: 0.5, y0: 0.3, x1: 0.53, y1: 0.32, rgb: [255, 255, 255] }, // 傷害數字
    ]);
    expect(detectScreen(f)).toBeNull();
  });

  it('沒被壓暗的畫面中央出現亮色（技能閃光）不當成確認框', () => {
    const f = paint(GRASS, [{ x0: 0.38, y0: 0.4, x1: 0.62, y1: 0.6, rgb: PANEL }]);
    expect(detectScreen(f)).toBeNull();
  });
});

/** 升級視窗：白底面板＋三張卡（外框色＝稀有度） */
function levelUp(borders: RGB[]): Frame {
  const rects: { x0: number; y0: number; x1: number; y1: number; rgb: RGB }[] = [
    { x0: 0.18, y0: 0.2, x1: 0.82, y1: 0.8, rgb: PANEL },
  ];
  borders.forEach((rgb, k) => {
    const x0 = 0.2 + k * 0.2;
    rects.push({ x0, y0: 0.26, x1: x0 + 0.18, y1: 0.72, rgb }); // 外框
    rects.push({ x0: x0 + 0.01, y0: 0.27, x1: x0 + 0.17, y1: 0.71, rgb: PANEL }); // 卡身
  });
  return paint(GRASS, rects);
}
const COMMON: RGB = [189, 201, 230];
const RARE: RGB = [77, 140, 255];
const EPIC: RGB = [179, 89, 242];

describe('pickRarestCard', () => {
  it('點稀有度最高的卡（史詩在第 3 張）', () => {
    const p = pickRarestCard(levelUp([RARE, COMMON, EPIC]))!;
    expect(p.rarity).toBe('epic');
    expect(p.x).toBeCloseTo(0.69, 1);
  });

  it('都是普通卡時不處理（交給「1」）', () => {
    expect(pickRarestCard(levelUp([COMMON, COMMON, COMMON]))).toBeNull();
  });

  it('detectScreen 回傳 level-up 動作', () => {
    expect(detectScreen(levelUp([COMMON, RARE, COMMON]))!.kind).toBe('level-up');
  });
});

describe('createScreenHandler', () => {
  const act = { kind: 'result' as const, x: 0.4, y: 0.95 };

  it('連續 2 次才動作，之後冷卻', () => {
    const h = createScreenHandler(2, 2500);
    expect(h.update(act, 0)).toBeNull();
    expect(h.update(act, 500)).toEqual(act);
    expect(h.update(act, 1000)).toBeNull();
    expect(h.update(act, 1500)).toBeNull(); // 冷卻中
    expect(h.update(act, 3000)).toEqual(act); // 冷卻結束、畫面還在 → 再點一次
  });

  it('中間斷掉要重新累積', () => {
    const h = createScreenHandler(2, 2500);
    h.update(act, 0);
    h.update(null, 500);
    expect(h.update(act, 1000)).toBeNull();
  });
});
