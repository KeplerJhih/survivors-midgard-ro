import type { Dir } from '../movement/directions';
import { dodge, type DangerProbes } from '../vision/danger';

export type Activity = 'patrol' | 'portal' | 'target' | 'object' | 'enter' | 'dodge' | 'retreat' | 'kite' | 'melee' | 'chase' | 'flee';

/** 本 tick 的感知結果（由 bot.ts 依節流取樣得來） */
export interface Perception {
  /** 走向返回地圖/城鎮傳送門的方向 */
  portal: Dir[] | null;
  /** 走向指示器目標的方向 */
  target: Dir[] | null;
  /** 走向畫面內物件（木箱/鐵箱）的方向 */
  object?: Dir[] | null;
  /** 遠離催眠師螺旋的方向 */
  flee: Dir[] | null;
  danger: DangerProbes | null;
  lowHp: boolean;
  boss: boolean;
  /** 遊戲時間停住（且無視窗）：MVP 入口傳送門開著，等角色走進去 */
  frozen?: boolean;
  /** 時間停住時走向粉紫光圈（入口傳送門）的方向 */
  approach?: Dir[] | null;
  /** 首領戰的距離控制（有值就取代大圈風箏）：chase＝離首領太遠、走回去；melee＝近戰貼在旁邊小圈移動 */
  bossMove?: { kind: 'chase' | 'melee'; dirs: Dir[] } | null;
}

export interface Patterns {
  patrol: Dir[];
  retreat: Dir[];
  kite: Dir[];
}

export interface Decision {
  activity: Activity;
  want: Dir[];
}

/**
 * 移動決策（純函式）。優先順序：
 * 1. 傳送門（出口/城鎮）
 * 2. 時間停住（MVP 入口開著）且非首領戰：走向粉紫光圈（入口），看不到就一般走位掃；不追目標、不逃螺旋
 * 3. 指示器目標，其次畫面內物件（低血量、首領戰時都不追）
 * 3. 基本走位：低血量 → 大圈撤退；首領戰 → 大圈風箏（離首領太遠先走回去；近戰：貼近首領、旁邊小圈）；否則一般走位
 * 4. 催眠師螺旋太近 → 反方向逃（傳送門導航時不理）
 * 5. 紅色預警框 → 最後修正成安全方向
 */
export function decide(p: Perception, pat: Patterns): Decision {
  let activity: Activity;
  let want: Dir[];
  // 低血量時撤退優先（實機：巢穴內 HP 0.25 仍在找入口光、衝進首領攻擊範圍）
  const entering = !!p.frozen && !p.boss && !p.lowHp;
  if (p.portal) {
    activity = 'portal';
    want = p.portal;
  } else if (entering) {
    activity = p.approach ? 'enter' : 'patrol';
    want = p.approach ?? pat.patrol;
  } else if (p.target && !p.lowHp && !p.boss) {
    activity = 'target';
    want = p.target;
  } else if (p.object && !p.lowHp && !p.boss) {
    activity = 'object';
    want = p.object;
  } else if (p.lowHp) {
    activity = 'retreat';
    want = pat.retreat;
  } else if (p.boss && p.bossMove) {
    activity = p.bossMove.kind;
    want = p.bossMove.dirs;
  } else if (p.boss) {
    activity = 'kite';
    want = pat.kite;
  } else {
    activity = 'patrol';
    want = pat.patrol;
  }
  if (!p.portal && !entering && p.flee) {
    activity = 'flee';
    want = p.flee;
  }
  // 入口開著（時間停住、沒首領）：怪物都停住、不會有預警框 → 紅色只會是地板（實機 Cursed Abbey 紅地毯：
  // 一直判成要閃避，往入口的方向被蓋掉，卡在入口前好幾分鐘）
  const safer = p.danger && !entering ? dodge(p.danger, want) : null;
  if (safer) {
    activity = 'dodge';
    want = safer;
  }
  return { activity, want };
}
