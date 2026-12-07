import { describe, expect, it } from 'vitest';
import { halvingSteps, memoPerEpoch } from '@/core/vision/frame';

describe('memoPerEpoch', () => {
  it('同一個 tick 內多個感知器共用同一張取樣，換 tick 才重新讀回', () => {
    // 實機 39 秒：160 寬畫面讀回 494 次、每次 GPU 同步約 2.7ms（與尺寸無關），多半是同一 tick 內重複取樣
    let epoch = 0;
    let reads = 0;
    const sample = memoPerEpoch(() => ({ n: ++reads }), () => epoch);
    const a = sample();
    expect(sample()).toBe(a);
    expect(reads).toBe(1);
    epoch++;
    expect(sample()).toEqual({ n: 2 });
    expect(reads).toBe(2);
  });

  it('讀不到（null）也快取：同一 tick 內不重試', () => {
    let reads = 0;
    const sample = memoPerEpoch(() => (reads++, null), () => 0);
    expect(sample()).toBeNull();
    expect(sample()).toBeNull();
    expect(reads).toBe(1);
  });
});

describe('halvingSteps', () => {
  it('高 DPR 畫布（3136 寬）縮到 640：先逐次減半，每步縮小都不超過 2 倍', () => {
    // 實機：一次從 3136 縮到 640（4.9 倍）雙線性只取到 1/5 的像素，初始技能卡 1px 邊框消失 → 認不出、外掛卡住
    const steps = halvingSteps(3136, 1425, 640, 291);
    expect(steps).toEqual([
      [1568, 713],
      [784, 357],
      [640, 291],
    ]);
  });

  it('本來就不到 2 倍：直接一步', () => {
    expect(halvingSteps(1200, 600, 640, 320)).toEqual([[640, 320]]);
  });
});
