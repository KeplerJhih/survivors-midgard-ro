import { createWorkerTicker } from '@/core/background/ticker';
import { createBot } from '@/core/bot/bot';
import { createGameSync } from '@/core/bot/game-sync';
import { levelUpAutoPick, readPauseMenu } from '@/core/vision/pause';
import { createOverlay } from '@/core/debug/overlay';
import { createKeyboard } from '@/core/input/keyboard';
import { createPointer } from '@/core/input/pointer';
import { createLogger } from '@/core/log';
import { GAME_MATCHES, isBridgeMessage, type BridgeMessage } from '@/core/messages';
import { DEFAULT_SETTINGS, mergeSettings, type Settings } from '@/core/settings';
import { installMouseToTouch } from '@/core/touch/mouse-to-touch';
import { createCanvasSampler, createCanvasSamplerByHeight, createCropSampler, createSmoothCanvasSampler, memoPerEpoch } from '@/core/vision/frame';
import { findObjects, SAMPLE_HEIGHT } from '@/core/vision/objects';
import { scanPortals } from '@/core/vision/portal';
import { detectScreen, type ScreenAction } from '@/core/vision/screens';
import { createFrameKeeper, createTrace } from '@/core/debug/trace';
import type { Frame } from '@/core/vision/frame';
import { parseLayout } from '@/core/vision/layout';
import { decideByLayout, resultSlots } from '@/core/vision/ui-rules';
import { findIndicators } from '@/core/vision/indicators';
import { approachExit, approachSwirl, fleeSwirl, probeDanger } from '@/core/vision/danger';
import { applyAspectLock } from '@/core/display/aspect';
import { clockGlyph } from '@/core/vision/clock';
import { approachBeam } from '@/core/vision/loot';
import { findPortalLabel, NIFLHEIM_LABEL, VALHALLA_LABEL } from '@/core/vision/portal-label';
import { bossBar, readHp } from '@/core/vision/hud';
import { MINIMAP_REGION, readMinimap, squareOrLast } from '@/core/vision/minimap';

const TICK_MS = 50;

interface BotHandle {
  dispose(): void;
}

export default defineContentScript({
  matches: GAME_MATCHES,
  world: 'MAIN',
  runAt: 'document_idle',
  main() {
    const canvas = document.getElementById('canvas') as HTMLCanvasElement | null;
    if (!canvas) return;

    // 外掛重新載入後會把本腳本再注入一次（不刷新網頁）：先清掉舊版實例
    const g = window as unknown as { __msbot?: BotHandle };
    g.__msbot?.dispose();

    let settings: Settings = DEFAULT_SETTINGS;
    const log = createLogger(() => settings.debug);
    // 除錯紀錄（__msbot.trace() / __msbot.screens()）：送出的按鍵 / 點擊與當下的畫面判斷
    const trace = createTrace();
    const shots = createFrameKeeper<Frame>();
    // 方向鍵很頻繁（實機 300 筆 109 秒就被方向鍵塞滿、視窗紀錄全被擠掉）→ 只在剛看到視窗時記（查主選單換角色那類問題用）
    let lastSeeAt = -Infinity;
    const DIR_KEYS = new Set(['up', 'down', 'left', 'right']);
    const keyboard = createKeyboard(canvas, {
      onSend: (type, name) => {
        log.debug(type, name);
        const t = performance.now();
        if (type === 'keydown' && (!DIR_KEYS.has(name) || t - lastSeeAt < 5000)) trace.add(t, `key:${name}`);
      },
    });
    // 每個 tick 遞增：同一 tick 內各感知器共用同一次取樣（見 memoPerEpoch）
    let tickEpoch = 0;
    const perTick = <T,>(s: () => T) => memoPerEpoch(s, () => tickEpoch);
    const sample = perTick(createCanvasSampler(canvas));
    // 指示器圓盤較小，用較高解析度取樣
    const sampleHi = perTick(createCanvasSampler(canvas, 320));
    // UI 結構解析需要較高解析度（按鈕外框 1~2px）
    const sampleUI = perTick(createSmoothCanvasSampler(canvas, 640));
    // 指示圓盤、入口名稱：門檻是在直接縮圖（不平滑）的畫面上量的（名稱 1px 黑框、距離數字的純白像素），
    // 平滑縮圖會把它們抹成灰色 → 認不出（實機 Cursed Abbey：入口名稱、指示圓盤都看不到，卡在入口前 4 分鐘）
    const sampleUIRawNow = createCanvasSampler(canvas, 640);
    const sampleUIRaw = perTick(sampleUIRawNow);
    const sampleObj = perTick(createCanvasSamplerByHeight(canvas, SAMPLE_HEIGHT));
    const sampleMinimap = perTick(createCropSampler(canvas, MINIMAP_REGION));
    // 原生解析度整張畫面：只在同步遊戲設定（讀暫停選單勾選框）時用，平常不取（每張約 18MB）
    const sampleNative = createCropSampler(canvas, { x0: 0, y0: 0, x1: 1, y1: 1 });
    const rawPointer = createPointer(canvas, () => /iPhone/.test(navigator.userAgent));
    const pointer: typeof rawPointer = {
      ...rawPointer,
      tap: (x, y) => {
        trace.add(performance.now(), `tap:${x.toFixed(3)},${y.toFixed(3)}`);
        return rawPointer.tap(x, y);
      },
    };
    const gameSync = createGameSync({
      keyboard,
      pointer,
      read: () => {
        const frame = sampleUI();
        return frame ? readPauseMenu(frame, parseLayout(frame), sampleNative() ?? undefined) : null;
      },
      desired: () => settings.game,
      log,
    });
    const detectScreenIn = (frame: Frame): ScreenAction | null => {
      // 結構判斷優先；舊顏色規則只保留特徵獨特的「結算頁」「腐化寶箱」
      // （實機：城鎮明亮石板地讓舊「初始技能」規則把屋頂當成色帶、在城鎮亂點）
      const regions = parseLayout(frame);
      // 升級選卡：設定要遊戲「隨機選擇」時，不自己挑卡，改勾視窗底部未勾的［隨機選擇］交給遊戲挑
      // （每局開始遊戲會關掉；暫停選單同步常因開局一直跳升級視窗而失敗）。
      // 不看版面分類：升級視窗常被認成初始技能、或卡片切得不齊而認不出；有這排勾選框的就是升級視窗（初始技能沒有）
      if (settings.game.autoPick === 'on') {
        const box = levelUpAutoPick(frame, regions);
        if (box && !box.checked) return { kind: 'level-up', x: box.x, y: box.y, autoPick: true };
      }
      const structural = decideByLayout(frame, regions, undefined, { jobPath: settings.bot.jobPath, corruptPick: settings.bot.karmaRoute === 'niflheim' ? 'left' : 'right' });
      if (structural) return structural;
      // 保險：停在暫停選單（同步失敗、誤按 Esc）→ 點「繼續」（同步中 bot 不會呼叫這裡）
      const pause = readPauseMenu(frame, regions);
      if (pause) return { kind: 'pause', ...pause.resume };
      const legacy = detectScreen(frame);
      // 舊顏色規則的腐化寶箱：真的寶箱要點的是卡片底部的按鈕（畫面下半部）；結算頁的「致命的敵人」粉紅框＋藍色元素
      // 也會成立，點的位置落在中間（實機 0.78,0.50＝傷害報告「查看詳情」）→ 只收下半部的
      // Valhalla 一定是右卡 → x 也要在右半（實機點到兩卡之間 0.506，沒選到）
      if (legacy?.kind === 'corrupt') {
        if (!(legacy.y >= 0.6 && legacy.x >= 0.55)) return null;
        // 走 Niflheim 路線：改點左卡（Hel），兩張卡左右對稱
        return settings.bot.karmaRoute === 'niflheim' ? { ...legacy, x: 1 - legacy.x } : legacy;
      }
      return legacy?.kind === 'result' ? legacy : null;
    };
    // 效能量測：每個畫面辨識累計耗時（__msbot.perf()）。實機：巢穴裡主執行緒被外掛佔滿、遊戲畫面卡住
    const perf: Record<string, { n: number; ms: number }> = {};
    const timed = <T extends object>(deps: T): T => {
      for (const [k, v] of Object.entries(deps)) {
        if (typeof v !== 'function' || k === 'now') continue;
        (deps as Record<string, unknown>)[k] = (...a: unknown[]) => {
          const s = performance.now();
          try {
            return (v as (...x: unknown[]) => unknown)(...a);
          } finally {
            const e = (perf[k] ??= { n: 0, ms: 0 });
            e.n++;
            e.ms += performance.now() - s;
          }
        };
      }
      return deps;
    };
    const bot = createBot(settings.bot, timed<Parameters<typeof createBot>[1]>({
      keyboard,
      gameSync,
      now: () => performance.now(),
      scanPortals: () => {
        const frame = sample();
        return frame ? scanPortals(frame) : null;
      },
      detectScreen: () => {
        // 版面規則都是在直接縮圖（不平滑）的實機畫面上調的 → 先用它；認不出再用逐次減半的平滑縮圖。
        // 高 DPR 畫布直接縮 4.9 倍會掉 1px 邊框（初始技能卡切不出來），平滑縮圖則讓選地圖畫面認不出（實機兩者都遇過）
        const raw = sampleUIRaw();
        if (!raw) return null;
        let frame: Frame = raw;
        let act = detectScreenIn(raw);
        if (!act) {
          const smooth = sampleUI();
          if (smooth) (frame = smooth), (act = detectScreenIn(smooth));
        }
        if (act) {
          const what = `${act.kind}@${act.x.toFixed(3)},${act.y.toFixed(3)}`;
          lastSeeAt = performance.now();
          trace.add(lastSeeAt, `see:${what}`);
          shots.add(performance.now(), what, frame);
        }
        return act;
      },
      findIndicators: () => {
        // 640 寬：圓盤下方的距離數字（字級 11）在 320 寬只剩 1~2px、與背景混色
        const frame = sampleUIRaw();
        return frame ? findIndicators(frame) : null;
      },
      probeDanger: () => {
        const frame = sample();
        return frame ? probeDanger(frame) : null;
      },
      clockGlyph: () => {
        const frame = sampleMinimap();
        const sq = frame && squareOrLast(frame);
        return frame && sq ? clockGlyph(frame, sq) : null;
      },
      approachSwirl: () => {
        const frame = sample();
        return frame ? approachSwirl(frame) : null;
      },
      wonMvp: {
        get: () => !!(window as unknown as { __msbotWon?: boolean }).__msbotWon,
        set: (v) => void ((window as unknown as { __msbotWon?: boolean }).__msbotWon = v),
      },
      portalLabel: () => {
        const frame = sampleUIRaw();
        return frame ? findPortalLabel(frame) : null;
      },
      autoPickWanted: () => settings.game.autoPick === 'on',
      routeLabel: () => {
        const frame = sampleUIRaw();
        return frame ? findPortalLabel(frame, settings.bot.karmaRoute === 'valhalla' ? VALHALLA_LABEL : NIFLHEIM_LABEL) : null;
      },
      approachExit: () => {
        // 640 寬：160 寬時出口淡藍光圈斷成碎片、每塊都不到門檻（實機 Valhalla 巢穴勝利後繞好幾分鐘找不到出口）
        const frame = sampleUIRaw();
        return frame ? approachExit(frame) : null;
      },
      stillFrame: sample,
      approachLoot: () => {
        const frame = sample();
        return frame ? approachBeam(frame) : null;
      },
      fleeSwirl: () => {
        const frame = sample();
        return frame ? fleeSwirl(frame) : null;
      },
      findObjects: () => {
        const frame = sampleObj();
        return frame ? findObjects(frame, 0.8) : null;
      },
      readMinimap: () => {
        const frame = sampleMinimap();
        return frame ? readMinimap(frame) : null;
      },
      bossBar: () => {
        const frame = sampleHi();
        return frame ? bossBar(frame) : 0;
      },
      readHp: () => {
        const frame = sampleHi();
        return frame ? readHp(frame) : null;
      },
      pointer,
      log,
    }));
    const overlay = createOverlay(document);
    let removeTouch: (() => void) | null = null;
    // 掛機時鎖定畫面比例：畫面辨識只需要認一種版面（視窗形狀因人而異）
    let unlockAspect: (() => void) | null = null;

    const apply = (next: Settings) => {
      if (JSON.stringify(next.game) !== JSON.stringify(settings.game)) gameSync.request();
      settings = next;
      if (next.bot.enabled && !unlockAspect) unlockAspect = applyAspectLock(window);
      if (!next.bot.enabled && unlockAspect) {
        unlockAspect();
        unlockAspect = null;
      }
      bot.update(next.bot);
      overlay.setVisible(next.debug);
      // 只有真的偽裝成手機（遊戲進入觸控模式）時才需要滑鼠轉觸控
      const wantTouch = next.mobile && next.touchBridge && /iPhone/.test(navigator.userAgent);
      if (wantTouch && !removeTouch) removeTouch = installMouseToTouch(canvas, window);
      if (!wantTouch && removeTouch) {
        removeTouch();
        removeTouch = null;
      }
      log.info('settings applied', next);
    };

    let received = false;
    const onMessage = (e: MessageEvent) => {
      if (e.source !== window || !isBridgeMessage(e.data)) return;
      if (e.data.type === 'settings') {
        received = true;
        apply(mergeSettings(e.data.settings));
      }
    };
    window.addEventListener('message', onMessage);
    // bridge（ISOLATED world）與本腳本的載入順序不固定，請求可能在對方開始監聽前送出而遺失：
    // 收到第一份設定前持續重送（實測：重新整理後掛機一直停在預設的停用狀態）
    const req: BridgeMessage = { __msbot: true, type: 'request-settings' };
    let requestTimer: ReturnType<typeof setTimeout> | undefined;
    const requestSettings = () => {
      if (received) return;
      window.postMessage(req, location.origin);
      requestTimer = setTimeout(requestSettings, 500);
    };
    requestSettings();

    const ticker = createWorkerTicker(TICK_MS, () => {
      tickEpoch++;
      bot.tick();
      overlay.render({
        bot: bot.state.running ? 'ON' : 'off',
        activity: bot.state.activity,
        visibility: document.visibilityState,
        dirs: bot.state.dirs.join('+') || '-',
        ticks: bot.state.ticks,
        scans: bot.state.scans,
        screen: `${bot.state.lastScreen} ×${bot.state.screenTaps}`,
        dodges: bot.state.dodges,
        hp: bot.state.hp,
        boss: bot.state.boss,
        frozen: bot.state.frozen,
        picks: bot.state.picks,
        touch: removeTouch ? 'bridge' : '-',
      });
    });

    // DevTools 除錯用：__msbot.bot.state、__msbot.apply({...})
    g.__msbot = {
      bot,
      keyboard,
      apply,
      get settings() {
        return settings;
      },
      /** DevTools：__msbot.saveSettings({ bot: { mode: 'flower' } }) → 寫入儲存設定（等同在 popup 修改） */
      saveSettings(patch: Extract<BridgeMessage, { type: 'set-settings' }>['patch']) {
        const msg: BridgeMessage = { __msbot: true, type: 'set-settings', patch };
        window.postMessage(msg, location.origin);
      },
      /** DevTools：__msbot.reloadExtension() → 載入最新 build 並重新注入（不刷新遊戲） */
      /** DevTools：__msbot.trace() → 最近送出的按鍵 / 點擊與畫面判斷（t 為 performance.now） */
      trace: () => trace.list(),
      /** DevTools：__msbot.perf(reset?) → 各畫面辨識的呼叫次數與累計耗時（ms），耗時多的在前 */
      perf(reset?: boolean) {
        const out = Object.entries(perf)
          .map(([k, v]) => ({ k, n: v.n, ms: Math.round(v.ms), avg: +(v.ms / v.n).toFixed(2) }))
          .sort((a, b) => b.ms - a.ms);
        if (reset) for (const k of Object.keys(perf)) delete perf[k];
        return out;
      },
      /** DevTools：__msbot.screens() → 最近判斷出視窗時的取樣圖（{t, what, url}） */
      screens() {
        return shots.list().map(({ t, what, frame }) => {
          const c = document.createElement('canvas');
          c.width = frame.width;
          c.height = frame.height;
          c.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(frame.data), frame.width, frame.height), 0, 0);
          return { t, what, url: c.toDataURL() };
        });
      },
      reloadExtension() {
        const msg: BridgeMessage = { __msbot: true, type: 'reload-extension' };
        window.postMessage(msg, location.origin);
      },
      /**
       * DevTools：await __msbot.inspect(imgUrl?) → 對一張截圖（640 寬；省略＝目前畫面）跑視窗 / 入口名稱 / 指示器辨識。
       * live＝改用外掛判斷視窗時的取樣（直接從遊戲畫布縮圖）；截圖轉圖片再縮切出的區塊可能不同、結果不一樣
       */
      async inspect(url?: string, edge?: number, live?: boolean) {
        const liveFrame = live && !url ? sampleUIRawNow() : null;
        if (liveFrame) {
          const regions = parseLayout(liveFrame, edge ? { edge } : {});
          return {
            structural: decideByLayout(liveFrame, regions, undefined, { jobPath: settings.bot.jobPath, corruptPick: settings.bot.karmaRoute === 'niflheim' ? 'left' : 'right' }),
            legacy: detectScreen(liveFrame),
            regions,
          };
        }
        const img = new Image();
        img.src = url ?? canvas.toDataURL();
        await img.decode();
        const c = document.createElement('canvas');
        c.width = 640;
        c.height = Math.round((640 * img.height) / img.width);
        const ctx = c.getContext('2d')!;
        ctx.drawImage(img, 0, 0, c.width, c.height);
        const frame = ctx.getImageData(0, 0, c.width, c.height);
        const regions = parseLayout(frame, edge ? { edge } : {});
        return {
          structural: decideByLayout(frame, regions, undefined, { jobPath: settings.bot.jobPath, corruptPick: settings.bot.karmaRoute === 'niflheim' ? 'left' : 'right' }),
          legacy: detectScreen(frame),
          label: findPortalLabel(frame),
          route: findPortalLabel(frame, settings.bot.karmaRoute === 'valhalla' ? VALHALLA_LABEL : NIFLHEIM_LABEL),
          autoPick: levelUpAutoPick(frame, regions),
          indicators: findIndicators(frame),
          regions,
          // 結算頁底排圓角記號掃描（除錯：沿最下排按鈕底邊 / 畫面底部）
          slots: [0.96, 0.955, 0.95, 0.99].map((y) => ({ y, hit: resultSlots(frame, y, 3) })),
        };
      },
      dispose() {
        ticker.stop();
        clearTimeout(requestTimer);
        window.removeEventListener('message', onMessage);
        keyboard.releaseAll();
        removeTouch?.();
        unlockAspect?.();
        overlay.remove();
      },
    } as BotHandle;
    log.info('bot 已啟動');
  },
});
