import type { Keyboard } from '../input/keyboard';
import type { Pointer } from '../input/pointer';
import type { Logger } from '../log';
import { dirsFromAngle, type Dir } from '../movement/directions';
import { circle, createStrategy, type Strategy } from '../movement/strategies';
import type { BotConfig } from '../settings';
import type { DangerProbes } from '../vision/danger';
import { createBossTracker, createHpTracker, type HpReading } from '../vision/hud';
import { createIndicatorSeeker, LARGE_DISC, resolvePurple, steerToIndicator, type Indicator } from '../vision/indicators';
import { createPortalSeeker, type PortalScan } from '../vision/portal';
import { createScreenHandler, type ScreenAction } from '../vision/screens';
import { createObjectSeeker, type ObjectHit } from '../vision/objects';
import { createFreezeDetector } from '../vision/clock';
import type { Frame } from '../vision/frame';
import { createStillDetector } from '../vision/still';
import { createMinimapNavigator, vecOfDirs, type MinimapRead } from '../vision/minimap';
import { decide, type Activity } from './decide';
import type { GameSync } from './game-sync';
import { throttle } from './throttle';

const DIRS: readonly Dir[] = ['up', 'down', 'left', 'right'];
const TURN: Record<'cw' | 'ccw', Record<Dir, Dir>> = {
  cw: { up: 'right', right: 'down', down: 'left', left: 'up' },
  ccw: { up: 'left', left: 'down', down: 'right', right: 'up' },
};

export interface BotState {
  running: boolean;
  activity: Activity | 'screen' | 'sync';
  boss: boolean;
  /** 遊戲時間停住（MVP 入口開著等） */
  frozen: boolean;
  /** 最近讀到的 HP 比例（-1 表示讀不到） */
  hp: number;
  /** 除錯：最近一次 HP 條讀數（填滿長度、所在列；實機查「低血量讀成滿血」用） */
  hpRaw?: { fill: number; y: number; low: boolean } | null;
  dodges: number;
  /** 最近一次處理的畫面 */
  lastScreen: string;
  screenTaps: number;
  dirs: Dir[];
  scans: number;
  ticks: number;
  picks: number;
  /** 小地圖上看到的祭壇（除錯用） */
  altars: string[];
  /** 小地圖上看到金波利（除錯用） */
  runner: boolean;
  /** 入口開著時走向的來源（除錯用） */
  enterSrc: string;
  /** 除錯：最近一次看到首領時的巢穴判定條件（各項為「距今多少 ms」） */
  lair?: Record<string, number | boolean>;
  /**
   * 控制（bot.holdAtResult）：結算頁帶完物品後停住、不點離開按鈕（要去 Prontera 轉生時用；外部監看看到 heldAtResult 再關外掛）。
   * 實機：外部監看等「帶滿 3 件」才關外掛 → 結算頁沒帶（判成付費）時直接點了再玩一次，錯過轉生
   */
  holdAtResult?: boolean;
  /** 已停在結算頁（holdAtResult 開著時） */
  heldAtResult?: boolean;
  /** 除錯：時鐘是否在走（遊戲設定同步要它成立才會開始） */
  clockTicking?: boolean;
  /**
   * 這局遊戲的「隨機選擇」：on＝在暫停選單讀到已勾；off＝讀到沒勾，或跳出升級視窗（開著就不會跳）；
   * ?＝新的一局開始後還沒確認（遊戲每局會關掉）
   */
  autoPick?: 'on' | 'off' | '?';
  /** 除錯：遊戲設定同步的狀態（見 GameSync.status） */
  sync?: string;
  /** 除錯：最近一次辨識到視窗卻不處理的原因 */
  screenGate?: { kind: string; running: boolean; town: boolean; hudResult: boolean; muted: boolean; sync: boolean };
  /** 除錯：首領戰距離控制的依據（小地圖有沒有首領紅點、方向學會了沒、離首領幾 px） */
  bossNav?: { dot: boolean; cal: boolean; d: number | null };
  /** 除錯：被困住而退後再繞的次數 */
  escapes?: number;
  /** 距上次讀到小地圖幾毫秒（除錯用） */
  mmAge: number;
  /** 最近 10 次視窗處理（除錯用：辨識成什麼、點哪裡、怎麼點） */
  acts: { t: number; kind: string; x: number; y: number; keep: number; kx?: string; how: string }[];
}

export interface Bot {
  update(cfg: BotConfig): void;
  /** 由外部時脈定期呼叫（Worker ticker） */
  tick(): void;
  /** 結算頁帶完物品後停住、不點離開（要去 Prontera 轉生時由外部打開；關掉＝恢復正常） */
  holdAtResult(on: boolean): void;
  readonly state: Readonly<BotState>;
}

/** 感知來源（皆可省略：省略即不啟用該行為），由 entrypoint 以畫面取樣實作 */
export interface BotDeps {
  keyboard: Keyboard;
  now: () => number;
  scanPortals?: () => PortalScan | null;
  detectScreen?: () => ScreenAction | null;
  findIndicators?: () => Indicator[] | null;
  probeDanger?: () => DangerProbes | null;
  fleeSwirl?: () => Dir[] | null;
  readHp?: () => HpReading | null;
  /** 小地圖（玩家箭頭、首領點） */
  readMinimap?: () => MinimapRead | null;
  /** 首領血條剩餘量（0＝沒有首領戰） */
  bossBar?: () => number;
  findObjects?: () => ObjectHit[] | null;
  /** 右上時鐘字形（小地圖下方；判斷遊戲時間是否停住） */
  clockGlyph?: () => Uint8Array | null;
  /** 走向粉紫光圈的方向 */
  approachSwirl?: () => Dir[] | null;
  /** MVP 勝利後走向淡藍出口 */
  approachExit?: () => Dir[] | null;
  /** 因果路線傳送門名稱的位置（相對畫面中心，以畫面高度正規化） */
  routeLabel?: () => { x: number; y: number } | null;
  /** 遊戲的「隨機選擇」要開著（設定 game.autoPick = on）：升級交給遊戲挑，外掛不定時按「1」自己選 */
  autoPickWanted?: () => boolean;
  /** 「這局打倒過 MVP」跨外掛重新載入保存（頁面不重新整理就還在） */
  wonMvp?: { get(): boolean; set(v: boolean): void };
  /** MVP 入口 / 出口頭上的名稱（淡粉白字，被擋住也看得到）→ 傳送門位置（相對畫面中心、以畫面高度正規化） */
  portalLabel?: () => { x: number; y: number } | null;
  /** 走向地上掉落物光柱（卡片等）的方向 */
  approachLoot?: () => Dir[] | null;
  /** 低解析度整張畫面（靜止偵測：辨識不到的視窗讓遊戲暫停時按 Enter） */
  stillFrame?: () => Frame | null;
  /** 遊戲內設定同步（暫停選單勾選框）；需要時 bot 會暫停其他行為 */
  gameSync?: GameSync;
  pointer?: Pointer;
  log?: Logger;
}

/** 各感知的取樣間隔 */
/** MVP 勝利後找出口的時限 */
const EXIT_WINDOW = 30000;
/** 撤退解除前 HP 須連續回到門檻以上的時間 */
const HP_RECOVER_MS = 3000;
/** 對局中畫面靜止多久（且沒辨識到視窗）→ 按 Enter 觸發視窗的預設焦點按鈕 */
const STILL_MS = 4000;
/** 畫面靜止時，時鐘須在這段時間內還在走，才算「視窗跳出讓遊戲暫停」 */
const STILL_CLOCK_GAP = 4000;
/** 時鐘在這段時間內還有走動＝遊戲進行中（沒有視窗暫停） */
const GAME_RUNNING_MS = 2000;
/** 時鐘停住且最近這段時間沒看到視窗，才算在 MVP 巢穴裡（視窗造成的暫停不算） */
const LAIR_NO_WINDOW_MS = 5000;
/** 時鐘停住＋首領血條連續這麼久＝巢穴戰（原地圖寶箱視窗的停住很短） */
const LAIR_BOSS_MS = 8000;
/** 傳送（進巢穴）後這段時間內的時鐘變化視為載入畫面，不算時鐘在走（實機：Byalan Kraken 0.7 秒、Thor Volcano Ifrit 1.7 秒） */
const LOADING_TICK_MS = 3000;
/** 勝利後看不到出口：沿最後方向走多久、原地等到多久才交回一般走位 */
const SCREEN_GIVE_UP_TAPS = 12;
const SCREEN_MUTE_MS = 20000;
const EXIT_COAST_MS = 3000;
const EXIT_WAIT_MS = 12000;
/** 出口在畫面上、還沒看到路線傳送門時最多等多久 */
const KPORTAL_WAIT_MS = 4000;
/** 走向傳送門時畫面靜止多久＝撞牆 → 往側邊繞 DETOUR_MS */
const STUCK_MS = 1500;
// 先短後長（0.9 → 1.8 → 2.7 → 3.6 秒，左右輪流）：缺口常在旁邊一點點（實機：Glast Heim 兩座塔之間，
// 往下 0.7 秒再往右就過；原本 2/4/6 秒一繞就繞過頭，上下來回 12 秒都沒試到缺口）
const DETOUR_MS = 900;
/** 走向入口 / 出口時，小地圖位置一直在半徑 ESCAPE_RADIUS_PX 內打轉超過這麼久 → 退後再往側邊走一大段（短繞路脫不了困） */
const ESCAPE_MS = 10000;
const ESCAPE_RADIUS_PX = 6;
const ESCAPE_BACK_MS = 1200;
const ESCAPE_SIDE_MS = 2500;
/**
 * 上次脫困後這段時間內又被困住＝連續脫困：側邊依序走 1、2、3、4 倍（左右輪流），到頂再從 1 倍開始。
 * 實機 時計塔（1080×491）：入口在正上方、被長牆擋住，每次往側邊走 2.5 秒繞不過去，脫困 9 次仍推著同一面牆
 */
const ESCAPE_STREAK_MS = 30000;
/** 小地圖上移動超過這麼多像素才算有在走；按著方向鍵 MINIMAP_STUCK_MS 都沒超過＝撞牆 */
const MINIMAP_MOVE_PX = 2;
/** 祭壇：小地圖上離祭壇中心這麼近就站著等觸發；多久沒成功就放棄 */
const ALTAR_ARRIVE = 0.09;
const ALTAR_GIVE_UP_MS = 25000;
/** 繞圈找入口：往外走多久、圓周每 1/8 走多久（入口開了會給 Sleipnir 加速） */
const SEARCH_OUT_MS = 900;
const SEARCH_SEG_MS = 600;
/** 入口指示圓盤短暫消失時沿最後方向走多久 */
const POINTER_COAST_MS = 3000;
/**
 * 入口指示圓盤消失後沿最後方向走多久：圓盤消失＝入口剛進到畫面邊緣（ui/chest_pointer.gd 在畫面內改畫箭頭），
 * 入口還在邊上、頭上的名稱常被切在畫面外 → 3 秒走不到、改走別的方向又讓入口出畫面，上下來回
 * （實機 1080×491 崑崙地下城：入口在上緣，往上 3 秒 → 改往下 → 圓盤又出現，來回好幾分鐘）
 */
const POINTER_LOST_COAST_MS = 6000;
/** 看過 MVP 頭像圓盤（入口）後這段時間內不追沒頭像的大圓盤（任務「!」）：頭像圓盤會閃一兩筆 */
const FACE_HOLD_MS = 3000;
/** 多個入口圓盤時，這段時間內看過入口就沿用上次追的那個 */
const FACE_STICKY_MS = 10000;
const MINIMAP_STUCK_MS = 2000;
/** 找出口時小地圖位置這麼久沒動才繞路（平常不繞：轉 90° 可能擦過因果路線傳送門） */
const EXIT_STUCK_MS = 5000;
/** 小地圖相鄰兩次讀數距離超過這麼多 px＝換地圖（走路每 0.4 秒只移動幾 px） */
const MAP_JUMP_PX = 15;
/** 備援 Enter 的最短間隔 */
const ENTER_COOLDOWN = 3000;
/** HP 條與小地圖連續這麼久都讀不到＝不在對局（城鎮）→ 不辨識視窗。
 * 原 60 秒：結算頁帶物品等畫面穩定 + 格數統計殘留，停留超過 60 秒 → 被當成城鎮、結算頁不再點（實機卡住）→ 180 秒 */
const TOWN_NO_HUD_MS = 180000;
/** 同一個視窗點了幾次還在 → 改成與點擊交替按 Enter */
const TAPS_BEFORE_ENTER = 3;
/** 破關時免費帶回倉庫的件數（game_data.gd KEEP_WIN） */
const KEEP_FREE = 3;
/** holdAtResult：結算頁連續這麼久沒有可帶的物品 → 停住（不再靠「點離開被退回」確認） */
const HOLD_SETTLE_MS = 3000;
/** 結算頁出現後等這麼久才開始帶物品（進場動畫） */
const RESULT_SETTLE_MS = 8000;
/** 初始技能觸發遊戲設定同步的最短間隔（升級三張普通卡也會被判成初始技能） */
const SYNC_REQUEST_GAP = 180000;
const INTERVAL = { still: 1000, minimap: 400, screen: 500, portal: 250, indicator: 400, danger: 150, hp: 500, swirl: 250, object: 600, clock: 1000 };
/** 低血量撤退、首領戰風箏的大圈倍數（相對一般走位週期） */
const RETREAT_FACTOR = 2.5;
const KITE_FACTOR = 2;
/** 近戰打首領：貼到首領旁邊後的小圈週期倍率（小圈＝半徑小，不離開攻擊範圍） */
const MELEE_FACTOR = 0.4;
/**
 * 近戰打首領：小地圖上離首領紅點多近（px）算貼到旁邊。
 * 紅點離玩家箭頭 6px 內讀不到（minimap.ts 排除箭頭邊緣混色）→ 門檻要大於 6
 * （實機 邪蛇王：已貼在王旁邊、距離一直讀成 6~8，3px 門檻永遠到不了，方向來回切）
 */
const MELEE_ARRIVE_PX = 8;
/** 遠距打首領：小地圖上離首領紅點超過這個距離（px）＝風箏繞太遠、打不到 → 走回去，回到 FAR_RETURN_PX 內再繼續風箏 */
const FAR_LEASH_PX = 10;
const FAR_RETURN_PX = 6;

/**
 * 掛機主迴圈：感知（節流取樣）→ 視窗處理 → 移動決策（decide.ts，純函式）→ 按鍵。
 * 技能由遊戲自動施放；升級卡另以週期送「1」當備援。
 * （常駐自動 Enter 已移除：腐化寶箱預設焦點是 Hel、城鎮按 Enter 會開世界聊天；
 *   現在只在「視窗點了沒反應」或「對局中畫面靜止且辨識不到視窗」時按，作為與畫面大小無關的備援）
 */
export function createBot(cfg: BotConfig, deps: BotDeps): Bot {
  const { keyboard, now, pointer, log } = deps;
  let config = cfg;
  const patterns = (c: BotConfig) => ({
    patrol: createStrategy(c.mode, c),
    retreat: circle(c.circlePeriodMs * RETREAT_FACTOR),
    kite: circle(c.circlePeriodMs * KITE_FACTOR),
    melee: circle(c.circlePeriodMs * MELEE_FACTOR),
  });
  let moves: Record<'patrol' | 'retreat' | 'kite' | 'melee', Strategy> = patterns(cfg);
  let startedAt = now();
  let lastPick = -Infinity;
  let dodging = false;
  let lowHp = false;
  let boss = false;
  let screenStreak = 0;
  let mvpFight = false;
  let hpSeenAt = -Infinity;
  let recoverSince: number | null = null;
  let lastBossAt = -Infinity;
  /** 首領血條中斷 1 秒以上後又出現時，中斷前最後一次看到的時間（下一隻首領接著出現時，判斷前一隻打倒後多久被傳走） */
  let prevBossAt = -Infinity;
  /** 時鐘停住期間小地圖位置跳動（走進巢穴＝傳送）的時間 */
  let lairJumpAt = -Infinity;
  let frozenBossSince: number | null = null;
  /** 目前這個視窗已點過幾次（視窗消失即歸零） */
  let windowTaps = 0;
  /** 同一個「視窗」點了很多次都沒消失 → 多半是誤判，這段時間內不處理視窗、讓角色繼續行動 */
  let screenMuteUntil = -Infinity;
  /** 靜止開始時是否在對局中（null＝畫面在動） */
  let stillInRun: boolean | null = null;
  let lastEnter = -Infinity;
  let lastSyncRequest = -Infinity;
  let lastAutoPickSeen: boolean | null = null;
  /** 這局打倒過 MVP（結算頁可免費帶 3 件回倉庫）、已帶幾件 */
  // 重新載入外掛時沿用（實機：打倒 MVP 後更新外掛 → 結算頁不知道能免費帶 3 件，一件都沒帶）
  let wonMvpThisRun = deps.wonMvp?.get() ?? false;
  const setWon = (v: boolean) => {
    if (wonMvpThisRun !== v) deps.wonMvp?.set(v);
    wonMvpThisRun = v;
  };
  let keepTaken = 0;
  /** 目前分頁（以按下的分頁 x 位置識別）、這頁點了幾格、試過切到哪些分頁 */
  let keepPageTaps = 0;
  let keepWaits = 0;
  /** 各排物品格看過的最多格數（以排的高度分；兩排輪流被切出來時，換排不算「格數變少」） */
  const keepMaxByRow = new Map<number, number>();
  let keepShortWaits = 0;
  let keepFewWaits = 0;
  const keepTappedX: number[] = [];
  let resultFirstAt: number | null = null;
  let resultSeenAt = -Infinity;
  let resultLeftPending = false;
  /** 帶物品途中的結算頁按鈕位置（帶完要點的「再玩一次」）；點了結算按鈕就清掉 */
  let keepingResult: { x: number; y: number; at: number; keep?: ScreenAction['keep']; keepTabs?: ScreenAction['keepTabs'] } | null = null;
  let keepForfeit = false;
  let storageFull = false;
  /** 結算頁按了離開卻被「不存放就離開？」退回的次數 */
  let resultBounces = 0;
  /** holdAtResult：結算頁開始「沒東西可帶」的時間 */
  let holdIdleSince: number | null = null;
  const keepTabTried = new Set<number>();
  /** 剛點了分頁：離開的那頁位置。確認「按下」的分頁換掉之前不點格子（分頁沒切成功＝還在原頁，再點＝取消存入） */
  let keepLeftPage: number | null = null;
  /** 離開那頁的物品格（格數、那排高度）：認不出「按下」的分頁時，靠格子整批換掉判斷已換頁 */
  let keepLeftTiles: { n: number; y: number } | null = null;
  const nextKeep = (act: ScreenAction): { x: number; y: number; what: string } | null => {
    const tabs = act.keepTabs ?? [];
    const cur = tabs.find((t) => t.pressed);
    // 只有自己點了分頁才從第 1 格重算：「按下」的分頁靠亮度差判斷，取樣間會閃 → 原本一閃就重算，
    // 同一格被點 3 次（存 → 取消 → 存），只帶回 1 件（實機）
    // 依位置挑：最左邊、還沒點過的那格（不依索引：某張取樣只切出部分格子時，索引會對到別格；
    // 實機第一下點到第 7 格、之後再點第 2、3 格，評分最高的第 1 格沒帶）
    // 實機：分頁只認出 [傳說][其餘(0)]，點了灰掉的「其餘」沒反應 → 又點了傳說那格，把傳說裝取消了
    if (keepLeftPage !== null) {
      // 認不出「按下」的分頁（實機：紫色分頁 2 排 17 格，分頁列跟著上移、只認出一顆沒按下的分頁）→
      // 看物品格有沒有整批換掉：格數差 3 以上或那排高度差 0.03 以上＝已換頁（同一頁取樣間只會差 1~2 格、位置差很小）
      const k0 = act.keep?.[0];
      const tilesChanged =
        !cur && keepLeftTiles !== null && k0 !== undefined &&
        (Math.abs((act.keep?.length ?? 0) - keepLeftTiles.n) >= 3 || Math.abs(k0.y - keepLeftTiles.y) >= 0.03);
      if (!tilesChanged && (!cur || Math.abs(cur.x - keepLeftPage) < 0.01)) return null;
      keepLeftPage = null;
      keepLeftTiles = null;
    }
    // 同一格在不同取樣間的位置會偏（點在格子左半、下一張切出格子中心）→ 依格寬判斷「點過」：差不到 0.75 格寬＝同一格。
    // 實機 Turtle Island：先點 0.447、下一張同一格切在 0.465（差 0.018 > 舊門檻 0.015）；之後又有 0.446 → 0.465
    // （差 0.019 > 0.6×格寬 0.031）→ 又點一次把它取消，只帶 1 件。格距約 1.3 格寬（格寬 0.031~0.033、間距 0.04），
    // 0.75 格寬不會把隔壁格當成點過
    const tile = act.keep?.find((k) => !keepTappedX.some((x) => Math.abs(x - k.x) < Math.max(0.015, 0.75 * (k.w ?? 0.03))));
    if (tile) {
      keepTappedX.push(tile.x);
      keepPageTaps++;
      keepTaken++;
      return { ...tile, what: 'item' };
    }
    // 這頁點完了：切到目前分頁右邊的下一個（只往右、每個試一次）
    if (!cur) return null;
    const next = tabs.filter((t) => t.x > cur.x + 0.01).sort((a, b) => a.x - b.x)[0];
    if (!next || keepTabTried.has(Math.round(next.x * 100))) return null;
    keepTabTried.add(Math.round(next.x * 100));
    keepPageTaps = 0;
    keepTappedX.length = 0;
    keepLeftPage = cur.x;
    keepLeftTiles = act.keep?.length ? { n: act.keep.length, y: act.keep[0]!.y } : null;
    return { x: next.x, y: next.y, what: 'tab' };
  };
  let detourUntil = -Infinity;
  let detourDirs: Dir[] = [];
  let detourCw = false;
  let detourStreak = 0;
  /** 小地圖上的玩家位置：按著方向鍵卻久沒移動＝撞牆（畫面上怪物在動，靠畫面靜止判斷不出來） */
  let mmPos: { x: number; y: number } | null = null;
  let mmMovedAt = -Infinity;
  let mmSeenAt = -Infinity;
  /** 小地圖位置真正變化的時間（不因切換動作而重設；判斷「遊戲被暫停」用） */
  let mmChangedAt = -Infinity;
  /** 脫困：小地圖位置的錨點（離開半徑才更新）與時間；排好的脫困動作 */
  let escAnchor: { x: number; y: number } | null = null;
  let escAnchorAt = -Infinity;
  let escapeQueue: { dirs: Dir[]; until: number }[] = [];
  let escapeCw = false;
  /** 錨點設下後撞牆繞路的次數：一般走動（非走向入口）要真的撞過牆才算被困住，原地附近走位本身不算 */
  let detoursSinceAnchor = 0;
  /** 連續脫困（上次脫困後 ESCAPE_STREAK_MS 內又被困住）的次數：側邊走得一次比一次遠 */
  let escapeStreak = 0;
  let lastEscapeAt = -Infinity;
  /** 祭壇：最近讀到的小地圖、目前要去的祭壇與放棄清單 */
  let mmLast: MinimapRead | null = null;
  /** 時間剛停住（入口剛開）時玩家在小地圖上的位置：入口一定生在這附近 4~6.5 單位內（mvp_raid.gd _portal_point） */
  let portalHome: { x: number; y: number } | null = null;
  let wasFrozen = false;
  let lastWindowAt = -Infinity;
  let prevRawKind: string | null = null;
  /** 巢穴內（時間停著）點過對話框：時鐘恢復走動＝回到地圖 → 不必再找出口 */
  let lairDialog = false;
  let altarGoal: { id: string; x: number; y: number; since: number } | null = null;
  const altarGiveUp: { x: number; y: number; until: number }[] = [];

  /** 新的一局：重設「打倒過 MVP」與帶回物品進度（結算頁之後又看到 HP 條、或點了初始技能） */
  const newRun = () => {
    resultLeftPending = false;
    setWon(false);
    // 上一局的巢穴戰狀態也要清：結算頁、初始技能畫面時鐘都停著，點擊時不會清掉 mvpFight
    // → 新局一開始就因「首領血條消失 5 秒」又標成打倒過 MVP（實機：新局沒打倒也當成免費帶）
    mvpFight = false;
    lairDialog = false;
    keepTaken = 0;
    keepPageTaps = 0;
    keepMaxByRow.clear();
    keepShortWaits = 0;
    keepWaits = 0;
    resultFirstAt = null;
    storageFull = false;
    resultBounces = 0;
    holdIdleSince = null;
    keepForfeit = false;
    keepingResult = null;
    keepFewWaits = 0;
    keepTappedX.length = 0;
    keepTabTried.clear();
    keepLeftPage = null;
  };
  const portalSeeker = createPortalSeeker();
  const targetSeeker = createIndicatorSeeker();
  const objectSeeker = createObjectSeeker();
  const clock = createFreezeDetector();
  const screens = createScreenHandler();
  const still = createStillDetector();
  const hpTracker = createHpTracker();
  const bossTracker = createBossTracker();
  const navigator = createMinimapNavigator();
  let bossStalled = false;

  const state: BotState = {
    running: false,
    activity: 'patrol',
    lastScreen: '-',
    dodges: 0,
    hp: -1,
    boss: false,
    frozen: false,
    screenTaps: 0,
    dirs: [],
    scans: 0,
    ticks: 0,
    picks: 0,
    altars: [],
    runner: false,
    enterSrc: '-',
    mmAge: -1,
    acts: [],
  };

  // ---- 感知（節流）----
  const sense = {
    screen: throttle(INTERVAL.screen, () => (config.autoContinue && pointer ? deps.detectScreen?.() ?? null : null), null as ScreenAction | null),
    portal: throttle(
      INTERVAL.portal,
      () => {
        if (!config.portalSeek || !deps.scanPortals) return null;
        const scan = deps.scanPortals();
        if (!scan) return null;
        state.scans++;
        return portalSeeker.update(scan);
      },
      null as Dir[] | null,
    ),
    vitals: throttle(
      INTERVAL.hp,
      () => {
        const raw = deps.readHp ? deps.readHp() : null;
        state.hpRaw = raw ? { fill: raw.fill, y: Math.round((raw.y ?? -1) * 1000) / 1000, low: raw.low } : null;
        const hp = deps.readHp ? hpTracker.update(raw) : null;
        state.hp = hp ? Math.round(hp.ratio * 100) / 100 : -1;
        // 遲滯：低於門檻進入撤退，回到門檻 +0.2 才解除（實機：無盡模式後期 HP 0.5 → 0 只要 2~3 秒，
        // 門檻 0.35 進撤退時已來不及）；讀不到時沿用
        if (hp) hpSeenAt = now();
        // 結算頁之後又看到 HP 條＝新的一局開始 → 重設「打倒過 MVP」與帶回物品進度
        if (hp && resultLeftPending) newRun();
        // 讀不到時沿用，但最多 5 秒（實機：HP 列學錯後一直讀不到，卡在撤退）
        let nowLow =
          hp === null
            ? lowHp && now() - hpSeenAt < 5000
            : hp.low || hp.ratio < (lowHp ? Math.min(0.9, config.lowHpRatio + 0.2) : config.lowHpRatio);
        // 解除撤退要連續 HP_RECOVER_MS 都在門檻以上：實機無盡模式 HP 讀數 0.45 → 0.7 → 0.55 → 0.35 跳動，
        // 一筆 0.7 就解除 → 立刻回去追目標衝進怪群 → 陣亡
        if (lowHp && !nowLow && hp) {
          if (recoverSince === null) recoverSince = now();
          if (now() - recoverSince < HP_RECOVER_MS) nowLow = true;
        } else recoverSince = null;
        if (nowLow && !lowHp) log?.info('hp: 低血量，停止追目標、改大圈移動', hp);
        const b = bossTracker.update(config.bossKite && deps.bossBar ? deps.bossBar() : 0, now());
        // 血條很久沒下降＝沒打到（首領在畫面外）→ 不風箏，照一般走位 / 追指示器去找它
        // 巢穴內（時間停住）首領一定在場：血條久不下降也是首領戰（實機：Valkyrie Reginleif 血厚，
        // 15 秒沒掉被當成「首領在畫面外」→ 不風箏、去找入口光，HP 見底）
        const nowBoss = b.boss && (!b.stalled || state.frozen);
        if (nowBoss && !boss) log?.info('boss: 首領戰，改大圈風箏');
        if (b.stalled && boss) log?.info('boss: 血條沒下降，改一般走位去找首領');
        lowHp = nowLow;
        boss = nowBoss;
        bossStalled = b.stalled;
        state.boss = boss;
        return { lowHp, boss };
      },
      { lowHp: false, boss: false },
    ),
    // 小地圖：持續觀察以校正方向；首領血條久不下降時走向首領點
    bossSeek: throttle(
      INTERVAL.minimap,
      () => {
        const m = deps.readMinimap?.() ?? null;
        if (!m) return null;
        navigator.observe(m.player, state.dirs, now());
        // 小地圖上角色位置瞬間跳很遠＝換地圖（傳送）。打倒 MVP 後跳走＝已出巢穴回到原地圖 → 不再找出口
        // （實機：原地圖有首領血條一直出現，「首領消失 30 秒」條件遲遲不成立，回地圖後還追著指示器 2~3 分鐘不打怪）
        // 出口後跳出勝利選擇視窗 → 小地圖中斷一段時間（實機：回地圖後又找了 70 秒出口）；
        // 中斷較久時要時鐘已恢復（不在巢穴）才算，避免巢穴裡讀數中斷又走了一段被當成換地圖
        // 巢穴戰中首領血條消失 2 秒以上後被傳走＝打倒後走了出口 / 路線傳送門（巢穴只有打倒 MVP 後才出得去）→ 記下打倒過。
        // 實機：打倒 Turtle General 約 3 秒就進 Niflheim、Rangrid 血條接著出現，路線傳送門名稱沒認到 →
        //「血條消失 5 秒」不成立，打倒過 MVP 沒記到。誤記（地圖上的 Satan Morroc）由結算頁標價擋住付錢
        // 「被傳走前最後一次看到小地圖時，首領已消失 2 秒」：傳送會經過載入畫面（小地圖中斷 1~3 秒），
        // 不能要求剛看過小地圖（實機 Turtle General → Valhalla：中斷後一出現 Rangrid 血條就來了）
        // 下一隻首領（Rangrid）的血條可能在同一刻先被讀到 → 用中斷前那隻最後出現的時間
        // 只有小地圖中斷過（載入畫面）才這樣換算：沒中斷時首領血條本來就在，上次讀小地圖後又看到首領很正常，
        // 不能拿更早的時間（實機 Ant Hell：Maya 45% 時技能把人拉走，被當成打倒後傳走）
        const loadingGap = now() - mmSeenAt >= 1000;
        const bossBefore = loadingGap && lastBossAt > mmSeenAt ? prevBossAt : lastBossAt;
        if (mmLast && mvpFight && mmSeenAt - bossBefore > 2000 && !wonMvpThisRun &&
          Math.hypot(m.player.x - mmLast.player.x, m.player.y - mmLast.player.y) > MAP_JUMP_PX) {
          log?.info('minimap: 首領血條消失後被傳走＝已打倒 MVP');
          setWon(true);
        }
        if (mmLast && (now() - mmSeenAt < 1500 || !state.frozen) && mvpFight && now() - lastBossAt > 3000 &&
          Math.hypot(m.player.x - mmLast.player.x, m.player.y - mmLast.player.y) > MAP_JUMP_PX) {
          mvpFight = false;
          lairDialog = false;
          log?.info('minimap: 位置跳動＝已離開巢穴，停止找出口');
        }
        // 時鐘 2 秒以上沒跳（入口開著＝時間停住）時的傳送；不看 state.frozen（載入畫面讀不到時鐘會短暫解除）
        if (mmLast && now() - clock.changedAt > 2000 && Math.hypot(m.player.x - mmLast.player.x, m.player.y - mmLast.player.y) > MAP_JUMP_PX)
          lairJumpAt = now();
        mmSeenAt = now();
        mmLast = m;
        state.altars = (m.altars ?? []).map((a) => a.id);
        state.runner = !!m.runner;
        if (!escAnchor || Math.hypot(m.player.x - escAnchor.x, m.player.y - escAnchor.y) > ESCAPE_RADIUS_PX) {
          escAnchor = m.player;
          escAnchorAt = now();
          detoursSinceAnchor = 0;
        }
        if (!mmPos || Math.hypot(m.player.x - mmPos.x, m.player.y - mmPos.y) > MINIMAP_MOVE_PX) {
          mmPos = m.player;
          mmMovedAt = now();
          mmChangedAt = now();
        }
        return bossStalled && m.boss ? navigator.steer(m.player, m.boss) : null;
      },
      null as Dir[] | null,
    ),
    // 傳送門指示器：只看大圓盤（chest_pointer.gd：MVP 入口 / 勝利後的「返回地圖」出口半徑 24，寶箱 19）。
    // 圓盤只在傳送門不在畫面上時出現，且紅色因果路線傳送門沒有指示器 → 追它一定是入口 / 出口，與顏色無關
    pointer: throttle(
      INTERVAL.indicator,
      () => {
        const list = deps.findIndicators?.() ?? null;
        if (!list) return null;
        // 入口 / 出口指示圓盤只畫在畫面邊緣（ui/chest_pointer.gd）→ 畫面中間的大圓盤不算
        // （實機 Ant Hell：入口光就在畫面上，紅色海星怪、任務「!」被當成指示圓盤，方向亂跳、繞了 2 分鐘才進入口）
        const big = list.filter((i) => i.size >= LARGE_DISC && !i.inner);
        // 有 MVP 頭像的圓盤＝入口：只追它。任務「!」圓盤一樣大，原本挑「最近的」→ 兩個在畫面上下兩側時距離互有消長、
        // 頭像圓盤偶爾沒認到 → 方向上下來回切，3 分鐘走不到入口（實機 崑崙地下城：入口左上、任務「!」右下）
        let faces = big.filter((i) => i.face);
        // 兩個以上的入口同時開（實機 時計塔：貓頭鷹男爵、貓頭鷹公爵兩個入口，一個右上一個左下）→
        // 原本挑最近的，兩個距離隨移動互換 → 方向來回跳、哪個都走不到。看過入口後只追方向最接近上次那個的
        if (faces.length > 1 && faceAngle !== null && now() - faceSeenAt < FACE_STICKY_MS) {
          const ang = (i: { x: number; y: number }) => Math.atan2(-i.y, i.x);
          const diff = (a: number) => Math.abs(Math.atan2(Math.sin(a - faceAngle!), Math.cos(a - faceAngle!)));
          faces = [faces.reduce((a, b) => (diff(ang(a)) <= diff(ang(b)) ? a : b))];
        }
        if (faces.length) {
          faceSeenAt = now();
          // 單一圓盤時直接記；多個時記上面挑出的那個
          const f = faces.length === 1 ? faces[0]! : faces.reduce((a, b) => (Math.hypot(a.x, a.y) <= Math.hypot(b.x, b.y) ? a : b));
          faceAngle = Math.atan2(-f.y, f.x);
        }
        const pick = faces.length ? faces : now() - faceSeenAt < FACE_HOLD_MS ? [] : big;
        return steerToIndicator(pick.map((i) => ({ ...i, kind: 'target' as const })));
      },
      null as Dir[] | null,
    ),
    target: throttle(
      INTERVAL.indicator,
      () => {
        if (!config.seekTargets || !deps.findIndicators) return null;
        // 頭像圓盤只在入口開著 / 找出口時由 pointer 處理；一般走位不追（陰影旁剛好有白色東西會誤判）
        const list = deps.findIndicators()?.filter((i) => !i.face) ?? null;
        return targetSeeker.update(list && resolvePurple(list, state.frozen), now());
      },
      null as Dir[] | null,
    ),
    loot: throttle(INTERVAL.swirl, () => (config.seekLoot && deps.approachLoot ? deps.approachLoot() : null), null as Dir[] | null),
    object: throttle(
      INTERVAL.object,
      () => (config.seekObjects && deps.findObjects ? objectSeeker.update(deps.findObjects(), now()) : null),
      null as Dir[] | null,
    ),
    still: throttle(INTERVAL.still, () => (deps.stillFrame ? still.update(deps.stillFrame(), now()) : null), null as number | null),
    frozen: throttle(INTERVAL.clock, () => (deps.clockGlyph ? clock.update(deps.clockGlyph(), now()) : false), false),
    approach: throttle(INTERVAL.swirl, () => deps.approachSwirl?.() ?? null, null as Dir[] | null),
    exit: throttle(INTERVAL.swirl, () => deps.approachExit?.() ?? null, null as Dir[] | null),
    // 因果路線傳送門（沒有指示器）：看頭上的名稱（Niflheim 紅、Valhalla 金）；連續 2 次看到才算
    kportal: throttle(
      INTERVAL.portal,
      () => {
        const d = config.karmaRoute !== 'off' ? deps.routeLabel?.() ?? null : null;
        kSeen = d ? kSeen + 1 : 0;
        return d && kSeen >= 2 ? dirsFromAngle(Math.atan2(-d.y, d.x)) : null;
      },
      null as Dir[] | null,
    ),
    label: throttle(
      INTERVAL.swirl,
      () => {
        const p = deps.portalLabel?.() ?? null;
        return p ? dirsFromAngle(Math.atan2(-p.y, p.x)) : null;
      },
      null as Dir[] | null,
    ),
    swirl: throttle(INTERVAL.swirl, () => (config.seekTargets ? deps.fleeSwirl?.() ?? null : null), null as Dir[] | null),
    danger: throttle(INTERVAL.danger, () => (config.dodge ? deps.probeDanger?.() ?? null : null), null as DangerProbes | null),
  };

  /**
   * 勝利後找出口：出口光時有時無時，不要切回一般走位在巢穴裡亂走（實機：亂走時踩進旁邊的金色 Valhalla 因果傳送門）。
   * 看不到出口：先沿最後方向走 3 秒，之後原地等；12 秒都沒再看到才交回一般走位（避免永遠卡住）
   */
  let lastExit: { dirs: Dir[]; at: number } | null = null;
  /** 路線傳送門：最後看到的方向；出口已在畫面上卻還沒看到路線傳送門時開始等的時間 */
  let lastK: { dirs: Dir[]; at: number } | null = null;
  let kWaitSince: number | null = null;
  let kSeen = 0;
  const routeApproach = (t: number): Dir[] | null => {
    if (config.karmaRoute === 'off') return null;
    const k = sense.kportal.get(t);
    if (k) {
      // 路線傳送門只在打倒 MVP 後出現（mvp_raid.gd offer_exits）→ 看到就是打倒過。
      // 實機：打倒 Turtle General 3 秒就走進 Niflheim，Rangrid 血條接著出現 →「血條消失 5 秒」一直不成立、沒記到
      if (!wonMvpThisRun) {
        log?.info('route: 看到路線傳送門＝已打倒 MVP');
        setWon(true);
      }
      lastK = { dirs: k, at: t };
      return k;
    }
    // 紅光會閃（ground_glow 透明度來回）→ 短暫看不到時沿最後方向走
    if (lastK && t - lastK.at < EXIT_COAST_MS) return lastK.dirs;
    // 出口已在畫面上（不是靠畫面外指示器）卻還沒看到路線傳送門：兩者相距約 5 格（mvp_raid.gd offer_exits），
    // 先原地等一下再走出口，免得還沒認出紅門就踩進出口。沒開過腐化寶箱（因果為 0）就不會有路線傳送門
    if (!lastK && !sense.pointer.get(t) && (sense.label.get(t) ?? sense.exit.get(t))) {
      if (kWaitSince === null) kWaitSince = t;
      if (t - kWaitSince < KPORTAL_WAIT_MS) return [];
    }
    return null;
  };
  const exitApproach = (t: number): Dir[] | null => {
    const route = routeApproach(t);
    if (route) return route;
    // 名稱（與出口顏色、語言無關，被擋住也畫在最上層）優先於淡藍光；因果路線傳送門名稱是金 / 紅色，不會認錯
    const d = sense.pointer.get(t) ?? sense.label.get(t) ?? sense.exit.get(t);
    if (d) {
      lastExit = { dirs: d, at: t };
      return d;
    }
    if (!lastExit) lastExit = { dirs: [], at: t };
    if (t - lastExit.at < EXIT_COAST_MS) return lastExit.dirs;
    if (t - lastExit.at < EXIT_WAIT_MS) return [];
    return null;
  };

  /** 掉落物光柱：追超過 8 秒（走不到、地形擋住）就放棄 10 秒，避免一直卡在同一處 */
  let lootSince: number | null = null;
  let lootPauseUntil = -Infinity;
  const lootStep = (t: number): Dir[] | null => {
    if (t < lootPauseUntil) return null;
    const d = sense.loot.get(t);
    if (!d) {
      lootSince = null;
      return null;
    }
    if (lootSince === null) lootSince = t;
    if (t - lootSince > 8000) {
      lootPauseUntil = t + 10000;
      lootSince = null;
      return null;
    }
    return d;
  };

  /** 金波利：依小地圖追（會跑、限時 40 秒；在畫面內時沒有邊緣指示器可追） */
  const chaseRunner = (): Dir[] | null => {
    if (!config.seekTargets || !mmLast?.runner || now() - mmSeenAt > 1500) return null;
    return navigator.steer(mmLast.player, mmLast.runner, 1.5);
  };

  /** 入口在畫面外又沒有指示器（暗色地圖指示圓盤與地形連成一片）→ 依小地圖走回入口剛開時的位置，入口就會回到畫面上 */
  /** 入口開著時的走向（記錄來源供除錯：指示器 / 畫面光 / 小地圖回入口位置） */
  const entryApproach = (t: number): Dir[] | null => {
    // 指示圓盤會閃（被特效、樹影蓋住一兩筆）→ 3 秒內沿最後方向走，不馬上改成回入口位置 / 繞圈（實機：兩者交替來回）
    // 入口在畫面上：看頭上的名稱（固定淡粉白＋黑框，與 MVP 種類無關；實機 Dark Lord 入口光淡又細，光的判斷認不出）。
    // 名稱優先於指示圓盤：看得到名稱時入口就在畫面上，此時的「圓盤」多半是任務「!」等其他指示
    // （實機：入口在左、名稱看得到，卻追右下的任務圓盤）。名稱誤判（粉紅催眠漩渦）已用黑框檢查排除
    const l = sense.label.get(t);
    if (l) return (searchStart = null), (lastPointer = null), (lastLabel = { dirs: l, at: t }), (state.enterSrc = 'label'), l;
    // 名稱也會閃（被樹幹、特效擋住一兩筆）→ 3 秒內沿名稱最後的方向走，不馬上改成回入口位置 / 圓盤
    // （實機 Turtle Island：入口在樹幹右上，名稱時有時無 → 名稱與「回入口位置」兩個方向交替，繞路計數一直重來，卡 1 分多鐘）
    if (lastLabel && t - lastLabel.at < POINTER_COAST_MS) return (state.enterSrc = 'label~'), lastLabel.dirs;
    // 小地圖上的入口標記（粉紅圓）：畫面邊緣的頭像圓盤不一定是入口（實機 天津地下城：跟著左上的頭像圓盤走，
    // 入口其實在右下，越走越遠、繞 3 分鐘）→ 指示方向與小地圖方向相差超過 90° 就不採用，改依小地圖走
    const mmPortal = mmLast?.portal && t - mmSeenAt < 1500 ? navigator.steer(mmLast.player, mmLast.portal, 3) : null;
    const offMm = (d: Dir[]) => {
      if (!mmPortal?.length || !d.length) return false;
      const a = vecOfDirs(d), b = vecOfDirs(mmPortal);
      return a.x * b.x + a.y * b.y < 0;
    };
    const p0 = sense.pointer.get(t);
    const p = p0 && !offMm(p0) ? p0 : null;
    if (p) lastPointer = { dirs: p, at: t };
    else if (lastPointer && t - lastPointer.at < POINTER_LOST_COAST_MS && !offMm(lastPointer.dirs))
      return (state.enterSrc = 'pointer~'), lastPointer.dirs;
    if (p) return (searchStart = null), (state.enterSrc = 'pointer'), p;
    if (mmPortal) return (searchStart = null), (lastPointer = null), (state.enterSrc = 'mm'), mmPortal;
    const g = sense.approach.get(t);
    if (g) return (searchStart = null), (state.enterSrc = 'glow'), g;
    const h = backToPortalHome();
    if (h) {
      searchStart = null;
      return (state.enterSrc = 'home'), h;
    }
    if (!portalHome) return (state.enterSrc = '-'), null;
    state.enterSrc = 'circle';
    return circleSearch(t);
  };

  /**
   * 已回到入口剛開時的位置、畫面上仍認不出入口（顏色淡、被柱子擋住）→ 繞圈找。
   * 遊戲固定把入口開在當時角色位置 4～6.5 單位外、保證走得到（core/mvp_raid.gd _portal_point）
   * → 先往外走一段再沿圓周繞，每圈半徑放大；與入口顏色無關，碰到入口就自動進入
   */
  let searchStart: number | null = null;
  let lastPointer: { dirs: Dir[]; at: number } | null = null;
  let lastLabel: { dirs: Dir[]; at: number } | null = null;
  const circleSearch = (t: number): Dir[] => {
    if (searchStart === null) searchStart = t;
    let e = t - searchStart;
    for (let loop = 0; ; loop++) {
      const k = 1 + 0.35 * (loop % 4);
      const out = SEARCH_OUT_MS * k, seg = SEARCH_SEG_MS * k;
      const total = out + 8 * seg + out;
      if (e >= total) {
        e -= total;
        continue;
      }
      const start = (loop * 3) % 8; // 每圈換起點方向
      if (e < out) return dirsFromAngle((start * Math.PI) / 4);
      if (e < out + 8 * seg) {
        const i = Math.floor((e - out) / seg);
        // 沿圓周（逆時針，八角形）：第 i 段的切線方向＝起點方向 + 90° + i·45°
        return dirsFromAngle(((start + i) * Math.PI) / 4 + Math.PI / 2);
      }
      return dirsFromAngle((start * Math.PI) / 4 + Math.PI); // 回中心
    }
  };

  const backToPortalHome = (): Dir[] | null => {
    if (!portalHome || !mmLast) return null;
    // 繞圈找入口時會離開中心一段距離 → 放寬，走太遠（被牆帶偏）才拉回中心重來
    return navigator.steer(mmLast.player, portalHome, searchStart === null ? 4 : 12);
  };

  /**
   * 祭壇：依小地圖走到勾選的祭壇上，到了就站著（回傳 []）等 2 秒觸發；觸發後標記消失。
   * 25 秒還沒成功（走不到、站不準）就放棄這座 60 秒。
   */
  /**
   * 首領戰距離控制（小地圖讀得到首領紅點、方向學會了才能走向首領）。
   * 近戰（bossRange = melee）：走過去，貼到旁邊 → 原地小圈（邊走邊打、不離開攻擊範圍）。
   *   紅點讀不到 / 方向還沒學會 → 也原地小圈，不退回大圈風箏（實機：大圈只有繞近時才打得到王）。
   * 遠距：讀不到時 null＝照大圈風箏（一般走位也在幫忙學方向）。
   * 遠距：大圈風箏會越繞越遠打不到（使用者回報）→ 超過 FAR_LEASH_PX 先走回去，回到 FAR_RETURN_PX 內再風箏（遲滯，不在邊界來回切）
   */
  let farReturning = false;
  let faceSeenAt = -Infinity;
  /** 最近追的入口頭像圓盤方向（弧度）；多個入口時只追最接近它的那個 */
  let faceAngle: number | null = null;
  const bossMove = (t: number, elapsed: number): { kind: 'chase' | 'melee'; dirs: Dir[] } | null => {
    const m = mmLast;
    const dot = !!m?.boss && t - mmSeenAt <= 1500;
    state.bossNav = { dot, cal: navigator.calibrated, d: dot ? Math.round(Math.hypot(m!.boss!.x - m!.player.x, m!.boss!.y - m!.player.y) * 10) / 10 : null };
    if (!dot || !m?.boss || !navigator.calibrated) {
      farReturning = false;
      return config.bossRange === 'melee' ? { kind: 'melee', dirs: moves.melee(elapsed) } : null;
    }
    const boss = m.boss;
    if (config.bossRange === 'melee') {
      const dirs = navigator.steer(m.player, boss, MELEE_ARRIVE_PX);
      return dirs ? { kind: 'chase', dirs } : { kind: 'melee', dirs: moves.melee(elapsed) };
    }
    const d = Math.hypot(boss.x - m.player.x, boss.y - m.player.y);
    if (d > FAR_LEASH_PX) farReturning = true;
    if (!farReturning) return null;
    const dirs = navigator.steer(m.player, boss, FAR_RETURN_PX);
    if (!dirs) farReturning = false;
    return dirs ? { kind: 'chase', dirs } : null;
  };

  const seekAltar = (t: number): Dir[] | null => {
    const m = mmLast;
    if (!m || t - mmSeenAt > 1500) return null;
    const want = (m.altars ?? []).filter(
      (a) => config.altars?.[a.id] && !altarGiveUp.some((g) => g.until > t && Math.hypot(g.x - a.x, g.y - a.y) < 8),
    );
    if (!want.length) {
      altarGoal = null;
      return null;
    }
    const a = want.reduce((p, q) =>
      Math.hypot(p.x - m.player.x, p.y - m.player.y) <= Math.hypot(q.x - m.player.x, q.y - m.player.y) ? p : q,
    );
    if (!altarGoal || altarGoal.id !== a.id || Math.hypot(altarGoal.x - a.x, altarGoal.y - a.y) > 8) {
      altarGoal = { id: a.id, x: a.x, y: a.y, since: t };
      log?.info('altar: 前往祭壇', a.id);
    }
    if (t - altarGoal.since > ALTAR_GIVE_UP_MS) {
      altarGiveUp.push({ x: a.x, y: a.y, until: t + 60000 });
      log?.info('altar: 放棄', a.id);
      altarGoal = null;
      return null;
    }
    // 觸發半徑 1.8 單位：實機小地圖約 1.7 px/單位、圓底直徑 32 px → 約 0.09 個圓底直徑
    return navigator.steer(m.player, a, Math.max(1.5, ALTAR_ARRIVE * a.d)) ?? (navigator.calibrated ? [] : null);
  };

  return {
    state,
    update(next) {
      if (next.mode !== config.mode || next.circlePeriodMs !== config.circlePeriodMs) moves = patterns(next);
      if (next.enabled && !config.enabled) startedAt = now();
      if (!next.enabled && config.enabled) {
        keyboard.releaseAll();
        state.dirs = [];
      }
      config = next;
      // 設定變更後重新取樣（例如關掉某功能要立即生效）
      Object.values(sense).forEach((s) => s.reset());
      log?.debug('config', next);
    },
    holdAtResult(on) {
      // 外部監看會一直重複呼叫：值沒變就不重設等待計時（實機：每 150ms 歸零，剩的帶不了時永遠停不住）
      if (!!state.holdAtResult === on) return;
      state.holdAtResult = on;
      holdIdleSince = null;
      if (!on) state.heldAtResult = false;
    },
    tick() {
      state.running = config.enabled;
      if (!config.enabled) return;
      state.ticks++;
      const t = now();

      // 視窗：辨識到就點擊並停止移動，等畫面切換
      // 同步遊戲設定中：暫停選單由同步模組操作，畫面辨識不插手（否則會被保險規則點「繼續」關掉）
      // 時鐘還在走＝遊戲沒被視窗暫停 → 看到的「視窗」是誤判，不停下也不點
      // （實機：Pyramid 亮色石地被當成視窗，角色停在沒勾選的 Valkyrie 祭壇圈內，差點觸發）。
      // 真的視窗會讓時鐘停下，最多晚 2 秒照常處理。視窗期間也持續讀時鐘，判斷才不會過期
      sense.frozen.get(t);
      const gameRunning = clock.ticking && t - clock.changedAt < GAME_RUNNING_MS;
      const rawSeen = deps.gameSync?.busy ? null : sense.screen.get(t);
      // 「看過視窗」要連續兩次取樣都是同一種：真的視窗會讓遊戲停住、一直在；亮地板的誤判只閃一張
      // （實機 Rachel Sanctuary：每幾秒閃一次誤判 → 巢穴戰一直判定不起來 → 打倒 MVP 沒記下、結算頁不帶免費 3 件）
      if (sense.screen.fresh) {
        if (rawSeen && rawSeen.kind === prevRawKind) lastWindowAt = t;
        prevRawKind = rawSeen?.kind ?? null;
      }
      // 城鎮主選單（角色選擇等）：已離開對局，選什麼由玩家決定 → 什麼都不送（不點、不按 Enter、連方向鍵都不按）。
      // 角色選擇頁的左右鍵會換選中的角色（實機：外掛啟動時按了 right，Ninja 變成亮著 Thief）。
      // 時鐘在走＝對局中，不會是主選單（避免誤判讓角色停下）
      if (rawSeen?.kind === 'hub' && !gameRunning) {
        if (state.lastScreen !== 'hub') {
          state.lastScreen = 'hub';
          log?.warn('screen: 城鎮主選單（角色選擇等），不操作，等玩家處理');
        }
        for (const d of DIRS) keyboard.up(d);
        state.dirs = [];
        state.activity = 'screen';
        return;
      }
      // 城鎮：沒有 HP 條、時鐘也不走 → 明亮石板地會被當成結算頁 / 視窗，點到扭蛋機、NPC（實機 Prontera）
      // 從開外掛起算：視窗蓋住 HUD 時才開外掛（實機：勝利選擇「以無盡模式繼續」畫面）也要能點；
      // HP 讀數會整段失效（實機 Valhalla：左側 MVP 面板出現後一直 -1）→ 小地圖看得到也算在對局（城鎮沒有小地圖）
      const hudGone = !!deps.readHp && t - Math.max(hpSeenAt, mmSeenAt, startedAt) >= TOWN_NO_HUD_MS;
      // 結算頁會把 HUD 整個藏起來（menus.gd show_end：world.hud.hide()）→ HP 條還讀得到就不是結算頁。
      // 實機：巢穴淺色石板地讓舊「結算頁」顏色規則成立，一直點底部技能列（跳出技能說明）而不去出口
      sense.vitals.get(t);
      const resultWithHud = rawSeen?.kind === 'result' && !!deps.readHp && t - hpSeenAt < 1500;
      let seen = gameRunning || hudGone || resultWithHud || t < screenMuteUntil ? null : rawSeen;
      if (rawSeen && !seen)
        state.screenGate = { kind: rawSeen.kind, running: gameRunning, town: hudGone, hudResult: resultWithHud, muted: t < screenMuteUntil, sync: !!deps.gameSync?.busy };
      // 轉職視窗交給遊戲 / 玩家（jobChange 關）：不點、不按 Enter，停下等視窗關掉。
      // 遊戲 v0.3.0 起有「自動轉職」（開著隨機選擇時自動轉、不跳視窗）；會跳視窗＝玩家想自己選
      if (seen?.kind === 'job' && !config.jobChange) {
        if (state.lastScreen !== 'job') {
          state.lastScreen = 'job';
          log?.info('screen: 轉職視窗交給玩家選（外掛不處理轉職）');
        }
        for (const d of DIRS) keyboard.up(d);
        state.dirs = [];
        state.activity = 'screen';
        return;
      }
      // 結算頁帶物品途中：點了物品格後遊戲把焦點移到那格，「選擇目的地」的焦點藍框消失、底排又切不出來
      // → 結算頁被誤判成別的畫面（實機：判成選地圖、點了「前往 Prontera」進城鎮）。
      // 帶物品後 8 秒內看到的畫面（確認框、倉庫已滿除外）都當成同一個結算頁，按鈕沿用帶物品前認出的位置
      // 仍認成結算頁、但切不出物品格（舊顏色規則認出的結算頁不帶格子；實機紫色 48 件 2 排，帶 1 件後一直這樣、卡住）也沿用
      const resultNoTiles = seen?.kind === 'result' && !seen.keep?.length;
      if (seen && keepingResult && t - keepingResult.at < 8000 && (seen.kind !== 'result' || resultNoTiles) && seen.kind !== 'dialog' && seen.kind !== 'storage-full')
      {
        // 物品格沿用帶物品前切出的位置：版面不會變，只是焦點移到點過的那格（實機 Maya 死亡結算頁：
        // 原本在這裡直接放棄，免費 3 件只帶了 1 件）。點過的格子靠位置排除，不會再點（再點＝取消存入）
        seen = { kind: 'result', x: keepingResult.x, y: keepingResult.y, keep: keepingResult.keep, keepTabs: keepingResult.keepTabs };
        keepingResult.at = t;
        // 之後跳「不存放就離開？」就點仍要離開（退回去會再點到已存入的格子＝取消存入）
        keepForfeit = true;
      }
      // 只有新的取樣才交給處理器（它要求「連續 2 次獨立取樣」成立才點，避免同一份快取被重複計數）
      // 倉庫已滿的替換視窗只會在結算頁帶物品時跳出：這局還沒看過結算頁就是誤判
      // （實機 Rachel 巢穴：亮地板與拱柱被認成替換視窗 → 整局標成倉庫已滿，結算頁免費 3 件一件都沒帶）
      if (seen?.kind === 'storage-full' && resultFirstAt === null) seen = null;
      const act = sense.screen.fresh && !deps.gameSync?.busy ? screens.update(seen, t) : null;
      // 結算頁剛出現時物品格還在進場動畫：同一位置先只切出 1 格（實機第一下點在 0.55,0.80，之後才是 12~17 格那排）
      // → 要帶物品時，格數連續兩次取樣相同才開始點
      const keepLen = act?.kind === 'result' ? act.keep?.length ?? 0 : -1;
      // 帶物品時兩種情況先不點：
      // ① 格數比之前看過的都多（進場動畫還在長，實機第一下只切出 1 格、位置不對）→ 等下一張
      // ② 格數比之前看過的少（2 排物品時某些取樣只切出 1 格 → 以為帶完、直接點再玩一次）→ 等完整的那張
      // 各有上限，不卡在結算頁
      // ③ 結算頁出現後先等 8 秒（實機：完整物品列約 6 秒後才穩定）（進場動畫：實機第一下常點在動畫中、排序較後面的格子）
      // 「出現時間」以這次連續看到結算頁起算：超過 10 秒沒看到＝新的結算頁（實機：重載 / 手動處理後殘留舊值 → 沒等就點）
      if (act?.kind === 'result') {
        if (resultFirstAt === null || t - resultSeenAt > 10000) {
          // 新的結算頁：上一次的格數統計作廢（實機：殘留的最大格數讓這次一直判成「格數變少」，等了 1 分多鐘才點）
          resultFirstAt = t;
          keepMaxByRow.clear();
          keepWaits = 0;
          keepShortWaits = 0;
          keepFewWaits = 0;
        }
        resultSeenAt = t;
      }
      // 已經免費帶回過 1 件＝這頁確定免費：帶回的格子變成金底「已存入」，會被付費判斷當成價格字
      // （實機：帶 1 件後判成付費 → 放棄、直接離開，剩 2 件沒帶）
      const paidPage = act?.kind === 'result' && !!act.keepPaid && keepTaken === 0;
      const keepPending = act?.kind === 'result' && wonMvpThisRun && !paidPage && keepTaken < KEEP_FREE;
      const keepEarly = keepPending && resultFirstAt !== null && t - resultFirstAt < RESULT_SETTLE_MS;
      // 實機 Bio Laboratory：紫色兩排，第一張切出下排 17 格、之後切出上排 7 格 → 被當成「格數變少」等了約 52 秒
      const keepRow = act?.kind === 'result' && act.keep?.length ? Math.round(act.keep[0]!.y * 50) : -1;
      const keepMaxLen = keepMaxByRow.get(keepRow) ?? 0;
      const keepGrew = keepPending && keepLen > keepMaxLen;
      const keepShort = keepPending && keepLen < keepMaxLen;
      // ④ 切出的格數少於還要帶的件數 → 多半是切割不完整，等一下（真的只有 1~2 件時最多等 6 次）
      const keepFew = keepPending && keepLen < KEEP_FREE - keepTaken && keepFewWaits < 6;
      const keepUnsettled = keepEarly || keepFew || (keepGrew && keepWaits < 4) || (keepShort && keepShortWaits < 20);
      if (act?.kind === 'result') {
        if (keepGrew) keepWaits++;
        if (keepShort) keepShortWaits++;
        if (keepFew) keepFewWaits++;
        keepMaxByRow.set(keepRow, Math.max(keepMaxLen, keepLen));
      }
      if (act && act.kind !== 'hub' && pointer && !keepUnsettled) {
        state.screenTaps++;
        // 點過勝利選擇 / 結算 / 初始技能＝已離開巢穴，不再找出口（寶箱等 modal 不算：勝利後巢穴內也會跳）
        // 時間還停著＝還在巢穴裡：勝利後巢穴內也會跳對話框（實機：點掉後當成「入口開著」去追任何亮光 →
        // 走進金色 Valhalla 因果路線傳送門）→ 不清除，繼續只找出口
        // 初始技能＝新一局開頭（轉職選技能約 1 分鐘、一定早於打倒 MVP）→ 重設上一局的狀態。
        // 實機：停外掛時上一局（打倒過 MVP）結束、手動開新局 → 結算頁不是外掛離開的、沒重設 → 新局付 zeny 帶了物品
        // 1 分鐘內看過首領血條＝還在打首領（新局開頭不會有首領）→ 是誤判，不重設（實機 Rachel Sanctuary 巢穴）
        if (act.kind === 'start-skill' && wonMvpThisRun && t - lastBossAt > 60000) newRun();
        // MVP 勝利選擇視窗只在打倒 MVP 後出現：首領一死就跳出來（HUD 被蓋住、血條消失不到 5 秒），
        // 點完回地圖巢穴戰狀態就清掉 → 原本的「血條消失 5 秒＋HUD 在」條件來不及成立（實機 Rachel Sanctuary / Valhalla）。
        // 最近 1 分鐘內有看到首領血條才算（同款版面的誤判不會讓沒打倒的結算頁變成免費帶）
        if (act.victory && t - lastBossAt < 60000) setWon(true);
        if (act.kind === 'dialog' || act.kind === 'result' || act.kind === 'start-skill') {
          if (state.frozen) lairDialog = true;
          else mvpFight = false;
        }
        state.lastScreen = act.kind;
        // 點了幾次視窗還在（畫面大小不同時按鈕位置可能算偏）→ 與點擊交替按 Enter（預設焦點按鈕）。
        // 腐化寶箱（預設焦點 Hel）、結算頁（焦點不一定是再玩一次）、轉職選右邊（預設焦點是左邊）不按
        // 結算頁按了離開卻跳「不存放就離開？」：打倒過 MVP（免費帶 3 件）、沒打倒（付 zeny 帶 1 件）都會跳 →
        // 不能再當成「打倒過 MVP」（實機：沒打倒 MVP 的結算頁被當成免費，花了約 20 萬 zeny 帶 3 件紫裝）。
        // 不知道打倒過 MVP 就直接離開，不付錢帶；知道打倒過才退回去帶，帶了還一直被退回 → 第 3 次起點「仍要離開」
        const bounced = act.kind === 'dialog' && resultLeftPending && !storageFull;
        if (bounced) resultBounces++;
        const wantLeave = act.kind === 'dialog' && resultLeftPending && (storageFull || resultBounces >= 3 || keepForfeit || !wonMvpThisRun);
        const leaveAnyway = wantLeave && !!act.alt;
        // 要離開時不按 Enter：「不存放就離開？」預設焦點是重新選擇，Enter＝退回結算頁
        // （實機：確認框只認出一顆按鈕 → leaveAnyway 不成立 → 每次都按 Enter 退回，無限來回）
        const enter =
          !wantLeave &&
          windowTaps >= TAPS_BEFORE_ENTER &&
          windowTaps % 2 === 1 &&
          // 腐化寶箱預設焦點是 Hel：只有要走 Niflheim 路線時才能按 Enter
          (act.kind !== 'corrupt' || config.karmaRoute === 'niflheim') &&
          act.kind !== 'result' &&
          // 遺忘招式視窗的預設焦點是第一張技能卡：Enter＝遺忘那招
          act.kind !== 'forget' &&
          !(act.kind === 'job' && config.jobPath === 'second');
        windowTaps++;
        // 點 / 按 Enter 共 12 次（約 30 秒）視窗都還在：真的視窗早該關了 → 當成誤判，停 20 秒不處理視窗。
        // 實機 Toy Factory：MVP 入口開著（時鐘停住）時淺色地板被當成確認框，外掛原地一直點、不去找入口。
        // 結算頁要帶物品、切分頁，次數本來就多 → 不算
        if (windowTaps >= SCREEN_GIVE_UP_TAPS && act.kind !== 'result') {
          log?.warn('screen: 點了很多次都沒消失，暫停處理視窗', act);
          screenMuteUntil = t + SCREEN_MUTE_MS;
          windowTaps = 0;
        }
        // 破關（打倒過 MVP）的結算頁：先免費帶 3 件回 Kafra 倉庫（不帶就離開會被賣掉），再點再玩一次。
        // 每格只點一次（再點一次＝取消保存）
        // 只顯示目前稀有度分頁（傳說 > 紫色 > 其餘，預設停在最高的）；這頁不足 3 件 → 切到右邊下一頁繼續
        // 倉庫已滿：點取消後不再帶（再帶也只會一直跳替換視窗）
        if (act.kind === 'storage-full') (keepTaken = KEEP_FREE), (storageFull = true);
        // 物品標價是紫色 zeny＝這局其實沒打倒 MVP（「打倒過 MVP」被誤判）→ 不帶、直接離開，絕不付錢
        if (act.kind === 'result' && paidPage && wonMvpThisRun && !keepForfeit) {
          log?.warn('result: 物品要付 zeny（沒打倒 MVP），不帶');
          keepForfeit = true;
        }
        const keepStep = act.kind === 'result' && wonMvpThisRun && !paidPage && keepTaken < KEEP_FREE ? nextKeep(act) : null;
        // 還有免費件數沒帶時不停（實機：帶 1 件後下一張只切出已存入那格 → 馬上停住，剩 2 件沒帶）；
        // 照常點離開 → 「不存放就離開？」退回再帶，真的要「仍要離開」時才停（見下面 holdBack）
        const nothingToKeep = !wonMvpThisRun || paidPage || keepForfeit || storageFull || keepTaken >= KEEP_FREE;
        // 要轉生（holdAtResult）時絕不點離開：免費物品不到 3 件、全部帶完時，點離開不會跳「不存放就離開？」，
        // 直接進下一局（實機 Thor Volcano：傳說只有 2 件，帶完就點了再玩一次）。
        // 還有件數沒帶、但一時切不出格子（說明框蓋住等）→ 等 HOLD_SETTLE_MS 重新取樣，仍沒有才停住
        if (act.kind === 'result' && state.holdAtResult) {
          if (keepStep) holdIdleSince = null;
          else {
            holdIdleSince ??= t;
            if (nothingToKeep || t - holdIdleSince >= HOLD_SETTLE_MS) {
              if (!state.heldAtResult) log?.info('result: 帶完了，停在結算頁（holdAtResult）', keepTaken);
              state.heldAtResult = true;
            }
            return;
          }
        }
        state.acts = [
          ...state.acts.slice(-9),
          {
            t,
            kind: act.kind,
            // 帶回物品時記實際點的格子（除錯：原本記成結算按鈕位置，看不出點了哪格）
            x: +(keepStep ?? act).x.toFixed(3),
            y: +(keepStep ?? act).y.toFixed(3),
            keep: act.keep?.length ?? 0,
            // 除錯：切出的物品格位置（實機：結算頁一直只切出 1 格、在結算與「不存放就離開？」間來回）
            kx: act.keep?.map((k) => k.x.toFixed(2)).join(','),
            how: keepStep ? `keep:${keepStep.what}` : enter ? 'enter' : 'tap',
          },
        ];
        if (keepStep) {
          log?.info('result: 帶回倉庫', keepStep.what, keepTaken);
          void pointer.tap(keepStep.x, keepStep.y);
          keepingResult = { x: act.x, y: act.y, at: t, keep: keepingResult?.keep && !act.keep?.length ? keepingResult.keep : act.keep, keepTabs: act.keepTabs };
          // 點物品格會跳出物品說明框並留在畫面上，蓋住左側物品格與面板邊框 → 下一次取樣認不出結算頁
          // （實機：帶 1 件後停住，最後被當成別的畫面離開、其餘沒帶）。點一下面板標題列讓說明框消失
          if (keepStep.what === 'item') setTimeout(() => void pointer.tap(0.5, 0.035), 350);
        } else if (enter) {
          log?.info('screen: 點擊無效，改按 Enter', act);
          void keyboard.tap('enter');
        } else if (bounced && !wantLeave && !act.alt) {
          // 「不存放就離開？」只切出一顆按鈕（實機 Ant Hell：兩顆小按鈕與面板黏成一塊，只認出右邊「仍要離開」）
          // → 不知道點到的是哪顆，按 Enter（預設焦點是「重新選擇」）回結算頁。
          // 要離開（帶完、倉庫滿、退回 3 次）時不走這裡：認出的那顆就是右邊「仍要離開」，直接點（實機：按 Enter 一直退回、無限來回）
          log?.info('result: 退回框只認出一顆按鈕，按 Enter 回結算頁', act);
          void keyboard.tap('enter');
        } else {
          // 倉庫已滿、結算頁按了離開 →「不存放就離開？」點「仍要離開」（預設焦點是重新選擇，會一直退回結算頁）
          // 「不存放就離開？」被退回（還能帶）→ 一定點左邊的「重新選擇」回結算頁；不靠焦點藍框
          // （實機：藍框沒認到 → 預設點右邊「仍要離開」，一件傳說裝備沒帶就離開）
          const back = bounced && act.alt ? (act.alt.x < act.x ? act.alt : act) : act;
          // 仍要離開＝右邊那顆（[重新選擇][仍要離開]，ui/menus.gd _end_leave）
          const leave = act.alt && act.alt.x > act.x ? act.alt : act;
          // 要轉生（holdAtResult）：不點「仍要離開」，點「重新選擇」回結算頁停住
          const holdBack = leaveAnyway && !!state.holdAtResult && !!act.alt;
          if (holdBack) {
            if (!state.heldAtResult) log?.info('result: 帶不了更多，回結算頁停住（holdAtResult）');
            state.heldAtResult = true;
          }
          const target = holdBack ? (act.alt!.x < act.x ? act.alt! : act) : leaveAnyway ? leave : back;
          log?.info('screen: 點擊', act, target === act ? '' : '（仍要離開）');
          void pointer.tap(target.x, target.y);
          // 點了結算頁的按鈕不代表離開：沒帶滿 3 件會跳「不存放就離開？」、Enter 退回結算頁
          // （實機：在這裡就清掉「打倒過 MVP」→ 剩下 2 件不再帶、一直點再玩一次原地打轉）
          // → 等下一局 HP 條出現才重設（見 vitals）
          if (act.kind === 'result') {
            resultLeftPending = true;
            // 結算後是新的一局：遊戲會關掉隨機選擇 → 狀態改回未確認並請求同步（新局安全時才會開選單）
            // （實機：上一局轉職時才同步過，新局開頭的請求被 3 分鐘間隔擋掉，狀態一直停在 on）
            state.autoPick = '?';
            lastAutoPickSeen = null;
            lastSyncRequest = t;
            deps.gameSync?.request();
          }
          keepingResult = null;
        }
        // 初始技能選完＝新的一局開始；「隨機選擇」每局會被遊戲重設 → 重新同步。
        // 升級三張普通卡也會被判成初始技能 → 限制頻率，避免對局中一直開暫停選單
        // 升級視窗出現＝隨機選擇沒開（開著遊戲會自己挑、不跳視窗）
        if (act.kind === 'level-up') state.autoPick = 'off';
        if (act.kind === 'start-skill' && t - lastSyncRequest >= SYNC_REQUEST_GAP) {
          state.autoPick = '?';
          lastAutoPickSeen = null;
          lastSyncRequest = t;
          deps.gameSync?.request();
        }
      }
      if (sense.screen.fresh) screenStreak = seen ? screenStreak + 1 : 0;
      if (screenStreak === 0) windowTaps = 0;
      // 連續 2 次取樣都看到視窗才停止移動（單張誤判不該讓角色在戰鬥中停下；真的視窗遊戲本來就暫停）
      if (seen && screenStreak >= 2) {
        for (const d of DIRS) keyboard.up(d);
        state.dirs = [];
        state.activity = 'screen';
        return;
      }

      // 辨識不到的視窗（畫面大小不同、新視窗）：對局中畫面突然整個靜止 → 遊戲被視窗暫停 → 按 Enter。
      // 只在靜止開始時時鐘「剛剛」還在走才算：視窗跳出時時鐘與畫面同時停下。
      // 城鎮、載入畫面（時鐘沒走過）不按（城鎮 Enter 會開聊天）；MVP 入口開著時時鐘早就停了、怪物被清空，
      // 角色撞牆時畫面也會靜止（實機：誤按 Enter）→ 時鐘停下超過 STILL_CLOCK_GAP 才靜止的不算
      const stillSince = sense.still.get(t);
      if (stillSince === null) stillInRun = null;
      else if (stillInRun === null) stillInRun = clock.ticking && t - clock.changedAt < STILL_CLOCK_GAP;
      const stillPause = stillInRun && stillSince !== null && t - stillSince >= STILL_MS;
      // 另一種暫停訊號：時鐘停住、按著方向鍵小地圖位置也不動，且兩者「一起」停下（差 < STILL_CLOCK_GAP）。
      // 實機：「任務完成！」視窗在左側、背後 NPC 立繪與特效還在動 → 畫面不算靜止，Enter 備援不觸發，卡住。
      // MVP 入口開著 / 巢穴內：時鐘早就停了、角色還能走 → 不會一起停，不按
      const heldStill =
        clock.changedAt > -Infinity &&
        t - clock.changedAt >= STILL_MS &&
        t - mmSeenAt < 1500 &&
        state.dirs.length > 0 &&
        t - mmChangedAt >= STILL_MS &&
        Math.abs(clock.changedAt - mmChangedAt) < STILL_CLOCK_GAP;
      // 左上 HP 條還讀得到才按：任務完成 / 轉職 / 馴服等視窗不蓋 HUD；結算頁整個蓋掉 HUD，
      // 預設焦點是「選擇目的地」（實機：結算頁沒認出來 → Enter → 換到別張地圖）
      const hudVisible = now() - hpSeenAt < 2000;
      if (!seen && !deps.gameSync?.busy && hudVisible && (stillPause || heldStill) && t - lastEnter >= ENTER_COOLDOWN) {
        lastEnter = t;
        state.screenTaps++;
        state.lastScreen = 'still-enter';
        log?.info('screen: 遊戲像是被辨識不到的視窗暫停，按 Enter', { stillPause, heldStill });
        void keyboard.tap('enter');
      }

      // 遊戲設定同步：只在對局中（時鐘已定位）且沒有視窗時開始
      state.clockTicking = clock.ticking;
      state.sync = deps.gameSync?.status;
      const seenAp = deps.gameSync?.autoPickSeen;
      if (seenAp !== undefined && seenAp !== null && seenAp !== lastAutoPickSeen) {
        lastAutoPickSeen = seenAp;
        state.autoPick = seenAp ? 'on' : 'off';
      }
      const syncing = deps.gameSync?.tick(t, !seen && clock.ticking) ?? false;
      if (syncing) {
        for (const d of DIRS) keyboard.up(d);
        state.dirs = [];
        state.activity = 'sync';
        return;
      }

      const frozen = sense.frozen.get(t);
      // 時間停住（入口開著）、首領血條久不下降、又看得到入口指示器 / 名稱＝原地圖上沒在打的首領（小首領）。
      // 巢穴裡打倒 MVP 前不會有傳送門指示 → 不影響巢穴戰（血厚首領久不掉血時照樣風箏）。
      // 實機 Clock Tower：Ancient Mummy 血條 69% 不動、入口開著，一直風箏不走入口
      const raw = sense.vitals.get(t);
      const strayBoss = raw.boss && bossStalled && frozen && !!(sense.pointer.get(t) ?? sense.label.get(t));
      const vitals = strayBoss ? { ...raw, boss: false } : raw;
      state.boss = vitals.boss;
      const portal = sense.portal.get(t);
      state.frozen = frozen;
      // 入口開啟位置：只有「看著時鐘停下」才知道（重新載入外掛時入口早就開了，當下位置不是入口開啟處）
      if (frozen && !wasFrozen && !mvpFight)
        portalHome = clock.sawTick && mmLast && t - mmSeenAt < 1500 ? { ...mmLast.player } : null;
      if (!frozen) portalHome = null;
      wasFrozen = frozen;
      // 時間停住期間打過首領＝在 MVP 巢穴裡（入口開著時一般怪物會被清掉，不會有首領）→ 勝利後找淡藍出口。
      // 實機：無盡模式勝利後巢穴內時鐘恢復走動 → 不能靠「停住」判斷，改成首領消失後 30 秒內都找出口
      if (!(frozen && vitals.boss)) frozenBossSince = null;
      if (vitals.boss) {
        if (t - lastBossAt > 1000) prevBossAt = lastBossAt;
        lastBossAt = t;
        // 一般首領戰中時鐘停住一定是視窗暫停（實機：寶箱視窗讓時鐘停 → 被當成巢穴，打完在地圖上找出口亂轉）；
        // 巢穴內時鐘停住時沒有視窗 → 最近 5 秒沒看到視窗才算巢穴。
        // （原本「連續停 4 秒」不可靠：進巢穴的載入畫面讀不到時鐘，停住判定中斷重算 → Glast Heim 巢穴勝利後沒進入找出口）
        // 小地圖讀得到時還要看過「時鐘停住後傳送」（走進巢穴）：原地圖首領戰中寶箱視窗讓時鐘停 → 視窗收掉後
        // 時鐘還沒恢復、又剛好 5 秒沒認到視窗 → 被當成巢穴，打完在原地圖「找出口」不打怪（實機）
        // 「時鐘最後一次跳動」之後才傳送＝走進巢穴。不用「沒判定停住」的時間：進巢穴的載入畫面讀不到時鐘，
        // 停住判定會短暫解除（實機：打贏 MVP 卻沒認成巢穴戰 → 沒記打倒過 MVP → 結算頁沒帶物品）
        // 或「時鐘停住＋首領血條」已連續 8 秒以上（原地圖寶箱視窗造成的停住，視窗一關時鐘就走；
        // 實機：載入畫面讓時鐘判定出一次「跳動」→ 傳送早於它 → 打贏也沒記到打倒過 MVP）
        if (frozenBossSince === null) frozenBossSince = t;
        // 傳送後 LOADING_TICK_MS 內的時鐘「跳動」是載入畫面造成的（實機 Byalan Island Kraken：傳送後 0.7 秒判定出跳動，
        // Kraken 3 秒就被打倒、8 秒條件也來不及 → 沒記到打倒過 MVP）
        const enteredLair =
          t - mmSeenAt > 3000 || lairJumpAt >= clock.changedAt - LOADING_TICK_MS || t - frozenBossSince >= LAIR_BOSS_MS;
        // 除錯：巢穴判定當下的各項條件（實機：Mistress 巢穴打贏後多次沒判定成巢穴、卡在原地；原因未明）
        state.lair = {
          at: Math.round(t),
          frozen,
          win: Math.round(t - lastWindowAt),
          mm: Math.round(t - mmSeenAt),
          jump: Math.round(t - lairJumpAt),
          clk: Math.round(t - clock.changedAt),
          fb: Math.round(t - frozenBossSince),
          set: mvpFight,
        };
        if (frozen && t - lastWindowAt > LAIR_NO_WINDOW_MS && enteredLair) {
          mvpFight = true;
          portalHome = null; // 已進巢穴（另一張地圖），入口位置作廢
          lastExit = null;
          lastK = null;
          kWaitSince = null;
        }
      }
      // 時間還停著＝還在巢穴裡（非無盡模式勝利後時鐘不會走）→ 繼續找出口，不因時限放棄
      else if ((t - lastBossAt > EXIT_WINDOW || lairDialog) && !frozen) {
        mvpFight = false;
        lairDialog = false;
      }
      // 低血量時撤退優先（實機：勝利選擇後回到地圖仍在找出口，HP 9% 照樣亂走）。
      // 例外：時間還停著＝還在打完的巢穴裡（沒有怪），走出口比原地撤退安全
      // （實機 Niflheim 巢穴：勝利後 HP 10%，出口就在旁邊，卻一直撤退）
      const exitSeek = mvpFight && !vitals.boss && (!vitals.lowHp || frozen);
      // 首領血條消失 5 秒以上才算打倒（短暫讀不到血條不算；沒打倒的結算頁帶回要付 zeny）
      // 而且 HUD（HP 條 / 小地圖）還在：打首領時死掉，結算頁會把 HUD 連同首領血條一起藏起來
      // （實機：被 Beelzebub 打倒卻當成打倒 MVP，結算頁花約 100 萬 zeny 帶了 1 件）
      const hudShown = !(deps.readHp || deps.readMinimap) || t - Math.max(hpSeenAt, mmSeenAt) < 1500;
      // 地圖上的 Satan Morroc（降臨時停住時間、傳進場地）也會被當成巢穴戰而記成打倒過 MVP：
      // 用「首領一死就被傳走」分辨不可靠（實機 Turtle General 戰鬥中小地圖一直跳 → 真 MVP 也沒記到），
      // 改由結算頁看物品標價（要付 zeny＝沒打倒 → 不帶）擋住付錢
      if (mvpFight && !vitals.boss && t - lastBossAt > 5000 && hudShown) setWon(true);
      // 入口開著：時間停住，或畫面上看得到入口名稱（名稱只畫在 MVP 入口 / 出口頭上）。
      // 實機 Ice Cave：亮色地圖時鐘讀成在跳，「傳送門：Ktullanux」就在畫面上卻一直撿東西、一般走位，不走進去
      // 不用「看到入口指示大圓盤」判斷：亮色地板上深色怪物＋白色傷害數字也會被認成帶距離數字的大圓盤
      // （實機 Ice Cave：一群紅色怪物被當成入口圓盤，不打怪一直跟著跑）
      const entryOpen = frozen || (!vitals.boss && !!sense.label.get(t));
      const busy = portal || vitals.lowHp || vitals.boss || entryOpen || exitSeek;
      const bossSeek = sense.bossSeek.get(t);
      state.mmAge = Math.round(t - mmSeenAt);
      if (bossSeek && state.activity !== 'target') log?.info('boss: 依小地圖走向首領');
      const altar = busy || bossSeek ? null : seekAltar(t);
      const runner = busy || bossSeek ? null : chaseRunner();
      const target = busy ? null : bossSeek ?? runner ?? altar ?? sense.target.get(t);
      const object = busy || target ? null : (lootStep(t) ?? sense.object.get(t));
      const elapsed = t - startedAt;
      const { activity, want: decided } = decide(
        {
          portal,
          target,
          object,
          frozen: entryOpen || exitSeek,
          // 入口開著（時間停住、沒首領）：畫面上的入口光優先；傳送門在畫面外時改追邊緣指示器
          // （ui/chest_pointer.gd：傳送門圓盤半徑 24 比寶箱 19 大，排序優先；與顏色無關）。
          // 實機：原本時間停住就不看指示器，傳送門在畫面外只能靠走位碰運氣
          // 傳送門指示器優先（只在傳送門於畫面外時出現，最可靠）；在畫面內才靠光：出口找淡藍、入口找高亮光
          approach: exitSeek
            ? exitApproach(t)
            : entryOpen && !vitals.boss
              ? entryApproach(t)
              : null,
          flee: entryOpen || exitSeek ? null : sense.swirl.get(t),
          danger: sense.danger.get(t),
          bossMove: vitals.boss ? bossMove(t, elapsed) : null,
          ...vitals,
          // 時間停住、沒有首領（入口開著 / 打完的巢穴）：HP 不會回，撤退只會原地繞圈 → 不撤退，照樣走入口 / 出口
          // （實機 Valhalla 打完 Rangrid、巢穴戰狀態被清掉，HP 35% 繞了 2 分鐘）
          lowHp: vitals.lowHp && !exitSeek && !(entryOpen && !vitals.boss),
        },
        { patrol: moves.patrol(elapsed), retreat: moves.retreat(elapsed), kite: moves.kite(elapsed) },
      );
      // 走向傳送門 / 出口 / 指示器目標時撞牆（實機：下水道地圖直線走過去被牆擋住）→ 轉 90° 繞一段再回來，左右輪流。
      // 撞牆判斷：畫面靜止（入口開著、怪物被清空時）或小地圖位置按著方向鍵卻沒動（實機：追目標卡牆，周圍怪物在動）
      let want = decided;
      if (!state.dirs.length || state.activity !== activity) mmMovedAt = Math.max(mmMovedAt, t);
      // 一般走位 / 撤退 / 風箏也會撞牆（實機：走位圖形照時間按鍵，撞牆就一直推著牆）→ 一律繞路。
      // 例外：閃避與逃離催眠師（方向不能被改）、找出口（巢穴開闊，轉 90° 反而可能擦過因果路線傳送門）
      // 找出口時原本完全不繞路 → 實機 Niflheim 巢穴：出口指示在下、角色被樹擋住，原地推了好幾分鐘。
      // 找出口改成只看小地圖、而且要卡更久（5 秒）才繞（巢穴畫面本來就靜止，不看畫面靜止）
      const exitHold = activity === 'enter' && exitSeek;
      // 入口 / 出口被一圈樹幹、房子擋住（實機 Niflheim「Lord of the Dead」入口：一直朝名稱推，短繞路 0.9~3.6 秒繞不出去，
      // 卡 2 分鐘以上）→ 位置 10 秒都在小範圍內 → 退後 1.2 秒、再往側邊 2.5 秒（左右輪流），之後交回原本的走法
      while (escapeQueue.length && t >= escapeQueue[0]!.until) escapeQueue.shift();
      // 一般走動（走位 / 追指示器 / 撿東西 / 追首領 / 風箏 / 撤退 / 走向傳送門）被困住也一樣脫困（使用者要求：移動卡住要能判斷）；
      // 閃避、逃離催眠師方向不能改；近戰在首領旁小圈本來就待在原地附近
      const roams = activity === 'patrol' || activity === 'target' || activity === 'object' || activity === 'chase' ||
        activity === 'kite' || activity === 'retreat' || activity === 'portal';
      if (activity !== 'enter' && !roams) escapeQueue = [];
      // 走向入口：只在朝明確目標走時（名稱 / 指示圓盤 / 入口光 / 回入口位置 / 找出口）；繞圈找入口本來就在原地附近，不算卡住。
      // 回入口位置（home）：到了就改繞圈，所以 10 秒還在 home 又沒離開原地＝被擋住
      // （實機 崑崙地下城：入口名稱被角色光效蓋住認不到 → 走回入口位置，被石柱擋住推了好幾分鐘）
      // 一般走動：走位圖形本身可能在原地附近繞，要 10 秒內撞牆繞路 ≥ 2 次才算被困住
      else if (
        !escapeQueue.length && want.length && t - mmSeenAt < 1000 && t - escAnchorAt >= ESCAPE_MS &&
        (activity === 'enter' ? exitHold || /^(label|pointer|glow|home)/.test(state.enterSrc) : detoursSinceAnchor >= 2)
      ) {
        escapeCw = !escapeCw;
        escapeStreak = t - lastEscapeAt < ESCAPE_STREAK_MS ? (escapeStreak % 4) + 1 : 1;
        lastEscapeAt = t;
        const back = want.map((d) => TURN.cw[TURN.cw[d]]);
        const side = want.map((d) => TURN[escapeCw ? 'cw' : 'ccw'][d]);
        escapeQueue = [
          { dirs: back, until: t + ESCAPE_BACK_MS },
          { dirs: side, until: t + ESCAPE_BACK_MS + ESCAPE_SIDE_MS * escapeStreak },
        ];
        escAnchorAt = t;
        detoursSinceAnchor = 0;
        state.escapes = (state.escapes ?? 0) + 1;
        log?.info(`${activity}: 一直在原地附近打轉，退後再往側邊走`, escapeQueue);
      }
      if (escapeQueue.length) want = escapeQueue[0]!.dirs;
      // 近戰貼在首領旁小圈走：位置本來就幾乎不動，不算撞牆（否則繞路把角色拉離首領）
      else if (activity !== 'dodge' && activity !== 'flee' && activity !== 'melee') {
        // 繞完之後原方向要重新試一段才算卡住：繞路本身也撞牆時，靜止 / 小地圖不動的計時從繞路前就開始，
        // 一繞完立刻又判卡住 → 永遠不走原方向（實機：Glast Heim 樹籬迷宮，指示器在左，只上下來回）
        const stuck =
          (!exitHold && stillSince !== null && t - Math.max(stillSince, detourUntil) >= STUCK_MS) ||
          (t - mmSeenAt < 1000 && t - Math.max(mmMovedAt, detourUntil) >= (exitHold ? EXIT_STUCK_MS : MINIMAP_STUCK_MS));
        if (t < detourUntil) want = detourDirs;
        else if (stuck && want.length) {
          mmMovedAt = t;
          // 連續卡住（上次繞完 10 秒內）→ 同一側繞更久（0.9 → 1.8 → 2.7 → 3.6 秒，沿牆走），到頂才換邊；
          // 每次換邊會把前一段繞的路走回去（上下來回原地打轉）
          const cont = t - detourUntil < 10000;
          detourStreak = cont ? detourStreak + 1 : 1;
          if (detourStreak > 4) detourStreak = 1;
          if (detourStreak === 1) detourCw = !detourCw;
          // 斜向被擋（常是牆角）：先只走其中一個分量（轉 45°），比轉 90° 往反方向繞近得多
          // （實機：入口在右上、塔的牆角擋住，轉 90° 一直往左上繞，在右上 / 左上之間來回）
          detourDirs = want.length === 2 ? [want[detourCw ? 0 : 1]!] : want.map((d) => TURN[detourCw ? 'cw' : 'ccw'][d]);
          detourUntil = t + DETOUR_MS * detourStreak;
          detoursSinceAnchor++;
          log?.info(`${activity}: 卡住，往側邊繞`, detourDirs);
          want = detourDirs;
        }
      }
      if (activity === 'dodge' && !dodging) state.dodges++;
      dodging = activity === 'dodge';
      if (activity === 'target' && state.activity !== 'target') log?.info('target: 前往指示器目標');
      state.activity = activity;

      for (const d of DIRS) {
        if (want.includes(d)) keyboard.down(d);
        else keyboard.up(d);
      }
      state.dirs = want;

      // 遊戲「隨機選擇」開著：完全不按「1」（使用者要求外掛不自己選卡；升級視窗改勾視窗底部的［隨機選擇］）
      if (!deps.autoPickWanted?.() && t - lastPick >= config.pickIntervalMs) {
        lastPick = t;
        state.picks++;
        void keyboard.tap('pick1');
      }
    },
  };
}
