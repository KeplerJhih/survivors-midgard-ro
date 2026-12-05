import { describe, expect, it } from 'vitest';
import type { Frame } from '@/core/vision/frame';
import {
  classifyIcon,
  createIndicatorSeeker,
  findIndicators,
  steerToIndicator,
  type Indicator,
} from '@/core/vision/indicators';
import { resolvePurple } from '@/core/vision/indicators';

const W = 320;
const H = 224;
const GRASS = [130, 150, 70];

/** 草地上畫深色圓盤（直徑 d px）＋中心圖示色塊 */
function frame(discs: { cx: number; cy: number; d?: number; icon: number[] }[]): Frame {
  const data = new Uint8ClampedArray(W * H * 4);
  for (let i = 0; i < W * H; i++) data.set([...GRASS, 255], i * 4);
  for (const { cx, cy, d = 12, icon } of discs) {
    for (let y = 0; y < H; y++)
      for (let x = 0; x < W; x++) {
        const r = Math.hypot(x - cx, y - cy);
        if (r <= d / 2) data.set([30, 34, 28, 255], (y * W + x) * 4);
        if (r <= 1.6) data.set([...icon, 255], (y * W + x) * 4);
      }
  }
  return { width: W, height: H, data };
}

const GOLD = [255, 218, 112]; // 實機：任務指示器中心「!」
const PURPLE = [190, 117, 255]; // 催眠師色 Color(0.74,0.46,1.0)

describe('classifyIcon', () => {
  it('金色 → 目標、紫色 → 避開', () => {
    expect(classifyIcon(255, 218, 112)).toBe('target');
    expect(classifyIcon(190, 117, 255)).toBe('avoid');
    expect(classifyIcon(120, 200, 120)).toBe('other');
  });
});

describe('findIndicators', () => {
  it('找到深色圓盤並依圖示分類，座標以畫面中心為原點', () => {
    const list = findIndicators(frame([{ cx: 220, cy: 170, d: 9, icon: GOLD }, { cx: 100, cy: 60, d: 9, icon: PURPLE }]));
    const t = list.find((i) => i.kind === 'target')!;
    const a = list.find((i) => i.kind === 'avoid')!;
    expect(t.x).toBeGreaterThan(0);
    expect(t.y).toBeGreaterThan(0);
    expect(a.x).toBeLessThan(0);
    expect(a.y).toBeLessThan(0);
  });

  it('大圓盤（MVP 入口，Baphomet 是紫色）一律當目標，不當催眠師避開', () => {
    const [p] = findIndicators(frame([{ cx: 100, cy: 60, d: 12, icon: PURPLE }]));
    expect(p!.kind).toBe('target');
    expect(p!.size).toBeGreaterThan(0.044);
  });

  it('綠色圖示的大圓盤（實機陰影誤判）不算', () => {
    expect(findIndicators(frame([{ cx: 100, cy: 60, d: 12, icon: [157, 162, 74] }]))).toEqual([]);
  });

  it('中間是 MVP 頭像（顏色歸為 other，如 Dark Lord）的圓盤：下方有白色距離數字 → 入口指示器', () => {
    // 指示圓盤畫在畫面邊緣（上緣附近）
    const f = frame([{ cx: 100, cy: 30, d: 9, icon: [230, 170, 200] }]);
    for (let y = 37; y <= 40; y++) for (let x = 98; x <= 102; x++) (f.data as Uint8ClampedArray).set([255, 255, 255, 255], (y * W + x) * 4);
    const [p] = findIndicators(f);
    expect(p!.kind).toBe('target');
    expect(p!.size).toBeGreaterThanOrEqual(0.044); // 當成傳送門大圓盤（頭像把圓盤切碎，量到的偏小）
  });

  it('頭像整個偏暗（沒有亮色圖示）但下方有距離數字 → 仍是入口圓盤', () => {
    // 指示圓盤畫在畫面邊緣（上緣附近）
    const f = frame([{ cx: 100, cy: 30, d: 9, icon: [30, 34, 28] }]);
    for (let y = 37; y <= 40; y++) for (let x = 98; x <= 102; x++) (f.data as Uint8ClampedArray).set([255, 255, 255, 255], (y * W + x) * 4);
    expect(findIndicators(f)[0]!.kind).toBe('target');
  });

  it('頭像＋距離數字但在畫面中間（角色自己的頭髮＋名字）→ 不算（指示圓盤只畫在邊緣）', () => {
    const f = frame([{ cx: W / 2, cy: H / 2 - 10, d: 9, icon: [30, 34, 28] }]);
    for (let y = H / 2 - 3; y <= H / 2; y++) for (let x = W / 2 - 2; x <= W / 2 + 2; x++) (f.data as Uint8ClampedArray).set([255, 255, 255, 255], (y * W + x) * 4);
    expect(findIndicators(f)).toEqual([]);
  });

  it('寬畫面：圓盤畫在離中心 0.4H 處（不在邊緣帶）＋距離數字 → 仍是入口圓盤（實機 1568×713 Turtle Island「MVP 傳送門」）', () => {
    // ui/chest_pointer.gd：中心 + 方向 × min(到邊距離, 0.4×高) → 寬螢幕左右方向離邊緣很遠
    const WW = 494;
    const data = new Uint8ClampedArray(WW * H * 4);
    for (let i = 0; i < WW * H; i++) data.set([...GRASS, 255], i * 4);
    const cx = WW / 2 - 0.4 * H, cy = H / 2 - 0.08 * H;
    for (let y = 0; y < H; y++)
      for (let x = 0; x < WW; x++) {
        const r = Math.hypot(x - cx, y - cy);
        if (r <= 4.5) data.set([30, 34, 28, 255], (y * WW + x) * 4);
        if (r <= 1.6) data.set([230, 170, 200, 255], (y * WW + x) * 4);
      }
    for (let y = Math.round(cy) + 7; y <= Math.round(cy) + 10; y++)
      for (let x = Math.round(cx) - 2; x <= Math.round(cx) + 2; x++) data.set([255, 255, 255, 255], (y * WW + x) * 4);
    const [p] = findIndicators({ width: WW, height: H, data });
    expect(p?.kind).toBe('target');
    expect(p!.x).toBeLessThan(0);
  });

  it('亮地板上的頭像圓盤：中間整個是亮色頭像、只有一圈深色外框，距離數字落在技能列上緣 → 仍是入口圓盤（實機 Turtle Island「MVP 傳送門 28」）', () => {
    // 實機 640 寬：外框亮度 40~80、內部頭像亮度 ≥ 90 → 深色連通塊只有細環（填滿率不夠）；
    // 圓盤在畫面下緣時距離數字在 0.85H，被技能列 HUD 範圍（0.84H 起）排除 → 兩條路都認不到，入口找了 8 分鐘
    const f = frame([]);
    const cx = 0.45 * W, cy = 177;
    for (let y = 0; y < H; y++)
      for (let x = 0; x < W; x++) {
        const r = Math.hypot(x - cx, y - cy);
        if (r <= 7 && r >= 5.5) (f.data as Uint8ClampedArray).set([40, 55, 40, 255], (y * W + x) * 4);
        else if (r < 5.5) (f.data as Uint8ClampedArray).set([200, 170, 160, 255], (y * W + x) * 4);
      }
    for (let y = 188; y <= 190; y++) for (let x = Math.round(cx) - 2; x <= Math.round(cx) + 2; x++) (f.data as Uint8ClampedArray).set([255, 255, 255, 255], (y * W + x) * 4);
    const [p] = findIndicators(f);
    expect(p?.kind).toBe('target');
    expect(p!.face).toBe(true);
    expect(Math.abs(p!.y - (cy - H / 2) / H)).toBeLessThan(0.03);
  });

  it('亮地板上的深色圓形陰影（外框內側也是暗的）＋下方白色亮點 → 不算（實機：假圓盤讓入口方向左右亂跳）', () => {
    const f = frame([]);
    const cx = 0.3 * W, cy = 60;
    for (let y = 0; y < H; y++)
      for (let x = 0; x < W; x++) {
        const r = Math.hypot(x - cx, y - cy);
        // 外圈深（亮度 < 70）、內側偏暗（70~90，不算深色連通塊）：陰影 / 樹洞
        if (r <= 7 && r >= 5.5) (f.data as Uint8ClampedArray).set([40, 55, 40, 255], (y * W + x) * 4);
        else if (r < 5.5) (f.data as Uint8ClampedArray).set([75, 85, 70, 255], (y * W + x) * 4);
      }
    for (let y = 71; y <= 73; y++) for (let x = Math.round(cx) - 2; x <= Math.round(cx) + 2; x++) (f.data as Uint8ClampedArray).set([255, 255, 255, 255], (y * W + x) * 4);
    expect(findIndicators(f)).toEqual([]);
  });

  it('同樣的圓盤下方沒有白字（樹影）→ 不算', () => {
    expect(findIndicators(frame([{ cx: 100, cy: 70, d: 9, icon: [230, 170, 200] }]))).toEqual([]);
  });

  it('下緣中間、技能列正上方的圓盤（中心 0.886H）認得出；技能列裡（0.93H）的深色圓不算（實機 1080×491 崑崙地下城入口圓盤被當成技能列）', () => {
    const above = findIndicators(frame([{ cx: 176, cy: Math.round(0.886 * H), d: 12, icon: GOLD }]));
    expect(above).toHaveLength(1);
    expect(findIndicators(frame([{ cx: 176, cy: Math.round(0.93 * H), d: 12, icon: GOLD }]))).toEqual([]);
  });

  it('HUD 區域（右下觸控按鈕）的深色圓不算', () => {
    expect(findIndicators(frame([{ cx: 0.8 * W, cy: 0.8 * H, icon: GOLD }]))).toEqual([]);
  });

  it('太大的深色區塊（樹影）不算', () => {
    expect(findIndicators(frame([{ cx: 160, cy: 112, d: 40, icon: GOLD }]))).toEqual([]);
  });
});

const ind = (kind: Indicator['kind'], x: number, y: number, size = 0.039): Indicator => ({
  kind,
  x,
  y,
  icon: [0, 0, 0],
  size,
});

describe('steerToIndicator', () => {
  it('朝最近的目標走', () => {
    expect(steerToIndicator([ind('target', 0.4, 0), ind('target', 0, -0.2)])).toEqual(['up']);
  });

  it('催眠師擋在前方時偏開', () => {
    const dirs = steerToIndicator([ind('target', 0.4, 0), ind('avoid', 0.3, -0.02)])!;
    expect(dirs).not.toEqual(['right']);
    expect(dirs).toContain('down');
  });

  it('傳送門（大圓盤）優先於較近的寶箱', () => {
    expect(steerToIndicator([ind('target', 0.1, 0), ind('target', 0, -0.4, 0.05)])).toEqual(['up']);
  });

  it('沒有目標回傳 null', () => {
    expect(steerToIndicator([ind('avoid', 0.3, 0)])).toBeNull();
  });
});

describe('createIndicatorSeeker', () => {
  const list = [ind('target', 0.3, 0)];

  it('連續 2 次才前往', () => {
    const s = createIndicatorSeeker(2, 30000, 20000);
    expect(s.update(list, 0)).toBeNull();
    expect(s.update(list, 400)).toEqual(['right']);
  });

  it('指示器消失（目標進入畫面）後沿最後方向滑行 2.5 秒', () => {
    const s = createIndicatorSeeker(2, 30000, 20000, 2500);
    s.update(list, 0);
    s.update(list, 400);
    expect(s.update([], 800)).toEqual(['right']);
    expect(s.update([], 3000)).toEqual(['right']);
    expect(s.update([], 3400)).toBeNull();
  });

  it('追超過時限就放棄並冷卻', () => {
    const s = createIndicatorSeeker(2, 30000, 20000);
    s.update(list, 0);
    s.update(list, 400);
    expect(s.update(list, 31000)).toBeNull();
    expect(s.update(list, 40000)).toBeNull(); // 冷卻中
    s.update(list, 52000);
    expect(s.update(list, 52400)).toEqual(['right']);
  });
});

describe('resolvePurple', () => {
  const big = { kind: 'target' as const, x: -0.35, y: 0.2, icon: [185, 116, 250] as [number, number, number], size: 0.065 };
  const gold = { kind: 'target' as const, x: 0.3, y: 0, icon: [230, 170, 60] as [number, number, number], size: 0.065 };
  it('時間沒停住：大紫圓盤（催眠師）改成避開，金色大圓盤不變', () => {
    expect(resolvePurple([big, gold], false).map((i) => i.kind)).toEqual(['avoid', 'target']);
  });
  it('時間停住（MVP 入口開著）：大紫圓盤仍是目標', () => {
    expect(resolvePurple([big], true)[0]!.kind).toBe('target');
  });
});

describe('findIndicators：圓盤畫在黑色虛空上', () => {
  // 實機 Cursed Abbey（640 寬取樣）：入口圓盤直徑約 19px（0.065H），灰色外環、裡面暗＋頭像，正下方白色距離數字；
  // 圓盤外也是黑色虛空 → 深色底圓與背景連成一大塊，原本的「深色圓塊」判斷整個排除
  const W2 = 640;
  const H2 = 291;
  function voidFrame(cx: number, cy: number, d: number): Frame {
    const data = new Uint8ClampedArray(W2 * H2 * 4);
    for (let i = 0; i < W2 * H2; i++) data.set([22, 22, 24, 255], i * 4);
    for (let y = 0; y < H2; y++)
      for (let x = 0; x < W2; x++) {
        const r = Math.hypot(x - cx, y - cy);
        // 外環：朝目標方向那段是箭頭、環上也有偏暗的像素 → 有缺口，裡面的暗色跟虛空連在一起
        const a = Math.atan2(y - cy, x - cx);
        if (r >= d / 2 - 1.2 && r <= d / 2 && Math.abs(a + Math.PI / 2) > 0.5) data.set([95, 92, 88, 255], (y * W2 + x) * 4);
        if (r <= 3) data.set([120, 70, 60, 255], (y * W2 + x) * 4); // 暗色頭像
      }
    // 距離數字「33」：圓盤下方 0.7d，兩個 2×3 的白塊
    for (const dx of [-2, 2])
      for (let y = 0; y < 3; y++)
        for (let x = 0; x < 2; x++) data.set([255, 255, 255, 255], ((Math.round(cy + 0.7 * d) + y) * W2 + cx + dx + x) * 4);
    return { width: W2, height: H2, data };
  }

  it('靠「外環＋下方距離數字」認出入口頭像圓盤', () => {
    const list = findIndicators(voidFrame(224, 80, 19));
    const t = list.find((i) => i.face);
    expect(t).toBeDefined();
    expect(t!.kind).toBe('target');
    expect(t!.x).toBeCloseTo((224 - 320) / 291, 1);
    expect(t!.y).toBeCloseTo((80 - 145.5) / 291, 1);
  });

  it('只有白點、沒有外環（傷害數字）→ 不算', () => {
    const f = voidFrame(224, 80, 19);
    for (let y = 0; y < 291; y++)
      for (let x = 0; x < 640; x++) {
        const i = (y * 640 + x) * 4;
        if (f.data[i] === 95) (f.data as Uint8ClampedArray).set([22, 22, 24], i);
      }
    expect(findIndicators(f).filter((i) => i.face)).toHaveLength(0);
  });
});

describe('效能', () => {
  it('滿地像數字的白色亮斑（實機巢穴約 250 群）→ 不逐一找外環，100ms 內完成（修正前約 1 秒，遊戲畫面卡住）', () => {
    const W = 640, H = 291;
    const data = new Uint8ClampedArray(W * H * 4);
    for (let i = 0; i < W * H; i++) data.set([120, 120, 120, 255], i * 4);
    for (let y = 60; y < 230; y += 9)
      for (let x = 150; x < 480; x += 9) for (const [dx, dy] of [[0, 0], [1, 0], [0, 1]]) data.set([230, 230, 230, 255], ((y + dy!) * W + x + dx!) * 4);
    const s = performance.now();
    findIndicators({ width: W, height: H, data });
    expect(performance.now() - s).toBeLessThan(100);
  });
});


describe('findIndicators：亮色地圖（冰窟白地板）', () => {
  it('半透明深底疊在白地板上變淺（luma ~110）也認得指示圓盤（實機 Ice Cave：入口開著卻認不出，卡 10 分鐘以上）', () => {
    const data = new Uint8ClampedArray(W * H * 4);
    for (let i = 0; i < W * H; i++) data.set([225, 235, 245, 255], i * 4);
    const cx = 40, cy = 40, d = 14;
    for (let y = 0; y < H; y++)
      for (let x = 0; x < W; x++) {
        const r = Math.hypot(x - cx, y - cy);
        if (r <= d / 2) data.set([95, 105, 120, 255], (y * W + x) * 4);
        if (r <= 1.6) data.set([...GOLD, 255], (y * W + x) * 4);
      }
    const list = findIndicators({ width: W, height: H, data });
    expect(list.some((i) => i.kind === 'target' && Math.abs(i.x - (cx - W / 2) / H) < 0.02)).toBe(true);
  });
  it('白地板上淺色、沒有亮色圖示的圓塊＋下方白字（怪物＋傷害數字）不算（實機 Ice Cave 一群紅色怪物被當成入口圓盤）', () => {
    const data = new Uint8ClampedArray(W * H * 4);
    for (let i = 0; i < W * H; i++) data.set([225, 235, 245, 255], i * 4);
    for (let y = 0; y < H; y++)
      for (let x = 0; x < W; x++) if (Math.hypot(x - 40, y - 40) <= 7) data.set([120, 40, 40, 255], (y * W + x) * 4);
    expect(findIndicators({ width: W, height: H, data })).toEqual([]);
  });
  it('一般亮度的地圖門檻不變：luma ~110 的灰色圓塊不算', () => {
    const data = new Uint8ClampedArray(W * H * 4);
    for (let i = 0; i < W * H; i++) data.set([...GRASS, 255], i * 4);
    for (let y = 0; y < H; y++)
      for (let x = 0; x < W; x++) {
        const r = Math.hypot(x - 40, y - 40);
        if (r <= 7) data.set([95, 105, 120, 255], (y * W + x) * 4);
        if (r <= 1.6) data.set([...GOLD, 255], (y * W + x) * 4);
      }
    expect(findIndicators({ width: W, height: H, data })).toEqual([]);
  });
});
