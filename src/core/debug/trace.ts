/**
 * 除錯用操作紀錄：外掛送出的點擊 / 按鍵與當下的畫面判斷，連續相同的合併計數。
 * 事後查「為什麼點到那裡」用（實機：結算頁後一路點進角色選擇換掉職業，事後沒有任何紀錄可查）。
 */
export interface TraceEntry {
  t: number;
  what: string;
  n: number;
}

export interface Trace {
  add(t: number, what: string): void;
  list(): TraceEntry[];
}

export function createTrace(max = 300): Trace {
  const items: TraceEntry[] = [];
  return {
    add(t, what) {
      const last = items[items.length - 1];
      if (last && last.what === what) {
        last.n++;
        last.t = t;
        return;
      }
      items.push({ t, what, n: 1 });
      if (items.length > max) items.shift();
    },
    list: () => items.slice(),
  };
}

/** 有畫面判斷結果時留下取樣圖（判斷改變、或同一判斷每隔 gapMs 才留一張），最多 max 張 */
export function createFrameKeeper<F>(max = 20, gapMs = 3000) {
  const items: { t: number; what: string; frame: F }[] = [];
  return {
    add(t: number, what: string, frame: F) {
      const last = items[items.length - 1];
      if (last && last.what === what && t - last.t < gapMs) return;
      items.push({ t, what, frame });
      if (items.length > max) items.shift();
    },
    list: () => items.slice(),
  };
}
