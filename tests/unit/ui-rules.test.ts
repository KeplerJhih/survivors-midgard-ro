import { describe, expect, it } from 'vitest';
import type { Frame } from '@/core/vision/frame';
import { parseLayout, type Region } from '@/core/vision/layout';
import { decideByLayout, keepTabs, keepTiles, pickKeepRow } from '@/core/vision/ui-rules';

type RGB = [number, number, number];
const W = 640;
const H = 448;

/** 依序畫矩形（0~1 座標）：外框 1px 用 border 色，內部 fill 色；後畫的蓋前面 */
function draw(bg: RGB, boxes: { x0: number; y0: number; x1: number; y1: number; fill: RGB; border?: RGB }[], H = 448): Frame {
  const data = new Uint8ClampedArray(W * H * 4);
  for (let i = 0; i < W * H; i++) data.set([...bg, 255], i * 4);
  for (const b of boxes) {
    const X0 = Math.round(b.x0 * W), X1 = Math.round(b.x1 * W), Y0 = Math.round(b.y0 * H), Y1 = Math.round(b.y1 * H);
    for (let y = Y0; y < Y1; y++)
      for (let x = X0; x < X1; x++) {
        const edge = x <= X0 + 1 || x >= X1 - 2 || y <= Y0 + 1 || y >= Y1 - 2;
        data.set([...(edge ? (b.border ?? [150, 155, 170]) : b.fill), 255], (y * W + x) * 4);
      }
  }
  return { width: W, height: H, data };
}

const GRASS: RGB = [90, 120, 60];
const PANEL: RGB = [248, 249, 252];
const BTN: RGB = [236, 240, 252];
const decide = (f: Frame) => decideByLayout(f, parseLayout(f));

describe('decideByLayout（結構判斷）', () => {
  it('升級：一排三張卡 → 點外框最稀有（史詩）的那張', () => {
    const f = draw(GRASS, [
      { x0: 0.18, y0: 0.18, x1: 0.82, y1: 0.8, fill: PANEL },
      { x0: 0.2, y0: 0.25, x1: 0.39, y1: 0.73, fill: PANEL, border: [189, 201, 230] },
      { x0: 0.41, y0: 0.25, x1: 0.59, y1: 0.73, fill: PANEL, border: [77, 140, 255] },
      { x0: 0.61, y0: 0.25, x1: 0.8, y1: 0.73, fill: PANEL, border: [179, 89, 242] },
    ]);
    const a = decide(f)!;
    expect(a.kind).toBe('level-up');
    expect(a.x).toBeCloseTo(0.705, 1);
  });

  describe('轉職：大面板內左右兩張職業卡', () => {
    // 實機：只切出有預設焦點藍框的左卡，右卡外框淡、和面板連成一塊
    const f = draw(GRASS, [
      { x0: 0.24, y0: 0.08, x1: 0.76, y1: 0.92, fill: PANEL },
      { x0: 0.25, y0: 0.21, x1: 0.49, y1: 0.86, fill: PANEL, border: [84, 140, 242] },
    ]);
    it('預設（左）→ 點左卡', () => {
      const a = decideByLayout(f, parseLayout(f))!;
      expect(a.kind).toBe('job');
      expect(a.x).toBeCloseTo(0.37, 1);
    });
    it('設定右邊 → 點面板內的鏡像位置（右卡）', () => {
      const a = decideByLayout(f, parseLayout(f), undefined, { jobPath: 'second' })!;
      expect(a.kind).toBe('job');
      expect(a.x).toBeCloseTo(0.63, 1);
    });
    it('實機 1080×854：面板高只有 0.594、右卡被歸為 panel → 仍認得出、右邊點鏡像位置', () => {
      const f = { width: 640, height: 506, data: new Uint8ClampedArray(640 * 506 * 4) };
      const regions = [
        { kind: 'other' as const, x0: 0.2, y0: 0.202, x1: 0.8, y1: 0.796, fill: 0.32, luma: 230 },
        { kind: 'card' as const, x0: 0.212, y0: 0.292, x1: 0.492, y1: 0.753, fill: 0.77, luma: 240 },
        { kind: 'panel' as const, x0: 0.511, y0: 0.48, x1: 0.784, y1: 0.745, fill: 0.74, luma: 240 },
      ];
      const a = decideByLayout(f, regions, undefined, { jobPath: 'second' })!;
      expect(a.kind).toBe('job');
      expect(a.x).toBeCloseTo(0.648, 2);
      expect(decideByLayout(f, regions)!.x).toBeCloseTo(0.352, 2);
    });
    it('實機 1568×713：職業卡被切成上下好幾塊 panel（立繪區左右兩半＋技能區），沒有完整的卡 → 仍認得出、依設定點右卡（修正前被當成初始技能、點了左邊 High Wizard）', () => {
      const f = { width: 640, height: 291, data: new Uint8ClampedArray(640 * 291 * 4) };
      const regions = [
        { kind: 'other' as const, x0: 0.258, y0: 0.038, x1: 0.742, y1: 0.959, fill: 0.4, luma: 230 },
        { kind: 'panel' as const, x0: 0.269, y0: 0.165, x1: 0.383, y1: 0.416, fill: 0.8, luma: 230 },
        { kind: 'panel' as const, x0: 0.384, y0: 0.165, x1: 0.492, y1: 0.416, fill: 0.8, luma: 230 },
        { kind: 'panel' as const, x0: 0.269, y0: 0.423, x1: 0.492, y1: 0.9, fill: 0.8, luma: 240 },
        { kind: 'panel' as const, x0: 0.509, y0: 0.423, x1: 0.73, y1: 0.89, fill: 0.8, luma: 240 },
      ];
      const a = decideByLayout(f, regions, undefined, { jobPath: 'second' })!;
      expect(a.kind).toBe('job');
      expect(a.x).toBeGreaterThan(0.55);
      expect(decideByLayout(f, regions)!.x).toBeLessThan(0.45);
    });
    it('腐化寶箱（Hel / Valhalla 兩張卡在面板下半部）不是轉職畫面（實機 Thor Volcano：被當成轉職、照「右邊」選了 Valhalla）', () => {
      const f = { width: 640, height: 291, data: new Uint8ClampedArray(640 * 291 * 4) };
      const regions = [
        { kind: 'other' as const, x0: 0.228, y0: 0.017, x1: 0.77, y1: 0.983, fill: 0.38, luma: 239 },
        { kind: 'panel' as const, x0: 0.234, y0: 0.447, x1: 0.494, y1: 0.973, fill: 0.76, luma: 246 },
        { kind: 'panel' as const, x0: 0.503, y0: 0.447, x1: 0.764, y1: 0.973, fill: 0.83, luma: 246 },
        { kind: 'button' as const, x0: 0.244, y0: 0.914, x1: 0.484, y1: 0.952, fill: 0.82, luma: 255 },
      ];
      expect(decideByLayout(f, regions, undefined, { jobPath: 'second' })?.kind).not.toBe('job');
    });
    it('兩張都切得出來 → 依設定點對應的那張', () => {
      const g = draw(GRASS, [
        { x0: 0.24, y0: 0.08, x1: 0.76, y1: 0.92, fill: PANEL },
        { x0: 0.25, y0: 0.21, x1: 0.49, y1: 0.86, fill: PANEL, border: [84, 140, 242] },
        { x0: 0.51, y0: 0.21, x1: 0.75, y1: 0.86, fill: PANEL, border: [150, 155, 170] },
      ]);
      expect(decideByLayout(g, parseLayout(g), undefined, { jobPath: 'second' })!.x).toBeCloseTo(0.63, 1);
      expect(decideByLayout(g, parseLayout(g))!.x).toBeCloseTo(0.37, 1);
    });
  });

  it('腐化寶箱：兩張卡各有按鈕 → 點右卡的按鈕', () => {
    const f = draw(GRASS, [
      { x0: 0.1, y0: 0.12, x1: 0.9, y1: 0.9, fill: PANEL },
      { x0: 0.18, y0: 0.45, x1: 0.49, y1: 0.88, fill: PANEL },
      { x0: 0.2, y0: 0.8, x1: 0.47, y1: 0.86, fill: BTN },
      { x0: 0.51, y0: 0.45, x1: 0.82, y1: 0.88, fill: PANEL },
      { x0: 0.53, y0: 0.8, x1: 0.8, y1: 0.86, fill: BTN },
    ]);
    const a = decide(f)!;
    expect(a.kind).toBe('corrupt');
    expect(a.x).toBeGreaterThan(0.6);
  });

  it('腐化寶箱：設定走 Niflheim 路線 → 點左卡（Hel）的按鈕', () => {
    const f = draw(GRASS, [
      { x0: 0.1, y0: 0.12, x1: 0.9, y1: 0.9, fill: PANEL },
      { x0: 0.18, y0: 0.45, x1: 0.49, y1: 0.88, fill: PANEL },
      { x0: 0.2, y0: 0.8, x1: 0.47, y1: 0.86, fill: BTN },
      { x0: 0.51, y0: 0.45, x1: 0.82, y1: 0.88, fill: PANEL },
      { x0: 0.53, y0: 0.8, x1: 0.8, y1: 0.86, fill: BTN },
    ]);
    const a = decideByLayout(f, parseLayout(f), undefined, { corruptPick: 'left' })!;
    expect(a.kind).toBe('corrupt');
    expect(a.x).toBeCloseTo(0.335, 1);
    expect(a.y).toBeCloseTo(0.83, 1);
  });

  describe('腐化寶箱只切出一張卡（實機 kh_dun01 1080×491：右卡沒切出來，左卡按鈕被當成一般視窗主按鈕 → 選了 Hel）', () => {
    const f = { width: 640, height: 291, data: new Uint8ClampedArray(640 * 291 * 4) };
    const R = (kind: Region['kind'], x0: number, y0: number, x1: number, y1: number, fill: number): Region => ({ kind, x0, y0, x1, y1, fill, luma: 240 });
    const regions = [
      R('panel', 0.228, 0.017, 0.77, 0.983, 0.598),
      R('panel', 0.008, 0.034, 0.18, 0.172, 0.587),
      R('other', 0.873, 0.045, 0.992, 0.34, 0.409),
      R('panel', 0.234, 0.447, 0.494, 0.973, 0.75),
      R('other', 0.878, 0.553, 1, 0.684, 0.342),
      R('button', 0.244, 0.914, 0.484, 0.952, 0.823),
    ];
    it('路線天堂 → 點鏡像位置的右卡（Valhalla）', () => {
      const a = decideByLayout(f, regions, undefined, { corruptPick: 'right' });
      expect(a?.kind).toBe('corrupt');
      expect(a?.x).toBeCloseTo(0.634, 2);
      expect(a?.y).toBeCloseTo(0.933, 2);
    });
    it('路線尼福爾海姆 → 點切出來的左卡（Hel）', () => {
      const a = decideByLayout(f, regions, undefined, { corruptPick: 'left' });
      expect(a?.kind).toBe('corrupt');
      expect(a?.x).toBeCloseTo(0.364, 2);
    });
  });

  it('倉庫已滿的替換視窗（小面板內一大格物品＋右下兩顆按鈕）→ 點左邊的取消', () => {
    const boxes: { x0: number; y0: number; x1: number; y1: number; fill: RGB; border?: RGB }[] = [
      { x0: 0.31, y0: 0.29, x1: 0.69, y1: 0.7, fill: PANEL },
    ];
    for (let r = 0; r < 3; r++)
      for (let c = 0; c < 6; c++)
        boxes.push({ x0: 0.33 + c * 0.05, y0: 0.35 + r * 0.09, x1: 0.33 + c * 0.05 + 0.04, y1: 0.35 + r * 0.09 + 0.065, fill: [200, 180, 220], border: [150, 120, 190] });
    boxes.push({ x0: 0.585, y0: 0.645, x1: 0.625, y1: 0.69, fill: BTN });
    boxes.push({ x0: 0.635, y0: 0.645, x1: 0.68, y1: 0.69, fill: BTN });
    const a = decide(draw([40, 50, 40], boxes))!;
    expect(a.kind).toBe('storage-full');
    expect(a.x).toBeLessThan(0.63);
    expect(a.y).toBeGreaterThan(0.6);
  });

  it('結算頁三塊面板（中、右各有一顆按鈕在中段）不是腐化寶箱', () => {
    const f = draw(GRASS, [
      { x0: 0.06, y0: 0.1, x1: 0.94, y1: 0.95, fill: PANEL },
      { x0: 0.08, y0: 0.27, x1: 0.32, y1: 0.62, fill: PANEL, border: [189, 201, 230] },
      { x0: 0.33, y0: 0.27, x1: 0.63, y1: 0.62, fill: PANEL, border: [189, 201, 230] },
      { x0: 0.43, y0: 0.55, x1: 0.53, y1: 0.6, fill: BTN },
      { x0: 0.64, y0: 0.27, x1: 0.92, y1: 0.62, fill: PANEL, border: [189, 201, 230] },
      { x0: 0.74, y0: 0.45, x1: 0.82, y1: 0.5, fill: BTN },
    ]);
    expect(decide(f)?.kind).not.toBe('corrupt');
  });

  it('結算：全寬面板底部 4 顆按鈕 → 第 2 顆（再玩一次）', () => {
    const f = draw(GRASS, [
      { x0: 0.04, y0: 0.01, x1: 0.96, y1: 0.99, fill: PANEL },
      { x0: 0.3, y0: 0.92, x1: 0.37, y1: 0.97, fill: BTN },
      { x0: 0.38, y0: 0.92, x1: 0.44, y1: 0.97, fill: BTN },
      { x0: 0.45, y0: 0.92, x1: 0.62, y1: 0.97, fill: BTN },
      { x0: 0.63, y0: 0.92, x1: 0.7, y1: 0.97, fill: BTN },
    ]);
    const a = decide(f)!;
    expect(a.kind).toBe('result');
    expect(a.x).toBeCloseTo(0.41, 1);
  });

  it('結算：只有 3 顆按鈕（沒解鎖新地圖）→ 第 1 顆（再玩一次），不點最寬的「前往城鎮」', () => {
    const f = draw(GRASS, [
      { x0: 0.04, y0: 0.01, x1: 0.96, y1: 0.99, fill: PANEL },
      { x0: 0.3, y0: 0.92, x1: 0.37, y1: 0.97, fill: BTN },
      { x0: 0.38, y0: 0.92, x1: 0.62, y1: 0.97, fill: BTN },
      { x0: 0.63, y0: 0.92, x1: 0.7, y1: 0.97, fill: BTN },
    ]);
    const a = decide(f)!;
    expect(a.kind).toBe('result');
    expect(a.x).toBeCloseTo(0.335, 1);
  });

  it('選地圖：右側直立面板右下角獨自的按鈕「選擇」', () => {
    const f = draw([60, 70, 50], [
      { x0: 0.625, y0: 0.17, x1: 0.986, y1: 0.855, fill: PANEL },
      { x0: 0.873, y0: 0.8, x1: 0.975, y1: 0.845, fill: BTN },
    ]);
    const a = decide(f)!;
    expect(a.kind).toBe('map-select');
    expect(a.x).toBeCloseTo(0.92, 1);
  });

  it('確認框：小面板底部 2 顆按鈕 → 最右', () => {
    const f = draw([40, 45, 30], [
      { x0: 0.36, y0: 0.45, x1: 0.64, y1: 0.6, fill: PANEL },
      { x0: 0.48, y0: 0.54, x1: 0.55, y1: 0.585, fill: BTN },
      { x0: 0.56, y0: 0.54, x1: 0.63, y1: 0.585, fill: BTN },
    ]);
    const a = decide(f)!;
    expect(a.kind).toBe('dialog');
    expect(a.x).toBeCloseTo(0.595, 1);
  });

  it('確認框：左邊按鈕有焦點藍框（「不存放裝備？」的重新選擇）→ 點左邊，不點右邊的仍要離開', () => {
    const f = draw([40, 45, 30], [
      { x0: 0.36, y0: 0.45, x1: 0.64, y1: 0.6, fill: PANEL },
      { x0: 0.48, y0: 0.54, x1: 0.55, y1: 0.585, fill: BTN, border: [70, 110, 230] },
      { x0: 0.56, y0: 0.54, x1: 0.63, y1: 0.585, fill: BTN },
    ]);
    const a = decide(f)!;
    expect(a.kind).toBe('dialog');
    expect(a.x).toBeCloseTo(0.515, 1);
  });

  it('被壓暗背景上的置中對話框（按鈕切不出來）→ 點右下角', () => {
    const f = draw([110, 112, 118], [{ x0: 0.366, y0: 0.513, x1: 0.634, y1: 0.592, fill: PANEL }]);
    const a = decide(f)!;
    expect(a.kind).toBe('dialog');
    expect(a.x).toBeCloseTo(0.607, 1);
    expect(a.y).toBeCloseTo(0.576, 1);
  });

  it('一般遊玩畫面（四角有亮 HUD）中央亮塊不當成對話框', () => {
    const f = draw(GRASS, [
      { x0: 0, y0: 0, x1: 0.22, y1: 0.14, fill: PANEL },
      { x0: 0.86, y0: 0, x1: 1, y1: 0.27, fill: PANEL },
      { x0: 0.4, y0: 0.45, x1: 0.6, y1: 0.55, fill: PANEL },
    ]);
    expect(decide(f)?.kind).not.toBe('dialog');
  });

  it('暫停選單：先點置中寬按鈕「繼續」，絕不點最下排（含放棄本局）', () => {
    const f = draw(GRASS, [
      { x0: 0.24, y0: 0.2, x1: 0.76, y1: 0.8, fill: PANEL },
      { x0: 0.25, y0: 0.6, x1: 0.75, y1: 0.66, fill: BTN }, // 繼續
      { x0: 0.25, y0: 0.72, x1: 0.37, y1: 0.77, fill: BTN },
      { x0: 0.38, y0: 0.72, x1: 0.5, y1: 0.77, fill: BTN },
      { x0: 0.51, y0: 0.72, x1: 0.63, y1: 0.77, fill: BTN },
      { x0: 0.64, y0: 0.72, x1: 0.75, y1: 0.77, fill: BTN }, // 放棄本局
    ]);
    const a = decide(f)!;
    expect(a.kind).toBe('modal');
    expect(a.y).toBeCloseTo(0.63, 1);
  });

  it('準備/選地圖：最下排明顯最寬的按鈕', () => {
    const f = draw(GRASS, [
      { x0: 0.15, y0: 0.23, x1: 0.85, y1: 0.77, fill: PANEL },
      { x0: 0.27, y0: 0.71, x1: 0.31, y1: 0.76, fill: BTN },
      { x0: 0.32, y0: 0.71, x1: 0.39, y1: 0.76, fill: BTN },
      { x0: 0.4, y0: 0.71, x1: 0.48, y1: 0.76, fill: BTN },
      { x0: 0.56, y0: 0.71, x1: 0.73, y1: 0.76, fill: BTN }, // 出發冒險
    ]);
    const a = decide(f)!;
    expect(a.kind).toBe('map-select');
    expect(a.x).toBeCloseTo(0.645, 1);
  });

  it('窄高視窗（1080×906）選地圖：UI 依寬度縮小，右側資訊面板內容多（填滿率 0.44）→ 仍點右下「選擇」', () => {
    const DARK: RGB = [60, 50, 40];
    const H2 = 537;
    const f = draw(GRASS, [
      { x0: 0.01, y0: 0.22, x1: 0.61, y1: 0.79, fill: DARK }, // 地圖
      { x0: 0.622, y0: 0.225, x1: 0.98, y1: 0.793, fill: PANEL }, // 資訊面板
      { x0: 0.64, y0: 0.25, x1: 0.96, y1: 0.37, fill: DARK }, // 面板內的圖示/文字（壓低填滿率）
      { x0: 0.64, y0: 0.4, x1: 0.96, y1: 0.55, fill: DARK },
      { x0: 0.64, y0: 0.6, x1: 0.96, y1: 0.64, fill: DARK },
      { x0: 0.869, y0: 0.75, x1: 0.97, y1: 0.786, fill: BTN }, // 選擇 ▶（內部高 0.024）
    ], H2);
    const a = decideByLayout(f, parseLayout(f))!;
    expect(a.kind).toBe('map-select');
    expect(a.x).toBeCloseTo(0.92, 1);
    expect(a.y).toBeCloseTo(0.768, 1);
  });

  it('結算頁底排只切得出有焦點藍框的寬「選擇目的地 · XX 已解鎖！」→ 點它右邊的再玩一次（實機 640×291）', () => {
    const FOCUS: RGB = [77, 107, 199];
    const f = draw(GRASS, [
      { x0: 0.161, y0: 0.014, x1: 0.839, y1: 0.986, fill: PANEL }, // 結算頁大面板
      { x0: 0.345, y0: 0.912, x1: 0.48, y1: 0.97, fill: FOCUS, border: FOCUS }, // 焦點藍框
      { x0: 0.353, y0: 0.924, x1: 0.475, y1: 0.959, fill: BTN, border: BTN }, // 選擇目的地 · Lutie 已解鎖！
    ], 291);
    const a = decideByLayout(f, parseLayout(f))!;
    expect(a.kind).toBe('result');
    expect(a.x).toBeCloseTo(0.509, 2); // 再玩一次（實機 0.4875~0.533）
    expect(a.y).toBeCloseTo(0.94, 1);
  });

  it('「選擇目的地」沒有已解鎖字樣、很窄（實機 Niflheim 0.386~0.436）→ 仍點它右邊的再玩一次，不點它（點了會進選地圖）', () => {
    const FOCUS: RGB = [77, 107, 199];
    const f = draw(GRASS, [
      { x0: 0.148, y0: 0.014, x1: 0.852, y1: 0.986, fill: PANEL },
      { x0: 0.382, y0: 0.912, x1: 0.44, y1: 0.955, fill: FOCUS, border: FOCUS },
      { x0: 0.388, y0: 0.921, x1: 0.434, y1: 0.946, fill: BTN, border: BTN },
    ], 291);
    const a = decideByLayout(f, parseLayout(f))!;
    expect(a.kind).toBe('result');
    expect(a.x).toBeGreaterThan(0.45); // 再玩一次（實機 0.45~0.49）
    expect(a.x).toBeLessThan(0.49);
  });

  it('沒解鎖新地圖、底排只有 3 顆（焦點在再玩一次本身，實機 0.412~0.458）→ 點它，不點右邊的前往 Prontera', () => {
    const FOCUS: RGB = [77, 107, 199];
    const f = draw(GRASS, [
      { x0: 0.148, y0: 0.014, x1: 0.852, y1: 0.986, fill: PANEL },
      { x0: 0.41, y0: 0.912, x1: 0.46, y1: 0.955, fill: FOCUS, border: FOCUS },
      { x0: 0.416, y0: 0.921, x1: 0.454, y1: 0.946, fill: BTN, border: BTN },
    ], 291);
    const a = decideByLayout(f, parseLayout(f))!;
    expect(a.kind).toBe('result');
    expect(a.x).toBeGreaterThan(0.41);
    expect(a.x).toBeLessThan(0.46);
  });

  it('3 顆結算頁焦點跑到寬的「前往 Prontera · 可以轉生了！」→ 點它左邊的再玩一次，不點它（實機：點了 3 次進城鎮）', () => {
    // 實機 1568×713（640 取樣）：再玩一次 0.38~0.422、前往 Prontera 0.433~0.567（焦點），面板 0.15~0.85
    const FOCUS: RGB = [77, 107, 199];
    const f = draw(GRASS, [
      { x0: 0.15, y0: 0.014, x1: 0.85, y1: 0.986, fill: PANEL },
      { x0: 0.38, y0: 0.921, x1: 0.422, y1: 0.959, fill: BTN },
      { x0: 0.429, y0: 0.912, x1: 0.571, y1: 0.968, fill: FOCUS, border: FOCUS },
      { x0: 0.433, y0: 0.921, x1: 0.567, y1: 0.959, fill: BTN, border: BTN },
    ], 291);
    const a = decideByLayout(f, parseLayout(f))!;
    expect(a.kind).toBe('result');
    expect(a.x).toBeGreaterThan(0.38);
    expect(a.x).toBeLessThan(0.422);
  });

  it('任務 NPC 視窗內容多（填滿率低、切成 other）→ 點右下有焦點藍框的「我來幫忙！」（實機 Sir Aldo）', () => {
    const DARK: RGB = [70, 60, 50];
    const FOCUS: RGB = [77, 107, 199];
    const f = draw(GRASS, [
      { x0: 0.256, y0: 0.086, x1: 0.744, y1: 0.904, fill: PANEL }, // 視窗
      { x0: 0.27, y0: 0.12, x1: 0.73, y1: 0.4, fill: DARK }, // 頭像、對話（壓低填滿率）
      { x0: 0.27, y0: 0.6, x1: 0.73, y1: 0.75, fill: DARK },
      { x0: 0.6, y0: 0.855, x1: 0.66, y1: 0.895, fill: BTN }, // 先不要（無焦點）
      { x0: 0.672, y0: 0.852, x1: 0.742, y1: 0.898, fill: FOCUS, border: FOCUS }, // 我來幫忙！的焦點框
      { x0: 0.676, y0: 0.858, x1: 0.738, y1: 0.892, fill: BTN, border: BTN },
    ], 291);
    const a = decideByLayout(f, parseLayout(f))!;
    expect(a).not.toBeNull();
    expect(a.x).toBeCloseTo(0.707, 1);
    expect(a.y).toBeCloseTo(0.875, 1);
  });

  it('結算頁只有 1 件可帶：物品格邊框淡（亮度差 < 18）切不出來 → 用較細的邊緣門檻再找一次（實機 Turtle Island 傳說 1 件）', () => {
    const FOCUS: RGB = [77, 107, 199];
    const P: RGB = [247, 247, 247];
    const f = draw(GRASS, [
      { x0: 0.161, y0: 0.014, x1: 0.839, y1: 0.986, fill: P, border: [150, 155, 170] }, // 結算頁大面板
      { x0: 0.484, y0: 0.808, x1: 0.516, y1: 0.887, fill: P, border: [235, 235, 235] }, // 唯一的物品格（邊框只差 12）
      { x0: 0.345, y0: 0.912, x1: 0.48, y1: 0.97, fill: FOCUS, border: FOCUS },
      { x0: 0.353, y0: 0.924, x1: 0.475, y1: 0.959, fill: BTN, border: BTN }, // 選擇目的地（焦點）
    ], 291);
    const a = decideByLayout(f, parseLayout(f))!;
    expect(a.kind).toBe('result');
    expect(a.keep?.length).toBe(1);
    expect(a.keep![0]!.x).toBeCloseTo(0.5, 1);
    expect(a.keep![0]!.y).toBeCloseTo(0.85, 1);
  });

  it('物品格邊框更淡（亮度差 < 8，門檻 8 也切不出來）→ 再降到 5 找（實機 Cursed Abbey 無盡模式：傳說 2 件一件都沒帶）', () => {
    const FOCUS: RGB = [77, 107, 199];
    const P: RGB = [247, 247, 247];
    const f = draw(GRASS, [
      { x0: 0.161, y0: 0.014, x1: 0.839, y1: 0.986, fill: P, border: [150, 155, 170] },
      { x0: 0.467, y0: 0.814, x1: 0.497, y1: 0.887, fill: P, border: [241, 241, 241] }, // 邊框只差 6
      { x0: 0.505, y0: 0.814, x1: 0.536, y1: 0.887, fill: P, border: [241, 241, 241] },
      { x0: 0.345, y0: 0.912, x1: 0.48, y1: 0.97, fill: FOCUS, border: FOCUS },
      { x0: 0.353, y0: 0.924, x1: 0.475, y1: 0.959, fill: BTN, border: BTN },
    ], 291);
    const a = decideByLayout(f, parseLayout(f))!;
    expect(a.kind).toBe('result');
    expect(a.keep?.length).toBe(2);
  });

  it('物品格邊框差不到 5（門檻 5 也時有時無）→ 再降到 4 找（實機 Payon Cave 傳說 2 件：8 張畫面一半切不出來，打倒 MVP 卻一件都沒帶）', () => {
    const FOCUS: RGB = [77, 107, 199];
    const P: RGB = [247, 247, 247];
    const f = draw(GRASS, [
      { x0: 0.161, y0: 0.014, x1: 0.839, y1: 0.986, fill: P, border: [150, 155, 170] },
      { x0: 0.464, y0: 0.814, x1: 0.495, y1: 0.887, fill: P, border: [243, 243, 243] }, // 邊框只差 4
      { x0: 0.505, y0: 0.814, x1: 0.536, y1: 0.887, fill: P, border: [243, 243, 243] },
      { x0: 0.345, y0: 0.912, x1: 0.48, y1: 0.97, fill: FOCUS, border: FOCUS },
      { x0: 0.353, y0: 0.924, x1: 0.475, y1: 0.959, fill: BTN, border: BTN },
    ], 291);
    const a = decideByLayout(f, parseLayout(f))!;
    expect(a.kind).toBe('result');
    expect(a.keep?.length).toBe(2);
  });

  it('物品格下方標價是一整排 zeny 數字（沒打倒 MVP）→ keepPaid；只有兩個字的「免費」→ 不標，紫色分頁的紫字「免費」也不標', () => {
    const FOCUS: RGB = [77, 107, 199];
    const P: RGB = [247, 247, 247];
    // 價格數字一筆一筆有空隙：標籤範圍內每 4 欄挖掉 1 欄（實心色塊會被當成格子的彩色底框）
    const gaps = (f: Frame) => {
      for (const [x0, x1] of [[0.466, 0.493], [0.507, 0.534]] as const)
        for (let y = Math.round(0.862 * f.height); y <= Math.round(0.874 * f.height); y++)
          for (let x = Math.round(x0 * f.width); x <= Math.round(x1 * f.width); x += 4) {
            const i = (y * f.width + x) * 4;
            if (f.data[i] !== 247) (f.data as Uint8ClampedArray).set([...P, 255], i);
          }
      return f;
    };
    const page = (label: RGB, wide = true) =>
      gaps(draw(GRASS, [
        { x0: 0.161, y0: 0.014, x1: 0.839, y1: 0.986, fill: P, border: [150, 155, 170] },
        { x0: 0.464, y0: 0.8, x1: 0.495, y1: 0.887, fill: P, border: [200, 200, 205] },
        { x0: 0.505, y0: 0.8, x1: 0.536, y1: 0.887, fill: P, border: [200, 200, 205] },
        { x0: wide ? 0.466 : 0.476, y0: 0.862, x1: wide ? 0.493 : 0.484, y1: 0.874, fill: label, border: label },
        { x0: wide ? 0.507 : 0.517, y0: 0.862, x1: wide ? 0.534 : 0.525, y1: 0.874, fill: label, border: label },
        { x0: 0.345, y0: 0.912, x1: 0.48, y1: 0.97, fill: FOCUS, border: FOCUS },
        { x0: 0.353, y0: 0.924, x1: 0.475, y1: 0.959, fill: BTN, border: BTN },
      ], 291));
    const paid = decideByLayout(page([195, 150, 216]), parseLayout(page([195, 150, 216])))!;
    expect(paid.kind).toBe('result');
    expect(paid.keep?.length).toBeGreaterThan(0);
    expect(paid.keepPaid).toBe(true);
    const free = decideByLayout(page([223, 135, 59], false), parseLayout(page([223, 135, 59], false)))!;
    expect(free.keep?.length).toBeGreaterThan(0);
    expect(free.keepPaid).toBeUndefined();
    // 紫色分頁：「免費」也是紫字（實機 Turtle Island 打倒 MVP 的結算頁，被舊的「看顏色」規則誤判成付費、3 件都沒帶）
    const freePurple = decideByLayout(page([195, 150, 216], false), parseLayout(page([195, 150, 216], false)))!;
    expect(freePurple.keep?.length).toBeGreaterThan(0);
    expect(freePurple.keepPaid).toBeUndefined();
    // 藍色分頁：格子底框是一條連續的藍線、比掃描範圍短（實機：被當成價格 → 打倒 MVP 卻一件都沒帶）
    const blueEdge = (label: RGB) => {
      const f = page(label, false);
      for (const [x0, x1] of [[0.466, 0.493], [0.507, 0.534]] as const)
        for (let x = Math.round(x0 * f.width); x <= Math.round(x1 * f.width); x++)
          (f.data as Uint8ClampedArray).set([90, 140, 230, 255], (Math.round(0.885 * f.height) * f.width + x) * 4);
      return f;
    };
    const freeBlue = decideByLayout(blueEdge([223, 135, 59]), parseLayout(blueEdge([223, 135, 59])))!;
    expect(freeBlue.keep?.length).toBeGreaterThan(0);
    expect(freeBlue.keepPaid).toBeUndefined();
  });

  it('只切出 1 格、左邊還有一格物品圖示（格子沒切出來）→ 用格寬推格距往左補（實機：評分最高的左格沒帶）', () => {
    const FOCUS: RGB = [77, 107, 199];
    const P: RGB = [247, 247, 247];
    // 左格：沒有可切的邊框，只有物品圖示（深淺交錯的直條）
    const icon = [0, 1, 2, 3, 4, 5].map((k) => ({
      x0: 0.47 + k * 0.004,
      y0: 0.825,
      x1: 0.472 + k * 0.004,
      y1: 0.875,
      fill: (k % 2 ? [60, 60, 60] : [200, 120, 40]) as RGB,
      border: (k % 2 ? [60, 60, 60] : [200, 120, 40]) as RGB,
    }));
    const f = draw(GRASS, [
      { x0: 0.161, y0: 0.014, x1: 0.839, y1: 0.986, fill: P, border: [150, 155, 170] },
      ...icon,
      { x0: 0.505, y0: 0.814, x1: 0.536, y1: 0.887, fill: P, border: [235, 235, 235] },
      { x0: 0.345, y0: 0.912, x1: 0.48, y1: 0.97, fill: FOCUS, border: FOCUS },
      { x0: 0.353, y0: 0.924, x1: 0.475, y1: 0.959, fill: BTN, border: BTN },
    ], 291);
    // 右格用實機切出的區塊（0.505~0.536 × 0.814~0.887；合成圖切出的會比實機窄）
    const regions = [
      ...parseLayout(f).filter((r) => !(r.y0 > 0.8 && r.y1 < 0.9)),
      { kind: 'other' as const, x0: 0.505, y0: 0.814, x1: 0.536, y1: 0.887, fill: 0.6, luma: 253 },
    ];
    const a = decideByLayout(f, regions)!;
    expect(a.kind).toBe('result');
    expect(a.keep?.length).toBe(2);
    expect(a.keep![0]!.x).toBeCloseTo(0.481, 2);
  });

  it('底部 HUD 的寬條（已保留寶箱 [開啟]）不當成寬按鈕', () => {
    const f = draw(GRASS, [{ x0: 0.42, y0: 0.86, x1: 0.67, y1: 0.93, fill: BTN }]);
    expect(decide(f)).toBeNull();
  });

  it('沒有大面板包住的「卡片列」（技能白光）不當成升級', () => {
    const f = draw(GRASS, [
      { x0: 0.2, y0: 0.25, x1: 0.39, y1: 0.73, fill: PANEL, border: [77, 140, 255] },
      { x0: 0.41, y0: 0.25, x1: 0.59, y1: 0.73, fill: PANEL },
    ]);
    expect(decide(f)).toBeNull();
  });

  it('任務完成視窗：寬的獎勵列不是按鈕，點右下的小「繼續」', () => {
    const f = draw(GRASS, [
      { x0: 0.2, y0: 0.27, x1: 0.8, y1: 0.8, fill: PANEL },
      { x0: 0.21, y0: 0.56, x1: 0.79, y1: 0.64, fill: BTN }, // 獎勵列
      { x0: 0.75, y0: 0.755, x1: 0.795, y1: 0.795, fill: BTN }, // 繼續
    ]);
    const a = decide(f)!;
    expect(a.x).toBeGreaterThan(0.74);
    expect(a.y).toBeGreaterThan(0.74);
  });

  it('首領戰：上方中央的血條面板不當成寬按鈕', () => {
    const f = draw(GRASS, [
      { x0: 0.34, y0: 0.0, x1: 0.66, y1: 0.12, fill: PANEL },
      { x0: 0.38, y0: 0.03, x1: 0.62, y1: 0.06, fill: BTN },
    ]);
    expect(decide(f)).toBeNull();
  });

  it('城鎮：明亮地面＋左上 4 顆按鈕一排，不當成結算頁', () => {
    const f = draw([225, 225, 228], [
      { x0: 0.01, y0: 0.01, x1: 0.07, y1: 0.045, fill: BTN },
      { x0: 0.07, y0: 0.01, x1: 0.12, y1: 0.045, fill: BTN },
      { x0: 0.12, y0: 0.01, x1: 0.21, y1: 0.045, fill: BTN },
      { x0: 0.22, y0: 0.01, x1: 0.28, y1: 0.045, fill: BTN },
    ]);
    expect(decide(f)?.kind).not.toBe('result');
  });

  it('任務 NPC 視窗在寬畫面（1568×713）也算「寬」、又高 → 不是結算頁；點有焦點的「我來幫忙！」（實機 Thor Volcano：當成結算頁一直點「先不要」）', () => {
    const f = { width: 640, height: 291, data: new Uint8ClampedArray(640 * 291 * 4) };
    const regions = [
      { kind: 'other' as const, x0: 0.216, y0: 0.017, x1: 0.783, y1: 0.983, fill: 0.38, luma: 239 },
      { kind: 'other' as const, x0: 0.223, y0: 0.399, x1: 0.777, y1: 0.9, fill: 0.44, luma: 246 },
      { kind: 'panel' as const, x0: 0.234, y0: 0.619, x1: 0.766, y1: 0.732, fill: 0.87, luma: 254 },
      { kind: 'panel' as const, x0: 0.234, y0: 0.759, x1: 0.766, y1: 0.876, fill: 0.69, luma: 254 },
      { kind: 'button' as const, x0: 0.644, y0: 0.931, x1: 0.691, y1: 0.969, fill: 0.38, luma: 255 },
      { kind: 'button' as const, x0: 0.703, y0: 0.931, x1: 0.777, y1: 0.969, fill: 0.42, luma: 255 },
    ];
    // 「我來幫忙！」外圈的焦點藍框
    const [bx0, bx1, by0, by1] = [Math.round(0.703 * 640), Math.round(0.777 * 640), Math.round(0.931 * 291), Math.round(0.969 * 291)];
    for (let y = by0 - 2; y <= by1 + 1; y++)
      for (let x = bx0 - 2; x <= bx1 + 1; x++)
        if (x < bx0 || x >= bx1 || y < by0 || y >= by1) f.data.set([84, 140, 242, 255], (y * 640 + x) * 4);
    const a = decideByLayout(f, regions);
    expect(a?.kind).not.toBe('result');
    expect(a?.x).toBeCloseTo(0.74, 2);
  });

  it('任務視窗兩顆都沾到藍框時，點藍框最完整的「我來幫忙！」（實機 kh_dun01：「先不要」上左右三邊也有藍 → 一直拒絕任務、視窗反覆跳出）', () => {
    const f = { width: 640, height: 291, data: new Uint8ClampedArray(640 * 291 * 4) };
    const regions = [
      { kind: 'panel' as const, x0: 0.212, y0: 0.017, x1: 0.787, y1: 0.983, fill: 0.81, luma: 245 },
      { kind: 'button' as const, x0: 0.645, y0: 0.931, x1: 0.694, y1: 0.969, fill: 0.34, luma: 255 },
      { kind: 'button' as const, x0: 0.706, y0: 0.931, x1: 0.78, y1: 0.969, fill: 0.42, luma: 255 },
    ];
    const blue = (x: number, y: number) => f.data.set([84, 140, 242, 255], (y * 640 + x) * 4);
    // 「我來幫忙！」：四邊完整焦點框
    {
      const [bx0, bx1, by0, by1] = [Math.round(0.706 * 640), Math.round(0.78 * 640), Math.round(0.931 * 291), Math.round(0.969 * 291)];
      for (let y = by0 - 2; y <= by1 + 1; y++)
        for (let x = bx0 - 2; x <= bx1 + 1; x++) if (x < bx0 || x >= bx1 || y < by0 || y >= by1) blue(x, y);
    }
    // 「先不要」：上、左、右沾到一些藍（約 25%），下緣沒有
    {
      const [bx0, bx1, by0, by1] = [Math.round(0.645 * 640), Math.round(0.694 * 640), Math.round(0.931 * 291), Math.round(0.969 * 291)];
      for (let x = bx0; x < bx1; x++) blue(x, by0 - 1);
      for (let y = by0; y < by1; y++) (blue(bx0 - 1, y), blue(bx1, y));
    }
    const a = decideByLayout(f, regions);
    expect(a?.kind).toBe('dialog');
    expect(a?.x).toBeCloseTo(0.743, 2);
  });

  it('初始技能一排 6 張切成近正方形的面板（不是直立卡片）→ 仍認成選技能、點第一張（實機 kh_dun01 1080×491：認不出、卡在選技能）', () => {
    const f = { width: 640, height: 291, data: new Uint8ClampedArray(640 * 291 * 4) };
    const R = (kind: Region['kind'], x0: number, y0: number, x1: number, y1: number, fill: number): Region => ({ kind, x0, y0, x1, y1, fill, luma: 240 });
    const regions = [
      R('other', 0.055, 0.175, 0.945, 0.821, 0.421),
      R('panel', 0.214, 0.299, 0.347, 0.54, 0.792),
      R('panel', 0.358, 0.299, 0.494, 0.605, 0.716),
      R('panel', 0.506, 0.299, 0.642, 0.605, 0.787),
      R('panel', 0.653, 0.299, 0.786, 0.605, 0.887),
      R('panel', 0.8, 0.299, 0.933, 0.605, 0.866),
      R('panel', 0.066, 0.302, 0.202, 0.608, 0.831),
      R('button', 0.214, 0.533, 0.347, 0.605, 0.816),
      R('other', 0.38, 0.68, 0.494, 0.794, 0.785),
      R('other', 0.506, 0.68, 0.62, 0.794, 0.833),
    ];
    const a = decideByLayout(f, regions);
    expect(a?.kind).toBe('start-skill');
    expect(a?.x).toBeCloseTo(0.134, 2);
  });

  it('左上 HUD 一排小面板（被大色塊包住）不是選技能（實機 kh_dun01：判成選技能 @0.094,0.086）', () => {
    const f = { width: 640, height: 291, data: new Uint8ClampedArray(640 * 291 * 4) };
    const R = (kind: Region['kind'], x0: number, y0: number, x1: number, y1: number, fill: number): Region => ({ kind, x0, y0, x1, y1, fill, luma: 240 });
    const regions = [
      R('other', 0.0, 0.03, 0.6, 0.6, 0.4),
      ...[0.01, 0.045, 0.08, 0.115, 0.15].map((x) => R('panel', x, 0.06, x + 0.03, 0.11, 0.8)),
    ];
    expect(decideByLayout(f, regions)?.kind).not.toBe('start-skill');
  });

  it('貼著畫面頂端的 HUD 面板（基本資訊、MVP 血條等）不是 2×2 選項格（實機 kh_dun01：判成選技能 @0.094,0.093）', () => {
    const f = { width: 640, height: 291, data: new Uint8ClampedArray(640 * 291 * 4) };
    const R = (kind: Region['kind'], x0: number, y0: number, x1: number, y1: number, fill: number): Region => ({ kind, x0, y0, x1, y1, fill, luma: 240 });
    const regions = [
      R('panel', 0.008, 0.014, 0.18, 0.172, 0.562),
      R('panel', 0.181, 0.014, 0.311, 0.192, 0.61),
      R('panel', 0.494, 0.014, 0.659, 0.158, 0.678),
      R('other', 0, 0.014, 0.914, 0.969, 0.371),
      R('other', 0.869, 0.045, 0.992, 0.34, 0.382),
      R('other', 0.327, 0.052, 0.384, 0.265, 0.282),
      R('other', 0, 0.113, 0.041, 0.515, 0.344),
      R('other', 0.341, 0.271, 0.414, 0.381, 0.549),
      R('other', 0.417, 0.271, 0.458, 0.381, 0.474),
      R('other', 0.917, 0.56, 0.981, 0.684, 0.759),
    ];
    expect(decideByLayout(f, regions)?.kind).not.toBe('start-skill');
  });

  it('場景裡大小相近、但不同列也不同欄的兩塊亮地板不是 2×2 選項格（實機 kh_dun01：判成選技能 @0.514,0.271）', () => {
    const f = { width: 640, height: 291, data: new Uint8ClampedArray(640 * 291 * 4) };
    const R = (kind: Region['kind'], x0: number, y0: number, x1: number, y1: number, fill: number): Region => ({ kind, x0, y0, x1, y1, fill, luma: 240 });
    const regions = [
      R('panel', 0.008, 0.038, 0.18, 0.172, 0.58),
      R('other', 0.869, 0.045, 0.992, 0.34, 0.419),
      R('other', 0, 0.172, 0.595, 1, 0.331),
      R('panel', 0.256, 0.172, 0.439, 0.299, 0.734),
      R('panel', 0.452, 0.172, 0.577, 0.371, 0.584),
      R('other', 0.509, 0.419, 0.603, 0.598, 0.428),
      R('other', 0.175, 0.426, 0.272, 0.557, 0.411),
      R('panel', 0.025, 0.718, 0.122, 0.935, 0.61),
    ];
    expect(decideByLayout(f, regions)?.kind).not.toBe('start-skill');
  });

  it('結算頁一排 3 個統計面板不是選技能', () => {
    const f = { width: 640, height: 291, data: new Uint8ClampedArray(640 * 291 * 4) };
    const R = (kind: Region['kind'], x0: number, y0: number, x1: number, y1: number, fill: number): Region => ({ kind, x0, y0, x1, y1, fill, luma: 240 });
    const regions = [
      R('panel', 0.1, 0.05, 0.9, 0.95, 0.8),
      R('panel', 0.12, 0.3, 0.37, 0.6, 0.8),
      R('panel', 0.38, 0.3, 0.62, 0.6, 0.8),
      R('panel', 0.63, 0.3, 0.88, 0.6, 0.8),
    ];
    expect(decideByLayout(f, regions)?.kind).not.toBe('start-skill');
  });

  it('初始技能 2×2 選項格：點色帶與眾不同的「上次選擇」那張', () => {
    const f = draw(GRASS, [
      { x0: 0.31, y0: 0.22, x1: 0.69, y1: 0.78, fill: PANEL },
      { x0: 0.33, y0: 0.3, x1: 0.49, y1: 0.5, fill: PANEL },
      { x0: 0.33, y0: 0.3, x1: 0.49, y1: 0.34, fill: [255, 200, 160], border: [217, 107, 13] }, // 上次選擇色帶
      { x0: 0.51, y0: 0.3, x1: 0.67, y1: 0.5, fill: PANEL },
      { x0: 0.35, y0: 0.56, x1: 0.49, y1: 0.76, fill: PANEL },
      { x0: 0.51, y0: 0.56, x1: 0.65, y1: 0.76, fill: PANEL },
    ]);
    const a = decide(f)!;
    expect(a.kind).toBe('start-skill');
    expect(a.x).toBeLessThan(0.5);
    expect(a.y).toBeLessThan(0.55);
  });

  it('寶箱視窗：小「繼續」被文字切碎 → 點面板底部中線的殘片', () => {
    const f = draw(GRASS, [
      { x0: 0.26, y0: 0.26, x1: 0.74, y1: 0.74, fill: PANEL },
      { x0: 0.485, y0: 0.68, x1: 0.515, y1: 0.725, fill: BTN, border: [90, 110, 200] },
    ]);
    const a = decide(f)!;
    expect(a.x).toBeCloseTo(0.5, 1);
    expect(a.y).toBeGreaterThan(0.66);
  });

  it('寶箱清單視窗：底部有「全部販賣」按鈕＋小「繼續」殘片 → 點右邊的繼續', () => {
    const f = draw(GRASS, [
      { x0: 0.263, y0: 0.124, x1: 0.738, y1: 0.874, fill: PANEL },
      { x0: 0.431, y0: 0.816, x1: 0.525, y1: 0.851, fill: BTN, border: [90, 110, 200] },
      { x0: 0.539, y0: 0.818, x1: 0.569, y1: 0.851, fill: BTN, border: [90, 110, 200] },
    ]);
    const a = decide(f)!;
    expect(a).not.toBeNull();
    expect(a.x).toBeGreaterThan(0.53);
    expect(a.y).toBeGreaterThan(0.8);
  });

  it('等級要轉給誰：大面板內一堆等寬小卡、沒按鈕 → 點左上第一張', () => {
    const tiles = [0.066, 0.192, 0.319, 0.442, 0.569, 0.698, 0.825].map((x0) => ({ x0, y0: 0.27, x1: x0 + 0.11, y1: 0.42, fill: PANEL, border: [189, 201, 230] as RGB }));
    const f = draw(GRASS, [
      { x0: 0.025, y0: 0.161, x1: 0.975, y1: 0.837, fill: [225, 228, 236] },
      ...tiles,
      { x0: 0.381, y0: 0.44, x1: 0.492, y1: 0.59, fill: PANEL, border: [189, 201, 230] },
      { x0: 0.508, y0: 0.44, x1: 0.619, y1: 0.59, fill: PANEL, border: [189, 201, 230] },
    ]);
    const a = decide(f)!;
    expect(a).not.toBeNull();
    expect(a.x).toBeCloseTo(0.12, 1);
    expect(a.y).toBeCloseTo(0.345, 1);
  });

  it('寶箱視窗：寬的獎勵列像按鈕、下方小「繼續」→ 點繼續不點獎勵列', () => {
    const f = draw(GRASS, [
      { x0: 0.263, y0: 0.216, x1: 0.738, y1: 0.782, fill: PANEL },
      { x0: 0.3, y0: 0.531, x1: 0.7, y1: 0.595, fill: BTN, border: [120, 200, 120] },
      { x0: 0.484, y0: 0.72, x1: 0.516, y1: 0.765, fill: BTN, border: [90, 110, 200] },
    ]);
    const a = decide(f)!;
    expect(a).not.toBeNull();
    expect(a.y).toBeGreaterThan(0.7);
  });

  it('MVP 勝利選擇：小面板內上下兩顆等寬按鈕 → 點上面的「繼續無盡模式」', () => {
    const f = draw([40, 45, 55], [
      { x0: 0.353, y0: 0.361, x1: 0.647, y1: 0.639, fill: PANEL },
      { x0: 0.365, y0: 0.52, x1: 0.635, y1: 0.565, fill: BTN, border: [90, 140, 255] },
      { x0: 0.365, y0: 0.585, x1: 0.635, y1: 0.63, fill: BTN, border: [189, 201, 230] },
    ]);
    const a = decide(f)!;
    expect(a).not.toBeNull();
    expect(a.y).toBeLessThan(0.57);
    expect(a.y).toBeGreaterThan(0.51);
    expect(a.victory).toBe(true); // 只在打倒 MVP 後出現 → 標記給外掛記下「打倒過 MVP」
  });

  it('MVP 勝利選擇：兩顆按鈕被合併成一塊 → 點上半部（繼續無盡模式）', () => {
    const f = draw([40, 45, 55], [
      { x0: 0.352, y0: 0.359, x1: 0.647, y1: 0.641, fill: PANEL },
      { x0: 0.367, y0: 0.526, x1: 0.633, y1: 0.618, fill: BTN, border: [189, 201, 230] },
    ]);
    const a = decide(f)!;
    expect(a).not.toBeNull();
    expect(a.y).toBeGreaterThan(0.53);
    expect(a.y).toBeLessThan(0.56);
    expect(a.victory).toBe(true);
  });

  it('無盡模式結算：底排只切出頭尾兩顆 → 點空隙前 1/4（再玩一次）', () => {
    const f = draw([60, 70, 90], [
      { x0: 0.075, y0: 0.02, x1: 0.925, y1: 0.985, fill: PANEL },
      { x0: 0.333, y0: 0.211, x1: 0.62, y1: 0.566, fill: PANEL, border: [189, 201, 230] },
      { x0: 0.633, y0: 0.211, x1: 0.906, y1: 0.566, fill: PANEL, border: [189, 201, 230] },
      { x0: 0.361, y0: 0.93, x1: 0.422, y1: 0.97, fill: BTN, border: [90, 110, 200] },
      { x0: 0.588, y0: 0.93, x1: 0.639, y1: 0.97, fill: BTN, border: [90, 110, 200] },
    ]);
    const a = decide(f)!;
    expect(a.kind).toBe('result');
    expect(a.x).toBeGreaterThan(0.43);
    expect(a.x).toBeLessThan(0.49);
  });

  it('寶箱長清單：底部按鈕切不出來，只有預設焦點的藍框 → 點藍框', () => {
    const f = draw(GRASS, [{ x0: 0.266, y0: 0.01, x1: 0.734, y1: 0.995, fill: PANEL }]);
    // 藍色焦點外框（2px），內部與面板同色
    const X0 = Math.round(0.53 * W), X1 = Math.round(0.58 * W), Y0 = Math.round(0.92 * H), Y1 = Math.round(0.97 * H);
    for (let y = Y0; y < Y1; y++)
      for (let x = X0; x < X1; x++)
        if (x <= X0 + 1 || x >= X1 - 2 || y <= Y0 + 1 || y >= Y1 - 2) (f.data as Uint8ClampedArray).set([90, 110, 220, 255], (y * W + x) * 4);
    const a = decide(f)!;
    expect(a).not.toBeNull();
    expect(a.x).toBeCloseTo(0.555, 1);
    expect(a.y).toBeGreaterThan(0.9);
  });

  it('窄視窗（1080×869）結算頁：面板 0.88W 只有 1.1H 也要認成結算頁，不把兩顆按鈕當確認框點「前往 Prontera」', () => {
    const w = 640, h = 515;
    const data = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < w * h; i++) data.set([...GRASS, 255], i * 4);
    const box = (x0: number, y0: number, x1: number, y1: number, fill: RGB, border: RGB = [150, 155, 170]) => {
      const X0 = Math.round(x0 * w), X1 = Math.round(x1 * w), Y0 = Math.round(y0 * h), Y1 = Math.round(y1 * h);
      for (let y = Y0; y < Y1; y++)
        for (let x = X0; x < X1; x++) {
          const edge = x <= X0 + 1 || x >= X1 - 2 || y <= Y0 + 1 || y >= Y1 - 2;
          data.set([...(edge ? border : fill), 255], (y * w + x) * 4);
        }
    };
    // 實機區塊（640×515 取樣）：面板 0.059~0.941 × 0.095~0.903；底排切出 [再玩一次][前往 Prontera · 可以轉生了！]
    box(0.059, 0.095, 0.941, 0.903, PANEL);
    box(0.348, 0.85, 0.402, 0.895, BTN);
    box(0.414, 0.85, 0.584, 0.895, BTN);
    const a = decideByLayout({ width: w, height: h, data }, parseLayout({ width: w, height: h, data }));
    expect(a?.kind).not.toBe('dialog');
    if (a) expect(a.x < 0.414 || a.x > 0.584).toBe(true); // 不點「前往 Prontera」
  });

  it('MVP 寶箱清單：只切得出左邊的「全部販賣」、焦點藍框也沒認到 → 點它右邊的「繼續」，不點販賣', () => {
    const f = draw(GRASS, [
      { x0: 0.263, y0: 0.138, x1: 0.738, y1: 0.862, fill: PANEL },
      { x0: 0.43, y0: 0.812, x1: 0.525, y1: 0.841, fill: BTN },
    ]);
    const a = decide(f)!;
    expect(a).not.toBeNull();
    expect(a.x).toBeGreaterThan(0.53);
  });

  it('首領寶箱 [全部販賣][繼續] 緊貼：繼續的藍框落在販賣鈕外圈一側 → 仍點繼續', () => {
    const f = draw([35, 45, 30], [
      { x0: 0.26, y0: 0.33, x1: 0.74, y1: 0.7, fill: PANEL },
      { x0: 0.43, y0: 0.64, x1: 0.53, y1: 0.69, fill: BTN, border: [190, 195, 210] },
      { x0: 0.533, y0: 0.64, x1: 0.58, y1: 0.69, fill: BTN, border: [90, 110, 220] },
    ]);
    const a = decide(f)!;
    expect(a).not.toBeNull();
    expect(a.x).toBeGreaterThan(0.53);
  });

  it('首領寶箱對話框（背景壓暗）：點有焦點藍框的「繼續」，不點右下角空白', () => {
    const f = draw([35, 45, 30], [{ x0: 0.26, y0: 0.33, x1: 0.74, y1: 0.7, fill: PANEL }]);
    // [全部販賣 (F)]（無焦點）與 [繼續]（焦點藍框）
    const btn = (x0: number, x1: number, frame: RGB) => {
      const X0 = Math.round(x0 * W), X1 = Math.round(x1 * W), Y0 = Math.round(0.65 * H), Y1 = Math.round(0.69 * H);
      for (let y = Y0; y < Y1; y++)
        for (let x = X0; x < X1; x++)
          if (x <= X0 + 1 || x >= X1 - 2 || y <= Y0 + 1 || y >= Y1 - 2) (f.data as Uint8ClampedArray).set([...frame, 255], (y * W + x) * 4);
    };
    btn(0.43, 0.53, [236, 238, 244]); // 邊框淡，切不出來（實機）
    btn(0.535, 0.575, [90, 110, 220]);
    const a = decide(f)!;
    expect(a).not.toBeNull();
    expect(a.x).toBeCloseTo(0.555, 1);
    expect(a.y).toBeCloseTo(0.67, 1);
  });

  it('MVP 巢穴的淺色石板地（滿版亮區）＋下方技能列的藍色圖示 → 不是視窗、不點技能列', () => {
    // 實機：Glast Heim 墓園巢穴打贏後，地面被切成 (0,0.38)~(1,1) 的大面板，焦點規則把技能列藍框當「繼續」一直點、卡著不去出口
    const f = draw(GRASS, [{ x0: 0, y0: 0.38, x1: 1, y1: 1, fill: [200, 200, 196] }]);
    const X0 = Math.round(0.6 * W), X1 = Math.round(0.65 * W), Y0 = Math.round(0.91 * H), Y1 = Math.round(0.96 * H);
    for (let y = Y0; y < Y1; y++)
      for (let x = X0; x < X1; x++)
        if (x <= X0 + 1 || x >= X1 - 2 || y <= Y0 + 1 || y >= Y1 - 2) (f.data as Uint8ClampedArray).set([90, 110, 220, 255], (y * W + x) * 4);
    expect(decide(f)).toBeNull();
  });

  it('相距很遠的兩張「卡」（小視窗兩側露出的面板邊）不是卡片列', () => {
    const f = draw(GRASS, [
      { x0: 0.064, y0: 0.01, x1: 0.934, y1: 0.989, fill: [225, 228, 236] },
      { x0: 0.084, y0: 0.216, x1: 0.192, y1: 0.584, fill: PANEL, border: [189, 201, 230] },
      { x0: 0.82, y0: 0.216, x1: 0.916, y1: 0.584, fill: PANEL, border: [189, 201, 230] },
    ]);
    const a = decide(f);
    expect(a?.kind).not.toBe('start-skill');
    expect(a?.kind).not.toBe('level-up');
  });

  describe('城鎮主選單（角色選擇等）：主面板左邊緊貼一條直立的選單列 → 不點任何東西', () => {
    // 實機 1568×713「角色選擇」：主面板 0.273~0.727 × 0.217~0.836、左側選單列（角色/Prontera/圖鑑/個人資料/裝備/好友）
    // 0.213~0.265 × 0.26~0.80、三張角色卡、右下 [OK][取消]。原本被當成選地圖點 OK → 換成當頁亮著的別的職業開新局
    const SIDE = { x0: 0.213, y0: 0.26, x1: 0.265, y1: 0.8, fill: PANEL };
    const MAIN = { x0: 0.273, y0: 0.217, x1: 0.727, y1: 0.836, fill: PANEL };
    const OK = { x0: 0.655, y0: 0.795, x1: 0.69, y1: 0.83, fill: BTN };
    const CANCEL = { x0: 0.69, y0: 0.795, x1: 0.727, y1: 0.83, fill: BTN };
    it('整條選單列切成一塊', () => {
      const f = draw(GRASS, [
        SIDE,
        MAIN,
        { x0: 0.32, y0: 0.29, x1: 0.423, y1: 0.53, fill: PANEL },
        { x0: 0.448, y0: 0.29, x1: 0.551, y1: 0.53, fill: PANEL },
        { x0: 0.577, y0: 0.29, x1: 0.68, y1: 0.53, fill: PANEL },
        OK,
        CANCEL,
      ]);
      expect(decide(f)?.kind).toBe('hub');
    });
    it('選單列切成一格一格的圖示', () => {
      const f = draw(GRASS, [
        MAIN,
        ...[0, 1, 2, 3, 4, 5].map((i) => ({ x0: 0.218, y0: 0.27 + i * 0.09, x1: 0.26, y1: 0.34 + i * 0.09, fill: PANEL })),
        OK,
        CANCEL,
      ]);
      expect(decide(f)?.kind).toBe('hub');
    });
    it('選地圖（左地圖、右資訊面板，中間沒有窄直條）不是主選單', () => {
      const f = draw(GRASS, [
        { x0: 0.07, y0: 0.07, x1: 0.58, y1: 0.95, fill: [170, 150, 100] },
        { x0: 0.59, y0: 0.07, x1: 0.93, y1: 0.95, fill: PANEL },
        { x0: 0.83, y0: 0.88, x1: 0.92, y1: 0.94, fill: BTN },
      ]);
      expect(decide(f)?.kind).not.toBe('hub');
    });
  });

  it('結算頁底排只切得出最右的「更換職業」→ 不能當成選地圖右下角的「選擇」點它（實機 1568×713：差點換職業）', () => {
    // 實機 Cursed Abbey 死亡結算（640×291 取樣）：面板 0.158~0.841 × 0.014~0.986，底排 [再玩一次][前往 Prontera][更換職業]
    // 只切出更換職業 → 被「選地圖右下角獨自的按鈕」規則點下去，進角色選擇頁
    const f = draw(GRASS, [{ x0: 0.158, y0: 0.014, x1: 0.841, y1: 0.986, fill: PANEL }], 291);
    const regions = [
      { kind: 'panel' as const, x0: 0.158, y0: 0.014, x1: 0.841, y1: 0.986, fill: 0.6, luma: 240 },
      { kind: 'button' as const, x0: 0.361, y0: 0.605, x1: 0.412, y1: 0.632, fill: 0.9, luma: 235 },
      { kind: 'button' as const, x0: 0.541, y0: 0.921, x1: 0.583, y1: 0.959, fill: 0.9, luma: 235 },
    ];
    const a = decideByLayout(f, regions);
    expect(a?.kind).not.toBe('map-select');
    if (a) expect(a.x).toBeLessThan(0.53);
  });

  it('結算頁面板較窄（0.195~0.805）：底排圓角記號只掃面板內，不把兩側暗色場景算成記號（實機 Payon Cave 紫色兩排分頁）', () => {
    // 實機 640×291：切到紫色分頁（兩排物品）後底排一顆也切不出來；掃描範圍 0.15~0.85 包到面板外的場景
    // → 每列都多兩群、湊不成 4~5 群 → 落到焦點規則當成 modal（差點點「選擇目的地」），第 3 件沒帶就離開
    const DARK: RGB = [150, 155, 170];
    const marks = [0.398, 0.448, 0.494, 0.558, 0.6].map((x) => ({ x0: x, y0: 0.955, x1: x + 0.006, y1: 0.966, fill: DARK, border: DARK }));
    const f = draw(GRASS, [{ x0: 0.195, y0: 0.014, x1: 0.805, y1: 0.986, fill: PANEL }, ...marks], 291);
    const regions = [{ kind: 'panel' as const, x0: 0.195, y0: 0.014, x1: 0.805, y1: 0.986, fill: 0.59, luma: 246 }];
    const a = decideByLayout(f, regions)!;
    expect(a.kind).toBe('result');
    expect(a.x).toBeCloseTo(0.473, 2);
  });

  it('初始技能（窄寬面板 0.197~0.803 × 0.124~0.873）：下排技能卡內的說明文字不是結算頁按鈕（實機 Payon Cave：一直點卡片間空隙、卡住）', () => {
    const P = (x0: number, x1: number, y0: number, y1: number) => ({ x0, y0, x1, y1, fill: PANEL });
    // 實機技能卡外框淺（亮度 > 200，不會被當成圓角記號）；卡內說明框的邊線 / 文字才暗
    const LIGHT: RGB = [215, 220, 235];
    const DARK: RGB = [150, 155, 170];
    const boxes = [P(0.197, 0.803, 0.124, 0.873), P(0.212, 0.347, 0.251, 0.557), P(0.653, 0.786, 0.247, 0.553), P(0.316, 0.431, 0.625, 0.845), P(0.441, 0.559, 0.625, 0.845), P(0.569, 0.684, 0.625, 0.845)];
    // 卡內說明文字（實機 0.770 這列暗像素分成 5 群 → 被解讀成 4 顆按鈕的邊界）
    const notes = [[0.333, 0.377], [0.394, 0.397], [0.453, 0.542], [0.581, 0.616], [0.631, 0.659]].map(([x0, x1]) => ({ x0: x0!, y0: 0.766, x1: x1!, y1: 0.774, fill: DARK, border: DARK }));
    const f = draw(GRASS, [boxes[0]!, ...boxes.slice(1).map((b) => ({ ...b, border: LIGHT })), ...notes], 291);
    const regions: Region[] = boxes.map((b, i) => ({ kind: 'panel', x0: b.x0, y0: b.y0, x1: b.x1, y1: b.y1, fill: i ? 0.75 : 0.49, luma: 240 }));
    const a = decideByLayout(f, regions);
    expect(a?.kind).not.toBe('result');
  });

  it('初始技能：下排技能卡沒切出來時，卡內說明文字也不是結算頁按鈕（實機 Payon Cave：點了 Ninja Mastery）', () => {
    const P = (x0: number, x1: number, y0: number, y1: number) => ({ x0, y0, x1, y1, fill: PANEL });
    const LIGHT: RGB = [215, 220, 235];
    const DARK: RGB = [150, 155, 170];
    const boxes = [P(0.198, 0.802, 0.127, 0.873), P(0.214, 0.347, 0.296, 0.553), P(0.361, 0.494, 0.296, 0.553), P(0.506, 0.639, 0.296, 0.553), P(0.653, 0.786, 0.296, 0.553), P(0.316, 0.431, 0.625, 0.845), P(0.441, 0.559, 0.625, 0.845), P(0.569, 0.684, 0.625, 0.845)];
    // 卡內說明文字（實機 0.770 這列暗像素分成 5 群 → 被解讀成 4 顆按鈕的邊界）
    const notes = [[0.333, 0.377], [0.394, 0.397], [0.453, 0.542], [0.581, 0.616], [0.631, 0.659]].map(([x0, x1]) => ({ x0: x0!, y0: 0.766, x1: x1!, y1: 0.774, fill: DARK, border: DARK }));
    const f = draw(GRASS, [boxes[0]!, ...boxes.slice(1).map((b) => ({ ...b, border: LIGHT })), ...notes], 291);
    const regions: Region[] = boxes.slice(0, 5).map((b, i) => ({ kind: 'panel', x0: b.x0, y0: b.y0, x1: b.x1, y1: b.y1, fill: i ? 0.75 : 0.53, luma: 240 }));
    const a = decideByLayout(f, regions);
    expect(a?.kind).not.toBe('result');
  });

  it('一般遊玩畫面（只有小 HUD 面板）不動作', () => {
    const f = draw(GRASS, [
      { x0: 0, y0: 0, x1: 0.22, y1: 0.14, fill: PANEL },
      { x0: 0.86, y0: 0, x1: 1, y1: 0.27, fill: PANEL },
    ]);
    expect(decide(f)).toBeNull();
  });
});

describe('寬畫面（1568×713）結算頁', () => {
  it('面板只佔 0.71 寬（UI 依高度縮放）仍認得出結算、點再玩一次', () => {
    const WW = 704, HH = 320;
    const data = new Uint8ClampedArray(WW * HH * 4);
    for (let i = 0; i < WW * HH; i++) data.set([...GRASS, 255], i * 4);
    const box = (x0: number, y0: number, x1: number, y1: number, fill: RGB) => {
      const X0 = Math.round(x0 * WW), X1 = Math.round(x1 * WW), Y0 = Math.round(y0 * HH), Y1 = Math.round(y1 * HH);
      for (let y = Y0; y < Y1; y++)
        for (let x = X0; x < X1; x++) {
          const edge = x <= X0 + 1 || x >= X1 - 2 || y <= Y0 + 1 || y >= Y1 - 2;
          data.set([...(edge ? [150, 155, 170] : fill), 255], (y * WW + x) * 4);
        }
    };
    box(0.145, 0.12, 0.855, 0.88, PANEL);
    box(0.36, 0.8, 0.42, 0.85, BTN);
    box(0.43, 0.8, 0.49, 0.85, BTN);
    box(0.5, 0.8, 0.58, 0.85, BTN);
    box(0.59, 0.8, 0.65, 0.85, BTN);
    const f = { width: WW, height: HH, data };
    const a = decideByLayout(f, parseLayout(f))!;
    expect(a.kind).toBe('result');
    expect(a.x).toBeCloseTo(0.46, 1);
  });
});

describe('結算頁帶回 Kafra 倉庫物品格', () => {
  // 實機 1568×713（640 取樣）：16 格中切出 14 格；第 8 格右上有「x1」標籤（倉庫已有）→ 外框往上凸
  const tile = (x0: number, x1: number, y0 = 0.763) => ({ kind: 'other' as const, x0, y0, x1, y1: 0.832, fill: 0.65, luma: 230 });
  const regions = [
    tile(0.194, 0.225), tile(0.233, 0.263), tile(0.272, 0.302), tile(0.309, 0.344), tile(0.348, 0.378),
    tile(0.388, 0.417), tile(0.425, 0.459), tile(0.464, 0.494), tile(0.498, 0.544, 0.732),
    tile(0.541, 0.575), tile(0.58, 0.609),
  ];
  it('由左到右、排除倉庫已有的那格', () => {
    const k = keepTiles(regions, 1568 / 713);
    expect(k.length).toBe(10);
    expect(k[0]!.x).toBeCloseTo(0.21, 2);
    expect(k.some((t) => t.x > 0.5 && t.x < 0.53)).toBe(false);
  });
  it('物品格上方的稀有度分頁：目前分頁（按下、較暗）標 pressed', () => {
    const tabs = [
      { kind: 'button' as const, x0: 0.475, y0: 0.67, x1: 0.523, y1: 0.718, fill: 0.56, luma: 222 },
      { kind: 'button' as const, x0: 0.527, y0: 0.674, x1: 0.564, y1: 0.711, fill: 0.5, luma: 252 },
    ];
    const k = keepTiles(regions, 1568 / 713);
    const t = keepTabs([...regions, ...tabs], k);
    expect(t.map((x) => x.pressed)).toEqual([true, false]);
    expect(t[1]!.x).toBeCloseTo(0.5455, 3);
  });

  it('分頁：取物品格正上方最近的一排（不取更上面的「本局卡片」列）；只切出上半截的分頁（other）也算', () => {
    // 實機 Cursed Abbey 無盡模式結算（640×291、邊緣門檻 12）：本局卡片列 0.639~0.684；
    // 分頁 [傳說 (1)] 按下 0.43~0.472 × 0.749~0.797、[紫色 (47)] 只切出上半 0.478~0.522 × 0.753~0.77（other）；
    // 物品格 0.484~0.516 × 0.818~0.887。原本取到本局卡片列、沒有按下的分頁 → 傳說帶完 1 件就離開，紫色 47 件沒帶
    const R = (kind: 'button' | 'other', x0: number, y0: number, x1: number, y1: number, luma = 250) => ({ kind, x0, y0, x1, y1, fill: 0.6, luma });
    const regs = [
      R('button', 0.619, 0.639, 0.658, 0.684),
      R('button', 0.681, 0.639, 0.727, 0.684),
      R('button', 0.278, 0.653, 0.319, 0.68),
      R('other', 0.194, 0.656, 0.252, 0.68),
      R('other', 0.75, 0.656, 0.778, 0.68),
      R('button', 0.43, 0.749, 0.472, 0.797, 221),
      R('other', 0.478, 0.753, 0.522, 0.77, 252),
    ];
    const t = keepTabs(regs, [{ x: 0.5, y: 0.852 }]);
    expect(t.map((x) => x.pressed)).toEqual([true, false]);
    expect(t[1]!.x).toBeCloseTo(0.5, 2);
  });

  it('只有 1 件可帶：上方「本局卡片」列的卡片圖示不算，取分頁鈕正下方的物品格', () => {
    // 實機 1920×873（640 取樣）：卡片圖示 (0.447,0.608) 與物品格 (0.484,0.787) 各 1 格同票 → 原本點到卡片
    const card = { kind: 'other' as const, x0: 0.447, y0: 0.608, x1: 0.467, y1: 0.653, fill: 0.6, luma: 246 };
    const item = { kind: 'other' as const, x0: 0.484, y0: 0.787, x1: 0.515, y1: 0.859, fill: 0.6, luma: 252 };
    const tabs = [0.43, 0.48, 0.53].map((x) => ({ kind: 'button' as const, x0: x, y0: 0.72, x1: x + 0.045, y1: 0.76, fill: 0.6, luma: 240 }));
    const k = keepTiles([card, item, ...tabs], 1920 / 873);
    expect(k).toHaveLength(1);
    expect(k[0]!.y).toBeCloseTo(0.823, 2);
  });

  it('預設門檻只切得出上方「本局卡片」列（上面沒分頁）→ 繼續用細門檻，取分頁鈕正下方的物品格（實機 Ant Hell 640×291：點了 Maya 卡片，傳說 2 件沒帶）', () => {
    const R = (kind: 'panel' | 'other' | 'button', x0: number, y0: number, x1: number, y1: number) => ({ kind, x0, y0, x1, y1, fill: 0.6, luma: 240 });
    // 本局卡片列上方剛好有一顆按鈕（實機預設門檻切出的分頁只有 x 0.72 一顆）
    const base = [R('panel', 0.166, 0.557, 0.834, 0.667), R('other', 0.308, 0.612, 0.333, 0.653), R('button', 0.356, 0.612, 0.406, 0.653), R('button', 0.7, 0.53, 0.74, 0.57)];
    const tabs = [R('button', 0.433, 0.722, 0.473, 0.77), R('button', 0.481, 0.722, 0.519, 0.763), R('button', 0.527, 0.722, 0.566, 0.763)];
    const e8 = [...base, R('button', 0.433, 0.722, 0.475, 0.77)];
    const e5 = [...base, ...tabs, R('other', 0.505, 0.801, 0.536, 0.887)];
    const e4 = [...base, ...tabs, R('other', 0.464, 0.814, 0.495, 0.887), R('other', 0.505, 0.814, 0.536, 0.887)];
    const p = pickKeepRow([base, e8, e5, e4], 640 / 291)!;
    expect(p.found[0]!.y).toBeGreaterThan(0.8);
    // 都沒有分頁（只有一個稀有度、分頁切不出來）→ 照舊用第一個找到的
    expect(pickKeepRow([base], 640 / 291)!.found[0]!.y).toBeCloseTo(0.632, 2);
  });

  it('最下排按鈕列的殘片（底邊 > 0.9）不當物品格', () => {
    const frag = { kind: 'other' as const, x0: 0.45, y0: 0.92, x1: 0.478, y1: 0.959, fill: 0.6, luma: 240 };
    expect(keepTiles([frag], 1568 / 713)).toEqual([]);
  });

  it('上半部的技能圖示列不算', () => {
    const icons = [0.3, 0.34, 0.38, 0.42, 0.46].map((x) => ({ kind: 'other' as const, x0: x, y0: 0.3, x1: x + 0.03, y1: 0.36, fill: 0.6, luma: 200 }));
    expect(keepTiles(icons, 1568 / 713)).toEqual([]);
  });
});

describe('催眠師「你要遺忘哪一招？」', () => {
  it('實機 Ant Hell（640×291 取樣）：10 張技能卡兩排 → 點卡片下方的「全部保留」，不點任何一張卡（點了＝遺忘那招）', () => {
    const f = { width: 640, height: 291, data: new Uint8ClampedArray(640 * 291 * 4) };
    const R = (kind: 'panel' | 'other', x0: number, y0: number, x1: number, y1: number, fill: number) => ({ kind, x0, y0, x1, y1, fill, luma: 248 });
    const regions = [
      R('other', 0.052, 0.137, 0.948, 0.863, 0.44),
      R('panel', 0.067, 0.261, 0.202, 0.57, 0.84),
      R('panel', 0.358, 0.261, 0.495, 0.567, 0.67),
      R('panel', 0.505, 0.261, 0.642, 0.567, 0.63),
      R('panel', 0.214, 0.306, 0.347, 0.567, 0.8),
      R('panel', 0.653, 0.306, 0.786, 0.567, 0.82),
      R('panel', 0.8, 0.306, 0.933, 0.567, 0.76),
      R('other', 0.252, 0.643, 0.366, 0.79, 0.75),
      R('other', 0.378, 0.643, 0.495, 0.79, 0.75),
      R('other', 0.505, 0.643, 0.622, 0.79, 0.73),
      R('other', 0.634, 0.643, 0.748, 0.79, 0.73),
    ];
    const a = decideByLayout(f, regions)!;
    expect(a.kind).toBe('forget');
    expect(a.x).toBeCloseTo(0.5, 1);
    expect(a.y).toBeGreaterThan(0.79);
    expect(a.y).toBeLessThan(0.863);
  });
});

describe('職業技能選擇（6＋3 張）不是遺忘視窗', () => {
  it('實機 Niflheim 轉 Oboro「選擇你的 Oboro 技能」：卡片下方緊貼面板底（沒有「全部保留」鈕）→ 不判成 forget', () => {
    const f = { width: 640, height: 291, data: new Uint8ClampedArray(640 * 291 * 4) };
    const R = (kind: 'panel' | 'other', x0: number, y0: number, x1: number, y1: number, fill: number) => ({ kind, x0, y0, x1, y1, fill, luma: 248 });
    const regions = [
      R('other', 0.052, 0.189, 0.948, 0.808, 0.41),
      R('panel', 0.066, 0.313, 0.2, 0.591, 0.79),
      R('panel', 0.214, 0.313, 0.347, 0.591, 0.71),
      R('panel', 0.358, 0.313, 0.494, 0.591, 0.75),
      R('panel', 0.506, 0.313, 0.641, 0.591, 0.79),
      R('panel', 0.8, 0.313, 0.934, 0.591, 0.78),
      R('panel', 0.652, 0.316, 0.787, 0.595, 0.71),
      R('other', 0.57, 0.663, 0.684, 0.78, 0.72),
      R('other', 0.316, 0.667, 0.43, 0.78, 0.76),
      R('other', 0.441, 0.667, 0.559, 0.78, 0.72),
    ];
    expect(decideByLayout(f, regions)?.kind).not.toBe('forget');
  });
});

describe('MVP 寶箱', () => {
  it('實機 Niflheim（640×291 取樣）：高窄置中面板、唯一按鈕是中間的「+330 z」標籤 → 點右下「繼續」，不點標籤', () => {
    const f = { width: 640, height: 291, data: new Uint8ClampedArray(640 * 291 * 4) };
    const regions = [
      { kind: 'card' as const, x0: 0.309, y0: 0.024, x1: 0.691, y1: 0.976, fill: 0.81, luma: 246 },
      { kind: 'other' as const, x0: 0.394, y0: 0.388, x1: 0.517, y1: 0.409, fill: 0.37, luma: 248 },
      { kind: 'other' as const, x0: 0.347, y0: 0.419, x1: 0.653, y1: 0.423, fill: 1, luma: 239 },
      { kind: 'button' as const, x0: 0.477, y0: 0.746, x1: 0.523, y1: 0.78, fill: 0.37, luma: 244 },
    ];
    const a = decideByLayout(f, regions)!;
    expect(a.kind).toBe('modal');
    // 實機畫面上「繼續」中心約 (0.543, 0.914)
    expect(a.x).toBeCloseTo(0.543, 1);
    expect(Math.abs(a.y - 0.914)).toBeLessThan(0.02);
  });
});

describe('MVP 寶箱：只有一顆置中的「確定」', () => {
  it('寶箱只有一件（腐化碎片）時底部只有置中「確定」（焦點藍框）→ 點它，不點右邊空白（實機 Valhalla：點 3 次空白才靠 Enter 關掉）', () => {
    const BG: RGB = [248, 248, 248];
    const FOCUS: RGB = [77, 107, 199];
    const f = draw(BG, [{ x0: 0.486, y0: 0.82, x1: 0.515, y1: 0.875, fill: [235, 240, 255], border: FOCUS }], 291);
    const regions: Region[] = [
      { kind: 'panel', x0: 0.309, y0: 0.089, x1: 0.691, y1: 0.911, fill: 0.84, luma: 247 },
      { kind: 'button', x0: 0.477, y0: 0.687, x1: 0.523, y1: 0.715, fill: 0.53, luma: 246 },
    ];
    const a = decideByLayout(f, regions)!;
    expect(a.kind).toBe('modal');
    expect(a.x).toBeCloseTo(0.5, 2);
    expect(Math.abs(a.y - 0.847)).toBeLessThan(0.02);
  });
});

describe('戰鬥畫面底部 HUD 不當成對話框', () => {
  it('武器面板兩顆小鈕在場景色塊（other）正下方 → 不是對話框按鈕排（實機 Valhalla MVP 戰：點到「點擊：切換」換了武器）', () => {
    // 實機版面（取自錄下的畫面）：大塊 other 是角色特效範圍；兩顆 button 是底部武器面板內的圖示 / 提示字
    const regions: Region[] = [
      { kind: 'other', x0: 0.2562, y0: 0.5773, x1: 0.5625, y1: 0.9278, fill: 0.27, luma: 207 },
      { kind: 'other', x0: 0.2219, y0: 0.8454, x1: 0.3453, y1: 0.9622, fill: 0.41, luma: 192 },
      { kind: 'button', x0: 0.5719, y0: 0.89, x1: 0.6563, y1: 0.9278, fill: 0.59, luma: 217 },
      { kind: 'button', x0: 0.4047, y0: 0.9175, x1: 0.4281, y1: 0.9485, fill: 0.77, luma: 246 },
      { kind: 'button', x0: 0.3484, y0: 0.9347, x1: 0.3969, y1: 0.9656, fill: 0.3, luma: 244 },
    ];
    const f = draw(GRASS, []);
    expect(decideByLayout(f, regions)?.kind).not.toBe('dialog');
  });

  it('兩顆「按鈕」互相重疊（武器面板的圖示與外框）→ 不是對話框按鈕排', () => {
    // 實機版面：場景亮塊被切成 panel，正下方是武器面板的外框與「切換」圖示，兩者重疊
    const regions: Region[] = [
      { kind: 'panel', x0: 0.3344, y0: 0.7388, x1: 0.4516, y1: 0.9107, fill: 0.5, luma: 233 },
      { kind: 'other', x0: 0.4688, y0: 0.8866, x1: 0.5641, y1: 0.9107, fill: 0.84, luma: 214 },
      { kind: 'button', x0: 0.3484, y0: 0.9175, x1: 0.4281, y1: 0.9656, fill: 0.31, luma: 246 },
      { kind: 'button', x0: 0.4047, y0: 0.9175, x1: 0.4297, y1: 0.9485, fill: 0.79, luma: 244 },
      { kind: 'other', x0: 0.2125, y0: 0.921, x1: 0.9922, y1: 0.9863, fill: 0.07, luma: 226 },
    ];
    expect(decideByLayout(draw(GRASS, []), regions)?.kind).not.toBe('dialog');
  });

  it('任務完成視窗的兩條獎勵橫列不是初始技能卡（實機 Bio Laboratory：一直點獎勵列，靠 Enter 才關）', () => {
    const R = (kind: Region['kind'], x0: number, y0: number, x1: number, y1: number, fill: number, luma: number): Region => ({ kind, x0, y0, x1, y1, fill, luma });
    const regions: Region[] = [
      R('panel', 0.0078, 0.0344, 0.1797, 0.1718, 0.6, 185),
      R('other', 0.3734, 0.0344, 0.4094, 0.0859, 0.78, 195),
      R('other', 0.8953, 0.0447, 0.9922, 0.3402, 0.29, 186),
      R('other', 0.375, 0.0893, 0.4094, 0.1409, 0.76, 197),
      R('other', 0.475, 0.0997, 0.5172, 0.1615, 0.6, 200),
      R('panel', 0.2562, 0.1684, 0.7438, 0.8316, 0.59, 240),
      R('panel', 0.2625, 0.5361, 0.7375, 0.6323, 0.88, 253),
      R('other', 0.9047, 0.5773, 0.9922, 0.6838, 0.27, 181),
      R('panel', 0.2625, 0.6632, 0.7375, 0.7595, 0.73, 253),
      R('button', 0.3484, 0.9141, 0.4281, 0.9656, 0.3, 184),
      R('other', 0.4047, 0.9141, 0.4297, 0.9588, 0.6, 186),
    ];
    // 背景沒被壓暗（實機：遮罩淡，壓暗對話框規則不成立，才落到選項格規則）
    const f = draw([200, 200, 205], [], 291);
    expect(decideByLayout(f, regions)?.kind).not.toBe('start-skill');
  });

  it('武器面板的「切換」小圖示（寬 0.023）不算對話框按鈕（實機 Bio Laboratory，容器是特效色塊、兩鈕不重疊）', () => {
    const R = (kind: Region['kind'], x0: number, y0: number, x1: number, y1: number, fill: number, luma: number): Region => ({ kind, x0, y0, x1, y1, fill, luma });
    const regions: Region[] = [
      R('other', 0.3484, 0.4158, 0.7063, 0.9622, 0.37, 226),
      R('button', 0.8922, 0.5189, 0.9922, 0.5498, 0.48, 213),
      R('button', 0.4047, 0.9175, 0.4281, 0.9485, 0.77, 242),
      R('button', 0.3484, 0.9347, 0.3969, 0.9656, 0.35, 242),
      R('button', 0.5094, 0.9725, 0.5828, 1, 0.32, 209),
    ];
    const a = decideByLayout(draw([200, 200, 205], [], 291), regions);
    // 不點底部武器面板（0.34~0.43 × 0.91~0.97）
    expect(a && a.y > 0.9 && a.x > 0.33 && a.x < 0.44).toBeFalsy();
  });

  it('延伸到畫面最底部的特效色塊不是視窗：被動技能列的藍色圖示不當成焦點按鈕（實機 Valhalla MVP 戰）', () => {
    const R = (kind: Region['kind'], x0: number, y0: number, x1: number, y1: number, fill: number, luma: number): Region => ({ kind, x0, y0, x1, y1, fill, luma });
    const regions: Region[] = [
      R('other', 0.3672, 0.3608, 0.7359, 0.9759, 0.37, 202),
      R('other', 0.9187, 0.6014, 0.975, 0.6838, 0.34, 236),
      R('other', 0.3484, 0.8866, 0.4297, 0.9107, 0.67, 214),
      R('button', 0.4047, 0.9175, 0.4281, 0.9485, 0.78, 242),
      R('button', 0.3484, 0.9347, 0.3969, 0.9656, 0.35, 242),
    ];
    // 被動技能列上一個藍框圖示（像焦點框）
    const f = draw([200, 200, 205], [{ x0: 0.595, y0: 0.88, x1: 0.635, y1: 0.925, fill: [200, 200, 205], border: [60, 120, 240] }], 291);
    const a = decideByLayout(f, regions);
    expect(a && a.y > 0.86).toBeFalsy();
  });

  it('技能列面板的淡藍色標題條（實心）不是焦點藍框（外框是空心的）（實機 Lighthalzen MVP 戰）', () => {
    const R = (kind: Region['kind'], x0: number, y0: number, x1: number, y1: number, fill: number, luma: number): Region => ({ kind, x0, y0, x1, y1, fill, luma });
    const regions: Region[] = [R('other', 0.4234, 0.3058, 0.6875, 0.9278, 0.42, 224)];
    // 被動技能列標題條：整塊淡藍
    const f = draw([200, 200, 205], [{ x0: 0.57, y0: 0.885, x1: 0.66, y1: 0.915, fill: [190, 210, 250], border: [190, 210, 250] }], 291);
    const a = decideByLayout(f, regions);
    expect(a && a.y > 0.86).toBeFalsy();
  });

  it('靠左的任務 NPC 視窗：獎勵列不是「上下兩顆黏在一起的按鈕」（實機 Rachel Sanctuary Altair，點獎勵列 3 次才靠 Enter）', () => {
    const R = (kind: Region['kind'], x0: number, y0: number, x1: number, y1: number, fill: number, luma: number): Region => ({ kind, x0, y0, x1, y1, fill, luma });
    const regions: Region[] = [
      R('other', 0.1594, 0.2852, 0.6469, 0.7148, 0.19, 233),
      R('panel', 0.1656, 0.3368, 0.6406, 0.6426, 0.58, 246),
      R('panel', 0.175, 0.5258, 0.6312, 0.622, 0.88, 254),
    ];
    const a = decideByLayout(draw([200, 200, 205], [], 291), regions);
    expect(a && Math.abs(a.x - 0.403) < 0.02 && Math.abs(a.y - 0.55) < 0.02).toBeFalsy();
  });

  it('左上「基本資訊」HUD 面板不是視窗：下方白色地磚不當成它的按鈕（實機 Rachel Sanctuary 大理石地板）', () => {
    const R = (kind: Region['kind'], x0: number, y0: number, x1: number, y1: number, fill: number, luma: number): Region => ({ kind, x0, y0, x1, y1, fill, luma });
    const regions: Region[] = [
      R('button', 0.2562, 0, 0.2875, 0.0378, 0.65, 255),
      R('other', 0.0391, 0.0103, 0.1797, 0.0309, 0.84, 218),
      R('panel', 0.0078, 0.0378, 0.1797, 0.1718, 0.64, 246),
      R('button', 0.0859, 0.1959, 0.125, 0.2405, 0.78, 255),
      R('button', 0.0141, 0.2131, 0.05, 0.2405, 0.77, 255),
      R('other', 0.0391, 0.2405, 0.0797, 0.3024, 0.61, 254),
    ];
    const a = decideByLayout(draw([200, 200, 205], [], 291), regions);
    expect(a && a.x < 0.2 && a.y < 0.3).toBeFalsy();
  });

  it('靠左的任務 NPC 視窗：按鈕切不出來時，點右下有焦點藍框的「我來幫忙！」（實機 Rachel Sanctuary Altair：沒點、遊戲停住）', () => {
    const R = (kind: Region['kind'], x0: number, y0: number, x1: number, y1: number, fill: number, luma: number): Region => ({ kind, x0, y0, x1, y1, fill, luma });
    const regions: Region[] = [
      R('other', 0.1594, 0.2852, 0.6469, 0.7148, 0.19, 232),
      R('panel', 0.1656, 0.3368, 0.6406, 0.6426, 0.58, 246),
      R('panel', 0.175, 0.5258, 0.6312, 0.622, 0.88, 254),
    ];
    // 「我來幫忙！」：白底、藍色空心焦點框
    const f = draw([200, 200, 205], [{ x0: 0.58, y0: 0.665, x1: 0.64, y1: 0.705, fill: [250, 250, 252], border: [60, 120, 240] }], 291);
    const a = decideByLayout(f, regions)!;
    expect(a).toBeTruthy();
    expect(a.x).toBeCloseTo(0.61, 1);
    expect(a.y).toBeCloseTo(0.685, 1);
  });

  it('地板被切成大面板時，右下角的武器面板「切換」小圖示不是選地圖的「選擇」鈕（實機 Rachel Sanctuary 水面）', () => {
    const R = (kind: Region['kind'], x0: number, y0: number, x1: number, y1: number, fill: number, luma: number): Region => ({ kind, x0, y0, x1, y1, fill, luma });
    const regions: Region[] = [
      R('panel', 0.0906, 0.4742, 0.4297, 0.9759, 0.55, 191),
      R('button', 0.4047, 0.9175, 0.4281, 0.9485, 0.78, 242),
    ];
    const a = decideByLayout(draw([200, 200, 205], [], 291), regions);
    expect(a && a.y > 0.9 && a.x > 0.33 && a.x < 0.44).toBeFalsy();
  });

  it('底部技能列 / 被動技能列的標題條不是「緊貼面板下方」的對話框按鈕（實機 Rachel Sanctuary 亮色地板被切成面板）', () => {
    const R = (kind: Region['kind'], x0: number, y0: number, x1: number, y1: number, fill: number, luma: number): Region => ({ kind, x0, y0, x1, y1, fill, luma });
    const regions: Region[] = [
      R('panel', 0, 0.6117, 0.2516, 0.8419, 0.63, 229),
      R('panel', 0.3969, 0.6151, 0.8516, 0.8419, 0.54, 241),
      R('button', 0.4375, 0.8832, 0.5625, 0.9244, 0.55, 215),
      R('other', 0.3484, 0.89, 0.4297, 0.9107, 0.78, 214),
      R('button', 0.5719, 0.89, 0.6563, 0.9347, 0.5, 217),
      R('button', 0.4047, 0.9175, 0.4281, 0.9485, 0.77, 242),
    ];
    const a = decideByLayout(draw([200, 200, 205], [], 291), regions);
    expect(a && a.y > 0.86).toBeFalsy();
  });

  it('低填滿色塊中段的兩塊亮地磚不是對話框按鈕：視窗按鈕在底部（實機 Rachel Sanctuary MVP 巢穴，點了地板 4 次）', () => {
    const R = (kind: Region['kind'], x0: number, y0: number, x1: number, y1: number, fill: number, luma: number): Region => ({ kind, x0, y0, x1, y1, fill, luma });
    const regions: Region[] = [
      R('other', 0.3406, 0.323, 0.5875, 0.9244, 0.26, 220),
      R('button', 0.3219, 0.6529, 0.3688, 0.7079, 0.42, 246),
      R('button', 0.4125, 0.6529, 0.4578, 0.7079, 0.46, 246),
    ];
    const a = decideByLayout(draw([200, 200, 205], [], 291), regions);
    expect(a?.kind).not.toBe('dialog');
  });

  it('延伸到 HUD 帶的低填滿色塊：包住的技能列標題條不是對話框按鈕（實機 Rachel Sanctuary，第三種）', () => {
    const R = (kind: Region['kind'], x0: number, y0: number, x1: number, y1: number, fill: number, luma: number): Region => ({ kind, x0, y0, x1, y1, fill, luma });
    const regions: Region[] = [
      R('other', 0.2062, 0.2027, 0.6734, 0.9278, 0.23, 230),
      R('button', 0.4375, 0.8832, 0.5625, 0.9244, 0.55, 215),
      R('button', 0.5719, 0.89, 0.6563, 0.9347, 0.5, 217),
    ];
    const a = decideByLayout(draw([200, 200, 205], [], 291), regions);
    expect(a && a.y > 0.86).toBeFalsy();
  });

  it('準備畫面大面板（other）底排 5 顆在畫面底部 → 仍點最寬的「出發冒險」', () => {
    const R = (kind: Region['kind'], x0: number, y0: number, x1: number, y1: number, fill: number, luma: number): Region => ({ kind, x0, y0, x1, y1, fill, luma });
    const regions: Region[] = [
      // 實機準備畫面寬約 0.53（0.236~0.763）
      R('other', 0.24, 0.1, 0.76, 0.96, 0.35, 240),
      R('button', 0.31, 0.9, 0.35, 0.94, 0.6, 248),
      R('button', 0.36, 0.9, 0.42, 0.94, 0.6, 248),
      R('button', 0.43, 0.9, 0.49, 0.94, 0.6, 248),
      R('button', 0.5, 0.9, 0.55, 0.94, 0.6, 248),
      R('button', 0.56, 0.9, 0.7, 0.94, 0.6, 248),
    ];
    const a = decideByLayout(draw([200, 200, 205], [], 291), regions)!;
    expect(a.x).toBeCloseTo(0.63, 2);
  });

  it('貼著畫面頂端的大面板（場景）不是視窗：裡面兩塊亮地磚不是按鈕（實機 Rachel Sanctuary MVP 巢穴入口）', () => {
    const R = (kind: Region['kind'], x0: number, y0: number, x1: number, y1: number, fill: number, luma: number): Region => ({ kind, x0, y0, x1, y1, fill, luma });
    const regions: Region[] = [
      R('panel', 0.2859, 0, 0.8016, 0.4433, 0.66, 219),
      R('button', 0.2953, 0.3746, 0.3625, 0.4227, 0.5, 225),
      R('button', 0.5422, 0.3746, 0.5797, 0.4158, 0.7, 225),
    ];
    const a = decideByLayout(draw([200, 200, 205], [], 291), regions);
    expect(a?.kind).not.toBe('dialog');
  });

  it('貼著畫面頂端的大面板＋左側一排亮塊不是城鎮主選單（實機 Rachel Sanctuary 巢穴：認成主選單 79 次、外掛整個停住）', () => {
    const R = (kind: Region['kind'], x0: number, y0: number, x1: number, y1: number, fill: number, luma: number): Region => ({ kind, x0, y0, x1, y1, fill, luma });
    const regions: Region[] = [
      R('panel', 0.2938, 0, 0.7359, 0.4021, 0.62, 216),
      R('other', 0.2813, 0.1271, 0.3031, 0.1718, 0.59, 230),
      R('other', 0.275, 0.1787, 0.2984, 0.2818, 0.56, 237),
      R('other', 0.2687, 0.2921, 0.2891, 0.3402, 0.69, 237),
      R('other', 0.2641, 0.3505, 0.2828, 0.3883, 0.61, 237),
    ];
    const a = decideByLayout(draw([200, 200, 205], [], 291), regions);
    expect(a?.kind).not.toBe('hub');
  });

  it('腐化寶箱視窗左側的大理石柱、長椅排成一直列（大小不一）不是城鎮主選單（實機 Rachel Sanctuary 1568×713：外掛停住不選路）', () => {
    const R = (kind: Region['kind'], x0: number, y0: number, x1: number, y1: number, fill: number, luma: number): Region => ({ kind, x0, y0, x1, y1, fill, luma });
    const regions: Region[] = [
      R('panel', 0.228, 0.058, 0.77, 0.983, 0.45, 220),
      R('other', 0.184, 0.082, 0.219, 0.196, 0.47, 182),
      R('button', 0.17, 0.292, 0.208, 0.34, 0.84, 200),
      R('button', 0.202, 0.351, 0.225, 0.378, 0.9, 201),
      R('other', 0.181, 0.481, 0.222, 0.543, 0.87, 202),
      R('other', 0.214, 0.553, 0.225, 0.615, 0.75, 198),
      R('button', 0.166, 0.625, 0.206, 0.66, 0.86, 199),
      R('other', 0.173, 0.883, 0.222, 0.955, 0.81, 192),
    ];
    const a = decideByLayout(draw([200, 200, 205], [], 291), regions);
    expect(a?.kind).not.toBe('hub');
    // 外掛實際取樣（直接縮圖）切出的另一組：高度較接近（0.062~0.086），但寬度差很多
    const live: Region[] = [
      R('panel', 0.228, 0.017, 0.77, 0.983, 0.45, 220),
      R('other', 0.197, 0.089, 0.216, 0.175, 0.47, 182),
      R('button', 0.169, 0.292, 0.208, 0.34, 0.84, 200),
      R('button', 0.202, 0.351, 0.225, 0.378, 0.9, 201),
      R('other', 0.18, 0.481, 0.223, 0.543, 0.87, 202),
      R('other', 0.212, 0.55, 0.225, 0.615, 0.75, 198),
      R('button', 0.166, 0.625, 0.206, 0.66, 0.86, 199),
      R('other', 0.173, 0.883, 0.223, 0.959, 0.81, 192),
    ];
    expect(decideByLayout(draw([200, 200, 205], [], 291), live)?.kind).not.toBe('hub');
  });

  it('腐化寶箱視窗左上角的台階（差不多大、斜排在面板最上面）不是城鎮主選單（實機 Rachel Sanctuary 1080×491：外掛停住不選路）', () => {
    const R = (kind: Region['kind'], x0: number, y0: number, x1: number, y1: number, fill: number, luma: number): Region => ({ kind, x0, y0, x1, y1, fill, luma });
    const regions: Region[] = [
      R('other', 0.228, 0.017, 0.77, 0.983, 0.45, 220),
      R('button', 0.202, 0, 0.234, 0.038, 0.7, 193),
      R('other', 0.194, 0.034, 0.225, 0.082, 0.71, 194),
      R('other', 0.186, 0.093, 0.209, 0.134, 0.54, 196),
      R('button', 0.181, 0.144, 0.214, 0.186, 0.83, 197),
      R('other', 0.172, 0.186, 0.208, 0.241, 0.46, 198),
    ];
    expect(decideByLayout(draw([200, 200, 205], [], 291), regions)?.kind).not.toBe('hub');
  });

  it('初始技能一排 6 張（其中一張只切出下半部按鈕、空出一格）→ 認得出、點第一張「上次選擇」（實機 v0.3.0 智者：卡在選技能 1 分多鐘）', () => {
    const R = (kind: Region['kind'], x0: number, y0: number, x1: number, y1: number, fill: number, luma: number): Region => ({ kind, x0, y0, x1, y1, fill, luma });
    const regions: Region[] = [
      R('panel', 0.127, 0.175, 0.873, 0.821, 0.45, 230),
      R('card', 0.384, 0.299, 0.494, 0.605, 0.67, 235),
      R('card', 0.506, 0.299, 0.616, 0.605, 0.76, 235),
      R('card', 0.63, 0.299, 0.741, 0.605, 0.82, 235),
      R('card', 0.752, 0.299, 0.861, 0.605, 0.85, 235),
      R('card', 0.139, 0.302, 0.248, 0.605, 0.82, 235),
      R('button', 0.263, 0.536, 0.37, 0.605, 0.86, 240),
      R('other', 0.38, 0.68, 0.494, 0.794, 0.78, 235),
      R('other', 0.506, 0.68, 0.62, 0.794, 0.83, 235),
    ];
    const a = decideByLayout(draw([200, 200, 205], [], 291), regions);
    expect(a?.kind).toBe('start-skill');
    expect(a!.x).toBeCloseTo(0.194, 2);
  });

  it('畫面底部 HUD 帶的兩塊等大亮面板不是初始技能卡（實機 Rachel Sanctuary 巢穴：點了 → 「打倒過 MVP」被當新局重設）', () => {
    const R = (kind: Region['kind'], x0: number, y0: number, x1: number, y1: number, fill: number, luma: number): Region => ({ kind, x0, y0, x1, y1, fill, luma });
    const regions: Region[] = [
      R('other', 0.0375, 0.811, 0.9922, 0.9863, 0.13, 231),
      R('panel', 0.1641, 0.811, 0.3172, 0.9759, 0.62, 219),
      R('panel', 0.7375, 0.811, 0.8766, 0.9759, 0.68, 213),
    ];
    const a = decideByLayout(draw([200, 200, 205], [], 291), regions);
    expect(a?.kind).not.toBe('start-skill');
  });

  it('貼著畫面左緣的場景面板不是視窗：下方的亮地磚不是按鈕（實機 Rachel Sanctuary：MVP 入口開著時點地板 3 次）', () => {
    const R = (kind: Region['kind'], x0: number, y0: number, x1: number, y1: number, fill: number, luma: number): Region => ({ kind, x0, y0, x1, y1, fill, luma });
    const regions: Region[] = [
      R('panel', 0.0187, 0.2474, 0.3797, 0.4639, 0.6, 238),
      R('button', 0.0625, 0.5017, 0.0938, 0.543, 0.45, 191),
      R('button', 0.1672, 0.5017, 0.2078, 0.5567, 0.79, 255),
    ];
    const a = decideByLayout(draw([200, 200, 205], [], 291), regions);
    expect(a?.kind).not.toBe('dialog');
  });

  it('畫面頂端的 MVP 血條面板不是視窗：正下方的文字 / 圖示不是按鈕（實機 Payon Cave Moonlight Flower 巢穴：MVP 戰中點了血條下方）', () => {
    const R = (kind: Region['kind'], x0: number, y0: number, x1: number, y1: number, fill: number, luma: number): Region => ({ kind, x0, y0, x1, y1, fill, luma });
    const regions: Region[] = [
      R('other', 0.455, 0.014, 0.625, 0.034, 0.89, 230),
      R('panel', 0.375, 0.045, 0.625, 0.148, 0.61, 235),
      R('button', 0.469, 0.175, 0.539, 0.22, 0.39, 220),
      R('button', 0.419, 0.196, 0.463, 0.23, 0.58, 220),
    ];
    const a = decideByLayout(draw([200, 200, 205], [], 291), regions);
    expect(a?.kind).not.toBe('dialog');
  });
});
