import type { Keyboard } from '../input/keyboard';
import type { Pointer } from '../input/pointer';
import type { Logger } from '../log';
import type { GameToggles } from '../settings';
import type { PauseMenu } from '../vision/pause';

/**
 * 遊戲設定同步：開暫停選單 → 讀三個勾選框 → 點掉與設定不一致的 → 點「繼續」。
 * 只在 bot 判斷「對局中且安全」時開始；同步期間 bot 暫停其他行為。
 * 「隨機選擇」每局會被遊戲重設 → 每局開始（初始技能選完）重新同步。
 */
export interface GameSync {
  /** 標記需要同步（啟動、設定改變、新局開始） */
  request(): void;
  /** 每個 tick 呼叫；回傳 true 表示正在同步（bot 應暫停其他行為） */
  tick(now: number, safe: boolean): boolean;
  readonly busy: boolean;
  /** 除錯：最近一次同步的經過（request / open / adjust:<項目> / closing / ok / fail:<原因> / give-up） */
  readonly status: string;
  /** 最近一次在暫停選單上讀到的「隨機選擇」勾選狀態（讀到才有值；確認勾上＝true） */
  readonly autoPickSeen: boolean | null;
}

export interface GameSyncDeps {
  keyboard: Keyboard;
  pointer: Pointer;
  read: () => PauseMenu | null;
  desired: () => GameToggles;
  log?: Logger;
}

/** 連續讀不到選單後隔多久再試 */
const RETRY_BACKOFF_MS = 30000;

const ORDER: (keyof GameToggles)[] = ['autoPick', 'holdLevels', 'holdChests'];

export function createGameSync({ keyboard, pointer, read, desired, log }: GameSyncDeps): GameSync {
  let dirty = true;
  let phase: 'idle' | 'opening' | 'adjusting' | 'closing' = 'idle';
  let phaseAt = 0;
  let lastAction = 0;
  let retries = 0;
  let status = 'idle';
  let autoPickSeen: boolean | null = null;

  const anyWanted = () => ORDER.some((k) => desired()[k] !== 'keep');
  const finish = (now: number, ok: boolean) => {
    phase = 'idle';
    phaseAt = now;
    status = ok ? 'ok' : `fail:no-menu(${retries + 1})`;
    if (ok) {
      dirty = false;
      retries = 0;
    } else if (++retries >= 3) {
      // 連續 3 次讀不到 → 等 30 秒再試，不整局放棄（實機：開局一直跳升級視窗，3 次都失敗 → 整局沒勾隨機選擇）
      retries = 0;
      phaseAt = now + RETRY_BACKOFF_MS;
      status = 'backoff';
      log?.warn('game-sync: 讀不到暫停選單，放棄本次同步');
    }
  };

  return {
    request() {
      dirty = true;
      status = 'request';
      // 新的一局遊戲會關掉隨機選擇 → 上一局讀到的不算
      autoPickSeen = null;
    },
    get status() {
      return status;
    },
    get autoPickSeen() {
      return autoPickSeen;
    },
    get busy() {
      return phase !== 'idle';
    },
    tick(now, safe) {
      if (phase === 'idle') {
        if (!dirty || !safe || !anyWanted() || now - phaseAt < 3000) return false;
        log?.info('game-sync: 開暫停選單同步遊戲設定');
        status = 'open';
        void keyboard.tap('escape');
        phase = 'opening';
        phaseAt = now;
        lastAction = now;
        return true;
      }
      if (phase === 'opening') {
        if (now - phaseAt < 800) return true;
        phase = 'adjusting';
        phaseAt = now;
      }
      const menu = read();
      if (phase === 'adjusting') {
        if (!menu) {
          if (now - phaseAt > 2000) {
            // 讀不到：不盲按 Esc（第一次沒打開時再按反而會打開，實機曾因此停在暫停選單）；
            // 若選單其實開著，交給畫面辨識的暫停選單保險規則點「繼續」
            finish(now, false);
          }
          return true;
        }
        if (now - lastAction < 500) return true;
        if (menu.toggles[0]) autoPickSeen = menu.toggles[0].checked;
        const want = desired();
        const idx = ORDER.findIndex((k, i) => want[k] !== 'keep' && menu.toggles[i] && menu.toggles[i]!.checked !== (want[k] === 'on'));
        if (idx >= 0) {
          const t = menu.toggles[idx]!;
          log?.info(`game-sync: 切換 ${ORDER[idx]}`);
          status = `adjust:${ORDER[idx]}`;
          void pointer.tap(t.x, t.y);
          lastAction = now;
          return true;
        }
        void pointer.tap(menu.resume.x, menu.resume.y);
        phase = 'closing';
        status = 'closing';
        phaseAt = now;
        return true;
      }
      // closing：等選單關閉
      if (now - phaseAt < 800) return true;
      if (menu) {
        void pointer.tap(menu.resume.x, menu.resume.y);
        phaseAt = now;
        return true;
      }
      log?.info('game-sync: 完成');
      finish(now, true);
      return false;
    },
  };
}
