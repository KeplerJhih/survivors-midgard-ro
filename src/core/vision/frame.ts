/** 縮小後的畫面像素（RGBA），與 ImageData 相容，測試時可直接手工建立 */
export interface Frame {
  width: number;
  height: number;
  data: ArrayLike<number>;
}

export type PixelMatch = (r: number, g: number, b: number) => boolean;

/** 一群符合條件的像素：座標以畫面中心為原點、以畫面寬度正規化（右、下為正） */
export interface Blob {
  count: number;
  x: number;
  y: number;
  /** 外框寬高（以畫面寬度正規化） */
  w: number;
  h: number;
}

/** 找出所有符合條件像素的重心與外框；少於 minCount 視為沒有。include 可排除特定位置（例如角色周圍） */
export function findBlob(
  frame: Frame,
  match: PixelMatch,
  minCount = 1,
  include: (x: number, y: number) => boolean = () => true,
): Blob | null {
  const { width, height, data } = frame;
  let n = 0;
  let sx = 0;
  let sy = 0;
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      if (!match(data[i]!, data[i + 1]!, data[i + 2]!) || !include(x, y)) continue;
      n++;
      sx += x;
      sy += y;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }
  if (n < minCount) return null;
  return {
    count: n,
    x: (sx / n - width / 2) / width,
    y: (sy / n - height / 2) / width,
    w: (maxX - minX + 1) / width,
    h: (maxY - minY + 1) / width,
  };
}

/**
 * 同一個 epoch（外掛的一個 tick）內只取樣一次、之後回傳同一張：一個 tick 是同步執行的，遊戲不會在中途重畫，
 * 多個感知器各自取樣拿到的本來就是同一張畫面。實機：每次讀回都要 GPU 同步約 2.7ms（與尺寸無關），
 * 39 秒內 160 寬畫面被讀回 494 次。分析函式只讀不寫 frame，共用安全
 */
export function memoPerEpoch<T>(sample: () => T, epoch: () => number): () => T {
  let at: number | null = null;
  let value: T;
  return () => {
    const e = epoch();
    if (at !== e) (value = sample()), (at = e);
    return value;
  };
}

/** 從遊戲 canvas（preserveDrawingBuffer: true，任何時候都可讀）取一張縮小畫面 */
export function createCanvasSampler(source: HTMLCanvasElement, width = 160): () => Frame | null {
  const off = document.createElement('canvas');
  const ctx = off.getContext('2d', { willReadFrequently: true });
  return () => {
    if (!ctx || source.width === 0 || source.height === 0) return null;
    const height = Math.max(1, Math.round((width * source.height) / source.width));
    if (off.width !== width || off.height !== height) {
      off.width = width;
      off.height = height;
    }
    ctx.drawImage(source, 0, 0, width, height);
    return ctx.getImageData(0, 0, width, height);
  };
}

/**
 * 縮小步驟：每步最多縮 2 倍（逐次減半，最後一步到目標大小）。
 * 雙線性一次縮超過 2 倍會跳過像素：高 DPR 畫布（實機 3136 寬）一次縮到 640，1px 的卡片 / 按鈕邊框整條消失
 */
export function halvingSteps(w: number, h: number, dw: number, dh: number): [number, number][] {
  const steps: [number, number][] = [];
  while (w / 2 > dw) {
    w = Math.round(w / 2);
    h = Math.round(h / 2);
    steps.push([w, h]);
  }
  steps.push([dw, dh]);
  return steps;
}

/** 與 createCanvasSampler 相同，但逐次減半縮小（保留細邊框）：給 UI 版面解析用 */
export function createSmoothCanvasSampler(source: HTMLCanvasElement, width: number): () => Frame | null {
  const temps: HTMLCanvasElement[] = [];
  const off = document.createElement('canvas');
  const ctx = off.getContext('2d', { willReadFrequently: true });
  return () => {
    if (!ctx || source.width === 0 || source.height === 0) return null;
    const height = Math.max(1, Math.round((width * source.height) / source.width));
    const steps = halvingSteps(source.width, source.height, width, height);
    let src: CanvasImageSource = source;
    let [sw, sh] = [source.width, source.height];
    steps.forEach(([w, h], i) => {
      const last = i === steps.length - 1;
      const c = last ? off : (temps[i] ??= document.createElement('canvas'));
      if (c.width !== w || c.height !== h) (c.width = w), (c.height = h);
      const cx = last ? ctx : c.getContext('2d');
      cx?.drawImage(src, 0, 0, sw, sh, 0, 0, w, h);
      [src, sw, sh] = [c, w, h];
    });
    return ctx.getImageData(0, 0, width, height);
  };
}

/** 依固定「高度」取樣（寬度隨長寬比）：樣板比對需要與視窗高度成正比的世界縮放 */
export function createCanvasSamplerByHeight(source: HTMLCanvasElement, height: number): () => Frame | null {
  const off = document.createElement('canvas');
  const ctx = off.getContext('2d', { willReadFrequently: true });
  return () => {
    if (!ctx || source.width === 0 || source.height === 0) return null;
    const width = Math.max(1, Math.round((height * source.width) / source.height));
    if (off.width !== width || off.height !== height) {
      off.width = width;
      off.height = height;
    }
    ctx.drawImage(source, 0, 0, width, height);
    return ctx.getImageData(0, 0, width, height);
  };
}

/** 以原生解析度取畫面的一塊區域（比例座標）：小地圖上的點只有幾個像素，縮小取樣會消失 */
export function createCropSampler(
  source: HTMLCanvasElement,
  rect: { x0: number; y0: number; x1: number; y1: number },
): () => Frame | null {
  const off = document.createElement('canvas');
  const ctx = off.getContext('2d', { willReadFrequently: true });
  return () => {
    if (!ctx || source.width === 0 || source.height === 0) return null;
    const sx = Math.round(rect.x0 * source.width);
    const sy = Math.round(rect.y0 * source.height);
    const w = Math.max(1, Math.round(rect.x1 * source.width) - sx);
    const h = Math.max(1, Math.round(rect.y1 * source.height) - sy);
    if (off.width !== w || off.height !== h) {
      off.width = w;
      off.height = h;
    }
    ctx.drawImage(source, sx, sy, w, h, 0, 0, w, h);
    return ctx.getImageData(0, 0, w, h);
  };
}
