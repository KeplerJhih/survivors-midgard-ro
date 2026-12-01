import { describe, expect, it } from 'vitest';
import { halvingSteps } from '@/core/vision/frame';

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
