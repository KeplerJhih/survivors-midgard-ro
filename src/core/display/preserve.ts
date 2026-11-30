/**
 * 讓遊戲的 WebGL 畫布保留繪圖緩衝（preserveDrawingBuffer）。
 *
 * 實機：遊戲被視窗暫停時（升級選卡、初始技能），外掛用 drawImage 取樣拿到的畫面和螢幕上顯示的不同
 * （視窗大小、卡片位置都對不上、卡片黏成一塊）→ 認不出視窗、一直不點；canvas.toDataURL 取到的才和螢幕一致。
 * 預設不保留緩衝時，畫面送出後緩衝可能被清掉，暫停中不重畫就讀到舊內容。保留後讀到的一定是最後畫出來的那張。
 * 必須在遊戲建立 WebGL context 之前套用（document_start）。
 */
export function preserveWebglBuffer(proto: { getContext: (...a: never[]) => unknown }): void {
  const orig = proto.getContext as (this: unknown, type: string, attrs?: Record<string, unknown>) => unknown;
  (proto as { getContext: unknown }).getContext = function (this: unknown, type: string, attrs?: Record<string, unknown>) {
    if (type === 'webgl' || type === 'webgl2' || type === 'experimental-webgl') attrs = { ...(attrs ?? {}), preserveDrawingBuffer: true };
    return orig.call(this, type, attrs);
  };
}
