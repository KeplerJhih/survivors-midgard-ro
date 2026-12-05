import type { Frame } from './frame';
import { cx, cy, inside, lumaOf, parseLayout, rh, rows, rw, type Region } from './layout';
import type { ScreenAction } from './screens';

/**
 * 以版面結構（區塊的形狀、大小、排列）判斷畫面並決定要點哪裡；不依賴特定 UI 顏色。
 * 依遊戲程式（ui/menus.gd）的版面：
 * - 腐化寶箱：兩張卡並排、各有「選擇這條路」按鈕，左 Hel 右 Valhalla → 點右卡按鈕
 * - 初始技能：卡片頂端有「上次選擇」小色帶 → 點那張；沒有就點第一張
 * - 升級：一排 2~4 張卡（無按鈕）→ 稀有度最高（稀有度本身由外框色表示，僅此處比較顏色）
 * - 結算：近全寬面板，最下排 4 顆按鈕 [選擇目的地][再玩一次][前往城鎮][更換職業] → 第 2 顆
 * - 確認框/對話：非全寬面板，最下排 2 顆按鈕 → 最右（[要再想想][仍要離開]、[離開遊戲][留下]、任務 [先不要][我來幫忙！] 最右皆為想要的）
 * - 置中單一寬按鈕（新卡片/暫停選單「繼續」）→ 點它（必須先於「最寬按鈕」，暫停選單最下排有「放棄本局」）
 * - 選地圖/準備：最下排有明顯最寬的按鈕（選擇、出發冒險）→ 點它
 * - 初始技能（選項格）：等大的面板排成格子 → 與眾不同（上次選擇）的那張，否則第一張
 */
export type RarityRank = (rgb: [number, number, number]) => number;

/** 卡片外框平均色 → 稀有度等級（越大越稀有）；-1 表示無法判斷 */
export const defaultRarity: RarityRank = ([r, g, b]) => {
  const palette: [number, [number, number, number]][] = [
    [4, [217, 107, 13]], // 進化
    [3, [255, 173, 38]], // 傳說
    [2, [179, 89, 242]], // 史詩
    [1, [77, 140, 255]], // 稀有
  ];
  let best = 0;
  let bestD = 60 * 60;
  for (const [rank, c] of palette) {
    const d = (r - c[0]) ** 2 + (g - c[1]) ** 2 + (b - c[2]) ** 2;
    if (d < bestD) (bestD = d), (best = rank);
  }
  return best;
};

/** 卡片外框一圈（外擴 1~2px）的「最飽和」像素平均色 */
function borderColor(f: Frame, r: Region): [number, number, number] {
  const W = f.width;
  const H = f.height;
  const pts: [number, number, number][] = [];
  const push = (x: number, y: number) => {
    if (x < 0 || y < 0 || x >= W || y >= H) return;
    const i = (y * W + x) * 4;
    pts.push([f.data[i]!, f.data[i + 1]!, f.data[i + 2]!]);
  };
  const X0 = Math.round(r.x0 * W), X1 = Math.round(r.x1 * W), Y0 = Math.round(r.y0 * H), Y1 = Math.round(r.y1 * H);
  for (const d of [1, 2]) {
    for (let x = X0; x < X1; x += 2) push(x, Y0 - d), push(x, Y1 - 1 + d);
    for (let y = Y0; y < Y1; y += 2) push(X0 - d, y), push(X1 - 1 + d, y);
  }
  const sat = (p: [number, number, number]) => Math.max(...p) - Math.min(...p);
  pts.sort((a, b) => sat(b) - sat(a));
  const top = pts.slice(0, Math.max(1, Math.floor(pts.length * 0.3)));
  const avg = [0, 1, 2].map((k) => Math.round(top.reduce((s, p) => s + p[k]!, 0) / top.length));
  return avg as [number, number, number];
}

const tap = (kind: ScreenAction['kind'], r: Region): ScreenAction => ({ kind, x: cx(r), y: cy(r) });

export interface LayoutOptions {
  /** 轉職選哪條路（左＝第一條、右＝第二條）；只有一條路的職業不受影響 */
  jobPath?: 'first' | 'second';
  /** 腐化寶箱點哪張卡：左＝Hel（Niflheim 路線）、右＝Valhalla（預設） */
  corruptPick?: 'left' | 'right';
}

export function decideByLayout(
  f: Frame,
  regions: Region[],
  rarity: RarityRank = defaultRarity,
  opts: LayoutOptions = {},
): ScreenAction | null {
  const act = decideCore(f, regions, rarity, opts);
  if (act?.kind !== 'result') return act;
  // 物品少時格子、分頁鈕的邊框在取樣圖上太淡（亮度差 < 18），全部和大面板連成一塊 → 用較細的邊緣門檻再切一次
  // （實機 Turtle Island：只有 1 件傳說可帶，0 格 → 一件都沒帶就離開。門檻 8 切得出 0.484~0.516 × 0.808~0.887）
  // 還是切不出來再降到 5（實機 Cursed Abbey 無盡模式：傳說 2 件的邊框差不到 8，門檻 8 也切不出來 → 一件都沒帶）
  // 再降到 4（實機 Payon Cave 傳說 2 件：門檻 5 在 8 張畫面裡一半切不出來 → 等不到、退回 3 次後一件都沒帶就離開；門檻 4 每張都切得出 2 格）
  const picked = pickKeepRow([regions, ...[8, 5, 4].map((edge) => () => parseLayout(f, { edge }))], f.width / f.height);
  if (!picked) return act;
  const found = picked.found;
  regions = picked.regions;
  // 往左推不超出包住物品列的大面板（面板外是遊戲畫面，起伏也大）
  const box = regions
    .filter((r) => r.x0 <= found[0]!.x && r.x1 >= found[0]!.x && r.y0 <= found[0]!.y && r.y1 >= found[0]!.y && rw(r) * rh(r) >= 0.2)
    .sort((a, b) => rw(b) * rh(b) - rw(a) * rh(a))[0];
  const keep = extendKeepLeft(f, found, box ? box.x0 : 0.03);
  // 分頁鈕邊框淡，預設門檻常切不出來（實機：只切出上方「本局卡片」列）→ 找不到按下的分頁就用較細的門檻再切
  let tabs = keepTabs(regions, found);
  if (!tabs.some((t) => t.pressed)) {
    const fineTabs = keepTabs(parseLayout(f, { edge: 12 }), found);
    if (fineTabs.some((t) => t.pressed)) tabs = fineTabs;
  }
  const paid = keepPaid(f, found);
  return { ...act, keep, keepTabs: tabs, ...(paid ? { keepPaid: true } : {}) };
}

/**
 * 物品格下方的價格標籤：沒打倒 MVP 時是「921,230 z」（要付 zeny 才能帶回），打倒時是「免費 / 已存入」。
 * 標籤顏色跟著稀有度分頁（紫色分頁兩種都是紫字），不能看顏色 → 看字寬：價格約 9 個字、幾乎和格子一樣寬
 * （實機 640 寬取樣：一列 12~14 點紫字），「免費」只有 2 個字（一列最多 7~8 點）。
 * 「打倒過 MVP」被誤判時（實機：地圖上的 Satan Morroc 出場也會停住時間，被當成巢穴戰）就靠這個不付錢帶
 */
function keepPaid(f: Frame, keep: { x: number; y: number }[]): boolean {
  const { width: W, height: H, data } = f;
  const tiles = keep.slice(0, 4);
  let wide = 0;
  for (const k of tiles) {
    let best = 0;
    const x0 = Math.max(0, Math.round((k.x - 0.016) * W)), x1 = Math.min(W - 1, Math.round((k.x + 0.016) * W));
    for (let y = Math.round((k.y + 0.005) * H); y <= Math.min(H - 1, Math.round((k.y + 0.06) * H)); y++) {
      let n = 0;
      let run = 0;
      let maxRun = 0;
      for (let x = x0; x <= x1; x++) {
        const i = (y * W + x) * 4;
        const r = data[i]!, g = data[i + 1]!, b = data[i + 2]!;
        // 有顏色的字（紫 / 橘 / 金…），排除灰白底與黑框
        if (Math.max(r, g, b) - Math.min(r, g, b) > 40 && Math.max(r, g, b) > 120) n++, (maxRun = Math.max(maxRun, ++run));
        else run = 0;
      }
      // 一整段連續塗滿＝格子的彩色底框（紫 / 藍色分頁的格子框也有顏色），不是字：字一筆一筆有空隙。
      // 實機藍色分頁：格子比掃描範圍窄、底框只連續 16~18 點沒塗滿整列 → 被當成價格，免費 3 件都沒帶
      if (maxRun < 0.8 * n || n < 8) best = Math.max(best, n);
    }
    if (best >= 11) wide++;
  }
  return tiles.length > 0 && wide * 2 >= tiles.length;
}

/** 大面板（面積 ≥ 15%）左緣外 3% 內，有一條直立選單列：一整塊窄高條（寬高比 ≤ 0.4），或 ≥ 4 個對齊的小圖示格直排 */
function hubMenu(regions: Region[], aspect: number): boolean {
  return regions.some((p) => {
    if (rw(p) * rh(p) < 0.15) return false;
    // 主選單面板在畫面中間；上緣貼著畫面頂端的是場景（實機 Rachel Sanctuary 巢穴亮地板：認成主選單、外掛整個停住）
    if (p.y0 < 0.005) return false;
    const beside = regions.filter(
      (r) => r !== p && r.x1 <= p.x0 + 0.01 && p.x0 - r.x1 <= 0.03 && r.y0 >= p.y0 - 0.05 && r.y1 <= p.y1 + 0.05 && rw(r) <= 0.08,
    );
    if (beside.some((r) => rh(r) >= 0.3 && (rw(r) * aspect) / rh(r) <= 0.4)) return true;
    const icons = beside.filter((r) => rh(r) >= 0.03 && rh(r) <= 0.15);
    // 選單圖示一格一格等大：≥ 4 個對齊，彼此寬、高都相差 1.5 倍內（最大 / 最小）。
    // 實機 Rachel Sanctuary（1568×713）腐化寶箱視窗左側的大理石柱與長椅也排成一直列（寬 0.013~0.05、高 0.035~0.114）
    // → 被當成主選單、外掛停住不選路
    const spread = (v: number[]) => Math.max(...v) / Math.min(...v);
    return icons.some((a) => {
      const col = icons.filter((b) => Math.abs(cx(b) - cx(a)) <= 0.015).sort((x, y) => rh(x) - rh(y));
      // 依高度排序後取連續 4 格，寬、高都要等大，而且從上排到下佔面板高度 ≥ 40%（選單列幾乎跟面板一樣高）。
      // 實機 Rachel Sanctuary（1080×491）腐化寶箱左上角的台階：5 塊差不多大、斜排在面板最上面 0~0.24 → 被當成主選單
      return col.some((_, i) => {
        const four = col.slice(i, i + 4);
        if (four.length < 4 || spread(four.map(rh)) > 1.5 || spread(four.map(rw)) > 1.5) return false;
        return Math.max(...four.map((r) => r.y1)) - Math.min(...four.map((r) => r.y0)) >= 0.4 * rh(p);
      });
    });
  });
}

/** 置中小面板（面積 8~35%）內有 ≥ 12 個近正方形小格（倉庫物品）→ 回傳［取消］的位置（右下兩顆按鈕的左邊那顆） */
function storagePicker(regions: Region[], aspect: number): { x: number; y: number } | null {
  const panel = regions.find(
    // 面板裡塞滿物品格，填滿率低 → 常被歸為 other（實機 fill 0.23）
    (p) => (p.kind === 'panel' || p.kind === 'card' || p.kind === 'other') && rw(p) * rh(p) >= 0.08 && rw(p) * rh(p) <= 0.35 && Math.abs(cx(p) - 0.5) < 0.1,
  );
  if (!panel) return null;
  const tiles = regions.filter((r) => {
    if (r === panel || !inside(r, panel, 0.005)) return false;
    const ratio = (rw(r) * aspect) / rh(r);
    return rw(r) >= 0.02 && rw(r) <= 0.08 && ratio >= 0.7 && ratio <= 1.4;
  });
  if (tiles.length < 12) return null;
  const btns = regions
    .filter((r) => r.kind === 'button' && inside(r, panel, 0.005) && cy(r) > panel.y1 - 0.15 * rh(panel) && cx(r) > cx(panel))
    .sort((a, b) => a.x0 - b.x0);
  if (btns.length >= 2) return { x: cx(btns[btns.length - 2]!), y: cy(btns[btns.length - 2]!) };
  // 按鈕切不出來：實機［取消］約在面板右緣往內 21% 寬、底緣往上 5% 高
  return { x: panel.x1 - 0.21 * rw(panel), y: panel.y1 - 0.05 * rh(panel) };
}

/**
 * 物品格常有一部分切不出來（相鄰格、角標黏在一起；實機 17 格只切出中間 5 格 → 點到中間、評分最高的左邊幾格沒帶）。
 * 用切出的格距往左一格一格推：那格的亮度起伏夠大（有物品圖示）就補上，碰到平坦的面板底色就停。
 */
function extendKeepLeft(f: Frame, keep: { x: number; y: number; w?: number }[], minX: number): { x: number; y: number; w?: number }[] {
  // 只切出 1 格：格距用格寬推（約 1.25 倍）。實機 Cursed Abbey 傳說 2 件：左格和上方篩選列黏成一塊、只切出右格
  // → 原本直接放棄往左補，評分最高的左格沒帶
  if (keep.length < 2 && !keep[0]?.w) return keep;
  const gaps = keep.slice(1).map((k, i) => k.x - keep[i]!.x).sort((a, b) => a - b);
  let pitch = gaps.length ? gaps[gaps.length >> 1]! : 1.25 * keep[0]!.w!;
  // 切出的格子可能隔一格才有一個（實機格距算成 0.105、實際 0.05）→ 用格寬校正：格距約 1.25 倍格寬
  const ws = keep.map((k) => k.w ?? 0).filter((w) => w > 0).sort((a, b) => a - b);
  const tileW = ws.length ? ws[ws.length >> 1]! : 0;
  if (tileW > 0 && pitch > 1.7 * tileW) pitch = pitch / Math.max(1, Math.round(pitch / (1.25 * tileW)));
  if (pitch <= 0.01 || pitch > 0.12) return keep;
  const { width: W, height: H, data } = f;
  const halfW = 0.35 * pitch;
  const halfH = (halfW * W) / H;
  const busy = (cx: number, cy: number) => {
    const x0 = Math.round((cx - halfW) * W), x1 = Math.round((cx + halfW) * W);
    const y0 = Math.round((cy - halfH) * H), y1 = Math.round((cy + halfH) * H);
    if (x0 < 0 || y0 < 0 || x1 >= W || y1 >= H) return false;
    let n = 0, sum = 0, sq = 0;
    for (let y = y0; y <= y1; y++)
      for (let x = x0; x <= x1; x++) {
        const i = (y * W + x) * 4;
        const l = 0.299 * data[i]! + 0.587 * data[i + 1]! + 0.114 * data[i + 2]!;
        n++;
        sum += l;
        sq += l * l;
      }
    const mean = sum / n;
    return Math.sqrt(Math.max(0, sq / n - mean * mean)) > 25;
  };
  const out = [...keep];
  const y = keep[0]!.y;
  for (let x = keep[0]!.x - pitch; x - halfW > minX + 0.005 && out.length < keep.length + 20; x -= pitch) {
    if (!busy(x, y)) break;
    out.unshift({ x, y });
  }
  return out;
}

/**
 * 物品格正上方一排按鈕＝稀有度分頁（_keep_section：傳說 / 紫色 / 其餘，0 件的停用、切不出來）。
 * 實機（1568×713）：格頂 0.763，分頁 y 0.67~0.72；目前分頁是按下狀態、比較暗（亮度 222 vs 252）。
 */
export function keepTabs(regions: Region[], keep: { x: number; y: number }[]): { x: number; y: number; pressed: boolean }[] {
  const rowY = keep[0]!.y;
  // 分頁鈕邊框淡，常只切出上半截、被歸為 other（實機：紫色分頁 0.478~0.522 × 0.753~0.77）→ 小塊的 other 也收
  const tabs = regions
    .filter(
      (r) =>
        (r.kind === 'button' || (r.kind === 'other' && rw(r) >= 0.025 && rw(r) <= 0.1 && rh(r) <= 0.06)) &&
        cy(r) < rowY - 0.05 &&
        cy(r) > rowY - 0.2,
    )
    .sort((a, b) => a.x0 - b.x0);
  if (!tabs.length) return [];
  // 只取最靠近物品格的那一排（中心高度相近）：上面還有「本局卡片」列，實機取到它 → 找不到按下的分頁、紫色沒帶
  const y0 = Math.max(...tabs.map(cy));
  const row = tabs.filter((t) => Math.abs(cy(t) - y0) <= 0.02);
  const minL = Math.min(...row.map((t) => t.luma));
  const maxL = Math.max(...row.map((t) => t.luma));
  return row.map((t) => ({ x: cx(t), y: cy(t), pressed: maxL - minL >= 12 && t.luma === minL }));
}

/**
 * 依序用越來越細的邊緣門檻找物品格：找到「上方有分頁鈕」的一排就用它；都沒有分頁就用第一個找到的。
 * 只切得出上方「本局卡片」列（上面沒有分頁）時要繼續往細的找：實機 Ant Hell 預設門檻只切出 Maya 卡片圖示，
 * 物品格、分頁鈕邊框淡要門檻 5 才切得出 → 點了卡片 2 下，傳說 2 件沒帶就離開
 */
export function pickKeepRow(
  sets: (Region[] | (() => Region[]))[],
  aspect: number,
): { found: { x: number; y: number; w?: number }[]; regions: Region[] } | null {
  // 分頁至少 2 顆（傳說 / 紫色 / 其餘）才算：本局卡片列上方也可能剛好有 1 顆按鈕被當成分頁（實機 x 0.72）
  // 都沒有分頁時取最下面那排（物品格一定在本局卡片列下方）
  let low: { found: { x: number; y: number; w?: number }[]; regions: Region[] } | null = null;
  for (const set of sets) {
    const regions = typeof set === 'function' ? set() : set;
    const found = keepTiles(regions, aspect);
    if (!found.length) continue;
    if (keepTabs(regions, found).length >= 2) return { found, regions };
    if (!low || found[0]!.y > low.found[0]!.y + 0.02) low = { found, regions };
  }
  return low;
}

/**
 * 結算頁「帶回 Kafra 倉庫」物品格（ui/menus.gd _keep_section）：一排等大、近正方形的小格，遊戲已依評分由高到低排序。
 * 實機（1568×713）：格高 0.069H、寬 0.03W（≈正方形）、16 格排一列。
 * 倉庫已有同款的格子右上角有「x1」標籤，外框往上凸出 → 頂端比整排高出一截者排除（不靠顏色）。
 */
export function keepTiles(regions: Region[], aspect: number): { x: number; y: number; w?: number }[] {
  const cand = regions.filter((r) => {
    const h = rh(r);
    const ratio = (rw(r) * aspect) / h;
    // 只看下半部：上方角色面板的技能圖示也是一排近正方形小圖
    // 最下排按鈕列（選擇目的地 / 再玩一次 / 前往 Prontera）在 0.92 以下；物品格底邊實機 0.83~0.86
    // （實機：結算頁被暗化時把底部按鈕殘片當物品格 → 點到按鈕列、之後誤點「前往 Prontera」回城）
    return r.y0 >= 0.55 && r.y1 <= 0.9 && h >= 0.04 && h <= 0.11 && ratio >= 0.6 && ratio <= 1.5 && r.kind !== 'button';
  });
  // 以底邊分排，取最多格的一排（≥ 4 格、寬度相近）
  const groups: Region[][] = [];
  for (const r of cand) {
    const g = groups.find((g) => Math.abs(g[0]!.y1 - r.y1) <= 0.012);
    if (g) g.push(r);
    else groups.push([r]);
  }
  // 只在已認出結算頁時才呼叫 → 1 格也算（實機：只有 3 件可帶，原本要求 ≥ 4 格 → 一件都沒帶）
  // 物品格正上方有一排分頁鈕（傳說 / 紫色 / 其餘）；上方「本局卡片」列的卡片圖示也是近正方形
  // （實機：只有 1 件可帶時，卡片圖示和物品格各 1 格同票 → 點到卡片、物品沒帶走）
  // → 先看上方有沒有分頁鈕，再比格數，同分取較下面那排
  const buttons = regions.filter((r) => r.kind === 'button');
  const hasTabs = (g: Region[]) => {
    const y = cy(g[0]!);
    const above = buttons.filter((b) => cy(b) < y - 0.03 && cy(b) > y - 0.2);
    return above.some((b) => above.filter((o) => Math.abs(cy(o) - cy(b)) <= 0.02).length >= 2);
  };
  const row = groups.sort(
    (a, b) => Number(hasTabs(b)) - Number(hasTabs(a)) || b.length - a.length || b[0]!.y1 - a[0]!.y1,
  )[0];
  if (!row) return [];
  const ws = row.map(rw).sort((a, b) => a - b);
  const medW = ws[ws.length >> 1]!;
  const tops = row.map((r) => r.y0).sort((a, b) => a - b);
  const medTop = tops[tops.length >> 1]!;
  return row
    // 「x1」標籤讓頂端高出約 0.031；被上方篩選鈕黏住只高 0.017（實機）→ 門檻 0.02
    .filter((r) => Math.abs(rw(r) - medW) <= medW * 0.35 && r.y0 >= medTop - 0.02)
    .sort((a, b) => a.x0 - b.x0)
    .map((r) => ({ x: cx(r), y: cy(r), w: rw(r) }));
}

function decideCore(
  f: Frame,
  regions: Region[],
  rarity: RarityRank,
  opts: LayoutOptions,
): ScreenAction | null {
  // 結算頁大面板：遊戲 UI 依畫面高度縮放 → 以「寬 / 高」判斷，與視窗比例無關。
  // 實機：16:9 時面板寬 0.92W（=1.64H），1568×713 寬畫面只有 0.71W（=1.56H）→ 原本「≥ 0.8W」認不出來，
  // Enter 備援按到預設焦點「選擇目的地」而換地圖。暫停選單約 0.93H → 門檻 1.2H 分得開
  const aspect = f.width / f.height;
  // 窄視窗（1080×869，寬高比 1.24）UI 改依寬度縮放：結算頁面板 0.88W＝1.1H，「≥ 1.2H」認不出來 →
  // 兩顆按鈕被當成確認框、點右邊「前往 Prontera」回城（實機）。橫向佔 ≥ 0.85W 也算
  const isWide = (r: Region) => rw(r) * aspect >= 1.2 || rw(r) >= 0.85;
  const buttons = regions.filter((r) => r.kind === 'button');
  const panels = regions.filter((r) => r.kind === 'panel');
  const cards = regions.filter((r) => r.kind === 'card');

  // ---- 城鎮主選單（角色選擇 / Prontera / 圖鑑…）：主面板左邊緊貼一條直立選單列 → 不點任何東西 ----
  // 出現代表已離開對局，要選什麼由玩家決定。實機：角色選擇頁被當成選地圖點 OK → 換成當頁亮著的別的職業開新局
  if (hubMenu(regions, aspect)) return { kind: 'hub', x: 0.5, y: 0.5 };

  // ---- 倉庫已滿：結算頁帶物品時跳出「選擇要替換掉的倉庫物品」（置中小面板裡一大格倉庫物品＋右下［取消］［確認存入］）----
  // 不替換倉庫裡的東西 → 點取消，之後不再帶（實機：倉庫 80/80，外掛停在這個視窗不動）
  const picker = storagePicker(regions, f.width / f.height);
  if (picker) return { kind: 'storage-full', ...picker };

  // ---- 催眠師「看著我的眼睛…你要遺忘哪一招？」：大面板裡一排排技能卡（每招一張，實機 6＋4 張）＋卡片下方置中小鈕「全部保留」----
  // 點任何一張卡＝遺忘那招 → 一律點卡片下方的「全部保留」（小鈕切不出來，取卡片底到面板底的中間）。
  // 實機：被當成結算頁，一直點第二排卡片附近。初始技能最多 4＋3 張、升級 3 張 → 8 張以上才算
  const forgetBox = regions.find((r) => rw(r) >= 0.7 && rh(r) >= 0.5);
  if (forgetBox) {
    const skills = regions.filter((r) => r !== forgetBox && inside(r, forgetBox, 0.005) && rw(r) >= 0.08 && rw(r) <= 0.2 && rh(r) >= 0.1 && rh(r) <= 0.4);
    // 與「等級要轉給誰？」（被催眠後強制、小卡高 ~0.15、點第一張）區分：遺忘視窗第一排卡片有說明文字，高 ~0.26~0.31
    const bottom = skills.length ? Math.max(...skills.map((r) => r.y1)) : 1;
    // 卡片下方要留一段放「全部保留」鈕（實機 0.073）；職業技能選擇（6＋3 張）卡片緊貼面板底（實機 0.028）→ 不是遺忘視窗
    if (skills.length >= 8 && rows(skills, 0.06, 0.05).length >= 2 && Math.max(...skills.map(rh)) >= 0.22 && forgetBox.y1 - bottom >= 0.05) {
      return { kind: 'forget', x: cx(forgetBox), y: (bottom + forgetBox.y1) / 2 };
    }
  }

  // ---- 腐化寶箱：兩個大小相同、並排、各含一顆按鈕的區塊（卡片偏方，會被歸為 panel 或 card）----
  const boxes = regions.filter((r) => (r.kind === 'panel' || r.kind === 'card') && rw(r) < 0.6 && rh(r) >= 0.2);
  for (const pair of rows(boxes, 0.03, 0.05)) {
    if (pair.length !== 2) continue;
    const [a, b] = pair as [Region, Region];
    if (Math.abs(rw(a) - rw(b)) > 0.03) continue;
    // 按鈕在卡片底部（「選擇這條路」）；同一排沒有第三塊同高的面板。
    // 實機：結算頁的角色面板［匯出配置］＋傷害報告［查看詳情］被當成腐化寶箱，點開傷害詳情小視窗、擋住帶物品與下一局
    const atBottom = (x: Region, card: Region) => inside(x, card, 0.01) && cy(x) >= card.y1 - 0.25 * rh(card);
    const third = regions.some(
      (o) => o !== a && o !== b && rh(o) >= 0.2 && rw(o) >= 0.15 && Math.abs(cy(o) - cy(a)) < 0.05 && Math.abs(rh(o) - rh(a)) < 0.05,
    );
    if (third) continue;
    const btnA = buttons.find((x) => atBottom(x, a));
    const btnB = buttons.find((x) => atBottom(x, b));
    // 預設點右卡（Valhalla）、設定走 Niflheim 路線時點左卡（Hel）；點卡片的水平中心：按鈕在卡片內置中。實機切出的按鈕有時連到左卡 → 中心落在兩卡之間（0.506）沒點到
    if (btnA && btnB) {
      const [l, r] = cx(a) <= cx(b) ? [a, b] : [b, a];
      return opts.corruptPick === 'left' ? { kind: 'corrupt', x: cx(l), y: cy(l === a ? btnA : btnB) } : { kind: 'corrupt', x: cx(r), y: cy(r === a ? btnA : btnB) };
    }
  }

  // 只切出一張卡：右卡（或左卡）跟背景同色切不出來 → 左卡的「接受這條路」被當成一般視窗主按鈕，路線選反
  // （實機 kh_dun01 1080×491：只切出左卡，點了 Hel）。卡片佔大視窗下半部約一半寬、底部有按鈕、貼著視窗左緣或右緣
  // → 另一張卡在鏡像位置
  for (const card of boxes) {
    const outer = regions.find(
      (o) => o !== card && (o.kind === 'panel' || o.kind === 'card') && inside(card, o, 0.01) && rh(o) >= 0.5 &&
        Math.abs(cx(o) - 0.5) < 0.06,
    );
    if (!outer) continue;
    const half = rw(card) / rw(outer);
    if (half < 0.4 || half > 0.6) continue;
    if (card.y0 < outer.y0 + 0.35 * rh(outer) || outer.y1 - card.y1 > 0.05) continue;
    const onLeft = card.x0 - outer.x0 < 0.02;
    const onRight = outer.x1 - card.x1 < 0.02;
    if (onLeft === onRight) continue;
    const btn = buttons.find((x) => inside(x, card, 0.01) && cy(x) >= card.y1 - 0.25 * rh(card));
    if (!btn) continue;
    const mirror = outer.x0 + outer.x1 - cx(card);
    const [lx, rx] = onLeft ? [cx(card), mirror] : [mirror, cx(card)];
    return { kind: 'corrupt', x: opts.corruptPick === 'left' ? lx : rx, y: cy(btn) };
  }

  // ---- 轉職（Base Lv 20）----
  const job = jobChange(regions, opts.jobPath === 'second' ? 1 : 0);
  if (job) return { kind: 'job', ...job };

  // ---- 卡片列 ----
  // 卡片列必須被一個大區塊包住（升級視窗）：MVP 戰的技能白光、左側 MVP 技能面板曾被誤判成卡片。
  // 不限種類：卡片佔掉面板大部分面積，面板填滿率低時會被歸為 other
  const bigPanels = regions.filter((r) => rw(r) * rh(r) >= 0.2);
  // 升級 2~4 張；初始技能最多 6 張（遊戲 v0.3.0 實機 智者：一排 6 張，其中一張只切出下半部的按鈕 → 原本上限 4 張、認不出來，卡在選技能）
  // 初始技能卡也可能切成近正方形的 panel（實機 kh_dun01 1080×491：6 張都是 panel → 認不出、卡在選技能）。
  // panel 排要 5~6 個才算：結算頁的統計面板也是一排 3 個 panel；每個要夠大（左上 HUD 小圖示排曾被判成選技能）
  const cardRow = [...rows(cards, 0.05, 0.12).filter((g) => g.length >= 2), ...rows(panels, 0.05, 0.12).filter((g) => g.length >= 5 && g.every((c) => rw(c) >= 0.08 && rh(c) >= 0.15))]
    .filter((g) => g.length <= 6)
    .filter((g) => bigPanels.some((p) => g.every((c) => inside(c, p, 0.03))))
    // 卡片彼此相鄰（間距 ≤ 1.5 張卡寬）：實機結算頁開了「傷害詳情」小視窗，左右兩邊露出的面板邊被當成兩張卡一直點。
    // 中間有一張卡沒切成卡片時會空出一格（間距約 1.25 張卡寬）
    .filter((g) => g.every((c, k) => k === 0 || c.x0 - g[k - 1]!.x1 <= 1.5 * Math.max(rw(c), rw(g[k - 1]!))))
    .sort((a, b) => b.length - a.length)[0];
  if (cardRow) {
    const ranks = cardRow.map((c) => rarity(borderColor(f, c)));
    const top = Math.max(...ranks);
    const pick = cardRow[ranks.indexOf(top)]!;
    return tap(top > 0 ? 'level-up' : 'start-skill', pick);
  }

  // ---- 按鈕列 ----
  const buttonRows = rows(buttons);
  // 按鈕排所屬的面板：按鈕都在面板左右範圍內，且排位於面板內或緊貼其下方（≤ 8%）。
  // 容器也接受直立的 card（選地圖右側面板被歸為 card），以及面積 ≥ 10% 的 other
  // （準備畫面大面板內含許多子面板、填滿率低被歸為 other）
  // 左上「基本資訊」HUD 面板（固定在 0~0.2 × 0~0.18）不是視窗：亮色地板上，它下方的白色地磚會被當成它的按鈕
  // （實機 Rachel Sanctuary 大理石地板：點到地板）
  const hudPanel = (r: Region) => r.x1 <= 0.22 && r.y1 <= 0.2;
  // 上緣貼著畫面頂端（y0 ≈ 0）的是場景切出來的大塊，不是視窗（結算頁最高 0.014；實機 Rachel Sanctuary 巢穴入口亮地板）
  const touchesTop = (r: Region) => r.y0 < 0.005;
  // 貼著畫面左右緣的非全寬區塊也是場景（視窗置中，最靠邊的任務 NPC 視窗也在 0.16 以上；全寬的結算頁另計）
  // 實機 Rachel Sanctuary：MVP 入口開著時，貼左緣的牆面被當成視窗、下方地磚當成按鈕，點地板 3 次
  const touchesSide = (r: Region) => !isWide(r) && (r.x0 < 0.025 || r.x1 > 0.975);
  // 整塊在畫面上方 20% 內的是 HUD（MVP 血條面板 0.045~0.148 等）：視窗不會那麼小又貼在頂端
  // 實機 Payon Cave Moonlight Flower 巢穴：血條面板正下方的文字 / 圖示被當成對話框按鈕，MVP 戰中點了一下
  const topStrip = (r: Region) => r.y1 <= 0.2;
  const containers = regions.filter(
    (r) => !hudPanel(r) && !touchesTop(r) && !touchesSide(r) && !topStrip(r) && (r.kind === 'panel' || r.kind === 'card' || (r.kind === 'other' && rw(r) * rh(r) >= 0.1)),
  );
  const container = (row: Region[]) =>
    containers
      .filter(
        (p) =>
          row.every((b) => b.x0 >= p.x0 - 0.02 && b.x1 <= p.x1 + 0.02) &&
          // other（低填滿的大色塊）：視窗按鈕一定在底部 → 要在它下方 30% 內
          // （實機 Rachel Sanctuary MVP 巢穴：色塊中段的兩塊亮地磚被當成對話框按鈕，點了地板 4 次）
          cy(row[0]!) > p.y0 + (p.kind === 'other' ? 0.7 : 0.3) * rh(p) &&
          // 「緊貼面板下方」只限真的面板；other（低填滿的大色塊）要在範圍內：
          // 實機 MVP 戰：角色特效色塊正下方是底部武器面板的兩個小圖示 → 被當成對話框，點了「點擊：切換」換武器
          // 畫面最底部（≥ 0.86）是技能列 / 被動技能列 / 武器面板的 HUD 帶：在那裡的排必須在面板範圍內
          // （實機 Rachel Sanctuary：亮色地板被切成面板，正下方的技能列標題條被當成對話框按鈕）
          cy(row[0]!) <= p.y1 + (p.kind === 'other' || Math.min(...row.map((b) => b.y0)) >= 0.86 ? 0 : 0.08) &&
          // other 色塊裡、落在 HUD 帶的 ≤ 3 顆排＝被包進來的武器 / 技能 / 被動列標題條（other 類的真視窗按鈕在 0.7 上下，
          // 實機 Altair 0.69）。準備畫面大面板也可能是 other、底排在 HUD 帶，但有 5 顆（返回…出發冒險）→ 不受影響
          !(p.kind === 'other' && row.length <= 3 && Math.min(...row.map((b) => b.y0)) >= 0.86),
      )
      .sort((a, b) => rw(a) * rh(a) - rw(b) * rh(b))[0];
  // 只看屬於某個面板的按鈕排（排除畫面底部 HUD 的「已保留寶箱 [開啟]」等），取最下面那排
  // 真的按鈕排不會互相重疊（實機 MVP 戰：底部武器面板的外框與「切換」圖示疊在一起，被當成兩顆鈕的對話框）
  const disjoint = (g: Region[]) => [...g].sort((a, b) => a.x0 - b.x0).every((b, i, a) => i === 0 || b.x0 >= a[i - 1]!.x1 - 0.003);
  // 每顆至少 0.03 寬：視窗按鈕有字（實機最窄「先不要」約 0.05）；底部武器面板的「切換」小圖示只有 0.023
  // （實機 Bio Laboratory：特效色塊包住武器面板的兩個小圖示 → 被當成兩顆鈕的對話框 / 選地圖最寬鈕）
  const bottom = buttonRows
    .filter((g) => g.length >= 2 && disjoint(g) && g.every((b) => rw(b) >= 0.03) && container(g))
    .sort((a, b) => cy(b[0]!) - cy(a[0]!))[0];

  // 結算：近全寬面板最下排。4 顆 [選擇目的地][再玩一次][前往城鎮][更換職業] → 第 2 顆；
  // 沒解鎖新地圖時沒有「選擇目的地」只剩 3 顆 [再玩一次][前往城鎮][更換職業] → 第 1 顆
  // （實機：3 顆時落到「最寬按鈕」規則，點了字最多的「前往 Prontera · 可以轉生！」而進城鎮）
  // 必須在畫面底部（城鎮左上 [選單][角色][頻道][衣櫃] 也是 4 顆一排）
  if (bottom && (bottom.length === 4 || bottom.length === 3) && cy(bottom[0]!) >= 0.75) {
    const p = container(bottom);
    if (p && isWide(p)) return tap('result', bottom[bottom.length === 4 ? 1 : 0]!);
  }
  // 結算頁（全螢幕面板、最下排在畫面底部）：按鈕邊框淡，切出幾顆不一定（實機：有時頭尾兩顆、有時中間兩顆被當成
  // 一般對話框點了「前往 Prontera」進城鎮）→ 直接沿按鈕底邊掃圓角記號切出每顆按鈕
  // 底部按鈕貼著面板右緣（靠右對齊）＝任務 NPC 等對話框（[先不要][我來幫忙！]）；結算頁的按鈕排置中、離兩側很遠。
  // 實機 Thor Volcano（1568×713）：任務視窗 0.57W＝1.25H 也算「寬」、高 0.97 → 被當成結算頁，一直點「先不要」、
  // 又以為對局結束去同步遊戲設定（開暫停選單）
  const rightAligned = (g: Region[], p: Region) => g.some((b) => b.x1 >= p.x1 - 0.04);
  const lowIn = (r: Region) => buttons.filter((b) => cy(b) >= 0.85 && b.x0 >= r.x0 && b.x1 <= r.x1);
  const tallBox = regions.find((r) => isWide(r) && rh(r) >= 0.7 && Math.abs(cx(r) - 0.5) < 0.06);
  if (tallBox && rightAligned(lowIn(tallBox), tallBox)) {
    // 任務視窗：點有焦點藍框的那顆（「我來幫忙！」），切不出焦點就點最右邊那顆
    // 兩顆都像有焦點時取藍框最完整的（實機 kh_dun01：「先不要」上左右也沾到藍 → 取第一顆就一直拒絕任務）
    const low = lowIn(tallBox).sort((a, b) => a.x0 - b.x0);
    const pick = low.filter((b) => hasFocusFrame(f, b)).sort((a, b) => focusScore(f, b) - focusScore(f, a))[0] ?? low[low.length - 1]!;
    return tap('dialog', pick);
  }
  const resultBox = tallBox;
  if (resultBox) {
    // 底排只切得出一顆有焦點藍框的寬按鈕＝「選擇目的地 · XX 已解鎖！」（預設焦點、字多所以寬）；其餘三顆邊框淡切不出來。
    // 「再玩一次」緊接在它右邊（實機 640 寬取樣：選擇目的地 223~305、再玩一次 312~341 → 右緣 + 0.034W）。
    // 圓角記號掃描在這裡不可靠：面板側邊落在掃描範圍內被當成記號；排除側邊後 4 個記號又會被解讀成
    // 「3 顆、第一顆是再玩一次」而點到選擇目的地（實機：結算頁被當成一般視窗、物品沒帶完就離開）
    const low = buttons.filter((b) => cy(b) >= 0.85 && b.x0 >= resultBox.x0 && b.x1 <= resultBox.x1);
    // 「選擇目的地」在中線左側；中線上的寬焦點鈕是「前往城鎮」，交給下面的焦點規則
    if (low.length === 1 && rw(low[0]!) >= 0.07 && cx(low[0]!) < cx(resultBox) - 0.03 && hasFocusFrame(f, low[0]!))
      return { kind: 'result', x: low[0]!.x1 + 0.034, y: cy(low[0]!) };
    // 沒有「已解鎖」字樣的「選擇目的地」很窄（實機 Niflheim 0.386~0.436），常被切成 other、寬度也不到上面的門檻
    // → 底排唯一有焦點藍框的小塊（按鈕或 other）也算，同樣點它右邊的再玩一次
    // （實機：落到圓角記號掃描、點了選擇目的地 → 進選地圖）
    const focused = regions.filter(
      (b) => (b.kind === 'button' || b.kind === 'other') && cy(b) >= 0.85 && rw(b) >= 0.03 && rw(b) <= 0.2 && rh(b) <= 0.08 &&
        b.x0 >= resultBox.x0 && b.x1 <= resultBox.x1 && hasFocusFrame(f, b),
    );
    if (focused.length === 1) {
      const fb = focused[0]!;
      // 焦點跑到中線右側的寬按鈕＝「前往城鎮（· 可以轉生了！）」（點過按鈕後焦點會移動）→ 再玩一次就是它左邊緊鄰的那顆
      // （3 顆、4 顆版面都一樣）。實機：焦點移到前往 Prontera，照「焦點鈕本身」點了 3 次 → 進城鎮
      if (cx(fb) > cx(resultBox) - 0.03 && rw(fb) >= 0.07) {
        const left = buttons
          .filter((b) => b.x1 <= fb.x0 + 0.005 && fb.x0 - b.x1 < 0.03 && Math.abs(cy(b) - cy(fb)) < 0.03)
          .sort((a, b) => b.x1 - a.x1)[0];
        return left ? { kind: 'result', x: cx(left), y: cy(left) } : { kind: 'result', x: fb.x0 - 0.034, y: cy(fb) };
      }
      // 沒解鎖新地圖時只有 3 顆［再玩一次］［前往城鎮］［更換職業］，焦點在再玩一次本身 → 直接點它
      // （實機：照「右邊一顆」點到前往 Prontera 回城）。整排置中：焦點鈕離面板中心 4 顆時約 0.089、3 顆時約 0.065
      if (cx(resultBox) - cx(fb) < 0.077) return { kind: 'result', x: cx(fb), y: cy(fb) };
      return { kind: 'result', x: fb.x1 + 0.034, y: cy(fb) };
    }
    // 有切出底排（在畫面底部）就沿它的底邊掃；否則掃畫面底部 88~99%
    // （實機：一顆都切不出來 → 點成一般視窗進城鎮；開了「傷害詳情」小視窗時最下排變成上方的統計格）
    const atBottom = bottom && cy(bottom[0]!) >= 0.85;
    // 只掃面板內（扣掉邊框）：面板較窄時 0.15~0.85 會包到兩側暗色場景，每列多兩群、湊不成 4~5 群
    // （實機 Payon Cave 結算頁切到紫色兩排分頁：面板 0.195~0.805 → 認不出結算、第 3 件沒帶）
    const span: [number, number] = [Math.max(0.15, resultBox.x0 + 0.01), Math.min(0.85, resultBox.x1 - 0.01)];
    const hit = atBottom
      ? resultSlots(f, Math.max(...bottom.map((r) => r.y1)), Math.max(2, Math.round(0.012 * f.height)), span)
      : resultSlots(f, Math.min(0.99, resultBox.y1), Math.round(0.12 * f.height), span);
    // 掃出的位置落在已切出的按鈕上 → 改點那顆按鈕中心（實機窄視窗：記號掃出 0.401，剛好在「再玩一次」0.348~0.402 右緣）
    const snap = (x: number, y: number) => {
      const b = atBottom ? bottom.find((r) => x >= r.x0 - 0.01 && x <= r.x1 + 0.01) : undefined;
      return b ? { kind: 'result' as const, x: cx(b), y: cy(b) } : { kind: 'result' as const, x, y };
    };
    // 結算頁按鈕排緊貼面板底邊（實機底邊與按鈕下緣差 0.01~0.03）；離底邊遠的是卡片內的文字
    // （實機 Payon Cave 初始技能：面板 0.197~0.803 只比結算頁窄一點，下排技能卡內的說明文字被當成按鈕邊界，
    // 一直點卡片間空隙卡住、或點了 Ninja Mastery。說明文字離面板底邊約 0.1）
    const nearBottom = hit !== null && resultBox.y1 - (hit.y + 0.02) <= 0.05;
    if (hit && nearBottom && hit.slots.length === 4) return snap(hit.slots[1]!, hit.y);
    if (hit && nearBottom && hit.slots.length === 3) return snap(hit.slots[0]!, hit.y);
  }
  // 結算（無盡模式「你倒下了」）：4 顆中間兩顆（再玩一次、前往城鎮）邊框淡、切不出來，只剩頭尾兩顆、中間空很大
  // （實機：0.361~0.422 與 0.588~0.639）→ 點空隙前 1/4（再玩一次，實際 0.43~0.49）
  if (bottom && bottom.length === 2 && cy(bottom[0]!) >= 0.85) {
    const p = container(bottom);
    const [a, b] = bottom as [Region, Region];
    const gap = b.x0 - a.x1;
    if (p && isWide(p) && gap > 1.5 * ((rw(a) + rw(b)) / 2))
      return { kind: 'result', x: a.x1 + gap * 0.25, y: cy(a) };
  }
  if (bottom && bottom.length === 2) {
    // 不限置中：任務 NPC 視窗在左側（[先不要][我來幫忙！]）
    const p = container(bottom);
    // 有焦點藍框的那顆優先（Godot 預設焦點＝遊戲預設選項）。實機：結算頁「不存放裝備？」視窗
    // [重新選擇][仍要離開]，焦點在左邊重新選擇（ui/menus.gd back.grab_focus）；原本固定點右邊 → 裝備全丟、回城
    if (p && !isWide(p)) {
      const focused = bottom.filter((b) => hasFocusFrame(f, b));
      const pick = focused.length === 1 ? focused[0]! : bottom[1]!;
      const other = bottom.find((b) => b !== pick)!;
      return { ...tap('dialog', pick), alt: { x: cx(other), y: cy(other) } };
    }
  }
  // 小面板內上下疊兩顆等寬的寬按鈕（MVP 勝利「繼續無盡模式／結束本局」）→ 點上面那顆（遊戲預設焦點、主要選項）
  const stacked = stackedPair(regions, buttons) ?? mergedStack(regions);
  if (stacked) return { ...tap('dialog', stacked), victory: true };
  // 置中、獨立的亮區塊，且周圍被壓暗（遮罩）→ 對話框；按鈕一律靠右下（ALIGNMENT_END）→ 點右下角
  // 實機：「不存放就離開？」的兩顆小按鈕邊框太淡切不出來，整個對話框被當成一塊
  const dlg = dimmedDialog(f, regions);
  if (dlg) {
    // 對話框內有焦點藍框按鈕（Godot 預設焦點＝主要動作）→ 點它。實機首領寶箱 [全部販賣 (F)][繼續]：
    // 右下角是空白，每次點兩下沒反應才靠 Enter 備援
    // 小對話框（勝利選擇 [以無盡模式繼續 (焦點)][結束本局]，面積 < 0.15）也要找 → 直接在對話框內找。
    // 實機：點右下角落在兩顆之間 → 結束了本局
    // 先看切得出來的按鈕外框有沒有焦點藍框；再在對話框下半部直接找藍框（上半部是標題列，實機有藍色誤判）
    const fb = buttons.filter((b) => inside(b, dlg, 0.01) && hasFocusFrame(f, b));
    if (fb.length === 1) return tap('dialog', fb[0]!);
    const focus = focusedButtonIn(f, dlg, 0.5);
    if (focus) return { kind: 'dialog', ...focus };
    return { kind: 'dialog', x: dlg.x0 + 0.9 * rw(dlg), y: dlg.y0 + 0.8 * rh(dlg) };
  }

  // 置中單一寬按鈕（獨自一排）
  const frag = bottomFragment(regions);
  const wide = buttonRows
    .filter((g) => g.length === 1)
    .map((g) => g[0]!)
    // 必須在畫面 30% 以下（上方首領血條面板曾被誤判），且位於某個較大面板的下半部
    // （底部 HUD「已保留 N 個寶箱 [開啟]」曾被誤判）
    .filter((b) => rw(b) >= 0.2 && Math.abs(cx(b) - 0.5) < 0.1 && cy(b) >= 0.3)
    .filter((b) =>
      panels.some((p) => rw(p) * rh(p) >= 0.05 && rw(p) > rw(b) && b.x0 >= p.x0 - 0.02 && b.x1 <= p.x1 + 0.02 && cy(b) > cy(p) && cy(b) <= p.y1 + 0.05),
    )
    // 下方還有「獨自一排」的按鈕時，那顆才是動作按鈕（實機：任務完成視窗把寬的獎勵列當成按鈕一直點，
    // 真正的「繼續」是右下小按鈕）；暫停選單「繼續」下方是 4 顆一排的選單，不受影響
    .filter((b) => !buttonRows.some((g) => g.length === 1 && g[0] !== b && cy(g[0]!) > cy(b) + 0.03 && cy(g[0]!) - cy(b) < 0.3))
    // 寶箱視窗：獎勵列（寬、像按鈕）下方沒有按鈕、只有被文字切碎的小「繼續」→ 不點獎勵列（實機：一直點「Mace」列卡住）；
    // 暫停選單「繼續」下方有一排按鈕，不受影響
    .filter((b) => !(frag && cy(frag) > cy(b) + 0.03 && !buttons.some((x) => x !== b && cy(x) > cy(b) + 0.03)))
    .sort((a, b) => cy(b) - cy(a))[0];
  if (wide) return tap('modal', wide);
  // 最下排明顯最寬的按鈕（準備「出發冒險！」等）；全寬面板（結算頁）不適用
  if (bottom) {
    const p = container(bottom);
    const byWidth = [...bottom].sort((a, b) => rw(b) - rw(a));
    if ((!p || !isWide(p)) && rw(byWidth[0]!) >= 1.4 * rw(byWidth[1]!)) return tap('map-select', byWidth[0]!);
  }
  // MVP 寶箱：高窄置中面板，切得出的按鈕只有中間的「+N z」小標籤（底部［全部販賣］［繼續］太小切不出來）
  // → 點標籤右下方的「繼續」。實機（Niflheim，640×291）：標籤中心 (0.5, 0.763)、繼續 (0.543, 0.914)，
  // 原本被當成選地圖右下角按鈕，一直點標籤、最後靠 Enter 才關掉（每次多花 5~9 秒）
  const chest = mvpChest(f, regions, buttons);
  if (chest) return { kind: 'modal', ...chest };
  // 大區塊右下角獨自一排的按鈕（選地圖「選擇 ▶」：返回/狂熱太小切不出來，只剩它）
  const corner = cornerButton(regions, buttons, isWide);
  if (corner) return tap('map-select', corner);
  // 選項格（初始技能等）：同一大區塊內 ≥2 個等大、無按鈕的面板 → 點「與眾不同」的那張（上次選擇有不同色帶），否則第一張
  const grid = optionGrid(f, regions, buttons);
  if (grid) return tap('start-skill', grid);
  // 小卡格（被催眠「等級要轉給誰？」：一個大面板裡 ≥5 張等寬小卡、沒有按鈕）→ 點左上第一張
  const tile = tileGrid(regions);
  if (tile) return tap('modal', tile);
  // 置中大視窗內、底部的「焦點框」按鈕（Godot 預設焦點的藍框＝主要動作）優先於按鈕殘片：
  // 實機 MVP 寶箱視窗「全部販賣 (F)」「繼續 (Enter)」→ 殘片只切得出左邊的販賣鈕 → 每次都把寶箱裝備賣掉，
  // 賣完按鈕變灰還一直點它而卡住（ui/menus.gd：ok.grab_focus，繼續有藍框）
  const focus = focusedButton(f, regions);
  if (focus) return { kind: 'modal', ...focus };
  // 置中的視窗裡切不出按鈕（小按鈕被文字切碎）：點面板底部中線附近的小亮塊（按鈕殘片）
  if (frag) {
    // 寶箱視窗底排固定是 [全部販賣 (F)][繼續]（ui/menus.gd）：切出來的若是中線左邊、夠寬的完整按鈕＝全部販賣，
    // 「繼續」緊貼在它右邊（實機：繼續只有兩個字、切不出來，焦點藍框也沒認到時會點到全部販賣把裝備賣掉）
    const panelCx = 0.5;
    if (rw(frag) >= 0.06 && cx(frag) < panelCx - 0.01)
      return { kind: 'modal', x: frag.x1 + 0.025, y: cy(frag) };
    return tap('modal', frag);
  }
  return null;
}

/**
 * 實機：累積 8 個寶箱的清單視窗（高到螢幕邊、card 0.27~0.73 × 0~1）底部「全部販賣」「繼續」邊框太淡、
 * 內部與面板同色 → 版面切不出任何東西；只有預設焦點的「繼續」有明顯藍框 (b-r ≥ 40)。
 * 在置中大視窗底部 25% 找藍框外框（寬 2~25%、高 1.5~10%），取最下面的點中心。
 */
/** 按鈕外框（往外 1~3px）有 Godot 焦點藍框 (b ≥ 150、b-r ≥ 40、b-g ≥ 20) */
function hasFocusFrame(f: Frame, r: Region): boolean {
  return focusSides(f, r).filter((v) => v >= 0.15).length >= 3;
}

/** 四邊藍框比例的總和（多顆都像有焦點時比較誰的框最完整） */
function focusScore(f: Frame, r: Region): number {
  return focusSides(f, r).reduce((a, b) => a + b, 0);
}

function focusSides(f: Frame, r: Region): number[] {
  const { width: W, height: H, data } = f;
  const x0 = Math.round(r.x0 * W), x1 = Math.round(r.x1 * W), y0 = Math.round(r.y0 * H), y1 = Math.round(r.y1 * H);
  // 四邊分開算，至少 3 邊有藍框才算：相鄰按鈕的焦點框會落在這顆的外圈一側
  // （實機首領寶箱 [全部販賣][繼續] 緊貼：販賣鈕右側外圈＝繼續的藍框 → 被當成焦點，點了全部販賣把 Earring 賣掉）
  const side = [0, 0, 0, 0], tot = [0, 0, 0, 0];
  const at = (k: number, x: number, y: number) => {
    if (x < 0 || y < 0 || x >= W || y >= H) return;
    tot[k]!++;
    const i = (y * W + x) * 4;
    const R = data[i]!, G = data[i + 1]!, B = data[i + 2]!;
    if (B >= 150 && B - R >= 40 && B - G >= 20) side[k]!++;
  };
  for (let d = 0; d <= 3; d++) {
    for (let x = x0; x < x1; x++) (at(0, x, y0 - d), at(1, x, y1 - 1 + d));
    for (let y = y0; y < y1; y++) (at(2, x0 - d, y), at(3, x1 - 1 + d, y));
  }
  return side.map((n, k) => (tot[k]! > 0 ? n / tot[k]! : 0));
}

function focusedButton(f: Frame, regions: Region[]): { x: number; y: number } | null {
  const box = regions.find(
    // 寬 < 0.95：視窗不會貼滿左右兩側；實機 MVP 巢穴淺色石板地被切成滿版面板 → 把技能列藍框當「繼續」一直點
    // 內容多的視窗（任務 NPC：頭像、獎勵列）填滿率低、被歸為 other（實機 Sir Aldo 任務 0.37）→ 也收，但要有一點高度餘裕（不是滿版地面）
    (r) =>
      Math.abs(cx(r) - 0.5) < 0.06 &&
      rw(r) < 0.95 &&
      rw(r) * rh(r) >= 0.15 &&
      // other 的底邊不能貼到畫面最底部：真的視窗底邊約 0.83~0.9；延伸到 0.95 以下的是特效色塊，
      // 會把底部技能列包進來 → 藍色技能圖示被當成焦點按鈕（實機 Valhalla MVP 戰：點了被動技能列）
      (((r.kind === 'panel' || r.kind === 'card') && r.fill >= 0.5) || (r.kind === 'other' && r.fill >= 0.3 && rh(r) <= 0.9 && r.y1 <= 0.95)),
  );
  if (box) return focusedButtonIn(f, box, 0.25);
  // 任務 NPC 視窗：靠左（實機 Altair 中心 0.40）、填滿率低（0.19，右邊有立繪）→ 上面的條件都不成立；
  // 特徵是外框區塊裡包著一塊幾乎同寬的內容面板。按鈕邊框淡切不出來，只能靠「我來幫忙！」的焦點藍框
  // （實機 Rachel Sanctuary：視窗開著、外掛什麼都沒點，遊戲一直停住）
  const npc = regions.find(
    (r) =>
      r.kind === 'other' &&
      Math.abs(cx(r) - 0.5) < 0.15 &&
      rw(r) < 0.95 &&
      rw(r) * rh(r) >= 0.15 &&
      r.y1 <= 0.95 &&
      regions.some((p) => p !== r && p.kind === 'panel' && inside(p, r, 0.01) && rw(p) >= 0.8 * rw(r) && rh(p) >= 0.4 * rh(r)),
  );
  return npc ? focusedButtonIn(f, npc, 0.25) : null;
}

/** 在 box 底部 bottomFrac 範圍內找焦點藍框按鈕（取最下排、同排取最右） */
function focusedButtonIn(f: Frame, box: Region, bottomFrac: number): { x: number; y: number } | null {
  const { width: W, height: H, data } = f;
  const x0 = Math.round(box.x0 * W), x1 = Math.round(box.x1 * W);
  const y0 = Math.round((box.y1 - bottomFrac * rh(box)) * H), y1 = Math.min(H, Math.round(box.y1 * H));
  const ok = new Uint8Array(W * H);
  for (let y = y0; y < y1; y++)
    for (let x = x0; x < x1; x++) {
      const i = (y * W + x) * 4;
      const r = data[i]!, g = data[i + 1]!, b = data[i + 2]!;
      if (b >= 150 && b - r >= 40 && b - g >= 20) ok[y * W + x] = 1;
    }
  const seen = new Uint8Array(W * H);
  let best: { x: number; y: number } | null = null;
  for (let p0 = 0; p0 < W * H; p0++) {
    if (!ok[p0] || seen[p0]) continue;
    seen[p0] = 1;
    const stack = [p0];
    let n = 0, mnx = W, mxx = 0, mny = H, mxy = 0;
    while (stack.length) {
      const p = stack.pop()!;
      const x = p % W, y = (p / W) | 0;
      n++;
      if (x < mnx) mnx = x;
      if (x > mxx) mxx = x;
      if (y < mny) mny = y;
      if (y > mxy) mxy = y;
      for (let dy = -1; dy <= 1; dy++)
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx, ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
          const q = ny * W + nx;
          if (ok[q] && !seen[q]) (seen[q] = 1), stack.push(q);
        }
    }
    const w = (mxx - mnx + 1) / W, h = (mxy - mny + 1) / H;
    const perimeter = 2 * (mxx - mnx + mxy - mny + 2);
    // 寬到 0.4：勝利選擇的「以無盡模式繼續」寬 0.27W（實機）
    if (w < 0.02 || w > 0.4 || h < 0.015 || h > 0.1 || n < perimeter * 0.3) continue;
    // 焦點框是空心的外框（裡面是按鈕底色）；實心的淡藍塊是技能列面板的標題條（實機 MVP 戰：點了被動技能列）
    const ix0 = mnx + Math.round(0.3 * (mxx - mnx)), ix1 = mxx - Math.round(0.3 * (mxx - mnx));
    const iy0 = mny + Math.round(0.3 * (mxy - mny)), iy1 = mxy - Math.round(0.3 * (mxy - mny));
    let inner = 0, innerBlue = 0;
    for (let y = iy0; y <= iy1; y++)
      for (let x = ix0; x <= ix1; x++) {
        inner++;
        if (ok[y * W + x]) innerBlue++;
      }
    if (inner > 0 && innerBlue > 0.5 * inner) continue;
    const c = { x: (mnx + mxx + 1) / 2 / W, y: (mny + mxy + 1) / 2 / H };
    // 取最下面一排；同一排有好幾個藍框時取最右邊（遊戲對話框的主要動作放最後，如寶箱「繼續」在「全部販賣」右邊）
    if (!best || c.y > best.y + 0.02 || (Math.abs(c.y - best.y) <= 0.02 && c.x > best.x)) best = c;
  }
  return best;
}

/**
 * 結算頁底排按鈕：在按鈕底邊上方幾列（或整個畫面底部），找暗色圓角記號（亮度 < 200），相距 ≤ 1.5% 的記號歸成一群；
 * 群 k 與群 k+1 之間就是第 k 顆按鈕（實機：4 顆 → 5 群）。回傳各按鈕中心 x。
 */
export function resultSlots(
  f: Frame,
  bottomY: number,
  rows: number,
  [sx0, sx1]: [number, number] = [0.15, 0.85],
): { slots: number[]; y: number } | null {
  const { width: W, height: H, data } = f;
  let best: { slots: number[]; y: number } | null = null;
  for (let dy = 1; dy <= rows; dy++) {
    const y = Math.round(bottomY * H) - dy;
    if (y < 0) break;
    const marks: number[] = [];
    for (let x = Math.round(sx0 * W); x < Math.round(sx1 * W); x++) {
      const i = (y * W + x) * 4;
      if (0.299 * data[i]! + 0.587 * data[i + 1]! + 0.114 * data[i + 2]! < 200) marks.push(x);
    }
    const groups: number[][] = [];
    for (const x of marks) {
      const g = groups[groups.length - 1];
      if (g && x - g[g.length - 1]! <= 0.015 * W) g.push(x);
      else groups.push([x]);
    }
    if (groups.length < 4 || groups.length > 5) continue;
    const centers = groups.map((g) => (g[0]! + g[g.length - 1]!) / 2 / W);
    const slots = centers.slice(1).map((c, k) => (centers[k]! + c) / 2);
    // 每顆寬 3~15%、整排置中（± 8%）。例外：完整 4 顆（5 條邊界）時第一顆「選擇目的地」可到 25%
    // （實機：「選擇目的地 · Glast Heim 已解鎖！」寬 0.155 → 認不出、卡在結算頁）。
    // 不完整時維持嚴格：無盡模式中間兩顆切不出來時，放寬會把頭尾配錯而點到「選擇目的地」
    const maxW = (k: number) => (k === 0 && groups.length === 5 ? 0.25 : 0.15);
    if (!slots.every((_, k) => centers[k + 1]! - centers[k]! >= 0.03 && centers[k + 1]! - centers[k]! <= maxW(k))) continue;
    if (Math.abs((centers[0]! + centers[centers.length - 1]!) / 2 - 0.5) > 0.08) continue;
    if (!best || slots.length > best.slots.length) best = { slots, y: (y - 0.02 * H) / H };
  }
  return best;
}

/**
 * 實機（Golden Thief Bug 勝利後走進出口）：「擊敗 MVP！要繼續戰鬥嗎？」小面板（面積 ~0.08），
 * 兩顆等寬按鈕上下疊：上「繼續無盡模式」（主要、預設焦點）、下「結束本局」。原本被壓暗對話框規則點右下 → 點到結束。
 * 條件：面積 ≤ 0.15 的面板內，兩顆按鈕中心 x 差 < 0.02、寬差 < 0.03、寬 ≥ 面板寬 60%、上下相鄰（間距 < 0.1）。
 * 寶箱清單（面板 ~0.27）的獎勵列不受影響。
 */
function stackedPair(regions: Region[], buttons: Region[]): Region | null {
  for (const p of regions) {
    if ((p.kind !== 'panel' && p.kind !== 'card') || rw(p) * rh(p) > 0.15) continue;
    const inner = buttons.filter((b) => inside(b, p, 0.01) && rw(b) >= 0.6 * rw(p)).sort((a, b) => cy(a) - cy(b));
    if (inner.length !== 2) continue;
    const [top, bottom] = inner as [Region, Region];
    if (Math.abs(cx(top) - cx(bottom)) < 0.02 && Math.abs(rw(top) - rw(bottom)) < 0.03 && bottom.y0 - top.y1 < 0.1) return top;
  }
  return null;
}

/**
 * 同上，但兩顆按鈕間距太小被版面合併成一塊（實機全解析：面板 0.352~0.647 × 0.359~0.641，
 * 合併塊 0.367~0.633 × 0.526~0.618、高 0.092 ≈ 兩顆按鈕）→ 回傳上半部（上面那顆按鈕）。
 */
function mergedStack(regions: Region[]): Region | null {
  for (const p of regions) {
    if ((p.kind !== 'panel' && p.kind !== 'card') || rw(p) * rh(p) > 0.15 || rw(p) * rh(p) < 0.03) continue;
    // 勝利選擇視窗一律置中；靠左的任務 NPC 視窗內的獎勵列也是寬扁亮塊（實機 Rachel Sanctuary Altair：點獎勵列 3 次才靠 Enter）
    if (Math.abs(cx(p) - 0.5) > 0.05) continue;
    const m = regions.find(
      (r) => r !== p && inside(r, p, 0.01) && rw(r) >= 0.8 * rw(p) && rh(r) >= 0.07 && rh(r) <= 0.13 && cy(r) > cy(p) && r.fill >= 0.6,
    );
    if (m) return { ...m, y1: m.y0 + rh(m) / 2 };
  }
  return null;
}

/**
 * 實機（被催眠師螺旋忘掉技能後）：「你腦中一片空白：等級要轉給誰？」全寬面板（面積 ~0.64）內 10~12 張小技能卡
 * （寬 ~0.11、高 0.12~0.15，圖示把卡片頂端切開所以高度不一，分類為 other），沒有按鈕。點左上第一張即可。
 */
function tileGrid(regions: Region[]): Region | null {
  const box = regions.find((r) => (r.kind === 'panel' || r.kind === 'card') && rw(r) * rh(r) >= 0.3);
  if (!box) return null;
  const tiles = regions.filter(
    (r) => r !== box && r.kind !== 'button' && inside(r, box, 0.01) && rw(r) >= 0.06 && rw(r) <= 0.2 && rh(r) >= 0.08 && rh(r) <= 0.25,
  );
  if (tiles.length < 5) return null;
  const widths = tiles.map(rw).sort((a, b) => a - b);
  const median = widths[widths.length >> 1]!;
  const same = tiles.filter((r) => Math.abs(rw(r) - median) <= 0.02);
  if (same.length < 5) return null;
  return [...same].sort((a, b) => (Math.abs(a.y1 - b.y1) > 0.05 ? a.y1 - b.y1 : a.x0 - b.x0))[0]!;
}

/**
 * 實機：寶箱視窗的「繼續」只有兩個字，按鈕內部被文字切成小塊（寬 2.8%、高 3.5%），不像按鈕。
 * 條件：置中大面板（面積 15~60%、填滿率 ≥ 0.5；累積寶箱清單視窗高 89~98%、被分類成 card、填滿率 0.57~0.67）；
 * 面板底部 15% 內、靠近中線（±10%）的小塊取最右邊（底列可能是「全部販賣」按鈕＋小「繼續」，確認鍵在右）。
 * 前面的規則都沒命中才會走到這裡。
 */
function bottomFragment(regions: Region[]): Region | null {
  const panel = regions.find(
    (r) =>
      (r.kind === 'panel' || r.kind === 'card') &&
      Math.abs(cx(r) - 0.5) < 0.06 &&
      Math.abs(cy(r) - 0.5) < 0.12 &&
      rw(r) * rh(r) >= 0.15 &&
      rw(r) * rh(r) <= 0.6 &&
      r.fill >= 0.5,
  );
  if (!panel) return null;
  const bottom = panel.y1 - 0.15 * rh(panel);
  return (
    regions
      .filter(
        (r) =>
          r !== panel &&
          inside(r, panel, 0.01) &&
          cy(r) >= bottom &&
          Math.abs(cx(r) - cx(panel)) < 0.1 &&
          rw(r) * rh(r) < 0.01,
      )
      .sort((a, b) => cx(b) - cx(a))[0] ?? null
  );
}

/**
 * 選項格：面積 ≥ 15% 的大區塊內，有 ≥ 2 個寬高相近（±3%）、內部沒有按鈕的面板。
 * 「上次選擇」的卡頂端色帶與其他卡不同（不寫死顏色：取與其他卡平均色差最大者，差距夠大才採用）。
 * 實機：初始技能 2×2 四張卡被歸為 panel（高 18~20%），外層為 other 大區塊。
 */
function optionGrid(f: Frame, regions: Region[], buttons: Region[]): Region | null {
  const outer = regions.filter((r) => rw(r) * rh(r) >= 0.15);
  for (const box of outer) {
    const opts = regions.filter(
      (r) =>
        r !== box &&
        r.kind === 'panel' &&
        inside(r, box, 0.01) &&
        rw(r) * rh(r) >= 0.015 &&
        // 選項卡是直立 / 近方形的卡片（實機初始技能卡寬高比約 1.1）；任務完成視窗的獎勵是扁長橫列（約 11）
        // （實機 Bio Laboratory：兩條獎勵列被當成兩張卡，一直點獎勵列，靠 Enter 才關掉）
        (rw(r) * f.width) / (rh(r) * f.height) <= 3 &&
        // 選項卡在畫面中段（實機初始技能卡上緣約 0.3）；底部 HUD 帶（搖桿 / 技能列一帶）的亮塊不是
        // （實機 Rachel Sanctuary 巢穴：點了 → 當成新局，「打倒過 MVP」被重設）
        r.y0 < 0.75 &&
        // 貼著畫面頂端的是 HUD（左上基本資訊、MVP 血條面板，上緣約 0.014）
        // （實機 kh_dun01：基本資訊與旁邊兩塊頂端面板大小相近 → 判成選技能 @0.094,0.093）
        r.y0 >= 0.1 &&
        !buttons.some((b) => inside(b, r, 0.005)),
    );
    const ref = opts[0];
    if (!ref) continue;
    const sized = opts.filter((r) => Math.abs(rw(r) - rw(ref)) <= 0.03 && Math.abs(rh(r) - rh(ref)) <= 0.03);
    // 選項卡排成格子：每張都至少跟另一張同列或同欄。場景裡大小相近的亮地板位置錯開
    // （實機 kh_dun01：中上與左下兩塊地板被當成選項格 @0.514,0.271）
    const same = sized.filter((r) => sized.some((o) => o !== r && (Math.abs(cy(o) - cy(r)) < 0.05 || Math.abs(cx(o) - cx(r)) < 0.05)));
    if (same.length < 2) continue;
    const ordered = [...same].sort((a, b) => (Math.abs(cy(a) - cy(b)) > 0.05 ? cy(a) - cy(b) : cx(a) - cx(b)));
    const bands = ordered.map((r) => topBand(f, r));
    const dist = bands.map((c, i) => {
      const others = bands.filter((_, j) => j !== i);
      const mean = [0, 1, 2].map((k) => others.reduce((s, o) => s + o[k]!, 0) / others.length);
      return Math.hypot(c[0]! - mean[0]!, c[1]! - mean[1]!, c[2]! - mean[2]!);
    });
    const best = dist.indexOf(Math.max(...dist));
    return ordered.length >= 3 && dist[best]! >= 40 ? ordered[best]! : ordered[0]!;
  }
  return null;
}

/** 區塊頂端（上緣上下各約 3%）一條橫帶的平均色 */
function topBand(f: Frame, r: Region): number[] {
  const W = f.width;
  const H = f.height;
  let n = 0;
  const sum: [number, number, number] = [0, 0, 0];
  for (let y = Math.max(0, Math.round((r.y0 - 0.03) * H)); y < Math.min(H, Math.round((r.y0 + 0.03) * H)); y++) {
    for (let x = Math.round(r.x0 * W); x < Math.round(r.x1 * W); x += 2) {
      const i = (y * W + x) * 4;
      sum[0] += f.data[i]!;
      sum[1] += f.data[i + 1]!;
      sum[2] += f.data[i + 2]!;
      n++;
    }
  }
  return sum.map((v) => v / Math.max(1, n));
}

/** 大區塊（面板或直立卡片，面積 ≥ 15%）底部 25% 內、同排沒有其他按鈕、靠右半邊的最下方按鈕 */
function mvpChest(f: Frame, regions: Region[], buttons: Region[]): { x: number; y: number } | null {
  const box = regions.find((r) => (r.kind === 'panel' || r.kind === 'card') && rh(r) >= 0.75 && rw(r) >= 0.25 && rw(r) <= 0.5 && Math.abs(cx(r) - 0.5) < 0.05);
  if (!box) return null;
  const inBox = buttons.filter((b) => inside(b, box, 0.01));
  if (inBox.length !== 1) return null;
  const badge = inBox[0]!;
  const rel = (cy(badge) - box.y0) / rh(box);
  if (rw(badge) > 0.08 || Math.abs(cx(badge) - cx(box)) > 0.02 || rel < 0.65 || rel > 0.85) return null;
  // 標籤下方找得到焦點藍框就點它：寶箱只有一件（如腐化碎片）時底部只有置中的「確定」，
  // 照「標籤右下」點會落在右邊空白（實機 Valhalla：點 3 次空白才靠 Enter 關掉）
  const below = { ...box, y0: badge.y1 };
  const focus = focusedButtonIn(f, below, 1);
  if (focus) return focus;
  return { x: cx(badge) + 0.113 * rw(box), y: Math.min(box.y1 - 0.01, cy(badge) + 0.151) };
}

function cornerButton(regions: Region[], buttons: Region[], isWide: (r: Region) => boolean): Region | null {
  const boxes = regions
    // 選地圖右側資訊面板圖示/文字多，填滿率可能剛好跌破 panel 門檻 0.45（實機 0.44）→ 放寬到 0.4
    // 結算頁大面板（寬 ≥ 1.2H）不算：底排只切得出最右的「更換職業」時會被當成「選擇」點下去
    // （實機 1568×713：面板只佔 0.68W、過了舊的「< 0.8W」門檻 → 差點進角色選擇頁換職業）
    // 上緣貼著畫面頂端的是場景（實機 Rachel Sanctuary 巢穴亮地板）；選地圖右側面板上緣約 0.06~0.2
    .filter((r) => (r.kind === 'panel' || r.kind === 'card' || r.fill >= 0.4) && r.y0 >= 0.005 && rw(r) * rh(r) >= 0.15 && rw(r) < 0.8 && !isWide(r))
    .sort((a, b) => rw(b) * rh(b) - rw(a) * rh(a));
  for (const box of boxes) {
    // 至少 0.03 寬（「選擇 ▶」約 0.09）：地板被切成大面板時，右下角的武器面板「切換」小圖示（0.023）會被當成它
    // （實機 Rachel Sanctuary 水面）
    const inBox = buttons.filter((b) => rw(b) >= 0.03 && b.x0 >= box.x0 - 0.01 && b.x1 <= box.x1 + 0.01 && cy(b) > box.y0 && cy(b) <= box.y1 + 0.03);
    const last = inBox.sort((a, b) => cy(b) - cy(a))[0];
    if (!last) continue;
    const alone = !inBox.some((b) => b !== last && Math.abs(cy(b) - cy(last)) < 0.02);
    const nearBottom = cy(last) >= box.y1 - 0.25 * rh(box);
    const rightSide = cx(last) >= cx(box);
    if (alone && nearBottom && rightSide) return last;
  }
  return null;
}

/**
 * 畫面中央獨立的亮區塊，且背後加了遮罩：區塊外平均亮度比它低 60 以上，
 * 且區塊外幾乎沒有亮像素（< 2%；一般遊玩畫面四角 HUD 面板是亮的、暫停選單/升級視窗本身也亮）
 */
function dimmedDialog(f: Frame, regions: Region[]): Region | null {
  const cand = regions
    .filter((r) => Math.abs(cx(r) - 0.5) < 0.12 && Math.abs(cy(r) - 0.5) < 0.15)
    .filter((r) => rw(r) * rh(r) >= 0.01 && rw(r) * rh(r) <= 0.2 && rw(r) >= 0.15)
    .sort((a, b) => rw(b) * rh(b) - rw(a) * rh(a))[0];
  if (!cand) return null;
  const L = lumaOf(f);
  const W = f.width;
  const H = f.height;
  let sum = 0;
  let n = 0;
  let bright = 0;
  for (let y = 0; y < H; y += 4) {
    for (let x = 0; x < W; x += 4) {
      const fx = x / W;
      const fy = y / H;
      if (fx >= cand.x0 - 0.05 && fx <= cand.x1 + 0.05 && fy >= cand.y0 - 0.1 && fy <= cand.y1 + 0.1) continue;
      const v = L[y * W + x]!;
      sum += v;
      n++;
      if (v >= 175) bright++;
    }
  }
  return n && cand.luma - sum / n >= 60 && bright / n < 0.02 ? cand : null;
}

/**
 * 轉職視窗（ui/menus.gd show_job_change）：置中大面板內左右兩張直立職業卡，各佔面板約一半寬、從面板頂端附近一路到底；
 * 整張卡就是按鈕。實機（3840×1858 取樣 640）：面板 0.24~0.76 × 0.08~0.92，只切出有預設焦點藍框的左卡 0.25~0.49 × 0.21~0.86，
 * 右卡外框淡、和面板連成一塊 → 只看到一張時，另一條路取面板內的鏡像位置。
 * 腐化寶箱也是兩張並排，但卡片在面板下半部（頂端離面板頂 ≥ 40%）→ 以「卡片從面板上方 25% 內開始、高 ≥ 面板 70%」區分。
 * 只有一條路的職業（卡片置中）不處理，交給 Enter 備援（只有一個選項）。
 */
function jobChange(regions: Region[], path: 0 | 1): { x: number; y: number } | null {
  // 面板高度隨視窗比例變（實機 1080×854：0.2~0.8 × 0.20~0.80，高 0.594）→ 門檻放寬到 0.45
  const boxes = regions.filter((r) => rw(r) * rh(r) >= 0.2 && rh(r) >= 0.45 && Math.abs(cx(r) - 0.5) < 0.06);
  for (const p of boxes) {
    const cards = regions
      .filter(
        (c) =>
          c !== p &&
          c.kind === 'card' &&
          inside(c, p, 0.01) &&
          rw(c) / rw(p) >= 0.38 &&
          rw(c) / rw(p) <= 0.5 &&
          rh(c) >= 0.7 * rh(p) &&
          c.y0 - p.y0 <= 0.25 * rh(p),
      )
      .sort((a, b) => cx(a) - cx(b));
    // 卡片沒有整張切出來（實機 1568×713：立繪區切成左右兩半、技能區另一塊，右卡只剩技能區）→ 同一側的 panel 合成一欄當卡片；
    // 要有一塊橫跨整欄（技能區），排除初始技能那種一排好幾張並排小卡的半邊
    if (!cards.length) {
      for (const side of [-1, 1]) {
        const parts = regions.filter(
          (c) => c !== p && (c.kind === 'panel' || c.kind === 'card') && inside(c, p, 0.01) && rw(c) * rh(c) >= 0.01 && Math.sign(cx(c) - cx(p)) === side,
        );
        if (!parts.length) continue;
        const u = { x0: Math.min(...parts.map((c) => c.x0)), x1: Math.max(...parts.map((c) => c.x1)), y0: Math.min(...parts.map((c) => c.y0)), y1: Math.max(...parts.map((c) => c.y1)) } as Region;
        // 與整張卡相同的高度 / 位置條件：腐化寶箱的兩張卡只在面板下半部（實機頂端在面板 0.44 處）→ 不是職業卡
        if (rw(u) / rw(p) < 0.38 || rw(u) / rw(p) > 0.5 || rh(u) < 0.7 * rh(p) || u.y0 - p.y0 > 0.25 * rh(p)) continue;
        if (!parts.some((c) => rw(c) >= 0.9 * rw(u))) continue;
        // 同一張卡的上下兩區幾乎相連（實機間隔 0.007）；初始技能 2×2 選項格上下兩張中間有明顯空隙（0.06）
        let end = -1;
        let gap = false;
        for (const c of [...parts].sort((a, b) => a.y0 - b.y0)) {
          if (end >= 0 && c.y0 > end + 0.02) gap = true;
          end = Math.max(end, c.y1);
        }
        if (gap) continue;
        cards.push({ ...parts[0]!, ...u, kind: 'card' });
      }
      cards.sort((a, b) => cx(a) - cx(b));
    }
    if (cards.length === 2) return { x: cx(cards[path]!), y: cy(cards[path]!) };
    if (cards.length !== 1) continue;
    const c = cards[0]!;
    const side = cx(c) < cx(p) - 0.05 * rw(p) ? 0 : cx(c) > cx(p) + 0.05 * rw(p) ? 1 : -1;
    if (side < 0) continue;
    return { x: side === path ? cx(c) : p.x0 + p.x1 - cx(c), y: cy(c) };
  }
  return null;
}
