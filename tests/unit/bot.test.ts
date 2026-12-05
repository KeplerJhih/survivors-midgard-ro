import { describe, expect, it } from 'vitest';
import { createBot } from '@/core/bot/bot';
import { createKeyboard } from '@/core/input/keyboard';
import { DEFAULT_SETTINGS, type BotConfig, type KarmaRoute } from '@/core/settings';
import type { PortalScan } from '@/core/vision/portal';

function setup(overrides: Partial<BotConfig> = {}, scan?: () => PortalScan | null) {
  let t = 0;
  const sent: string[] = [];
  const target = new EventTarget();
  for (const type of ['keydown', 'keyup']) {
    target.addEventListener(type, (e) => sent.push(`${type}:${(e as KeyboardEvent).code}`));
  }
  const keyboard = createKeyboard(target, { sleep: async () => {} });
  const cfg: BotConfig = { ...DEFAULT_SETTINGS.bot, mode: 'circle', ...overrides };
  const bot = createBot(cfg, { keyboard, now: () => t, scanPortals: scan });
  const heldDirs = () => [...keyboard.held()].filter((k) => k !== 'pick1');
  return { bot, keyboard, heldDirs, sent, advance: (ms: number) => (t += ms), cfg };
}

describe('bot', () => {
  it('未啟用時不送任何按鍵', () => {
    const { bot, sent } = setup({ enabled: false });
    bot.tick();
    expect(sent).toEqual([]);
    expect(bot.state.running).toBe(false);
  });

  it('啟用後按住走位方向，並送 1 選卡', () => {
    const { bot, heldDirs } = setup({ enabled: true, mode: 'circle', circlePeriodMs: 8000 });
    bot.tick();
    expect(heldDirs()).toEqual(['right']);
    expect(bot.state.picks).toBe(1);
  });

  it('方向改變時放開舊鍵、按下新鍵', () => {
    const { bot, heldDirs, advance } = setup({ enabled: true, circlePeriodMs: 8000 });
    bot.tick();
    advance(2000); // 1/4 圈 → 上
    bot.tick();
    expect(heldDirs()).toEqual(['up']);
  });

  it('選卡依間隔送，不會每個 tick 都送', () => {
    const { bot, advance } = setup({ enabled: true, pickIntervalMs: 1500 });
    for (let i = 0; i < 30; i++) {
      bot.tick();
      advance(100);
    }
    expect(bot.state.picks).toBe(2); // t=0, t=1500
  });

  it('停用時放開所有按鍵', () => {
    const { bot, keyboard, cfg } = setup({ enabled: true });
    bot.tick();
    expect(keyboard.held().size).toBeGreaterThan(0);
    bot.update({ ...cfg, enabled: false });
    expect(keyboard.held().size).toBe(0);
  });

  it('確認看到返回地圖傳送門後改為朝它走，消失後回到原本走位', () => {
    let exit: PortalScan['exit'] = { count: 30, x: 0, y: 0.3, w: 0.05, h: 0.05 }; // 正下方
    const { bot, heldDirs, advance } = setup({ enabled: true, circlePeriodMs: 8000 }, () => ({ exit, danger: null }));
    for (let i = 0; i < 3; i++) {
      bot.tick();
      advance(250);
    }
    expect(bot.state.activity).toBe('portal');
    expect(heldDirs()).toEqual(['down']);

    exit = null;
    for (let i = 0; i < 6; i++) {
      bot.tick();
      advance(250);
    }
    expect(bot.state.activity).toBe('patrol');
  });

  it('portalSeek 關閉時不掃描畫面', () => {
    let calls = 0;
    const { bot } = setup({ enabled: true, portalSeek: false }, () => (calls++, null));
    bot.tick();
    expect(calls).toBe(0);
  });

  it('停在需要點擊的畫面時：放開方向鍵並點擊', async () => {
    let t = 0;
    const taps: [number, number][] = [];
    const target = new EventTarget();
    const keyboard = createKeyboard(target, { sleep: async () => {} });
    const bot = createBot(
      { ...DEFAULT_SETTINGS.bot, enabled: true, mode: 'circle' },
      {
        keyboard,
        now: () => t,
        detectScreen: () => ({ kind: 'result', x: 0.4, y: 0.95 }),
        pointer: { tap: async (x, y) => void taps.push([x, y]) },
      },
    );
    bot.tick();
    expect(bot.state.activity).not.toBe('screen'); // 單次偵測不停下
    t += 500;
    bot.tick();
    expect(bot.state.activity).toBe('screen');
    expect([...keyboard.held()].filter((k) => k !== 'pick1')).toEqual([]);
    expect(taps).toEqual([[0.4, 0.95]]);
  });

  it('低血量：不追指示器目標、改大圈移動', () => {
    let t = 0;
    let fill = 20;
    const target = new EventTarget();
    const keyboard = createKeyboard(target, { sleep: async () => {} });
    const bot = createBot(
      { ...DEFAULT_SETTINGS.bot, enabled: true, mode: 'circle' },
      {
        keyboard,
        now: () => t,
        readHp: () => ({ fill, low: fill < 5 }),
        findIndicators: () => [{ kind: 'target', x: 0, y: -0.3, icon: [255, 218, 112], size: 0.04 }], // 寶箱圓盤（比入口大圓盤 LARGE_DISC 小）
      },
    );
    bot.tick();
    t += 500;
    bot.tick();
    expect(bot.state.activity).toBe('target');

    fill = 4; // 變紅
    t += 500;
    bot.tick();
    expect(bot.state.activity).toBe('retreat');
    expect(bot.state.hp).toBeCloseTo(0.2);

    // 遲滯：回到 0.6（> 門檻 0.5、< 0.7）仍撤退；0.75 才恢復
    fill = 12;
    t += 500;
    bot.tick();
    expect(bot.state.activity).toBe('retreat');
    fill = 15;
    t += 500;
    bot.tick();
    expect(bot.state.activity).toBe('retreat'); // 一筆回升不算，要連續 3 秒
    fill = 11; // 讀數跳回 0.55 → 重新計時
    t += 500;
    bot.tick();
    fill = 15;
    for (let i = 0; i < 5; i++) {
      t += 500;
      bot.tick();
      expect(bot.state.activity).toBe('retreat');
    }
    t += 1000;
    bot.tick();
    expect(bot.state.activity).toBe('target');
  });

  it('首領戰：不追目標、改大圈風箏', () => {
    let t = 0;
    const keyboard = createKeyboard(new EventTarget(), { sleep: async () => {} });
    const bot = createBot(
      { ...DEFAULT_SETTINGS.bot, enabled: true, mode: 'circle' },
      {
        keyboard,
        now: () => t,
        readHp: () => ({ fill: 20, low: false }),
        bossBar: () => 0.003,
        findIndicators: () => [{ kind: 'target', x: 0, y: -0.3, icon: [255, 218, 112], size: 0.05 }],
      },
    );
    bot.tick();
    t += 500;
    bot.tick();
    expect(bot.state.boss).toBe(true);
    expect(bot.state.activity).toBe('kite');
  });
});


describe('首領血條久不下降 → 依小地圖走向首領', () => {
  it('校正後往首領點走（activity target）', () => {
    let t = 0;
    const keyboard = createKeyboard(new EventTarget(), { sleep: async () => {} });
    // 對應：按右 → 小地圖 +x、按上 → 小地圖 -y（一般地圖方向）；玩家依按住方向移動
    let p = { x: 100, y: 100 };
    let held: string[] = [];
    const bot = createBot(
      { ...DEFAULT_SETTINGS.bot, enabled: true, mode: 'flower' },
      {
        keyboard,
        now: () => t,
        bossBar: () => 0.003,
        readMinimap: () => ({ player: { ...p }, boss: { x: -500, y: 100 } }),
      },
    );
    for (; t < 40000; t += 100) {
      bot.tick();
      held = bot.state.dirs;
      // 斜向正規化（遊戲裡斜走不會比較快）
      const hx = (held.includes('right') ? 1 : 0) - (held.includes('left') ? 1 : 0);
      const hy = (held.includes('up') ? 1 : 0) - (held.includes('down') ? 1 : 0);
      const hn = Math.hypot(hx, hy) || 1;
      p = { x: p.x + (hx / hn) * 0.3, y: p.y - (hy / hn) * 0.3 };
    }
    expect(bot.state.activity).toBe('target');
    expect(bot.state.dirs).toEqual(['left']);
  });
});

describe('首領戰距離：依小地圖拉回首領附近', () => {
  // 先一般走位 30 秒學方向（按右 → 小地圖 +x、按上 → -y），再進首領戰（血條持續下降）
  const fight = (bossRange: 'far' | 'melee') => {
    let t = 0;
    let p = { x: 100, y: 100 };
    let boss: { x: number; y: number } | null = null;
    let bar = 0;
    const keyboard = createKeyboard(new EventTarget(), { sleep: async () => {} });
    const bot = createBot(
      { ...DEFAULT_SETTINGS.bot, enabled: true, mode: 'flower', bossRange },
      { keyboard, now: () => t, bossBar: () => bar, readMinimap: () => ({ player: { ...p }, boss: boss && { ...boss } }) },
    );
    const run = (ms: number, move = true) => {
      for (let e = 0; e < ms; e += 100) {
        t += 100;
        if (boss) bar = Math.max(0.0001, bar - 0.00001);
        bot.tick();
        const held = bot.state.dirs;
        const hx = (held.includes('right') ? 1 : 0) - (held.includes('left') ? 1 : 0);
        const hy = (held.includes('up') ? 1 : 0) - (held.includes('down') ? 1 : 0);
        const hn = Math.hypot(hx, hy) || 1;
        if (move) p = { x: p.x + (hx / hn) * 0.3, y: p.y - (hy / hn) * 0.3 };
      }
    };
    run(30000);
    const startBoss = (dx: number) => {
      boss = { x: p.x + dx, y: p.y };
      bar = 0.5;
    };
    return { bot, run, startBoss, setBoss: (dx: number) => (boss = { x: p.x + dx, y: p.y }) };
  };

  it('近戰：首領在遠處 → 走過去（chase）；貼到旁邊 → 原地小圈（melee），不繞大圈', () => {
    const { bot, run, startBoss, setBoss } = fight('melee');
    startBoss(-40);
    run(2000, false);
    expect(bot.state.boss).toBe(true);
    expect(bot.state.activity).toBe('chase');
    expect(bot.state.dirs).toContain('left');
    setBoss(-1);
    run(1000, false);
    expect(bot.state.activity).toBe('melee');
  });

  it('近戰：小地圖看不到首領紅點 → 原地小圈（melee），不繞大圈風箏', () => {
    let t = 0;
    let bar = 0.5;
    const keyboard = createKeyboard(new EventTarget(), { sleep: async () => {} });
    const bot = createBot(
      { ...DEFAULT_SETTINGS.bot, enabled: true, bossRange: 'melee' },
      { keyboard, now: () => t, bossBar: () => bar, readMinimap: () => ({ player: { x: 100, y: 100 }, boss: null }) },
    );
    for (; t < 3000; t += 100) (bar -= 0.00001), bot.tick();
    expect(bot.state.boss).toBe(true);
    expect(bot.state.activity).toBe('melee');
    expect(bot.state.bossNav).toEqual({ dot: false, cal: false, d: null });
  });

  it('遠距：在射程內照常大圈風箏；繞太遠（超過 10px）→ 走回去，回到 6px 內再風箏', () => {
    const { bot, run, startBoss, setBoss } = fight('far');
    startBoss(-5);
    run(2000, false);
    expect(bot.state.boss).toBe(true);
    expect(bot.state.activity).toBe('kite');
    setBoss(-30);
    run(1000, false);
    expect(bot.state.activity).toBe('chase');
    expect(bot.state.dirs).toContain('left');
    setBoss(-8); // 還沒回到 6px 內 → 繼續走回去（遲滯）
    run(1000, false);
    expect(bot.state.activity).toBe('chase');
    setBoss(-3);
    run(1000, false);
    expect(bot.state.activity).toBe('kite');
  });
});

describe('畫面上看得到 MVP 入口名稱 → 就算時鐘讀成沒停也走過去', () => {
  it('亮色地圖時鐘讀錯（一直在跳）＋入口名稱在畫面左邊 → 走向入口（實機 Ice Cave「傳送門：Ktullanux」就在畫面上卻一直撿東西 / 走位）', () => {
    let t = 0;
    let digit = 0;
    const glyph = () => Uint8Array.from({ length: 300 }, (_, i) => ((i * 7 + digit * 13) % 5 === 0 ? 1 : 0));
    const keyboard = createKeyboard(new EventTarget(), { sleep: async () => {} });
    let label: { x: number; y: number } | null = null;
    const bot = createBot(
      { ...DEFAULT_SETTINGS.bot, enabled: true, mode: 'flower' },
      {
        keyboard,
        now: () => t,
        clockGlyph: () => (digit++, glyph()),
        portalLabel: () => label,
      },
    );
    for (; t < 20000; t += 100) {
      if (t === 10000) label = { x: -0.3, y: 0 };
      bot.tick();
    }
    expect(bot.state.activity).toBe('enter');
    expect(bot.state.enterSrc).toBe('label');
    expect(bot.state.dirs).toEqual(['left']);
  });
});

describe('入口開著、地圖上有血條不動的小首領 → 走入口，不在原地風箏', () => {
  it('時間停住＋首領血條 15 秒沒下降＋入口指示器在畫面邊緣 → 跟指示器走（實機 Clock Tower：Ancient Mummy 血條 69% 不動，入口開著卻一直風箏）', () => {
    let t = 0;
    const glyph = () => Uint8Array.from({ length: 300 }, (_, i) => (i % 5 === 0 ? 1 : 0));
    const keyboard = createKeyboard(new EventTarget(), { sleep: async () => {} });
    const bot = createBot(
      { ...DEFAULT_SETTINGS.bot, enabled: true, mode: 'circle' },
      {
        keyboard,
        now: () => t,
        clockGlyph: () => glyph(), // 時鐘停住＝入口開著
        bossBar: () => 0.003, // 小首領血條一直不動
        findIndicators: () => [{ kind: 'target', x: 0, y: 0.45, icon: [200, 120, 255], size: 0.06 }], // 入口指示大圓盤在下方邊緣
      },
    );
    for (; t < 25000; t += 250) bot.tick();
    expect(bot.state.activity).toBe('enter');
    expect(bot.state.dirs).toEqual(['down']);
  });
});

describe('入口開著、畫面邊緣同時有 MVP 頭像圓盤與任務「!」圓盤', () => {
  it('只追有頭像的入口圓盤；頭像圓盤閃掉一兩筆時不改追任務圓盤（實機 崑崙地下城：上下來回切、3 分鐘走不到入口）', () => {
    let t = 0;
    let faceVisible = true;
    let digit = 0;
    let ticking = true;
    const glyph = () => Uint8Array.from({ length: 300 }, (_, i) => ((i * 7 + digit * 13) % 5 === 0 ? 1 : 0));
    const keyboard = createKeyboard(new EventTarget(), { sleep: async () => {} });
    const bot = createBot(
      { ...DEFAULT_SETTINGS.bot, enabled: true, mode: 'circle' },
      {
        keyboard,
        now: () => t,
        clockGlyph: () => {
          if (ticking) digit++;
          return glyph();
        },
        findIndicators: () => [
          // 任務「!」圓盤在右下、比較近
          { kind: 'target', x: 0.29, y: 0.27, icon: [200, 200, 200], size: 0.06 },
          ...(faceVisible ? [{ kind: 'target' as const, x: -0.05, y: -0.4, icon: [0, 0, 0] as [number, number, number], size: 0.07, face: true }] : []),
        ],
      },
    );
    for (; t < 4000; t += 250) bot.tick(); // 時鐘在走
    ticking = false; // 停住＝入口開著
    for (; t < 12000; t += 250) bot.tick();
    expect(bot.state.activity).toBe('enter');
    expect(bot.state.dirs).toEqual(['up']);
    faceVisible = false; // 頭像圓盤閃掉
    for (let e = 0; e < 1500; e += 250) (t += 250), bot.tick();
    expect(bot.state.dirs).toEqual(['up']);
  });
});

describe('入口開著：畫面邊緣的頭像圓盤與小地圖入口標記方向相反', () => {
  it('改依小地圖走向入口（實機 天津地下城：跟著左上的頭像圓盤走，入口其實在右下，繞 3 分鐘）', () => {
    let t = 0;
    let digit = 0;
    let ticking = true;
    let p = { x: 100, y: 100 };
    let portal: { x: number; y: number } | null = null;
    const glyph = () => Uint8Array.from({ length: 300 }, (_, i) => ((i * 7 + digit * 13) % 5 === 0 ? 1 : 0));
    const keyboard = createKeyboard(new EventTarget(), { sleep: async () => {} });
    const bot = createBot(
      { ...DEFAULT_SETTINGS.bot, enabled: true, mode: 'circle' },
      {
        keyboard,
        now: () => t,
        clockGlyph: () => {
          if (ticking) digit++;
          return glyph();
        },
        // 頭像圓盤在上方（不是這個入口）
        findIndicators: () =>
          ticking ? [] : [{ kind: 'target' as const, x: 0, y: -0.4, icon: [0, 0, 0] as [number, number, number], size: 0.07, face: true }],
        readMinimap: () => ({ player: { ...p }, boss: null, portal: portal && { ...portal } }),
      },
    );
    const step = () => {
      bot.tick();
      const held = bot.state.dirs;
      const hx = (held.includes('right') ? 1 : 0) - (held.includes('left') ? 1 : 0);
      const hy = (held.includes('up') ? 1 : 0) - (held.includes('down') ? 1 : 0);
      const hn = Math.hypot(hx, hy) || 1;
      // 按右 → 小地圖 +x、按上 → 小地圖 -y
      p = { x: p.x + (hx / hn) * 0.3, y: p.y - (hy / hn) * 0.3 };
    };
    for (; t < 40000; t += 100) step(); // 時鐘在走：一般走位、學方向
    ticking = false; // 停住＝入口開著；入口在小地圖上玩家正下方（畫面往下）
    portal = { x: p.x, y: p.y + 40 };
    for (const end = t + 8000; t < end; t += 100) step();
    expect(bot.state.activity).toBe('enter');
    expect(bot.state.enterSrc).toBe('mm');
    expect(bot.state.dirs).toContain('down');
    expect(bot.state.dirs).not.toContain('up');
  });
});

describe('MVP 巢穴：勝利後走淡藍出口，不走金色因果路線', () => {
  it('時間停住期間打過首領 → 改用出口方向；沒打過首領（入口）→ 用入口光方向', () => {
    let t = 0;
    let bar = 0;
    let digit = 0;
    let frozenClock = false;
    const glyph = () => Uint8Array.from({ length: 300 }, (_, i) => ((i * 7 + digit * 13) % 5 === 0 ? 1 : 0));
    const keyboard = createKeyboard(new EventTarget(), { sleep: async () => {} });
    const bot = createBot(
      { ...DEFAULT_SETTINGS.bot, enabled: true, karmaRoute: 'off', mode: 'circle' },
      {
        keyboard,
        now: () => t,
        clockGlyph: () => {
          if (!frozenClock) digit++;
          return glyph();
        },
        bossBar: () => bar,
        approachSwirl: () => ['left'],
        approachExit: () => ['right'],
      },
    );
    const run = (ms: number) => {
      for (let e = 0; e < ms; e += 250) (t += 250), bot.tick();
    };
    run(4000); // 時鐘在走
    frozenClock = true;
    run(5000); // 停住（入口開著）
    expect(bot.state.frozen).toBe(true);
    expect(bot.state.activity).toBe('enter');
    expect(bot.state.dirs).toEqual(['left']);
    bar = 0.003;
    for (let i = 0; i < 20; i++) (bar -= 0.0001), run(500); // 巢穴內首領戰（血條持續下降）
    expect(bot.state.boss).toBe(true);
    bar = 0; // 擊敗
    run(3000);
    expect(bot.state.boss).toBe(false);
    expect(bot.state.activity).toBe('enter');
    expect(bot.state.dirs).toEqual(['right']);
    // 無盡模式：勝利後巢穴內時鐘恢復走動，仍在 30 秒內找出口
    frozenClock = false;
    run(8000);
    expect(bot.state.frozen).toBe(false);
    expect(bot.state.activity).toBe('enter');
    expect(bot.state.dirs).toEqual(['right']);
    run(25000); // 超過時限 → 回到一般走位
    expect(bot.state.activity).not.toBe('enter');
  });

  it('勝利後找出口期間低血量 → 撤退優先', () => {
    let t = 0;
    let bar = 0;
    let digit = 0;
    let frozenClock = false;
    let fill = 20;
    const glyph = () => Uint8Array.from({ length: 300 }, (_, i) => ((i * 7 + digit * 13) % 5 === 0 ? 1 : 0));
    const keyboard = createKeyboard(new EventTarget(), { sleep: async () => {} });
    const bot = createBot(
      { ...DEFAULT_SETTINGS.bot, enabled: true, mode: 'circle' },
      {
        keyboard,
        now: () => t,
        clockGlyph: () => {
          if (!frozenClock) digit++;
          return glyph();
        },
        bossBar: () => bar,
        readHp: () => ({ fill, low: false }),
        approachExit: () => ['right'],
      },
    );
    const run = (ms: number) => {
      for (let e = 0; e < ms; e += 250) (t += 250), bot.tick();
    };
    run(4000);
    frozenClock = true;
    run(5000);
    bar = 0.003;
    for (let i = 0; i < 10; i++) (bar -= 0.0001), run(500);
    bar = 0;
    run(2000);
    expect(bot.state.activity).toBe('enter');
    frozenClock = false; // 回到地圖、時鐘恢復（仍在 30 秒出口時限內）
    fill = 3; // 15%
    run(2000);
    expect(bot.state.activity).toBe('retreat');
  });
});

describe('視窗辨識失敗的備援（與畫面大小無關）', () => {
  const frame = (v: number) => ({ width: 4, height: 4, data: new Uint8ClampedArray(64).fill(v) });

  it('城鎮：HP 條 180 秒以上讀不到 → 不點「視窗」（Prontera 石板地被當成結算頁，點到扭蛋機旁）', () => {
    let t = 0;
    const taps: [number, number][] = [];
    const keyboard = createKeyboard(new EventTarget(), { sleep: async () => {} });
    const bot = createBot(
      { ...DEFAULT_SETTINGS.bot, enabled: true },
      {
        keyboard,
        now: () => t,
        readHp: () => null,
        detectScreen: () => ({ kind: 'result', x: 0.2, y: 0.91 }),
        pointer: { tap: async (x, y) => void taps.push([x, y]) },
      },
    );
    for (; t < 1000; t += 250) bot.tick(); // 剛開外掛（可能停在蓋住 HUD 的視窗上）→ 照常點
    expect(taps.length).toBeGreaterThan(0);
    taps.length = 0;
    for (t = 181000; t < 190000; t += 250) bot.tick(); // 180 秒都沒看到 HUD＝城鎮 → 不點
    expect(taps).toEqual([]);
    expect(bot.state.activity).not.toBe('screen');
  });

  it('城鎮主選單（角色選擇）：不點也不按 Enter（實機：點了 OK 換成別的職業開新局）', () => {
    let t = 0;
    const taps: [number, number][] = [];
    const keys: string[] = [];
    const target = new EventTarget();
    target.addEventListener('keydown', (e) => keys.push((e as KeyboardEvent).code));
    const keyboard = createKeyboard(target, { sleep: async () => {} });
    const bot = createBot(
      { ...DEFAULT_SETTINGS.bot, enabled: true },
      {
        keyboard,
        now: () => t,
        readHp: () => null,
        detectScreen: () => ({ kind: 'hub', x: 0.5, y: 0.5 }),
        pointer: { tap: async (x, y) => void taps.push([x, y]) },
      },
    );
    for (; t < 60000; t += 250) bot.tick();
    expect(taps).toEqual([]);
    // 方向鍵也不能按：角色選擇頁的左右鍵會換選中的角色（實機：外掛一啟動就按了 right，Ninja 變成亮著 Thief）
    expect(keys).toEqual([]);
  });

  it('HP 讀數失效但小地圖還在（對局中）→ 照常點視窗', () => {
    let t = 0;
    const taps: [number, number][] = [];
    const keyboard = createKeyboard(new EventTarget(), { sleep: async () => {} });
    const bot = createBot(
      { ...DEFAULT_SETTINGS.bot, enabled: true },
      {
        keyboard,
        now: () => t,
        readHp: () => null,
        readMinimap: () => ({ player: { x: 50, y: 50 }, boss: null }),
        detectScreen: () => ({ kind: 'modal', x: 0.5, y: 0.7 }),
        pointer: { tap: async (x, y) => void taps.push([x, y]) },
      },
    );
    for (; t < 70000; t += 250) bot.tick();
    expect(taps.length).toBeGreaterThan(0);
  });

  it('HP 條還讀得到時的「結算頁」是誤判（巢穴淺色地面）→ 不點；HUD 消失後才點', () => {
    let t = 0;
    let hud = true;
    const taps: [number, number][] = [];
    const keyboard = createKeyboard(new EventTarget(), { sleep: async () => {} });
    const bot = createBot(
      { ...DEFAULT_SETTINGS.bot, enabled: true },
      {
        keyboard,
        now: () => t,
        readHp: () => (hud ? { fill: 20, low: false } : null),
        detectScreen: () => ({ kind: 'result', x: 0.556, y: 0.964 }),
        pointer: { tap: async (x, y) => void taps.push([x, y]) },
      },
    );
    for (; t < 10000; t += 250) bot.tick();
    expect(taps).toEqual([]);
    hud = false; // 真的結算頁蓋住 HUD
    for (; t < 15000; t += 250) bot.tick();
    expect(taps.length).toBeGreaterThan(0);
  });

  it('同一個視窗點 3 次還在 → 與點擊交替按 Enter', async () => {
    let t = 0;
    const order: string[] = [];
    const target = new EventTarget();
    target.addEventListener('keydown', (e) => (e as KeyboardEvent).code === 'Enter' && order.push('enter'));
    const keyboard = createKeyboard(target, { sleep: async () => {} });
    const bot = createBot(
      { ...DEFAULT_SETTINGS.bot, enabled: true },
      {
        keyboard,
        now: () => t,
        detectScreen: () => ({ kind: 'modal', x: 0.5, y: 0.7 }),
        pointer: { tap: async () => void order.push('tap') },
      },
    );
    for (; t < 20000; t += 250) {
      bot.tick();
      await new Promise((r) => setTimeout(r, 0)); // 讓按鍵放開
    }
    expect(order.slice(0, 6)).toEqual(['tap', 'tap', 'tap', 'enter', 'tap', 'enter']);
  });

  const jobSetup = (jobChange: boolean) => {
    let t = 0;
    const taps: [number, number][] = [];
    const sent: string[] = [];
    const target = new EventTarget();
    target.addEventListener('keydown', (e) => sent.push((e as KeyboardEvent).code));
    const keyboard = createKeyboard(target, { sleep: async () => {} });
    const bot = createBot(
      { ...DEFAULT_SETTINGS.bot, enabled: true, jobChange },
      { keyboard, now: () => t, detectScreen: () => ({ kind: 'job', x: 0.37, y: 0.5 }), pointer: { tap: async (x, y) => void taps.push([x, y]) } },
    );
    for (; t < 20000; t += 250) bot.tick();
    return { bot, taps, sent };
  };

  it('轉職視窗：外掛處理轉職（預設）→ 點職業卡', () => {
    expect(jobSetup(true).taps.length).toBeGreaterThan(0);
  });

  it('轉職視窗：外掛不處理轉職 → 不點、不按 Enter、不移動（交給遊戲自動轉職或玩家）', () => {
    const { bot, taps, sent } = jobSetup(false);
    expect(taps).toEqual([]);
    expect(sent).not.toContain('Enter');
    expect(bot.state.dirs).toEqual([]);
    expect(bot.state.lastScreen).toBe('job');
  });

  it('腐化寶箱點不掉也不按 Enter（預設焦點是 Hel）', () => {
    let t = 0;
    const sent: string[] = [];
    const target = new EventTarget();
    target.addEventListener('keydown', (e) => sent.push((e as KeyboardEvent).code));
    const keyboard = createKeyboard(target, { sleep: async () => {} });
    const bot = createBot(
      { ...DEFAULT_SETTINGS.bot, enabled: true, karmaRoute: 'off' },
      { keyboard, now: () => t, detectScreen: () => ({ kind: 'corrupt', x: 0.7, y: 0.8 }), pointer: { tap: async () => {} } },
    );
    for (; t < 20000; t += 250) bot.tick();
    expect(sent).not.toContain('Enter');
  });

  const stillSetup = (clockRuns: boolean) => {
    let t = 0;
    let digit = 0;
    let frozenGame = false;
    const sent: string[] = [];
    const target = new EventTarget();
    target.addEventListener('keydown', (e) => sent.push((e as KeyboardEvent).code));
    const keyboard = createKeyboard(target, { sleep: async () => {} });
    const glyph = () => Uint8Array.from({ length: 300 }, (_, i) => ((i * 7 + digit * 13) % 5 === 0 ? 1 : 0));
    const bot = createBot(
      { ...DEFAULT_SETTINGS.bot, enabled: true },
      {
        keyboard,
        now: () => t,
        detectScreen: () => null,
        pointer: { tap: async () => {} },
        readHp: () => ({ fill: 20, low: false }),
        clockGlyph: () => {
          if (clockRuns && !frozenGame) digit++;
          return glyph();
        },
        stillFrame: () => frame(frozenGame ? 50 : (t / 250) % 2 ? 0 : 200),
      },
    );
    const run = (ms: number) => {
      for (let e = 0; e < ms; e += 250) (t += 250), bot.tick();
    };
    return { bot, sent, run, pause: () => (frozenGame = true) };
  };

  it('對局中跳出辨識不到的視窗（畫面整個靜止）→ 4 秒後按 Enter', () => {
    const { sent, run, pause } = stillSetup(true);
    run(5000);
    expect(sent).not.toContain('Enter');
    pause();
    run(3000);
    expect(sent).not.toContain('Enter');
    run(3000);
    expect(sent).toContain('Enter');
  });

  it('不在對局中（時鐘沒走過，例如城鎮）畫面靜止不按 Enter', () => {
    const { sent, run, pause } = stillSetup(false);
    pause();
    run(15000);
    expect(sent).not.toContain('Enter');
  });

  it('升級三張普通卡（判成初始技能）不會每次都觸發設定同步', () => {
    let t = 0;
    let requests = 0;
    let show = true;
    const keyboard = createKeyboard(new EventTarget(), { sleep: async () => {} });
    const bot = createBot(
      { ...DEFAULT_SETTINGS.bot, enabled: true },
      {
        keyboard,
        now: () => t,
        detectScreen: () => (show ? { kind: 'start-skill', x: 0.3, y: 0.5 } : null),
        pointer: { tap: async () => {} },
        gameSync: { request: () => void requests++, tick: () => false, busy: false } as never,
      },
    );
    for (let i = 0; i < 5; i++) {
      show = true;
      for (let e = 0; e < 2000; e += 250) (t += 250), bot.tick();
      show = false;
      for (let e = 0; e < 10000; e += 250) (t += 250), bot.tick();
    }
    expect(requests).toBe(1);
  });
});

describe('走向傳送門撞牆', () => {
  it('斜向被擋（牆角）→ 先只走其中一個分量（轉 45°），不轉 90° 往反方向繞', () => {
    let t = 0;
    let digit = 0;
    let frozenClock = false;
    const keyboard = createKeyboard(new EventTarget(), { sleep: async () => {} });
    const glyph = () => Uint8Array.from({ length: 300 }, (_, i) => ((i * 7 + digit * 13) % 5 === 0 ? 1 : 0));
    let moving = true;
    const bot = createBot(
      { ...DEFAULT_SETTINGS.bot, enabled: true },
      {
        keyboard,
        now: () => t,
        detectScreen: () => null,
        pointer: { tap: async () => {} },
        clockGlyph: () => {
          if (!frozenClock) digit++;
          return glyph();
        },
        approachSwirl: () => ['up', 'right'],
        stillFrame: () => ({ width: 4, height: 4, data: new Uint8ClampedArray(64).fill(moving ? (Math.floor(t / 1000) % 2 ? 0 : 200) : 50) }),
      },
    );
    const run = (ms: number) => {
      for (let e = 0; e < ms; e += 250) (t += 250), bot.tick();
    };
    run(5000);
    frozenClock = true;
    run(6000);
    moving = false;
    const seen = new Set<string>();
    for (let e = 0; e < 8000; e += 250) (t += 250), bot.tick(), seen.add([...bot.state.dirs].sort().join('+'));
    seen.delete('right+up');
    expect([...seen].every((d) => d === 'up' || d === 'right')).toBe(true);
    expect(seen.size).toBeGreaterThan(0);
  });

  it('繞路也撞牆（樹籬迷宮）→ 每段繞完仍會回頭試原方向，且連續卡住時同一側越繞越久、不上下來回', () => {
    let t = 0;
    let digit = 0;
    let frozenClock = false;
    const keyboard = createKeyboard(new EventTarget(), { sleep: async () => {} });
    const glyph = () => Uint8Array.from({ length: 300 }, (_, i) => ((i * 7 + digit * 13) % 5 === 0 ? 1 : 0));
    let moving = true;
    const bot = createBot(
      { ...DEFAULT_SETTINGS.bot, enabled: true },
      {
        keyboard,
        now: () => t,
        detectScreen: () => null,
        pointer: { tap: async () => {} },
        clockGlyph: () => {
          if (!frozenClock) digit++;
          return glyph();
        },
        approachSwirl: () => ['left'],
        stillFrame: () => ({ width: 4, height: 4, data: new Uint8ClampedArray(64).fill(moving ? (Math.floor(t / 1000) % 2 ? 0 : 200) : 50) }),
      },
    );
    const run = (ms: number) => {
      for (let e = 0; e < ms; e += 250) (t += 250), bot.tick();
    };
    run(5000);
    frozenClock = true;
    run(6000);
    expect(bot.state.dirs).toEqual(['left']);
    moving = false; // 原方向與繞路方向全都撞牆
    const seq: string[] = [];
    for (let e = 0; e < 12000; e += 250) (t += 250), bot.tick(), seq.push(bot.state.dirs.join(''));
    // 每段繞路之間都有回到原方向（左）
    const runs = seq.reduce<string[]>((a, d) => (a.at(-1) === d ? a : [...a, d]), []);
    for (let i = 1; i < runs.length - 1; i++) if (runs[i] !== 'left') expect([runs[i - 1], runs[i + 1]]).toContain('left');
    // 前幾段繞路都在同一側
    const detours = runs.filter((d) => d !== 'left');
    expect(detours.length).toBeGreaterThanOrEqual(3);
    expect(new Set(detours.slice(0, 3)).size).toBe(1);
  });

  it('時間停住、走向入口光時畫面靜止 → 轉 90° 繞路；入口開著時不按 Enter', () => {
    let t = 0;
    let digit = 0;
    let frozenClock = false;
    const sent: string[] = [];
    const target = new EventTarget();
    target.addEventListener('keydown', (e) => sent.push((e as KeyboardEvent).code));
    const keyboard = createKeyboard(target, { sleep: async () => {} });
    const glyph = () => Uint8Array.from({ length: 300 }, (_, i) => ((i * 7 + digit * 13) % 5 === 0 ? 1 : 0));
    let moving = true;
    const bot = createBot(
      { ...DEFAULT_SETTINGS.bot, enabled: true },
      {
        keyboard,
        now: () => t,
        detectScreen: () => null,
        pointer: { tap: async () => {} },
        clockGlyph: () => {
          if (!frozenClock) digit++;
          return glyph();
        },
        approachSwirl: () => ['up'],
        stillFrame: () => ({ width: 4, height: 4, data: new Uint8ClampedArray(64).fill(moving ? (Math.floor(t / 1000) % 2 ? 0 : 200) : 50) }),
      },
    );
    const run = (ms: number) => {
      for (let e = 0; e < ms; e += 250) (t += 250), bot.tick();
    };
    run(5000);
    frozenClock = true;
    run(6000); // 入口開著、一路往上走
    expect(bot.state.activity).toBe('enter');
    expect(bot.state.dirs).toEqual(['up']);
    moving = false; // 撞牆
    const seen: string[] = [];
    for (let e = 0; e < 4000; e += 250) (t += 250), bot.tick(), seen.push(bot.state.dirs.join(''));
    expect(seen.some((d) => d === 'left' || d === 'right')).toBe(true);
    run(8000);
    expect(sent).not.toContain('Enter');
  });
});

describe('MVP 入口在畫面外', () => {
  it('時間停住、畫面上沒有入口光 → 追邊緣的大圓盤指示器（傳送門）', () => {
    let t = 0;
    let digit = 0;
    let frozenClock = false;
    const keyboard = createKeyboard(new EventTarget(), { sleep: async () => {} });
    const glyph = () => Uint8Array.from({ length: 300 }, (_, i) => ((i * 7 + digit * 13) % 5 === 0 ? 1 : 0));
    const bot = createBot(
      { ...DEFAULT_SETTINGS.bot, enabled: true },
      {
        keyboard,
        now: () => t,
        clockGlyph: () => {
          if (!frozenClock) digit++;
          return glyph();
        },
        approachSwirl: () => null,
        findIndicators: () => [{ kind: 'target', x: 0, y: 0.35, icon: [200, 200, 200], size: 0.06 }],
      },
    );
    const run = (ms: number) => {
      for (let e = 0; e < ms; e += 250) (t += 250), bot.tick();
    };
    run(5000);
    frozenClock = true;
    run(6000);
    expect(bot.state.frozen).toBe(true);
    expect(bot.state.activity).toBe('enter');
    expect(bot.state.dirs).toEqual(['down']);
  });
});

describe('入口開著：畫面中間的大圓盤不是指示圓盤', () => {
  it('大圓盤不在邊緣（inner）→ 不追它，改走入口光（實機 Ant Hell：紅色海星怪被當成指示圓盤，繞 2 分鐘）', () => {
    let t = 0;
    let digit = 0;
    let frozenClock = false;
    const keyboard = createKeyboard(new EventTarget(), { sleep: async () => {} });
    const glyph = () => Uint8Array.from({ length: 300 }, (_, i) => ((i * 7 + digit * 13) % 5 === 0 ? 1 : 0));
    const bot = createBot(
      { ...DEFAULT_SETTINGS.bot, enabled: true },
      {
        keyboard,
        now: () => t,
        clockGlyph: () => {
          if (!frozenClock) digit++;
          return glyph();
        },
        approachSwirl: () => ['up'],
        findIndicators: () => [{ kind: 'target', x: 0, y: 0.25, icon: [181, 138, 111], size: 0.08, inner: true }],
      },
    );
    const run = (ms: number) => {
      for (let e = 0; e < ms; e += 250) (t += 250), bot.tick();
    };
    run(5000);
    frozenClock = true;
    run(6000);
    expect(bot.state.activity).toBe('enter');
    expect(bot.state.dirs).toEqual(['up']);
  });
});

describe('追目標撞牆', () => {
  it('按著方向鍵、小地圖位置 2 秒沒動 → 轉 90° 繞路；有在動就照直走', () => {
    let t = 0;
    let p = { x: 50, y: 50 };
    let wall = false;
    const keyboard = createKeyboard(new EventTarget(), { sleep: async () => {} });
    const bot = createBot(
      { ...DEFAULT_SETTINGS.bot, enabled: true },
      {
        keyboard,
        now: () => t,
        readMinimap: () => ({ player: { ...p }, boss: null }),
        findIndicators: () => [{ kind: 'target', x: 0, y: 0.35, icon: [255, 218, 112], size: 0.04 }], // 寶箱圓盤（比入口大圓盤 LARGE_DISC 小）
      },
    );
    const run = (ms: number) => {
      for (let e = 0; e < ms; e += 250) {
        t += 250;
        bot.tick();
        if (!wall && bot.state.dirs.includes('down')) p = { x: p.x, y: p.y + 1 };
      }
    };
    run(4000);
    expect(bot.state.activity).toBe('target');
    expect(bot.state.dirs).toEqual(['down']);
    wall = true;
    run(2500); // 2 秒沒動 → 第一段繞路（0.9 秒）
    expect(['left', 'right']).toContain(bot.state.dirs[0]);
  });
});

describe('辨識不到的視窗（畫面還在動）', () => {
  const setup = () => {
    let t = 0;
    let digit = 0;
    let clockRuns = true;
    let moves = true;
    let p = { x: 50, y: 50 };
    const sent: string[] = [];
    const target = new EventTarget();
    target.addEventListener('keydown', (e) => sent.push((e as KeyboardEvent).code));
    const keyboard = createKeyboard(target, { sleep: async () => {} });
    const glyph = () => Uint8Array.from({ length: 300 }, (_, i) => ((i * 7 + digit * 13) % 5 === 0 ? 1 : 0));
    const bot = createBot(
      { ...DEFAULT_SETTINGS.bot, enabled: true, mode: 'circle' },
      {
        keyboard,
        now: () => t,
        detectScreen: () => null,
        pointer: { tap: async () => {} },
        readHp: () => ({ fill: 20, low: false }),
        clockGlyph: () => {
          if (clockRuns) digit++;
          return glyph();
        },
        readMinimap: () => ({ player: { ...p }, boss: null }),
      },
    );
    const run = (ms: number) => {
      for (let e = 0; e < ms; e += 250) {
        t += 250;
        bot.tick();
        if (moves) p = { x: p.x + 1, y: p.y };
      }
    };
    return { sent, run, set: (c: boolean, m: boolean) => ((clockRuns = c), (moves = m)) };
  };

  it('時鐘與角色同時停下（視窗暫停）→ 按 Enter', () => {
    const { sent, run, set } = setup();
    run(5000);
    set(false, false);
    run(8000);
    expect(sent).toContain('Enter');
  });

  it('入口開著：時鐘早就停了、之後才撞牆停下 → 不按 Enter', () => {
    const { sent, run, set } = setup();
    run(5000);
    set(false, true); // 入口開著，角色還在走
    run(10000);
    set(false, false); // 撞牆
    run(8000);
    expect(sent).not.toContain('Enter');
  });
});

describe('MVP 勝利後出口在畫面外', () => {
  it('追大圓盤指示器（出口），時間停著就不因 30 秒時限放棄', () => {
    let t = 0;
    let digit = 0;
    let frozenClock = false;
    let bar = 0;
    const keyboard = createKeyboard(new EventTarget(), { sleep: async () => {} });
    const glyph = () => Uint8Array.from({ length: 300 }, (_, i) => ((i * 7 + digit * 13) % 5 === 0 ? 1 : 0));
    const bot = createBot(
      { ...DEFAULT_SETTINGS.bot, enabled: true },
      {
        keyboard,
        now: () => t,
        clockGlyph: () => {
          if (!frozenClock) digit++;
          return glyph();
        },
        bossBar: () => bar,
        approachExit: () => null,
        approachSwirl: () => ['right'], // 紅色因果路線傳送門的光：不可以走過去
        findIndicators: () => [{ kind: 'other', x: -0.35, y: 0, icon: [120, 120, 200], size: 0.06 }],
      },
    );
    const run = (ms: number) => {
      for (let e = 0; e < ms; e += 250) (t += 250), bot.tick();
    };
    run(5000);
    frozenClock = true;
    run(5000);
    bar = 0.003;
    for (let i = 0; i < 10; i++) (bar -= 0.0001), run(500);
    bar = 0;
    run(3000);
    expect(bot.state.activity).toBe('enter');
    expect(bot.state.dirs).toEqual(['left']);
    run(40000);
    expect(bot.state.activity).toBe('enter');
    expect(bot.state.dirs).toEqual(['left']);
  });
});

describe('結算頁蓋住 HUD 時不按 Enter', () => {
  it('時鐘與角色同時停下，但 HP 條讀不到（結算頁）→ 不按 Enter（預設焦點是選擇目的地）', () => {
    let t = 0;
    let digit = 0;
    let stopped = false;
    let p = { x: 50, y: 50 };
    const sent: string[] = [];
    const target = new EventTarget();
    target.addEventListener('keydown', (e) => sent.push((e as KeyboardEvent).code));
    const keyboard = createKeyboard(target, { sleep: async () => {} });
    const glyph = () => Uint8Array.from({ length: 300 }, (_, i) => ((i * 7 + digit * 13) % 5 === 0 ? 1 : 0));
    const bot = createBot(
      { ...DEFAULT_SETTINGS.bot, enabled: true, mode: 'circle' },
      {
        keyboard,
        now: () => t,
        detectScreen: () => null,
        pointer: { tap: async () => {} },
        readHp: () => (stopped ? null : { fill: 20, low: false }),
        clockGlyph: () => {
          if (!stopped) digit++;
          return glyph();
        },
        readMinimap: () => ({ player: { ...p }, boss: null }),
      },
    );
    for (; t < 5000; t += 250) bot.tick(), (p = { x: p.x + 1, y: p.y });
    stopped = true;
    for (; t < 15000; t += 250) bot.tick();
    expect(sent).not.toContain('Enter');
  });
});

describe('祭壇', () => {
  const run = (altarsOn: Record<string, boolean>) => {
    let t = 0;
    let p = { x: 100, y: 100 };
    const keyboard = createKeyboard(new EventTarget(), { sleep: async () => {} });
    const altar = { id: 'yggdrasil' as const, x: 60, y: 100, d: 32 };
    const bot = createBot(
      { ...DEFAULT_SETTINGS.bot, enabled: true, mode: 'flower', altars: altarsOn },
      { keyboard, now: () => t, readMinimap: () => ({ player: { ...p }, boss: null, altars: [altar] }) },
    );
    const acts: string[] = [];
    for (; t < 20000; t += 100) {
      bot.tick();
      const held = bot.state.dirs;
      // 斜向正規化（遊戲裡斜走不會比較快）
      const hx = (held.includes('right') ? 1 : 0) - (held.includes('left') ? 1 : 0);
      const hy = (held.includes('up') ? 1 : 0) - (held.includes('down') ? 1 : 0);
      const hn = Math.hypot(hx, hy) || 1;
      p = { x: p.x + (hx / hn) * 0.3, y: p.y - (hy / hn) * 0.3 };
      acts.push(bot.state.activity);
    }
    return { p, acts, bot };
  };

  it('勾選的祭壇：校正小地圖方向後走過去並站著', () => {
    const { p, bot } = run({ yggdrasil: true });
    expect(Math.hypot(p.x - 60, p.y - 100)).toBeLessThan(4);
    expect(bot.state.activity).toBe('target');
    expect(bot.state.dirs).toEqual([]);
  });

  it('沒勾選的祭壇不去', () => {
    const { acts } = run({ yggdrasil: false });
    expect(acts.filter((a) => a === 'target')).toEqual([]);
  });
});

describe('入口開著、畫面上找不到入口（暗色地圖）', () => {
  it('依小地圖留在入口剛開時的位置附近（入口生在 4~6.5 單位內）', () => {
    let t = 0;
    let digit = 0;
    let frozenClock = false;
    let p = { x: 100, y: 100 };
    const keyboard = createKeyboard(new EventTarget(), { sleep: async () => {} });
    const glyph = () => Uint8Array.from({ length: 300 }, (_, i) => ((i * 7 + digit * 13) % 5 === 0 ? 1 : 0));
    const bot = createBot(
      { ...DEFAULT_SETTINGS.bot, enabled: true, mode: 'flower', circlePeriodMs: 30000 },
      {
        keyboard,
        now: () => t,
        clockGlyph: () => {
          if (!frozenClock) digit++;
          return glyph();
        },
        approachSwirl: () => null,
        readMinimap: () => ({ player: { ...p }, boss: null, altars: [] }),
      },
    );
    let home = { x: 0, y: 0 };
    let maxAway = 0;
    for (; t < 60000; t += 100) {
      if (t === 20000) {
        frozenClock = true;
      }
      bot.tick();
      if (t === 24000) home = { ...p };
      const held = bot.state.dirs;
      // 斜向正規化（遊戲裡斜走不會比較快）
      const hx = (held.includes('right') ? 1 : 0) - (held.includes('left') ? 1 : 0);
      const hy = (held.includes('up') ? 1 : 0) - (held.includes('down') ? 1 : 0);
      const hn = Math.hypot(hx, hy) || 1;
      p = { x: p.x + (hx / hn) * 0.3, y: p.y - (hy / hn) * 0.3 };
      if (t > 30000) maxAway = Math.max(maxAway, Math.hypot(p.x - home.x, p.y - home.y));
    }
    expect(bot.state.frozen).toBe(true);
    expect(maxAway).toBeLessThan(15);
  });
});

describe('遊戲「隨機選擇」開著時不自己選卡', () => {
  it('autoPickWanted → 不定時按「1」', () => {
    let t = 0;
    const keys: string[] = [];
    const target = new EventTarget();
    target.addEventListener('keydown', (e) => keys.push((e as KeyboardEvent).key));
    const keyboard = createKeyboard(target, { sleep: async () => {} });
    const bot = createBot({ ...DEFAULT_SETTINGS.bot, enabled: true }, { keyboard, now: () => t, autoPickWanted: () => true });
    for (; t < 10000; t += 250) bot.tick();
    expect(keys).not.toContain('1');
    expect(bot.state.picks).toBe(0);
  });
});

describe('隨機選擇狀態跨局', () => {
  it('點過結算頁後 → state.autoPick 回到未確認，並請求同步（不受 3 分鐘間隔限制）', () => {
    let t = 0;
    let screen: { kind: 'start-skill' | 'result'; x: number; y: number } | null = { kind: 'start-skill', x: 0.4, y: 0.4 };
    let requests = 0;
    const keyboard = createKeyboard(new EventTarget(), { sleep: async () => {} });
    const gameSync = {
      request: () => void (requests++, (gameSync.autoPickSeen = null as unknown as boolean)),
      tick: () => false,
      busy: false,
      status: 'ok',
      autoPickSeen: true as boolean | null,
    };
    const bot = createBot(
      { ...DEFAULT_SETTINGS.bot, enabled: true },
      { keyboard, now: () => t, detectScreen: () => screen, gameSync, pointer: { tap: async () => void (screen = null) } },
    );
    for (; t < 5000; t += 250) bot.tick();
    expect(requests).toBe(1);
    gameSync.autoPickSeen = true; // 同步讀到已勾
    for (; t < 6000; t += 250) bot.tick();
    expect(bot.state.autoPick).toBe('on');
    screen = { kind: 'result', x: 0.47, y: 0.94 };
    for (; t < 30000; t += 250) bot.tick();
    expect(bot.state.autoPick).toBe('?');
    expect(requests).toBe(2);
  });
});

describe('入口被一圈障礙擋住', () => {
  it('朝入口名稱走、小地圖位置 10 秒都在原地附近 → 退後再往側邊走一大段（實機 Niflheim Lord of the Dead 卡 2 分鐘）', () => {
    let t = 0;
    let digit = 0;
    let frozenClock = false;
    const keyboard = createKeyboard(new EventTarget(), { sleep: async () => {} });
    const glyph = () => Uint8Array.from({ length: 300 }, (_, i) => ((i * 7 + digit * 13) % 5 === 0 ? 1 : 0));
    let k = 0;
    const bot = createBot(
      { ...DEFAULT_SETTINGS.bot, enabled: true },
      {
        keyboard,
        now: () => t,
        clockGlyph: () => {
          if (!frozenClock) digit++;
          return glyph();
        },
        portalLabel: () => (frozenClock ? { x: 0.2, y: -0.2 } : null), // 右上
        // 在 3 px 內來回（短繞路有動、但沒離開）
        readMinimap: () => ({ player: { x: 100 + ((k++ >> 3) % 2) * 3, y: 100 }, boss: null, altars: [] }),
      },
    );
    for (; t < 5000; t += 250) bot.tick();
    frozenClock = true;
    // 退後＝與右上相反的左下，要連續走滿約 1 秒（一般繞路只會走單一分量或轉 90°）
    let run = 0;
    let best = 0;
    for (; t < 30000; t += 250) {
      bot.tick();
      run = bot.state.dirs.join('+') === 'left+down' ? run + 1 : 0;
      if (t > 8000) best = Math.max(best, run);
    }
    expect(best).toBeGreaterThanOrEqual(4);
  });
});

describe('兩個 MVP 入口同時開（畫面邊緣兩個頭像圓盤）', () => {
  it('選定一個就一直追它，不因距離互換而來回跳（實機 時計塔：貓頭鷹男爵 / 公爵兩個入口）', () => {
    let t = 0;
    let digit = 0;
    let ticking = true;
    let k = 0;
    const glyph = () => Uint8Array.from({ length: 300 }, (_, i) => ((i * 7 + digit * 13) % 5 === 0 ? 1 : 0));
    const keyboard = createKeyboard(new EventTarget(), { sleep: async () => {} });
    const bot = createBot(
      { ...DEFAULT_SETTINGS.bot, enabled: true, mode: 'circle' },
      {
        keyboard,
        now: () => t,
        clockGlyph: () => {
          if (ticking) digit++;
          return glyph();
        },
        // 右上與左下各一個頭像圓盤，距離輪流變近
        findIndicators: () => {
          const near = (k++ >> 2) % 2 === 0;
          return [
            { kind: 'target', x: 0.3, y: near ? -0.25 : -0.4, icon: [0, 0, 0], size: 0.06, face: true },
            { kind: 'target', x: -0.3, y: near ? 0.4 : 0.25, icon: [0, 0, 0], size: 0.06, face: true },
          ];
        },
      },
    );
    for (; t < 4000; t += 250) bot.tick();
    ticking = false;
    for (; t < 8000; t += 250) bot.tick();
    const seen = new Set<string>();
    for (; t < 20000; t += 250) {
      bot.tick();
      if (bot.state.activity === 'enter') seen.add(bot.state.dirs.join('+'));
    }
    // 追哪一個都可以，但只能有一個方向（修正前右上 / 左下輪流）
    expect(seen.size).toBe(1);
  });
});

describe('入口指示圓盤消失（入口剛進畫面邊緣、名稱被切在外面）', () => {
  it('沿圓盤最後的方向繼續走 6 秒，不到 3 秒就改方向（實機 崑崙地下城：入口在上緣，上下來回好幾分鐘）', () => {
    let t = 0;
    let digit = 0;
    let ticking = true;
    let disc = true;
    const glyph = () => Uint8Array.from({ length: 300 }, (_, i) => ((i * 7 + digit * 13) % 5 === 0 ? 1 : 0));
    const keyboard = createKeyboard(new EventTarget(), { sleep: async () => {} });
    const bot = createBot(
      { ...DEFAULT_SETTINGS.bot, enabled: true, mode: 'circle' },
      {
        keyboard,
        now: () => t,
        clockGlyph: () => {
          if (ticking) digit++;
          return glyph();
        },
        findIndicators: () => (disc ? [{ kind: 'target', x: 0.05, y: -0.38, icon: [0, 0, 0], size: 0.05 }] : []),
      },
    );
    for (; t < 4000; t += 250) bot.tick();
    ticking = false;
    for (; t < 10000; t += 250) bot.tick();
    expect(bot.state.dirs).toEqual(['up']);
    disc = false; // 入口進到畫面上緣，圓盤消失
    for (let e = 0; e < 5000; e += 250) (t += 250), bot.tick();
    expect(bot.state.enterSrc).toBe('pointer~');
    expect(bot.state.dirs).toEqual(['up']);
  });
});

describe('回入口位置被擋住', () => {
  it('認不到入口、走回入口位置，小地圖 10 秒都沒動 → 退後再往側邊繞（實機 崑崙地下城：被石柱擋住推了好幾分鐘）', () => {
    let t = 0;
    let digit = 0;
    let frozenClock = false;
    let blocked = false;
    let p = { x: 100, y: 100 };
    const keyboard = createKeyboard(new EventTarget(), { sleep: async () => {} });
    const glyph = () => Uint8Array.from({ length: 300 }, (_, i) => ((i * 7 + digit * 13) % 5 === 0 ? 1 : 0));
    const bot = createBot(
      { ...DEFAULT_SETTINGS.bot, enabled: true, mode: 'flower' },
      {
        keyboard,
        now: () => t,
        clockGlyph: () => {
          if (!frozenClock) digit++;
          return glyph();
        },
        readMinimap: () => ({ player: { ...p }, boss: null, altars: [] }),
      },
    );
    const step = () => {
      t += 100;
      bot.tick();
      if (blocked) return;
      const held = bot.state.dirs;
      const hx = (held.includes('right') ? 1 : 0) - (held.includes('left') ? 1 : 0);
      const hy = (held.includes('up') ? 1 : 0) - (held.includes('down') ? 1 : 0);
      const hn = Math.hypot(hx, hy) || 1;
      p = { x: p.x + (hx / hn) * 0.3, y: p.y - (hy / hn) * 0.3 };
    };
    while (t < 30000) step(); // 一般走位學方向
    frozenClock = true; // 入口開了：記下入口位置
    for (let e = 0; e < 3000; e += 100) step();
    p = { x: p.x + 10, y: p.y }; // 被推到入口位置右邊 10px
    blocked = true; // 之後被擋住、動不了
    let run = 0;
    let best = 0;
    for (let e = 0; e < 20000; e += 100) {
      step();
      // 回入口位置的方向是往上（含左上 / 右上）→ 退後一定帶「下」
      run = bot.state.dirs.includes('down') ? run + 1 : 0;
      best = Math.max(best, run);
    }
    // 修正前 home 不算卡住：一直往上推，從不往下退
    expect(best).toBeGreaterThanOrEqual(8);
  });
});

describe('一般移動被困住（使用者要求：移動卡住要能判斷）', () => {
  // 小地圖位置固定（被牆圍住、怎麼按都不動），畫面上怪物照動（畫面不靜止）
  const stuckRun = (overrides: Partial<BotConfig>, deps: Partial<Parameters<typeof createBot>[1]> = {}) => {
    let t = 0;
    const keyboard = createKeyboard(new EventTarget(), { sleep: async () => {} });
    const bot = createBot(
      { ...DEFAULT_SETTINGS.bot, enabled: true, ...overrides },
      { keyboard, now: () => t, readMinimap: () => ({ player: { x: 100, y: 100 }, boss: null, altars: [] }), ...deps },
    );
    const acts = new Set<string>();
    for (; t < 40000; t += 250) {
      bot.tick();
      if (t >= 2000) acts.add(bot.state.activity); // 開頭首領血條還沒認到的那幾筆不算
    }
    return { bot, acts };
  };

  it('一般走位：撞牆短繞路繞不出去、10 秒都在原地 → 退後再往側邊走一大段', () => {
    const { bot } = stuckRun({ mode: 'flower' });
    expect(bot.state.escapes ?? 0).toBeGreaterThanOrEqual(1);
  });

  it('連續被困住：每次往側邊走得更久（2.5 → 5 → 7.5 秒），才繞得過長牆（實機 時計塔：入口在牆後，脫困 9 次仍推同一面牆）', () => {
    let t = 0;
    const keyboard = createKeyboard(new EventTarget(), { sleep: async () => {} });
    const bot = createBot(
      { ...DEFAULT_SETTINGS.bot, enabled: true, mode: 'flower' },
      { keyboard, now: () => t, readMinimap: () => ({ player: { x: 100, y: 100 }, boss: null, altars: [] }) },
    );
    // 記下每次脫困時「側邊那段」連續按同一方向的長度
    const sideRuns: number[] = [];
    let prevEsc = 0;
    let run = 0;
    let last = '';
    for (; t < 120000; t += 100) {
      bot.tick();
      const esc = bot.state.escapes ?? 0;
      const d = bot.state.dirs.join('+');
      run = d === last ? run + 1 : 1;
      last = d;
      if (esc !== prevEsc) sideRuns.push(0);
      prevEsc = esc;
      if (sideRuns.length) sideRuns[sideRuns.length - 1] = Math.max(sideRuns[sideRuns.length - 1]!, run);
    }
    expect(sideRuns.length).toBeGreaterThanOrEqual(3);
    // 第 3 次連續脫困的側邊至少走 7 秒（修正前每次都是 2.5 秒）
    expect(Math.max(...sideRuns.slice(0, 3))).toBeGreaterThanOrEqual(70);
  });

  it('近戰在首領旁小圈打：位置本來就不太動，不當成撞牆繞路、也不脫困（不把角色拉離首領）', () => {
    let bar = 0.9;
    const msgs: string[] = [];
    const log = { debug() {}, warn() {}, info: (m: unknown) => void msgs.push(String(m)) };
    const { bot, acts } = stuckRun({ bossRange: 'melee' }, { bossBar: () => (bar = Math.max(0.01, bar - 0.002)), log });
    expect([...acts]).toEqual(['melee']);
    expect(msgs.filter((m) => m.includes('卡住'))).toEqual([]);
    expect(bot.state.escapes ?? 0).toBe(0);
  });
});

describe('入口名稱時有時無', () => {
  it('名稱每 3 次取樣有 1 次被擋住 → 一直朝名稱方向走，不改去別的方向', () => {
    let t = 0;
    let digit = 0;
    let frozenClock = false;
    let k = 0;
    const keyboard = createKeyboard(new EventTarget(), { sleep: async () => {} });
    const glyph = () => Uint8Array.from({ length: 300 }, (_, i) => ((i * 7 + digit * 13) % 5 === 0 ? 1 : 0));
    const bot = createBot(
      { ...DEFAULT_SETTINGS.bot, enabled: true },
      {
        keyboard,
        now: () => t,
        clockGlyph: () => {
          if (!frozenClock) digit++;
          return glyph();
        },
        portalLabel: () => (k++ % 3 === 2 ? null : { x: 0.4, y: 0 }), // 入口在右邊
        approachSwirl: () => ['left'], // 別的亮光在左邊
      },
    );
    const run = (ms: number) => {
      for (let e = 0; e < ms; e += 250) (t += 250), bot.tick();
    };
    run(4000);
    frozenClock = true;
    run(4000);
    const seen = new Set<string>();
    for (let e = 0; e < 6000; e += 250) {
      t += 250;
      bot.tick();
      seen.add(bot.state.dirs.join('+'));
    }
    expect([...seen]).toEqual(['right']);
  });
});

describe('誤判的視窗（點不掉）', () => {
  it('入口開著時地板一直被當成確認框 → 點 12 次後暫停處理視窗，角色去找入口', () => {
    let t = 0;
    let digit = 0;
    let frozenClock = false;
    let taps = 0;
    const keyboard = createKeyboard(new EventTarget(), { sleep: async () => {} });
    const glyph = () => Uint8Array.from({ length: 300 }, (_, i) => ((i * 7 + digit * 13) % 5 === 0 ? 1 : 0));
    const bot = createBot(
      { ...DEFAULT_SETTINGS.bot, enabled: true },
      {
        keyboard,
        now: () => t,
        clockGlyph: () => {
          if (!frozenClock) digit++;
          return glyph();
        },
        detectScreen: () => (frozenClock ? { kind: 'dialog', x: 0.83, y: 0.22 } : null),
        pointer: { tap: async () => void taps++ },
        approachSwirl: () => ['left'], // 入口的光在左邊
      },
    );
    let entering = 0;
    const run = (ms: number) => {
      for (let e = 0; e < ms; e += 250) {
        t += 250;
        bot.tick();
        if (bot.state.activity === 'enter') entering++;
      }
    };
    run(4000);
    frozenClock = true; // 入口開啟、時鐘停住；同時地板被誤判成確認框
    run(60000);
    expect(taps).toBeGreaterThan(0);
    expect(entering).toBeGreaterThan(20); // 有一段時間（≥ 5 秒）在走向入口，不是一直原地點
  });
});

describe('巢穴勝利後找出口被擋住', () => {
  const lair = (moving: boolean) => {
    let t = 0;
    let digit = 0;
    let frozenClock = false;
    let bar = 0;
    let p = { x: 50, y: 50 };
    const keyboard = createKeyboard(new EventTarget(), { sleep: async () => {} });
    const glyph = () => Uint8Array.from({ length: 300 }, (_, i) => ((i * 7 + digit * 13) % 5 === 0 ? 1 : 0));
    const bot = createBot(
      { ...DEFAULT_SETTINGS.bot, enabled: true, mode: 'circle', karmaRoute: 'off' },
      {
        keyboard,
        now: () => t,
        clockGlyph: () => {
          if (!frozenClock) digit++;
          return glyph();
        },
        bossBar: () => bar,
        readMinimap: () => ({ player: { ...p }, boss: null }),
        approachSwirl: () => ['up'],
        approachExit: () => ['down'],
      },
    );
    const run = (ms: number) => {
      for (let e = 0; e < ms; e += 250) {
        t += 250;
        if (moving) p = { x: p.x, y: p.y + 1 };
        bot.tick();
      }
    };
    run(4000);
    frozenClock = true;
    run(5000);
    bar = 0.003;
    for (let i = 0; i < 20; i++) (bar -= 0.0001), run(500);
    bar = 0;
    const seen: string[] = [];
    for (let i = 0; i < 40; i++) run(250), seen.push(bot.state.dirs.join('+'));
    return seen;
  };

  it('小地圖位置 5 秒以上沒動（被樹擋住）→ 往側邊繞（實機 Niflheim 巢穴原地推了好幾分鐘）', () => {
    expect(lair(false).some((d) => d !== 'down')).toBe(true);
  });

  it('有在移動 → 照出口方向直走，不繞', () => {
    expect(lair(true).every((d) => d === 'down')).toBe(true);
  });
});

describe('巢穴勝利後低血量', () => {
  it('時間還停著（還在巢穴）、HP 條變紅 → 仍走向出口，不原地撤退（實機 Niflheim 巢穴 HP 10%，出口就在旁邊卻一直撤退）', () => {
    let t = 0;
    let digit = 0;
    let frozenClock = false;
    let bar = 0;
    let low = false;
    const keyboard = createKeyboard(new EventTarget(), { sleep: async () => {} });
    const glyph = () => Uint8Array.from({ length: 300 }, (_, i) => ((i * 7 + digit * 13) % 5 === 0 ? 1 : 0));
    const bot = createBot(
      { ...DEFAULT_SETTINGS.bot, enabled: true, mode: 'circle', karmaRoute: 'off' },
      {
        keyboard,
        now: () => t,
        readHp: () => ({ fill: low ? 2 : 20, low }),
        clockGlyph: () => {
          if (!frozenClock) digit++;
          return glyph();
        },
        bossBar: () => bar,
        approachSwirl: () => ['up'],
        approachExit: () => ['right'],
      },
    );
    const run = (ms: number) => {
      for (let e = 0; e < ms; e += 250) (t += 250), bot.tick();
    };
    run(4000);
    frozenClock = true;
    run(5000);
    bar = 0.003;
    for (let i = 0; i < 20; i++) (bar -= 0.0001), run(500);
    bar = 0;
    low = true;
    run(3000);
    expect(bot.state.activity).toBe('enter');
    expect(bot.state.dirs).toEqual(['right']);
  });
});

describe('時間停住、沒有首領、低血量', () => {
  it('巢穴戰狀態已被清掉（不是找出口）也不原地撤退：時間停住 HP 不會回，撤退只會一直繞圈（實機 Valhalla 打完 Rangrid，HP 35% 繞了 2 分鐘）', () => {
    let t = 0;
    let digit = 0;
    let frozenClock = false;
    const keyboard = createKeyboard(new EventTarget(), { sleep: async () => {} });
    const glyph = () => Uint8Array.from({ length: 300 }, (_, i) => ((i * 7 + digit * 13) % 5 === 0 ? 1 : 0));
    const bot = createBot(
      { ...DEFAULT_SETTINGS.bot, enabled: true, mode: 'circle', karmaRoute: 'off' },
      {
        keyboard,
        now: () => t,
        readHp: () => ({ fill: 2, low: true }),
        clockGlyph: () => {
          if (!frozenClock) digit++;
          return glyph();
        },
        bossBar: () => 0,
        approachSwirl: () => ['up'],
      },
    );
    const run = (ms: number) => {
      for (let e = 0; e < ms; e += 250) (t += 250), bot.tick();
    };
    run(4000);
    frozenClock = true;
    run(8000);
    expect(bot.state.activity).toBe('enter');
    expect(bot.state.dirs).toEqual(['up']);
  });
});

describe('因果路線傳送門（打完 MVP 後走 Niflheim）', () => {
  const win = (karmaRoute: KarmaRoute, red: boolean) => {
    let t = 0;
    let digit = 0;
    let frozenClock = false;
    let bar = 0;
    const keyboard = createKeyboard(new EventTarget(), { sleep: async () => {} });
    const glyph = () => Uint8Array.from({ length: 300 }, (_, i) => ((i * 7 + digit * 13) % 5 === 0 ? 1 : 0));
    const bot = createBot(
      { ...DEFAULT_SETTINGS.bot, enabled: true, mode: 'circle', karmaRoute },
      {
        keyboard,
        now: () => t,
        clockGlyph: () => {
          if (!frozenClock) digit++;
          return glyph();
        },
        bossBar: () => bar,
        approachSwirl: () => ['up'],
        approachExit: () => ['right'], // 「返回地圖」出口在右邊
        // 紅色 Niflheim 傳送門在左邊
        routeLabel: () => (red ? { x: -0.3, y: 0 } : null),
      },
    );
    const run = (ms: number) => {
      for (let e = 0; e < ms; e += 250) (t += 250), bot.tick();
    };
    run(4000);
    frozenClock = true;
    run(5000); // 入口開著
    bar = 0.003;
    for (let i = 0; i < 20; i++) (bar -= 0.0001), run(500); // 巢穴首領戰
    bar = 0; // 擊敗
    run(3000);
    return { bot, run };
  };

  it('設定 Niflheim、看得到紅色傳送門 → 走向它，不走出口', () => {
    const { bot } = win('niflheim', true);
    expect(bot.state.activity).toBe('enter');
    expect(bot.state.dirs).toEqual(['left']);
  });

  it('設定 Valhalla、看得到路線傳送門名稱 → 走向它', () => {
    const { bot } = win('valhalla', true);
    expect(bot.state.activity).toBe('enter');
    expect(bot.state.dirs).toEqual(['left']);
  });

  it('設定不走路線 → 照舊走出口（紅色傳送門不理）', () => {
    const { bot } = win('off', true);
    expect(bot.state.dirs).toEqual(['right']);
  });

  it('設定 Niflheim 但沒有紅色傳送門（沒開過腐化寶箱）→ 等一下確認後走出口', () => {
    const { bot, run } = win('niflheim', false);
    expect(bot.state.dirs).toEqual([]); // 出口已在畫面上、還沒看到紅門 → 先原地等
    run(5000);
    expect(bot.state.dirs).toEqual(['right']);
  });
});

describe('巢穴勝利後點掉對話框', () => {
  it('時間還停著：仍只找出口，不追其他亮光（因果路線傳送門）', () => {
    let t = 0;
    let digit = 0;
    let frozenClock = false;
    let bar = 0;
    let dialog = false;
    const keyboard = createKeyboard(new EventTarget(), { sleep: async () => {} });
    const glyph = () => Uint8Array.from({ length: 300 }, (_, i) => ((i * 7 + digit * 13) % 5 === 0 ? 1 : 0));
    const bot = createBot(
      { ...DEFAULT_SETTINGS.bot, enabled: true },
      {
        keyboard,
        now: () => t,
        clockGlyph: () => {
          if (!frozenClock) digit++;
          return glyph();
        },
        bossBar: () => bar,
        detectScreen: () => (dialog ? { kind: 'dialog', x: 0.5, y: 0.5 } : null),
        pointer: { tap: async () => void (dialog = false) },
        approachExit: () => null,
        approachSwirl: () => ['right'], // 金色因果路線傳送門的光
      },
    );
    const run = (ms: number) => {
      for (let e = 0; e < ms; e += 250) (t += 250), bot.tick();
    };
    run(5000);
    frozenClock = true;
    run(5000);
    bar = 0.003;
    for (let i = 0; i < 10; i++) (bar -= 0.0001), run(500);
    bar = 0;
    dialog = true;
    run(3000);
    run(5000);
    expect(bot.state.frozen).toBe(true);
    expect(bot.state.dirs).not.toEqual(['right']);
    expect(bot.state.dirs).toEqual([]); // 看不到出口：原地等，不去追其他亮光
  });
});

describe('時鐘還在走時看到的「視窗」是誤判', () => {
  it('時鐘在走 → 不停下不點；時鐘停下（真的視窗）→ 照常點', () => {
    let t = 0;
    let digit = 0;
    let clockRuns = true;
    let fake = false;
    const taps: number[] = [];
    const keyboard = createKeyboard(new EventTarget(), { sleep: async () => {} });
    const glyph = () => Uint8Array.from({ length: 300 }, (_, i) => ((i * 7 + digit * 13) % 5 === 0 ? 1 : 0));
    const bot = createBot(
      { ...DEFAULT_SETTINGS.bot, enabled: true, mode: 'circle' },
      {
        keyboard,
        now: () => t,
        clockGlyph: () => {
          if (clockRuns) digit++;
          return glyph();
        },
        detectScreen: () => (fake ? { kind: 'modal', x: 0.5, y: 0.5 } : null),
        pointer: { tap: async (x) => void taps.push(x) },
      },
    );
    const run = (ms: number) => {
      for (let e = 0; e < ms; e += 250) (t += 250), bot.tick();
    };
    run(3000); // 時鐘開始走
    fake = true;
    run(8000);
    expect(taps).toEqual([]);
    expect(bot.state.activity).not.toBe('screen');
    clockRuns = false;
    run(6000);
    expect(taps.length).toBeGreaterThan(0);
  });
});

describe('巢穴內（時間停住）', () => {
  it('首領血條 20 秒不下降仍算首領戰（風箏）；低血量時撤退優先', () => {
    let t = 0;
    let digit = 0;
    let frozenClock = false;
    let fill = 20;
    const keyboard = createKeyboard(new EventTarget(), { sleep: async () => {} });
    const glyph = () => Uint8Array.from({ length: 300 }, (_, i) => ((i * 7 + digit * 13) % 5 === 0 ? 1 : 0));
    const bot = createBot(
      { ...DEFAULT_SETTINGS.bot, enabled: true },
      {
        keyboard,
        now: () => t,
        clockGlyph: () => {
          if (!frozenClock) digit++;
          return glyph();
        },
        bossBar: () => 0.003, // 血條不動
        readHp: () => ({ fill, low: false }),
        approachSwirl: () => ['right'],
      },
    );
    const run = (ms: number) => {
      for (let e = 0; e < ms; e += 250) (t += 250), bot.tick();
    };
    run(4000);
    frozenClock = true;
    run(25000);
    expect(bot.state.boss).toBe(true);
    expect(bot.state.activity).toBe('kite');
    fill = 4;
    run(2000);
    expect(bot.state.activity).toBe('retreat');
  });
});

describe('勝利後出口光時有時無', () => {
  it('看不到出口時不切回一般走位亂走：先沿原方向、再原地等', () => {
    let t = 0;
    let digit = 0;
    let frozenClock = false;
    let bar = 0;
    let exitSeen = true;
    const keyboard = createKeyboard(new EventTarget(), { sleep: async () => {} });
    const glyph = () => Uint8Array.from({ length: 300 }, (_, i) => ((i * 7 + digit * 13) % 5 === 0 ? 1 : 0));
    const bot = createBot(
      { ...DEFAULT_SETTINGS.bot, enabled: true, karmaRoute: 'off', mode: 'circle' },
      {
        keyboard,
        now: () => t,
        clockGlyph: () => {
          if (!frozenClock) digit++;
          return glyph();
        },
        bossBar: () => bar,
        approachExit: () => (exitSeen ? ['left', 'down'] : null),
        approachSwirl: () => ['right'],
      },
    );
    const run = (ms: number) => {
      for (let e = 0; e < ms; e += 250) (t += 250), bot.tick();
    };
    run(4000);
    frozenClock = true;
    run(4000);
    bar = 0.003;
    for (let i = 0; i < 10; i++) (bar -= 0.0001), run(500);
    bar = 0;
    run(2000);
    expect(bot.state.dirs).toEqual(['left', 'down']);
    exitSeen = false;
    run(1500);
    expect(bot.state.activity).toBe('enter');
    expect(bot.state.dirs).toEqual(['left', 'down']); // 沿原方向
    run(4000);
    expect(bot.state.activity).toBe('enter');
    expect(bot.state.dirs).toEqual([]); // 原地等，不亂走
  });
});

describe('破關結算頁帶回 3 件', () => {
  const setup = (won: boolean) => {
    let t = 0;
    let digit = 0;
    let frozenClock = false;
    let bar = 0;
    let result = false;
    const taps: number[] = [];
    const keyboard = createKeyboard(new EventTarget(), { sleep: async () => {} });
    const glyph = () => Uint8Array.from({ length: 300 }, (_, i) => ((i * 7 + digit * 13) % 5 === 0 ? 1 : 0));
    const keep = [0.21, 0.25, 0.29, 0.33].map((x) => ({ x, y: 0.8 }));
    const bot = createBot(
      { ...DEFAULT_SETTINGS.bot, enabled: true },
      {
        keyboard,
        now: () => t,
        clockGlyph: () => {
          if (!frozenClock) digit++;
          return glyph();
        },
        bossBar: () => bar,
        approachExit: () => null,
        detectScreen: () => (result ? { kind: 'result', x: 0.47, y: 0.94, keep } : null),
        pointer: { tap: async (x) => void taps.push(x) },
      },
    );
    const run = (ms: number) => {
      for (let e = 0; e < ms; e += 250) (t += 250), bot.tick();
    };
    run(4000);
    frozenClock = true;
    run(4000);
    if (won) {
      bar = 0.003;
      for (let i = 0; i < 10; i++) (bar -= 0.0001), run(500);
      bar = 0;
      run(8000);
    }
    result = true;
    run(30000); // 結算頁出現後先等畫面穩定
    return taps;
  };
  it('打倒過 MVP → 先點前 3 格，再點再玩一次', () => {
    expect(setup(true).slice(0, 4)).toEqual([0.21, 0.25, 0.29, 0.47]);
  });
  it('沒打倒 MVP（帶回要付 zeny）→ 直接點再玩一次', () => {
    expect(setup(false)[0]).toBe(0.47);
  });
});

describe('破關帶回：最高分頁不足 3 件', () => {
  it('傳說頁只有 1 件 → 點完切到紫色頁再點 2 件，最後才再玩一次', () => {
    let t = 0;
    let digit = 0;
    let frozenClock = false;
    let bar = 0;
    let result = false;
    let page: 'legend' | 'purple' = 'legend';
    const taps: string[] = [];
    const keyboard = createKeyboard(new EventTarget(), { sleep: async () => {} });
    const glyph = () => Uint8Array.from({ length: 300 }, (_, i) => ((i * 7 + digit * 13) % 5 === 0 ? 1 : 0));
    const tabs = () => [
      { x: 0.45, y: 0.69, pressed: page === 'legend' },
      { x: 0.5, y: 0.69, pressed: page === 'purple' },
      { x: 0.55, y: 0.69, pressed: false },
    ];
    const bot = createBot(
      { ...DEFAULT_SETTINGS.bot, enabled: true },
      {
        keyboard,
        now: () => t,
        clockGlyph: () => {
          if (!frozenClock) digit++;
          return glyph();
        },
        bossBar: () => bar,
        approachExit: () => null,
        detectScreen: () =>
          result
            ? {
                kind: 'result',
                x: 0.47,
                y: 0.94,
                keep: page === 'legend' ? [{ x: 0.2, y: 0.8 }] : [0.3, 0.34, 0.38, 0.42].map((x) => ({ x, y: 0.8 })),
                keepTabs: tabs(),
              }
            : null,
        pointer: {
          tap: async (x, y) => {
            if (y < 0.7 && Math.abs(x - 0.5) < 0.01) page = 'purple';
            taps.push(`${x}`);
          },
        },
      },
    );
    const run = (ms: number) => {
      for (let e = 0; e < ms; e += 250) (t += 250), bot.tick();
    };
    run(4000);
    frozenClock = true;
    run(4000);
    bar = 0.003;
    for (let i = 0; i < 10; i++) (bar -= 0.0001), run(500);
    bar = 0;
    run(8000);
    result = true;
    run(40000); // 帶物品前會等畫面穩定（進場動畫、格數不足）
    expect(taps.slice(0, 5)).toEqual(['0.2', '0.5', '0.3', '0.34', '0.47']);
  });
});

describe('帶回物品：分頁「按下」判斷閃爍', () => {
  it('按下的分頁在取樣間閃爍（有時認不出）→ 仍依序點 3 格，不重複點同一格', () => {
    let t = 0;
    let n = 0;
    const taps: string[] = [];
    const store = { v: true };
    const keyboard = createKeyboard(new EventTarget(), { sleep: async () => {} });
    const bot = createBot(
      { ...DEFAULT_SETTINGS.bot, enabled: true },
      {
        keyboard,
        now: () => t,
        wonMvp: { get: () => store.v, set: (v) => void (store.v = v) },
        detectScreen: () => {
          n++;
          return {
            kind: 'result',
            x: 0.47,
            y: 0.94,
            keep: [0.3, 0.34, 0.38, 0.42].map((x) => ({ x, y: 0.8 })),
            keepTabs: [
              { x: 0.45, y: 0.69, pressed: n % 2 === 0 },
              { x: 0.5, y: 0.69, pressed: false },
            ],
          };
        },
        pointer: { tap: async (x) => void taps.push(`${x}`) },
      },
    );
    for (; t < 20000; t += 250) bot.tick();
    expect(taps.slice(0, 3)).toEqual(['0.3', '0.34', '0.38']);
  });
});

describe('帶回物品：標價是 zeny', () => {
  it('「打倒過 MVP」被誤判，但結算頁物品標價是紫色 zeny（keepPaid）→ 一件都不點（實機：Satan Morroc 被當成巢穴戰）', () => {
    let t = 0;
    const taps: string[] = [];
    const store = { v: true };
    const keyboard = createKeyboard(new EventTarget(), { sleep: async () => {} });
    const bot = createBot(
      { ...DEFAULT_SETTINGS.bot, enabled: true },
      {
        keyboard,
        now: () => t,
        wonMvp: { get: () => store.v, set: (v) => void (store.v = v) },
        detectScreen: () => ({
          kind: 'result',
          x: 0.47,
          y: 0.93,
          keep: [0.3, 0.34, 0.38].map((x) => ({ x, y: 0.8, w: 0.033 })),
          keepTabs: [{ x: 0.45, y: 0.69, pressed: true }],
          keepPaid: true,
        }),
        pointer: { tap: async (x, y) => void taps.push(`${x},${y}`) },
      },
    );
    for (; t < 30000; t += 250) bot.tick();
    expect(taps.filter((p) => p.endsWith(',0.8'))).toEqual([]);
  });
});

describe('結算頁停住（holdAtResult）', () => {
  const run = (won: boolean) => {
    let t = 0;
    const taps: string[] = [];
    const store = { v: won };
    const keyboard = createKeyboard(new EventTarget(), { sleep: async () => {} });
    const bot = createBot(
      { ...DEFAULT_SETTINGS.bot, enabled: true },
      {
        keyboard,
        now: () => t,
        wonMvp: { get: () => store.v, set: (v) => void (store.v = v) },
        detectScreen: () => ({
          kind: 'result',
          x: 0.47,
          y: 0.93,
          keep: [0.3, 0.34, 0.38].map((x) => ({ x, y: 0.8, w: 0.033 })),
          keepTabs: [{ x: 0.45, y: 0.69, pressed: true }],
        }),
        pointer: { tap: async (x, y) => void taps.push(`${x},${y}`) },
      },
    );
    bot.holdAtResult(true);
    for (; t < 40000; t += 250) bot.tick();
    return { taps, bot };
  };
  it('打倒過 MVP：帶完 3 件後停住，不點再玩一次', () => {
    const { taps, bot } = run(true);
    expect(taps.filter((p) => p.endsWith(',0.8')).length).toBe(3);
    expect(taps).not.toContain('0.47,0.93');
    expect(bot.state.heldAtResult).toBe(true);
  });
  it('打倒過 MVP、可帶的只有 2 件：帶完 2 件後停住，不點再玩一次（實機 Thor Volcano：傳說 2 件帶完就進下一局、錯過轉生）', () => {
    let t = 0;
    const taps: string[] = [];
    const store = { v: true };
    const keyboard = createKeyboard(new EventTarget(), { sleep: async () => {} });
    const bot = createBot(
      { ...DEFAULT_SETTINGS.bot, enabled: true },
      {
        keyboard,
        now: () => t,
        wonMvp: { get: () => store.v, set: (v) => void (store.v = v) },
        detectScreen: () => ({
          kind: 'result',
          x: 0.47,
          y: 0.93,
          keep: [0.48, 0.52].map((x) => ({ x, y: 0.8, w: 0.033 })),
          keepTabs: [{ x: 0.45, y: 0.69, pressed: true }],
        }),
        // 2 件都帶完後點離開＝直接進下一局（不會跳「不存放就離開？」）
        pointer: { tap: async (x, y) => void taps.push(`${x},${y}`) },
      },
    );
    bot.holdAtResult(true);
    for (; t < 40000; t += 250) bot.tick();
    expect(taps.filter((p) => p.endsWith(',0.8')).length).toBe(2);
    expect(taps).not.toContain('0.47,0.93');
    expect(bot.state.heldAtResult).toBe(true);
  });
  it('打倒過 MVP、只切得出 1 格：帶 1 件後不馬上停（等重新取樣），之後停住、不點離開', () => {
    // 實機：帶 1 件（Diabolus Boots）後下一張只切出已存入那格 → 舊版馬上停住，剩 2 件沒帶
    let t = 0;
    const taps: string[] = [];
    const store = { v: true };
    let phase: 'result' | 'dialog' = 'result';
    const keyboard = createKeyboard(new EventTarget(), { sleep: async () => {} });
    const bot = createBot(
      { ...DEFAULT_SETTINGS.bot, enabled: true },
      {
        keyboard,
        now: () => t,
        wonMvp: { get: () => store.v, set: (v) => void (store.v = v) },
        detectScreen: () =>
          phase === 'result'
            ? { kind: 'result', x: 0.47, y: 0.93, keep: [{ x: 0.48, y: 0.8, w: 0.033 }], keepTabs: [{ x: 0.45, y: 0.69, pressed: true }] }
            : { kind: 'dialog', x: 0.6, y: 0.55, alt: { x: 0.4, y: 0.55 } },
        pointer: {
          tap: async (x, y) => {
            taps.push(`${x},${y}`);
            if (x === 0.47 && y === 0.93) phase = 'dialog';
            else if (phase === 'dialog') phase = 'result';
          },
        },
      },
    );
    bot.holdAtResult(true);
    let heldAt = -1;
    for (; t < 300000 && !bot.state.heldAtResult; t += 250) {
      bot.tick();
      if (bot.state.heldAtResult) heldAt = t;
    }
    expect(taps.filter((p) => p === '0.48,0.8').length).toBe(1);
    expect(heldAt).toBeGreaterThanOrEqual(3000); // 不是帶完第 1 件就停
    expect(taps).not.toContain('0.47,0.93'); // 要轉生時不點離開（剩的由巡檢手動帶）
    expect(taps).not.toContain('0.6,0.55');
    expect(bot.state.heldAtResult).toBe(true);
  });
  it('外部監看每次都呼叫 holdAtResult(true)：剩的帶不了時仍會停住（實機 kh_dun01：帶 1 件後紫色分頁是空的，等不到 3 秒、一直卡在結算頁）', () => {
    let t = 0;
    const store = { v: true };
    const keyboard = createKeyboard(new EventTarget(), { sleep: async () => {} });
    const bot = createBot(
      { ...DEFAULT_SETTINGS.bot, enabled: true },
      {
        keyboard,
        now: () => t,
        wonMvp: { get: () => store.v, set: (v) => void (store.v = v) },
        detectScreen: () => ({ kind: 'result', x: 0.47, y: 0.93, keep: [{ x: 0.48, y: 0.8, w: 0.033 }], keepTabs: [{ x: 0.45, y: 0.69, pressed: true }] }),
        pointer: { tap: async () => {} },
      },
    );
    for (; t < 60000 && !bot.state.heldAtResult; t += 150) {
      bot.holdAtResult(true);
      bot.tick();
    }
    expect(bot.state.heldAtResult).toBe(true);
  });
  it('沒打倒 MVP：一進結算頁就停住', () => {
    const { taps, bot } = run(false);
    expect(taps).toEqual([]);
    expect(bot.state.heldAtResult).toBe(true);
  });
});

describe('帶回物品：帶回後格子變金底「已存入」', () => {
  it('帶 1 件後下一張被判成付費（keepPaid）→ 不放棄，照樣帶滿 3 件（實機：只帶 1 件就離開）', () => {
    let t = 0;
    const taps: string[] = [];
    const store = { v: true };
    let kept = 0;
    const keyboard = createKeyboard(new EventTarget(), { sleep: async () => {} });
    const bot = createBot(
      { ...DEFAULT_SETTINGS.bot, enabled: true },
      {
        keyboard,
        now: () => t,
        wonMvp: { get: () => store.v, set: (v) => void (store.v = v) },
        detectScreen: () => ({
          kind: 'result',
          x: 0.47,
          y: 0.93,
          keep: [0.3, 0.34, 0.38].map((x) => ({ x, y: 0.8, w: 0.033 })),
          keepTabs: [{ x: 0.45, y: 0.69, pressed: true }],
          ...(kept > 0 ? { keepPaid: true as const } : {}),
        }),
        pointer: {
          tap: async (x, y) => {
            taps.push(`${x},${y}`);
            if (y === 0.8) kept++;
          },
        },
      },
    );
    for (; t < 40000; t += 250) bot.tick();
    expect(taps.filter((p) => p.endsWith(',0.8')).length).toBe(3);
  });
});

describe('帶回物品：同一格位置在取樣間偏移', () => {
  it('第一下點在格子左半（0.447）、下一張切出的同一格中心在 0.465 → 不能當成另一格再點（再點＝取消存入）', () => {
    // 實機 Turtle Island 結算頁（傳說 3 件，格寬約 0.033、間距約 0.04）：先點 0.447 存入第 1 格，
    // 下一張切出 0.465 / 0.502 / 0.54 → 0.465 與 0.447 差 0.018 > 舊門檻 0.015 → 又點第 1 格把它取消，只帶回 1 件
    let t = 0;
    let n = 0;
    const taps: string[] = [];
    const store = { v: true };
    const keyboard = createKeyboard(new EventTarget(), { sleep: async () => {} });
    const bot = createBot(
      { ...DEFAULT_SETTINGS.bot, enabled: true },
      {
        keyboard,
        now: () => t,
        wonMvp: { get: () => store.v, set: (v) => void (store.v = v) },
        detectScreen: () => {
          n++;
          const xs = taps.length === 0 ? [0.447, 0.502] : [0.465, 0.502, 0.54];
          return {
            kind: 'result',
            x: 0.47,
            y: 0.93,
            keep: xs.map((x) => ({ x, y: 0.83, w: 0.033 })),
            keepTabs: [{ x: 0.45, y: 0.75, pressed: true }],
          };
        },
        pointer: { tap: async (x) => void taps.push(`${x}`) },
      },
    );
    for (; t < 40000; t += 250) bot.tick();
    const items = taps.filter((x) => Number(x) > 0.4 && Number(x) < 0.6 && x !== '0.5' && x !== '0.47');
    expect(items.slice(0, 3)).toEqual(['0.447', '0.502', '0.54']);
  });
});

describe('帶回物品：第一下點在格子最左緣', () => {
  it('第一下 0.446（格寬 0.031）、下一張同一格中心 0.465（差 0.019）→ 不能再點（實機：再點把第 1 件取消，只帶回 1 件）', () => {
    let t = 0;
    const taps: string[] = [];
    const store = { v: true };
    const keyboard = createKeyboard(new EventTarget(), { sleep: async () => {} });
    const bot = createBot(
      { ...DEFAULT_SETTINGS.bot, enabled: true },
      {
        keyboard,
        now: () => t,
        wonMvp: { get: () => store.v, set: (v) => void (store.v = v) },
        detectScreen: () => {
          const xs = taps.length === 0 ? [0.446, 0.5] : [0.465, 0.502, 0.54];
          return {
            kind: 'result',
            x: 0.47,
            y: 0.93,
            keep: xs.map((x) => ({ x, y: 0.83, w: 0.031 })),
            keepTabs: [{ x: 0.45, y: 0.75, pressed: true }],
          };
        },
        pointer: { tap: async (x) => void taps.push(`${x}`) },
      },
    );
    for (; t < 40000; t += 250) bot.tick();
    const items = taps.filter((x) => Number(x) > 0.4 && Number(x) < 0.6 && x !== '0.5' && x !== '0.47');
    expect(items.slice(0, 3)).toEqual(['0.446', '0.502', '0.54']);
  });
});

describe('帶回物品：換頁後認不出按下的分頁', () => {
  it('傳說頁 2 件帶完、切到紫色頁後分頁只認出一顆沒按下的 → 看格子整批換掉，照樣帶第 3 件（實機：只帶 2 件就離開）', () => {
    let t = 0;
    const taps: string[] = [];
    const store = { v: true };
    let page: 'legend' | 'purple' = 'legend';
    const keyboard = createKeyboard(new EventTarget(), { sleep: async () => {} });
    const bot = createBot(
      { ...DEFAULT_SETTINGS.bot, enabled: true },
      {
        keyboard,
        now: () => t,
        wonMvp: { get: () => store.v, set: (v) => void (store.v = v) },
        detectScreen: () =>
          page === 'legend'
            ? {
                kind: 'result',
                x: 0.47,
                y: 0.93,
                keep: [0.48, 0.517].map((x) => ({ x, y: 0.84, w: 0.031 })),
                keepTabs: [{ x: 0.452, y: 0.75, pressed: true }, { x: 0.5, y: 0.75, pressed: false }],
              }
            : {
                kind: 'result',
                x: 0.47,
                y: 0.93,
                keep: Array.from({ length: 17 }, (_, i) => ({ x: 0.22 + i * 0.0345, y: 0.8, w: 0.031 })),
                keepTabs: [{ x: 0.5, y: 0.67, pressed: false }],
              },
        pointer: {
          tap: async (x, y) => {
            taps.push(`${x},${y}`);
            if (x === 0.5 && y === 0.75) page = 'purple';
          },
        },
      },
    );
    for (; t < 60000; t += 250) bot.tick();
    expect(taps.filter((p) => p.endsWith(',0.84')).length).toBe(2);
    expect(taps.filter((p) => p.endsWith(',0.8')).length).toBe(1);
  });
});

describe('帶回物品：切分頁沒成功', () => {
  it('點了分頁、頁面沒換（點到灰掉的分頁）→ 不再點同一頁已帶的格子（再點＝取消存入）', () => {
    // 實機：傳說頁 1 件帶完，分頁只認出 [傳說][其餘(0)]，點了灰掉的「其餘」沒反應 → 又點傳說那格，傳說裝被取消
    let t = 0;
    const taps: string[] = [];
    const store = { v: true };
    const keyboard = createKeyboard(new EventTarget(), { sleep: async () => {} });
    const bot = createBot(
      { ...DEFAULT_SETTINGS.bot, enabled: true },
      {
        keyboard,
        now: () => t,
        wonMvp: { get: () => store.v, set: (v) => void (store.v = v) },
        detectScreen: () => ({
          kind: 'result',
          x: 0.47,
          y: 0.94,
          keep: [{ x: 0.495, y: 0.85 }],
          keepTabs: [
            { x: 0.45, y: 0.77, pressed: true },
            { x: 0.55, y: 0.77, pressed: false },
          ],
        }),
        pointer: { tap: async (x) => void taps.push(`${x}`) },
      },
    );
    for (; t < 40000; t += 250) bot.tick();
    expect(taps.filter((x) => x === '0.495')).toHaveLength(1);
  });
});

describe('帶回物品：兩排物品格輪流被切出來', () => {
  it('這次切出另一排、格數比上一排少 → 不是「格數變少」，不等，接著帶', () => {
    // 實機 Bio Laboratory：紫色 48 件兩排，第一張切出下排 17 格（帶了 1 件），之後切出上排 7 格
    // → 被當成切割不完整，等了約 52 秒（20 次）才繼續帶
    let t = 0;
    let n = 0;
    const taps: { t: number; x: number; y: number }[] = [];
    const store = { v: true };
    const keyboard = createKeyboard(new EventTarget(), { sleep: async () => {} });
    const lower = Array.from({ length: 17 }, (_, i) => ({ x: 0.18 + i * 0.04, y: 0.847 }));
    const upper = Array.from({ length: 7 }, (_, i) => ({ x: 0.225 + i * 0.05, y: 0.72 }));
    const bot = createBot(
      { ...DEFAULT_SETTINGS.bot, enabled: true },
      {
        keyboard,
        now: () => t,
        wonMvp: { get: () => store.v, set: (v) => void (store.v = v) },
        detectScreen: () => {
          n++;
          return { kind: 'result', x: 0.512, y: 0.942, keep: taps.length ? upper : lower, keepTabs: [] };
        },
        pointer: { tap: async (x, y) => void taps.push({ t, x, y }) },
      },
    );
    for (; t < 60000; t += 250) bot.tick();
    const keeps = taps.filter((p) => p.y < 0.9);
    expect(keeps.length).toBeGreaterThanOrEqual(3);
    expect(keeps[2]!.t - keeps[0]!.t).toBeLessThan(20000);
  });
});

describe('打倒過 MVP 的標記：新一局開頭重設', () => {
  it('上一局的結算頁不是外掛處理的（外掛停著、手動開新局）→ 點初始技能時重設，不會把新局當成免費帶', () => {
    // 實機：停外掛時上一局（打倒過 MVP）結束、手動開了新局；外掛開回來後新局 1 分鐘就死，
    // 標記還是「打倒過 MVP」→ 付 zeny 帶了 Silk Robe
    let t = 0;
    const store = { v: true };
    let screen: 'skill' | null = 'skill';
    const keyboard = createKeyboard(new EventTarget(), { sleep: async () => {} });
    const bot = createBot(
      { ...DEFAULT_SETTINGS.bot, enabled: true },
      {
        keyboard,
        now: () => t,
        wonMvp: { get: () => store.v, set: (v) => void (store.v = v) },
        detectScreen: () => (screen === 'skill' ? { kind: 'start-skill', x: 0.28, y: 0.4 } : null),
        pointer: { tap: async () => void (screen = null) },
      },
    );
    for (; t < 5000; t += 250) bot.tick();
    expect(store.v).toBe(false);
  });
});

describe('打倒過 MVP 的標記：巢穴裡誤判成初始技能', () => {
  it('1 分鐘內才看過首領血條（巢穴戰中）時認出初始技能 → 不重設（新局開頭不會有首領）', () => {
    let t = 0;
    let bar = 0.003;
    let screen: 'skill' | null = null;
    const store = { v: true };
    const keyboard = createKeyboard(new EventTarget(), { sleep: async () => {} });
    const bot = createBot(
      { ...DEFAULT_SETTINGS.bot, enabled: true },
      {
        keyboard,
        now: () => t,
        bossBar: () => bar,
        wonMvp: { get: () => store.v, set: (v) => void (store.v = v) },
        detectScreen: () => (screen === 'skill' ? { kind: 'start-skill', x: 0.24, y: 0.89 } : null),
        pointer: { tap: async () => void (screen = null) },
      },
    );
    for (; t < 4000; t += 250) bot.tick();
    screen = 'skill';
    for (; t < 8000; t += 250) bot.tick();
    expect(store.v).toBe(true);
  });
});

describe('帶回物品：結算頁進場動畫', () => {
  it('格數還在變（先只切出 1 格）→ 等格數穩定才點，不點動畫中的那一格', () => {
    let t = 0;
    let n = 0;
    const taps: string[] = [];
    const store = { v: true };
    const keyboard = createKeyboard(new EventTarget(), { sleep: async () => {} });
    const bot = createBot(
      { ...DEFAULT_SETTINGS.bot, enabled: true },
      {
        keyboard,
        now: () => t,
        wonMvp: { get: () => store.v, set: (v) => void (store.v = v) },
        detectScreen: () => {
          n++;
          return {
            kind: 'result',
            x: 0.47,
            y: 0.94,
            keep: n <= 2 ? [{ x: 0.55, y: 0.8 }] : [0.3, 0.34, 0.38, 0.42].map((x) => ({ x, y: 0.75 })),
          };
        },
        pointer: { tap: async (x) => void taps.push(`${x}`) },
      },
    );
    for (; t < 20000; t += 250) bot.tick();
    expect(taps.slice(0, 3)).toEqual(['0.3', '0.34', '0.38']);
  });
});

describe('帶回物品：某些取樣格數變少', () => {
  it('切出的格數時多時少（2 排物品）→ 不因某張只切出 1 格就當成帶完、直接點再玩一次', () => {
    let t = 0;
    let n = 0;
    const taps: string[] = [];
    const store = { v: true };
    const keyboard = createKeyboard(new EventTarget(), { sleep: async () => {} });
    const full = [0.1, 0.15, 0.2, 0.25, 0.3].map((x) => ({ x, y: 0.75 }));
    const bot = createBot(
      { ...DEFAULT_SETTINGS.bot, enabled: true },
      {
        keyboard,
        now: () => t,
        wonMvp: { get: () => store.v, set: (v) => void (store.v = v) },
        detectScreen: () => {
          n++;
          return { kind: 'result', x: 0.47, y: 0.94, keep: n > 4 && n % 2 === 0 ? full.slice(0, 1) : full };
        },
        pointer: { tap: async (x) => void taps.push(`${x}`) },
      },
    );
    for (; t < 30000; t += 250) bot.tick();
    expect(taps.slice(0, 4)).toEqual(['0.1', '0.15', '0.2', '0.47']);
  });
});

describe('帶回物品：結算頁出現後先等', () => {
  it('結算頁出現 2.5 秒內不點物品格（進場動畫）', () => {
    let t = 0;
    const taps: number[] = [];
    const store = { v: true };
    const keyboard = createKeyboard(new EventTarget(), { sleep: async () => {} });
    const bot = createBot(
      { ...DEFAULT_SETTINGS.bot, enabled: true },
      {
        keyboard,
        now: () => t,
        wonMvp: { get: () => store.v, set: (v) => void (store.v = v) },
        detectScreen: () => ({ kind: 'result', x: 0.47, y: 0.94, keep: [0.3, 0.34, 0.38].map((x) => ({ x, y: 0.75 })) }),
        pointer: { tap: async () => void taps.push(t) },
      },
    );
    for (t = 1000; t < 20000; t += 250) bot.tick();
    expect(taps.length).toBeGreaterThan(0);
    expect(taps[0]! - 1000).toBeGreaterThanOrEqual(2500);
  });
});

describe('帶回物品：依位置挑最左邊沒點過的格子', () => {
  it('某張取樣只切出右邊幾格 → 不照索引點，等切到夠多格再從最左邊開始', () => {
    let t = 0;
    let n = 0;
    const taps: string[] = [];
    const store = { v: true };
    const keyboard = createKeyboard(new EventTarget(), { sleep: async () => {} });
    const full = [0.15, 0.2, 0.25, 0.3, 0.35, 0.4, 0.45].map((x) => ({ x, y: 0.76 }));
    const bot = createBot(
      { ...DEFAULT_SETTINGS.bot, enabled: true },
      {
        keyboard,
        now: () => t,
        wonMvp: { get: () => store.v, set: (v) => void (store.v = v) },
        detectScreen: () => {
          n++;
          // 前段只切出 2 格（右邊的），之後才完整
          return { kind: 'result', x: 0.47, y: 0.94, keep: n < 12 ? full.slice(5) : full };
        },
        pointer: { tap: async (x) => void taps.push(`${x}`) },
      },
    );
    for (; t < 40000; t += 250) bot.tick();
    expect(taps.slice(0, 3)).toEqual(['0.15', '0.2', '0.25']);
  });
});

describe('「不存放就離開？」退回結算頁', () => {
  const run = (won: boolean) => {
    let t = 0;
    let stage: 'result' | 'confirm' = 'result';
    const taps: string[] = [];
    const store = { v: won };
    const keyboard = createKeyboard(new EventTarget(), { sleep: async () => {} });
    const bot = createBot(
      { ...DEFAULT_SETTINGS.bot, enabled: true },
      {
        keyboard,
        now: () => t,
        wonMvp: { get: () => store.v, set: (v) => void (store.v = v) },
        detectScreen: () =>
          stage === 'confirm'
            ? { kind: 'dialog', x: 0.45, y: 0.53, alt: { x: 0.6, y: 0.53 } }
            : { kind: 'result', x: 0.47, y: 0.94, keep: [0.3, 0.34, 0.38].map((x) => ({ x, y: 0.75 })) },
        pointer: {
          tap: async (x) => {
            taps.push(`${x}`);
            if (stage === 'result' && x === 0.47) stage = 'confirm';
            else if (stage === 'confirm' && x === 0.45) stage = 'result';
            else if (stage === 'confirm' && x === 0.6) stage = 'result';
          },
        },
      },
    );
    for (; t < 120000; t += 250) bot.tick();
    return { taps, won: store.v };
  };

  it('不知道打倒過 MVP → 被退回不代表能免費帶（沒打倒也會跳、要付 zeny）→ 點仍要離開，不帶', () => {
    const { taps, won } = run(false);
    expect(won).toBe(false);
    expect(taps.slice(0, 2)).toEqual(['0.47', '0.6']);
    expect(taps).not.toContain('0.3');
  });

  it('辨識把右邊「仍要離開」當成主要按鈕（焦點藍框沒認到）→ 被退回時仍點左邊「重新選擇」', () => {
    let t = 0;
    let stage: 'result' | 'confirm' = 'result';
    const taps: string[] = [];
    const keyboard = createKeyboard(new EventTarget(), { sleep: async () => {} });
    const bot = createBot(
      { ...DEFAULT_SETTINGS.bot, enabled: true },
      {
        keyboard,
        now: () => t,
        wonMvp: { get: () => true, set: () => {} },
        detectScreen: () =>
          stage === 'confirm'
            ? { kind: 'dialog', x: 0.6, y: 0.53, alt: { x: 0.45, y: 0.53 } }
            : { kind: 'result', x: 0.47, y: 0.94 },
        pointer: {
          tap: async (x) => {
            taps.push(`${x}`);
            if (stage === 'result' && x === 0.47) stage = 'confirm';
            else if (stage === 'confirm') stage = 'result';
          },
        },
      },
    );
    for (; t < 20000; t += 250) bot.tick();
    const firstConfirm = taps.find((x) => x === '0.6' || x === '0.45');
    expect(firstConfirm).toBe('0.45');
  });

  it('確認框只切出右邊「仍要離開」一顆（兩顆按鈕黏成一塊）→ 被退回時按 Enter（預設焦點＝重新選擇），不點它', () => {
    let t = 0;
    let stage: 'result' | 'confirm' = 'result';
    const taps: string[] = [];
    const target = new EventTarget();
    target.addEventListener('keydown', (e) => {
      if ((e as KeyboardEvent).key === 'Enter' && stage === 'confirm') stage = 'result';
    });
    const keyboard = createKeyboard(target, { sleep: async () => {} });
    const bot = createBot(
      { ...DEFAULT_SETTINGS.bot, enabled: true },
      {
        keyboard,
        now: () => t,
        wonMvp: { get: () => true, set: () => {} },
        // 實機 Ant Hell 死亡結算頁：「不存放就離開？」只認出 0.588（仍要離開）
        detectScreen: () =>
          stage === 'confirm' ? { kind: 'dialog', x: 0.588, y: 0.54 } : { kind: 'result', x: 0.454, y: 0.925 },
        pointer: {
          tap: async (x) => {
            taps.push(`${x}`);
            if (stage === 'result' && x === 0.454) stage = 'confirm';
            else if (stage === 'confirm' && x === 0.588) stage = 'left' as never;
          },
        },
      },
    );
    for (; t < 15000; t += 250) bot.tick();
    expect(taps).not.toContain('0.588');
  });

  it('確認框只切出一顆按鈕、一直被退回 → 退回 3 次後點那顆（仍要離開），不無限按 Enter', () => {
    let t = 0;
    let stage: 'result' | 'confirm' | 'left' = 'result';
    const taps: string[] = [];
    const target = new EventTarget();
    target.addEventListener('keydown', (e) => {
      if ((e as KeyboardEvent).key === 'Enter' && stage === 'confirm') stage = 'result';
    });
    const keyboard = createKeyboard(target, { sleep: async () => {} });
    const bot = createBot(
      { ...DEFAULT_SETTINGS.bot, enabled: true },
      {
        keyboard,
        now: () => t,
        wonMvp: { get: () => true, set: () => {} },
        // 實機 Maya 死亡結算頁：帶 1 件後結算頁認不出物品格，「不存放就離開？」只認出 0.588
        detectScreen: () =>
          stage === 'confirm' ? { kind: 'dialog', x: 0.588, y: 0.54 } : stage === 'result' ? { kind: 'result', x: 0.434, y: 0.94 } : null,
        pointer: {
          tap: async (x) => {
            taps.push(`${x}`);
            if (stage === 'result' && x === 0.434) stage = 'confirm';
            else if (stage === 'confirm' && x === 0.588) stage = 'left';
          },
        },
      },
    );
    for (; t < 60000; t += 250) bot.tick();
    expect(taps).toContain('0.588');
  });

  it('確認框只切出一顆、輪到「點擊無效改按 Enter」的那一下 → 要離開時也不按 Enter（實機 Ant Hell：result/dialog 無限來回）', () => {
    for (const lag of [0, 1, 2, 3]) {
      let t = 0;
      let stage: 'result' | 'confirm' | 'left' = 'result';
      let resultTaps = 0;
      const taps: string[] = [];
      const target = new EventTarget();
      target.addEventListener('keydown', (e) => {
        if ((e as KeyboardEvent).key === 'Enter' && stage === 'confirm') stage = 'result';
      });
      const keyboard = createKeyboard(target, { sleep: async () => {} });
      const bot = createBot(
        { ...DEFAULT_SETTINGS.bot, enabled: true },
        {
          keyboard,
          now: () => t,
          wonMvp: { get: () => true, set: () => {} },
          detectScreen: () =>
            stage === 'confirm' ? { kind: 'dialog', x: 0.588, y: 0.54 } : stage === 'result' ? { kind: 'result', x: 0.431, y: 0.94 } : null,
          pointer: {
            tap: async (x) => {
              taps.push(`${x}`);
              // 前幾下點結算頁沒反應（打亂點擊次數的奇偶）
              if (stage === 'result' && x === 0.431 && ++resultTaps > lag) stage = 'confirm';
              else if (stage === 'confirm' && x === 0.588) stage = 'left';
            },
          },
        },
      );
      for (; t < 90000; t += 250) bot.tick();
      expect(stage, `lag ${lag}`).toBe('left');
    }
  });

  it('3 件都點了還一直被退回（點沒生效）→ 退回 3 次後點仍要離開，不無限來回', () => {
    const { taps } = run(true);
    expect(taps.filter((x) => x === '0.45').length).toBeLessThanOrEqual(3);
    expect(taps).toContain('0.6');
  });
});

describe('結算頁帶物品後焦點移走、被誤判成別的畫面', () => {
  it('帶完 1 件後結算頁被判成選地圖（點下去會進城鎮）→ 仍點帶物品前認出的再玩一次', () => {
    let t = 0;
    let stage: 'result' | 'after' | 'done' = 'result';
    const taps: string[] = [];
    const keyboard = createKeyboard(new EventTarget(), { sleep: async () => {} });
    const bot = createBot(
      { ...DEFAULT_SETTINGS.bot, enabled: true },
      {
        keyboard,
        now: () => t,
        wonMvp: { get: () => true, set: () => {} },
        detectScreen: () =>
          stage === 'result'
            ? { kind: 'result', x: 0.47, y: 0.94, keep: [{ x: 0.5, y: 0.85 }] }
            : stage === 'after'
              ? { kind: 'map-select', x: 0.53, y: 0.94 } // 前往 Prontera
              : null,
        pointer: {
          tap: async (x) => {
            taps.push(`${x}`);
            if (x === 0.5 && stage === 'result') stage = 'after';
            else if (x === 0.47 || x === 0.53) stage = 'done';
          },
        },
      },
    );
    for (; t < 30000; t += 250) bot.tick();
    expect(taps).toContain('0.5');
    expect(taps).not.toContain('0.53');
    expect(taps).toContain('0.47');
  });

  it('帶完 1 件後結算頁認不出（焦點移走）→ 照帶物品前切出的格子位置繼續帶滿 3 件，再點再玩一次', () => {
    let t = 0;
    let stage: 'result' | 'after' | 'done' = 'result';
    const taps: string[] = [];
    const keyboard = createKeyboard(new EventTarget(), { sleep: async () => {} });
    const tiles = [0.19, 0.22, 0.26, 0.3, 0.38].map((x) => ({ x, y: 0.85 }));
    const bot = createBot(
      { ...DEFAULT_SETTINGS.bot, enabled: true },
      {
        keyboard,
        now: () => t,
        wonMvp: { get: () => true, set: () => {} },
        // 實機 Maya 死亡結算頁：帶 1 件後版面不變，但認成別的畫面 / 認不出
        detectScreen: () =>
          stage === 'result'
            ? { kind: 'result', x: 0.43, y: 0.94, keep: tiles }
            : stage === 'after'
              ? { kind: 'modal', x: 0.5, y: 0.6 }
              : null,
        pointer: {
          tap: async (x) => {
            taps.push(`${x}`);
            if (x === 0.19 && stage === 'result') stage = 'after';
            else if (x === 0.43) stage = 'done';
          },
        },
      },
    );
    for (; t < 60000; t += 250) bot.tick();
    expect(taps.filter((x) => ['0.19', '0.22', '0.26'].includes(x))).toEqual(['0.19', '0.22', '0.26']);
    expect(taps.at(-1)).toBe('0.43');
  });

  it('帶完 1 件後仍認得出結算頁、但切不出物品格 → 照帶物品前的格子位置繼續帶滿 3 件（實機：紫色 48 件 2 排，帶 1 件後卡住）', () => {
    let t = 0;
    let stage: 'result' | 'after' | 'done' = 'result';
    const taps: string[] = [];
    const keyboard = createKeyboard(new EventTarget(), { sleep: async () => {} });
    const tiles = [0.19, 0.22, 0.26, 0.3, 0.38].map((x) => ({ x, y: 0.85 }));
    const bot = createBot(
      { ...DEFAULT_SETTINGS.bot, enabled: true },
      {
        keyboard,
        now: () => t,
        wonMvp: { get: () => true, set: () => {} },
        detectScreen: () =>
          stage === 'result'
            ? { kind: 'result', x: 0.43, y: 0.94, keep: tiles }
            : stage === 'after'
              ? { kind: 'result', x: 0.43, y: 0.94 }
              : null,
        pointer: {
          tap: async (x) => {
            taps.push(`${x}`);
            if (x === 0.19 && stage === 'result') stage = 'after';
            else if (x === 0.43) stage = 'done';
          },
        },
      },
    );
    for (; t < 60000; t += 250) bot.tick();
    expect(taps.filter((x) => ['0.19', '0.22', '0.26'].includes(x))).toEqual(['0.19', '0.22', '0.26']);
    expect(taps.at(-1)).toBe('0.43');
  });

  it('之後跳「不存放就離開？」→ 點仍要離開（退回去會點到已存入的格子＝取消存入）', () => {
    let t = 0;
    let stage: 'result' | 'after' | 'confirm' | 'done' = 'result';
    const taps: string[] = [];
    const keyboard = createKeyboard(new EventTarget(), { sleep: async () => {} });
    const bot = createBot(
      { ...DEFAULT_SETTINGS.bot, enabled: true },
      {
        keyboard,
        now: () => t,
        wonMvp: { get: () => true, set: () => {} },
        detectScreen: () =>
          stage === 'result'
            ? { kind: 'result', x: 0.47, y: 0.94, keep: [{ x: 0.5, y: 0.85 }] }
            : stage === 'after'
              ? { kind: 'map-select', x: 0.53, y: 0.94 }
              : stage === 'confirm'
                ? { kind: 'dialog', x: 0.45, y: 0.53, alt: { x: 0.6, y: 0.53 } }
                : null,
        pointer: {
          tap: async (x) => {
            taps.push(`${x}`);
            if (x === 0.5 && stage === 'result') stage = 'after';
            else if (x === 0.47 && stage === 'after') stage = 'confirm';
            else if (stage === 'confirm') stage = x === 0.6 ? 'done' : 'after';
          },
        },
      },
    );
    for (; t < 40000; t += 250) bot.tick();
    expect(taps).not.toContain('0.45');
    expect(taps).toContain('0.6');
  });
});

describe('倉庫已滿', () => {
  it('跳出替換視窗 → 點取消、不再帶；「不存放就離開？」點仍要離開', () => {
    let t = 0;
    let stage: 'result' | 'picker' | 'confirm' = 'result';
    const taps: string[] = [];
    const store = { v: true };
    const keyboard = createKeyboard(new EventTarget(), { sleep: async () => {} });
    const bot = createBot(
      { ...DEFAULT_SETTINGS.bot, enabled: true },
      {
        keyboard,
        now: () => t,
        wonMvp: { get: () => store.v, set: (v) => void (store.v = v) },
        detectScreen: () =>
          stage === 'picker'
            ? { kind: 'storage-full', x: 0.6, y: 0.68 }
            : stage === 'confirm'
              ? { kind: 'dialog', x: 0.45, y: 0.53, alt: { x: 0.6, y: 0.53 } }
              : { kind: 'result', x: 0.47, y: 0.94, keep: [0.3, 0.34, 0.38].map((x) => ({ x, y: 0.75 })) },
        pointer: {
          tap: async (x) => {
            taps.push(`${x}`);
            if (stage === 'result' && x === 0.3) stage = 'picker';
            else if (stage === 'picker' && x === 0.6) stage = 'result';
            else if (stage === 'result' && x === 0.47) stage = 'confirm';
          },
        },
      },
    );
    for (; t < 40000; t += 250) bot.tick();
    // 帶第 1 件 → 替換視窗點取消 → 不再帶 → 再玩一次 →「不存放就離開？」點仍要離開
    expect(taps.slice(0, 4)).toEqual(['0.3', '0.6', '0.47', '0.6']);
  });
});

describe('倉庫已滿誤判', () => {
  it('對局中（還沒看過結算頁）認成替換視窗 → 不理；之後的結算頁照樣帶 3 件（實機 Rachel 巢穴：結算頁一件都沒帶）', () => {
    let t = 0;
    let stage: 'play' | 'result' = 'play';
    const taps: string[] = [];
    const store = { v: true };
    const keyboard = createKeyboard(new EventTarget(), { sleep: async () => {} });
    const bot = createBot(
      { ...DEFAULT_SETTINGS.bot, enabled: true },
      {
        keyboard,
        now: () => t,
        wonMvp: { get: () => store.v, set: (v) => void (store.v = v) },
        detectScreen: () =>
          stage === 'play'
            ? { kind: 'storage-full', x: 0.71, y: 0.24 }
            : { kind: 'result', x: 0.47, y: 0.94, keep: [0.3, 0.34, 0.38].map((x) => ({ x, y: 0.75, w: 0.033 })), keepTabs: [{ x: 0.45, y: 0.69, pressed: true }] },
        pointer: { tap: async (x, y) => void taps.push(`${x},${y}`) },
      },
    );
    for (; t < 5000; t += 250) bot.tick();
    expect(taps).not.toContain('0.71,0.24');
    stage = 'result';
    for (; t < 45000; t += 250) bot.tick();
    expect(taps.filter((p) => p.endsWith(',0.75')).length).toBe(3);
  });
});

describe('一般走位撞牆', () => {
  it('按著方向鍵小地圖位置 2 秒沒動 → 轉 90° 繞路', () => {
    let t = 0;
    let p = { x: 50, y: 50 };
    let wall = false;
    const keyboard = createKeyboard(new EventTarget(), { sleep: async () => {} });
    const bot = createBot(
      { ...DEFAULT_SETTINGS.bot, enabled: true, mode: 'circle', circlePeriodMs: 600000 },
      { keyboard, now: () => t, readMinimap: () => ({ player: { ...p }, boss: null, altars: [] }) },
    );
    const seen: string[] = [];
    for (; t < 12000; t += 100) {
      if (t === 3000) wall = true;
      bot.tick();
      const held = bot.state.dirs;
      if (!wall) p = { x: p.x + (held.includes('right') ? 0.3 : 0), y: p.y - (held.includes('up') ? 0.3 : 0) };
      if (t > 6000) seen.push(held.join('+'));
    }
    expect(bot.state.activity).toBe('patrol');
    // 週期 600 秒的大圈在這段時間都往正右；撞牆後應出現轉 90° 的方向
    expect(seen.some((d) => d.includes('up') || d.includes('down'))).toBe(true);
  });
});

describe('一般首領戰中被視窗短暫暫停', () => {
  it('時鐘只停一下 → 不當成巢穴，首領打完不會去找出口', () => {
    let t = 0;
    let digit = 0;
    let clockRuns = true;
    let bar = 0.003;
    const keyboard = createKeyboard(new EventTarget(), { sleep: async () => {} });
    const glyph = () => Uint8Array.from({ length: 300 }, (_, i) => ((i * 7 + digit * 13) % 5 === 0 ? 1 : 0));
    const bot = createBot(
      { ...DEFAULT_SETTINGS.bot, enabled: true },
      {
        keyboard,
        now: () => t,
        clockGlyph: () => {
          if (clockRuns) digit++;
          return glyph();
        },
        bossBar: () => bar,
        approachExit: () => ['up'],
        detectScreen: () => (clockRuns ? null : { kind: 'modal', x: 0.5, y: 0.7 }),
        pointer: { tap: async () => {} },
      },
    );
    const run = (ms: number) => {
      for (let e = 0; e < ms; e += 250) {
        t += 250;
        bar = Math.max(0, bar - 0.00002);
        bot.tick();
      }
    };
    run(5000);
    clockRuns = false; // 視窗暫停（畫面上有視窗）
    run(4000);
    clockRuns = true;
    run(3000);
    bar = 0; // 首領被打倒
    run(4000);
    expect(bot.state.activity).not.toBe('enter');
  });
});

describe('巢穴：時鐘剛停住首領就出現（載入後立刻開打）', () => {
  it('沒有視窗 → 仍判定為巢穴戰，打完找出口', () => {
    let t = 0;
    let digit = 0;
    let frozenClock = false;
    let bar = 0;
    const keyboard = createKeyboard(new EventTarget(), { sleep: async () => {} });
    const glyph = () => Uint8Array.from({ length: 300 }, (_, i) => ((i * 7 + digit * 13) % 5 === 0 ? 1 : 0));
    const bot = createBot(
      { ...DEFAULT_SETTINGS.bot, enabled: true, karmaRoute: 'off' },
      {
        keyboard,
        now: () => t,
        clockGlyph: () => {
          if (!frozenClock) digit++;
          return glyph();
        },
        bossBar: () => bar,
        approachExit: () => ['up'],
      },
    );
    const run = (ms: number) => {
      for (let e = 0; e < ms; e += 250) (t += 250), bot.tick();
    };
    run(4000);
    frozenClock = true;
    run(3500); // 停住剛被判定
    bar = 0.003;
    for (let i = 0; i < 10; i++) (bar -= 0.0001), run(500);
    bar = 0;
    run(2000);
    expect(bot.state.activity).toBe('enter');
    expect(bot.state.dirs).toEqual(['up']);
  });
});

describe('原地圖首領戰中時鐘停住（寶箱視窗）', () => {
  it('小地圖沒看到傳送（沒進巢穴）→ 首領打完不找出口', () => {
    let t = 0;
    let digit = 0;
    let frozenClock = false;
    let bar = 0;
    const p = { x: 40, y: 40 };
    const keyboard = createKeyboard(new EventTarget(), { sleep: async () => {} });
    const glyph = () => Uint8Array.from({ length: 300 }, (_, i) => ((i * 7 + digit * 13) % 5 === 0 ? 1 : 0));
    const bot = createBot(
      { ...DEFAULT_SETTINGS.bot, enabled: true },
      {
        keyboard,
        now: () => t,
        clockGlyph: () => {
          if (!frozenClock) digit++;
          return glyph();
        },
        bossBar: () => bar,
        approachExit: () => ['up'],
        readMinimap: () => ({ player: { ...p }, boss: null }),
      },
    );
    const run = (ms: number) => {
      for (let e = 0; e < ms; e += 250) (t += 250), bot.tick();
    };
    run(4000);
    bar = 0.003;
    run(2000);
    frozenClock = true; // 時鐘停住，但角色沒傳送（仍在原地圖）
    for (let i = 0; i < 10; i++) (bar -= 0.0001), run(500);
    bar = 0;
    frozenClock = false;
    run(6000);
    expect(bot.state.activity).not.toBe('enter');
  });
});

describe('進巢穴的載入畫面', () => {
  it('載入中讀不到時鐘（停住判定短暫解除）→ 仍認成巢穴戰，打完記下打倒過 MVP', () => {
    let t = 0;
    let digit = 0;
    let frozenClock = false;
    let loading = false;
    let bar = 0;
    let p = { x: 40, y: 40 };
    const store = { v: false };
    const keyboard = createKeyboard(new EventTarget(), { sleep: async () => {} });
    const glyph = () => Uint8Array.from({ length: 300 }, (_, i) => ((i * 7 + digit * 13) % 5 === 0 ? 1 : 0));
    const bot = createBot(
      { ...DEFAULT_SETTINGS.bot, enabled: true },
      {
        keyboard,
        now: () => t,
        clockGlyph: () => {
          if (loading) return null;
          if (!frozenClock) digit++;
          return glyph();
        },
        bossBar: () => bar,
        approachExit: () => ['up'],
        readMinimap: () => (loading ? null : { player: { ...p }, boss: null }),
        wonMvp: { get: () => store.v, set: (v) => void (store.v = v) },
      },
    );
    const run = (ms: number) => {
      for (let e = 0; e < ms; e += 250) (t += 250), bot.tick();
    };
    run(4000);
    frozenClock = true;
    run(4000);
    loading = true; // 走進入口 → 載入畫面
    run(3000);
    p = { x: 10, y: 70 };
    loading = false;
    run(2000);
    bar = 0.003;
    for (let i = 0; i < 10; i++) (bar -= 0.0001), run(500);
    bar = 0;
    run(8000);
    expect(store.v).toBe(true);
    expect(bot.state.activity).toBe('enter'); // 找出口
  });
});

describe('打倒 MVP 後馬上走因果路線傳送門', () => {
  it('首領血條消失不到 5 秒就進 Niflheim（下一隻首領血條出現）→ 看到路線傳送門就記下打倒過 MVP（實機 Turtle General → Rangrid）', () => {
    // 路線傳送門（Niflheim / Valhalla）只在打倒 MVP 後出現（mvp_raid.gd offer_exits）。實機：打倒後 3 秒就走進紅門，
    // Rangrid 血條接著出現 →「血條消失 5 秒」一直不成立，打倒過 MVP 沒記到（打 Rangrid 時死掉＝結算頁不免費帶）
    let t = 0;
    let digit = 0;
    let frozenClock = false;
    let bar = 0;
    let route = false;
    let p = { x: 40, y: 40 };
    const store = { v: false };
    const keyboard = createKeyboard(new EventTarget(), { sleep: async () => {} });
    const glyph = () => Uint8Array.from({ length: 300 }, (_, i) => ((i * 7 + digit * 13) % 5 === 0 ? 1 : 0));
    const bot = createBot(
      { ...DEFAULT_SETTINGS.bot, enabled: true, karmaRoute: 'niflheim' },
      {
        keyboard,
        now: () => t,
        clockGlyph: () => {
          if (!frozenClock) digit++;
          return glyph();
        },
        bossBar: () => bar,
        approachExit: () => ['up'],
        routeLabel: () => (route ? { x: 0.1, y: -0.1 } : null),
        readMinimap: () => ({ player: { ...p }, boss: null }),
        wonMvp: { get: () => store.v, set: (v) => void (store.v = v) },
      },
    );
    const run = (ms: number) => {
      for (let e = 0; e < ms; e += 250) (t += 250), bot.tick();
    };
    run(4000);
    frozenClock = true;
    run(4000);
    p = { x: 10, y: 70 }; // 走進巢穴
    run(2000);
    bar = 0.003;
    for (let i = 0; i < 10; i++) (bar -= 0.0001), run(500);
    bar = 0; // 打倒
    route = true;
    run(3000);
    route = false;
    p = { x: 60, y: 20 }; // 進 Niflheim
    bar = 0.004; // Rangrid
    for (let i = 0; i < 20; i++) (bar -= 0.0001), run(500);
    expect(store.v).toBe(true);
  });
});

describe('打倒 MVP 後沒看到路線傳送門名稱就被傳走', () => {
  it('巢穴戰中首領血條消失 2 秒以上後被傳送（小地圖跳動）→ 記下打倒過 MVP（巢穴只有打倒後才出得去；實機 Turtle General → Rangrid，名稱沒認到）', () => {
    let t = 0;
    let digit = 0;
    let frozenClock = false;
    let bar = 0;
    let p = { x: 40, y: 40 };
    const store = { v: false };
    const keyboard = createKeyboard(new EventTarget(), { sleep: async () => {} });
    const glyph = () => Uint8Array.from({ length: 300 }, (_, i) => ((i * 7 + digit * 13) % 5 === 0 ? 1 : 0));
    const bot = createBot(
      { ...DEFAULT_SETTINGS.bot, enabled: true, karmaRoute: 'niflheim' },
      {
        keyboard,
        now: () => t,
        clockGlyph: () => {
          if (!frozenClock) digit++;
          return glyph();
        },
        bossBar: () => bar,
        approachExit: () => ['up'],
        readMinimap: () => ({ player: { ...p }, boss: null }),
        wonMvp: { get: () => store.v, set: (v) => void (store.v = v) },
      },
    );
    const run = (ms: number) => {
      for (let e = 0; e < ms; e += 250) (t += 250), bot.tick();
    };
    run(4000);
    frozenClock = true;
    run(4000);
    p = { x: 10, y: 70 };
    run(2000);
    bar = 0.003;
    for (let i = 0; i < 10; i++) (bar -= 0.0001), run(500);
    bar = 0;
    run(3000);
    p = { x: 60, y: 20 }; // 進 Niflheim（沒認到名稱）
    run(500);
    bar = 0.004;
    for (let i = 0; i < 20; i++) (bar -= 0.0001), run(500);
    expect(store.v).toBe(true);
  });
});

describe('巢穴戰中被首領技能拉走', () => {
  it('首領血條一直在、小地圖位置跳一下（技能拉人，沒有載入畫面）→ 不記打倒過 MVP（實機 Ant Hell Maya 45% 時就記成打倒過）', () => {
    let t = 0;
    let digit = 0;
    let frozenClock = false;
    let bar = 0;
    let p = { x: 40, y: 40 };
    const store = { v: false };
    const keyboard = createKeyboard(new EventTarget(), { sleep: async () => {} });
    const glyph = () => Uint8Array.from({ length: 300 }, (_, i) => ((i * 7 + digit * 13) % 5 === 0 ? 1 : 0));
    const bot = createBot(
      { ...DEFAULT_SETTINGS.bot, enabled: true },
      {
        keyboard,
        now: () => t,
        clockGlyph: () => {
          if (!frozenClock) digit++;
          return glyph();
        },
        bossBar: () => bar,
        approachExit: () => ['up'],
        readMinimap: () => ({ player: { ...p }, boss: null }),
        wonMvp: { get: () => store.v, set: (v) => void (store.v = v) },
      },
    );
    const run = (ms: number) => {
      for (let e = 0; e < ms; e += 250) (t += 250), bot.tick();
    };
    run(4000);
    frozenClock = true;
    run(4000);
    p = { x: 10, y: 70 };
    run(2000);
    bar = 0.004;
    for (let i = 0; i < 10; i++) (bar -= 0.0001), run(500);
    p = { x: 60, y: 20 }; // 被拉走
    for (let i = 0; i < 10; i++) (bar -= 0.0001), run(500);
    expect(store.v).toBe(false);
  });
});

describe('打倒 MVP 後被傳走，中間有載入畫面', () => {
  it('小地圖中斷 2 秒（載入畫面）後出現在別處、下一隻首領血條接著出現 → 仍記下打倒過 MVP（實機 Turtle General → Valhalla，時間一直停著）', () => {
    let t = 0;
    let digit = 0;
    let frozenClock = false;
    let bar = 0;
    let loading = false;
    let p = { x: 40, y: 40 };
    const store = { v: false };
    const keyboard = createKeyboard(new EventTarget(), { sleep: async () => {} });
    const glyph = () => Uint8Array.from({ length: 300 }, (_, i) => ((i * 7 + digit * 13) % 5 === 0 ? 1 : 0));
    const bot = createBot(
      { ...DEFAULT_SETTINGS.bot, enabled: true, karmaRoute: 'niflheim' },
      {
        keyboard,
        now: () => t,
        clockGlyph: () => {
          if (!frozenClock) digit++;
          return glyph();
        },
        bossBar: () => bar,
        approachExit: () => ['up'],
        readMinimap: () => (loading ? null : { player: { ...p }, boss: null }),
        wonMvp: { get: () => store.v, set: (v) => void (store.v = v) },
      },
    );
    const run = (ms: number) => {
      for (let e = 0; e < ms; e += 250) (t += 250), bot.tick();
    };
    run(4000);
    frozenClock = true;
    run(4000);
    p = { x: 10, y: 70 };
    run(2000);
    bar = 0.003;
    for (let i = 0; i < 10; i++) (bar -= 0.0001), run(500);
    bar = 0;
    run(2500);
    loading = true;
    run(2000);
    loading = false;
    p = { x: 60, y: 20 };
    bar = 0.004; // Rangrid 血條接著出現（打倒後不到 5 秒）
    for (let i = 0; i < 20; i++) (bar -= 0.0001), run(500);
    expect(store.v).toBe(true);
  });
});

describe('巢穴判斷：亮地板偶發的單張誤判視窗', () => {
  it('每 3 秒短暫誤認一次視窗（沒點）→ 不影響巢穴判定，打完照樣記下打倒過 MVP', () => {
    // 實機 Rachel Sanctuary：亮地板每幾秒被誤認一次（城鎮選單 / 對話框，只出現一張、沒點），
    // 「最近 5 秒內看過視窗」一直成立 → 巢穴戰判定不起來 → 打倒 Gloom Under Night 卻沒記成打倒過 MVP
    let t = 0;
    let digit = 0;
    let frozenClock = false;
    let loading = false;
    let bar = 0;
    let p = { x: 40, y: 40 };
    const store = { v: false };
    const keyboard = createKeyboard(new EventTarget(), { sleep: async () => {} });
    const glyph = () => Uint8Array.from({ length: 300 }, (_, i) => ((i * 7 + digit * 13) % 5 === 0 ? 1 : 0));
    let calls = 0;
    const bot = createBot(
      { ...DEFAULT_SETTINGS.bot, enabled: true },
      {
        keyboard,
        now: () => t,
        clockGlyph: () => {
          if (loading) return null;
          if (!frozenClock) digit++;
          return glyph();
        },
        bossBar: () => bar,
        approachExit: () => ['up'],
        readMinimap: () => (loading ? null : { player: { ...p }, boss: null }),
        wonMvp: { get: () => store.v, set: (v) => void (store.v = v) },
        // 每 6 次取樣（約 3 秒）冒出一張誤判，下一張就消失
        detectScreen: () => (++calls % 6 === 0 ? { kind: 'hub', x: 0.5, y: 0.5 } : null),
        pointer: { tap: async () => {} },
      },
    );
    const run = (ms: number) => {
      for (let e = 0; e < ms; e += 250) (t += 250), bot.tick();
    };
    run(4000);
    frozenClock = true;
    run(4000);
    loading = true;
    run(3000);
    p = { x: 10, y: 70 };
    loading = false;
    run(2000);
    bar = 0.003;
    for (let i = 0; i < 20; i++) (bar -= 0.0001), run(500);
    bar = 0;
    run(8000);
    expect(store.v).toBe(true);
  });
});

describe('打倒過 MVP：勝利選擇視窗', () => {
  it('首領一死就跳出「擊敗 MVP！要繼續戰鬥嗎？」（HUD 被蓋住、血條消失不到 5 秒）→ 點它時記下打倒過 MVP', () => {
    // 實機 Rachel Sanctuary / Valhalla：勝利視窗馬上出現，點完回地圖巢穴戰狀態就清掉，原本的「血條消失 5 秒＋HUD 在」條件來不及成立
    let t = 0;
    let bar = 0.003;
    let win = false;
    const store = { v: false };
    const keyboard = createKeyboard(new EventTarget(), { sleep: async () => {} });
    const bot = createBot(
      { ...DEFAULT_SETTINGS.bot, enabled: true },
      {
        keyboard,
        now: () => t,
        bossBar: () => bar,
        wonMvp: { get: () => store.v, set: (v) => void (store.v = v) },
        detectScreen: () => (win ? { kind: 'dialog', x: 0.5, y: 0.55, victory: true } : null),
        pointer: { tap: async () => void (win = false) },
      },
    );
    for (; t < 6000; t += 250) bot.tick();
    bar = 0;
    win = true;
    for (; t < 9000; t += 250) bot.tick();
    expect(store.v).toBe(true);
  });

  it('最近沒打過首領時出現的同款視窗不算（不誤記成免費帶物品）', () => {
    let t = 0;
    let win = true;
    const store = { v: false };
    const keyboard = createKeyboard(new EventTarget(), { sleep: async () => {} });
    const bot = createBot(
      { ...DEFAULT_SETTINGS.bot, enabled: true },
      {
        keyboard,
        now: () => t,
        bossBar: () => 0,
        wonMvp: { get: () => store.v, set: (v) => void (store.v = v) },
        detectScreen: () => (win ? { kind: 'dialog', x: 0.5, y: 0.55, victory: true } : null),
        pointer: { tap: async () => void (win = false) },
      },
    );
    for (; t < 5000; t += 250) bot.tick();
    expect(store.v).toBe(false);
  });
});

describe('巢穴判斷：沒看到傳送也能認出', () => {
  it('時鐘停住＋首領血條連續 8 秒以上 → 巢穴戰，打完記下打倒過 MVP', () => {
    let t = 0;
    let digit = 0;
    let frozenClock = false;
    let bar = 0;
    const store = { v: false };
    const keyboard = createKeyboard(new EventTarget(), { sleep: async () => {} });
    const glyph = () => Uint8Array.from({ length: 300 }, (_, i) => ((i * 7 + digit * 13) % 5 === 0 ? 1 : 0));
    const bot = createBot(
      { ...DEFAULT_SETTINGS.bot, enabled: true },
      {
        keyboard,
        now: () => t,
        clockGlyph: () => {
          if (!frozenClock) digit++;
          return glyph();
        },
        bossBar: () => bar,
        approachExit: () => ['up'],
        readMinimap: () => ({ player: { x: 40, y: 40 }, boss: null }),
        wonMvp: { get: () => store.v, set: (v) => void (store.v = v) },
      },
    );
    const run = (ms: number) => {
      for (let e = 0; e < ms; e += 250) (t += 250), bot.tick();
    };
    run(4000);
    frozenClock = true;
    run(4000);
    bar = 0.003;
    for (let i = 0; i < 24; i++) (bar -= 0.0001), run(500);
    bar = 0;
    run(8000);
    expect(store.v).toBe(true);
  });

  it('走進巢穴後載入畫面讓時鐘讀數跳一次、MVP 3 秒就被打倒 → 仍認成巢穴戰、記下打倒過 MVP（實機 Byalan Island Kraken：傳送後 0.7 秒時鐘「跳動」）', () => {
    let t = 0;
    let digit = 0;
    let frozenClock = false;
    let bar = 0;
    let pos = { x: 40, y: 40 };
    const store = { v: false };
    const keyboard = createKeyboard(new EventTarget(), { sleep: async () => {} });
    const glyph = () => Uint8Array.from({ length: 300 }, (_, i) => ((i * 7 + digit * 13) % 5 === 0 ? 1 : 0));
    const bot = createBot(
      { ...DEFAULT_SETTINGS.bot, enabled: true },
      {
        keyboard,
        now: () => t,
        clockGlyph: () => {
          if (!frozenClock) digit++;
          return glyph();
        },
        bossBar: () => bar,
        approachExit: () => ['up'],
        readMinimap: () => ({ player: pos, boss: null }),
        wonMvp: { get: () => store.v, set: (v) => void (store.v = v) },
      },
    );
    const run = (ms: number) => {
      for (let e = 0; e < ms; e += 250) (t += 250), bot.tick();
    };
    run(4000);
    frozenClock = true; // 入口開了
    run(4000);
    // 載入畫面：時鐘讀數（每秒取樣）在傳送前後連續變了兩筆 → 被當成走動，時間點落在傳送後 1 秒內
    digit++, run(500);
    pos = { x: 120, y: 120 }; // 走進入口（傳送）
    run(500);
    digit++, run(1000);
    run(5000);
    bar = 0.003;
    for (let i = 0; i < 6; i++) (bar -= 0.0003), run(500); // 3 秒就打倒
    bar = 0;
    run(8000);
    expect(store.v).toBe(true);
  });

  it('載入較久：傳送後 1.7 秒才判定出時鐘「跳動」→ 仍認成巢穴戰（實機 Thor Volcano Ifrit：jump 5181 / clk 3454，沒記到打倒過）', () => {
    let t = 0;
    let digit = 0;
    let frozenClock = false;
    let bar = 0;
    let pos = { x: 40, y: 40 };
    const store = { v: false };
    const keyboard = createKeyboard(new EventTarget(), { sleep: async () => {} });
    const glyph = () => Uint8Array.from({ length: 300 }, (_, i) => ((i * 7 + digit * 13) % 5 === 0 ? 1 : 0));
    const bot = createBot(
      { ...DEFAULT_SETTINGS.bot, enabled: true },
      {
        keyboard,
        now: () => t,
        clockGlyph: () => {
          if (!frozenClock) digit++;
          return glyph();
        },
        bossBar: () => bar,
        approachExit: () => ['up'],
        readMinimap: () => ({ player: pos, boss: null }),
        wonMvp: { get: () => store.v, set: (v) => void (store.v = v) },
      },
    );
    const run = (ms: number) => {
      for (let e = 0; e < ms; e += 250) (t += 250), bot.tick();
    };
    run(4000);
    frozenClock = true; // 入口開了
    run(4000);
    // 載入畫面較久：傳送後約 1.7 秒時鐘讀數才連續變兩筆（被當成走動）
    pos = { x: 120, y: 120 }; // 走進入口（傳送）
    run(750);
    digit++, run(1000);
    digit++, run(1000);
    run(4000);
    bar = 0.003;
    for (let i = 0; i < 6; i++) (bar -= 0.0003), run(500); // 3 秒就打倒
    bar = 0;
    run(8000);
    expect(store.v).toBe(true);
  });

  it('打首領時死掉（血條和 HUD 一起消失、換成結算頁）→ 不算打倒 MVP（實機：被 Beelzebub 打倒，卻當成打倒、花約 100 萬 zeny 帶物品）', () => {
    let t = 0;
    let digit = 0;
    let frozenClock = false;
    let bar = 0;
    let hud = true;
    const store = { v: false };
    const keyboard = createKeyboard(new EventTarget(), { sleep: async () => {} });
    const glyph = () => Uint8Array.from({ length: 300 }, (_, i) => ((i * 7 + digit * 13) % 5 === 0 ? 1 : 0));
    const bot = createBot(
      { ...DEFAULT_SETTINGS.bot, enabled: true },
      {
        keyboard,
        now: () => t,
        clockGlyph: () => {
          if (!frozenClock) digit++;
          return hud ? glyph() : null;
        },
        bossBar: () => (hud ? bar : 0),
        approachExit: () => ['up'],
        readHp: () => (hud ? { fill: 20, low: false } : null),
        readMinimap: () => (hud ? { player: { x: 40, y: 40 }, boss: null } : null),
        wonMvp: { get: () => store.v, set: (v) => void (store.v = v) },
      },
    );
    const run = (ms: number) => {
      for (let e = 0; e < ms; e += 250) (t += 250), bot.tick();
    };
    run(4000);
    frozenClock = true;
    run(4000);
    bar = 0.003;
    for (let i = 0; i < 24; i++) (bar -= 0.0001), run(500);
    hud = false; // 死亡：結算頁蓋掉 HUD，血條跟著消失
    run(10000);
    expect(store.v).toBe(false);
  });
});

describe('出巢穴回原地圖', () => {
  it('小地圖位置跳動（傳送）→ 不再找出口，即使原地圖首領血條一直出現', () => {
    let t = 0;
    let digit = 0;
    let frozenClock = false;
    let bar = 0;
    let p = { x: 40, y: 40 };
    let mmVisible = true;
    const keyboard = createKeyboard(new EventTarget(), { sleep: async () => {} });
    const glyph = () => Uint8Array.from({ length: 300 }, (_, i) => ((i * 7 + digit * 13) % 5 === 0 ? 1 : 0));
    const bot = createBot(
      { ...DEFAULT_SETTINGS.bot, enabled: true },
      {
        keyboard,
        now: () => t,
        clockGlyph: () => {
          if (!frozenClock) digit++;
          return glyph();
        },
        bossBar: () => bar,
        approachExit: () => ['up'],
        readMinimap: () => (mmVisible ? { player: { ...p }, boss: null } : null),
      },
    );
    const run = (ms: number) => {
      for (let e = 0; e < ms; e += 250) (t += 250), bot.tick();
    };
    run(4000);
    frozenClock = true;
    run(3500);
    p = { x: 10, y: 70 }; // 走進入口 → 傳送到巢穴
    run(1000);
    bar = 0.003;
    for (let i = 0; i < 10; i++) (bar -= 0.0001), run(500);
    bar = 0;
    run(6000);
    expect(bot.state.activity).toBe('enter'); // 巢穴內找出口
    // 走進出口 → 勝利選擇視窗（小地圖讀不到幾秒）→ 回到原地圖（小地圖位置跳到別處、時鐘恢復）
    mmVisible = false;
    run(4000);
    p = { x: 90, y: 20 };
    frozenClock = false;
    run(2000);
    mmVisible = true;
    run(3000);
    // 原地圖的首領血條斷斷續續出現（不是巢穴：時鐘在走）
    for (let i = 0; i < 6; i++) {
      bar = 0.002;
      run(1000);
      bar = 0;
      run(3000);
    }
    expect(bot.state.activity).not.toBe('enter');
  });
});

describe('入口開著但畫面上認不出入口（淡色、被擋住）', () => {
  it('回到入口剛開的位置後繞圈找，八個方向都會走到', () => {
    let t = 0;
    let digit = 0;
    let frozenClock = false;
    let p = { x: 100, y: 100 };
    const keyboard = createKeyboard(new EventTarget(), { sleep: async () => {} });
    const glyph = () => Uint8Array.from({ length: 300 }, (_, i) => ((i * 7 + digit * 13) % 5 === 0 ? 1 : 0));
    const bot = createBot(
      { ...DEFAULT_SETTINGS.bot, enabled: true },
      {
        keyboard,
        now: () => t,
        clockGlyph: () => {
          if (!frozenClock) digit++;
          return glyph();
        },
        readMinimap: () => ({ player: { ...p }, boss: null }),
      },
    );
    // 角色依按住的方向移動（斜向正規化，與遊戲一致）
    const run = (ms: number) => {
      for (let e = 0; e < ms; e += 250) {
        t += 250;
        bot.tick();
        const d = bot.state.dirs;
        const dx = (d.includes('right') ? 1 : 0) - (d.includes('left') ? 1 : 0);
        const dy = (d.includes('down') ? 1 : 0) - (d.includes('up') ? 1 : 0);
        const n = Math.hypot(dx, dy) || 1;
        p = { x: p.x + (dx / n) * 1.5, y: p.y + (dy / n) * 1.5 };
      }
    };
    run(4000);
    frozenClock = true; // 入口開了
    const seen = new Set<string>();
    for (let i = 0; i < 40; i++) {
      run(250);
      if (bot.state.activity === 'enter') seen.add(bot.state.dirs.join('+'));
    }
    expect(bot.state.enterSrc).toBe('circle');
    expect(seen.size).toBeGreaterThanOrEqual(6);
  });
});

describe('入口指示圓盤 / 重新載入', () => {
  const mk = (opts: { ticksFirst: boolean; pointer: () => boolean }) => {
    let t = 0;
    let digit = 0;
    let frozenClock = !opts.ticksFirst;
    let p = { x: 100, y: 100 };
    const keyboard = createKeyboard(new EventTarget(), { sleep: async () => {} });
    const glyph = () => Uint8Array.from({ length: 300 }, (_, i) => ((i * 7 + digit * 13) % 5 === 0 ? 1 : 0));
    const big = { kind: 'target' as const, x: 0, y: -0.4, icon: [230, 170, 200] as [number, number, number], size: 0.067 };
    const bot = createBot(
      { ...DEFAULT_SETTINGS.bot, enabled: true },
      {
        keyboard,
        now: () => t,
        clockGlyph: () => {
          if (!frozenClock) digit++;
          return glyph();
        },
        findIndicators: () => (opts.pointer() ? [big] : []),
        readMinimap: () => ({ player: { ...p }, boss: null }),
      },
    );
    const run = (ms: number) => {
      for (let e = 0; e < ms; e += 250) {
        t += 250;
        bot.tick();
        const d = bot.state.dirs;
        const dx = (d.includes('right') ? 1 : 0) - (d.includes('left') ? 1 : 0);
        const dy = (d.includes('down') ? 1 : 0) - (d.includes('up') ? 1 : 0);
        p = { x: p.x + dx, y: p.y + dy };
      }
    };
    return { bot, run, freeze: () => (frozenClock = true), now: () => t };
  };

  it('指示圓盤時有時無：短暫消失時沿最後方向（往上）走，不改成繞圈', () => {
    let tick = 0;
    const { bot, run, freeze } = mk({ ticksFirst: true, pointer: () => frozen && tick++ % 4 !== 0 });
    let frozen = false;
    run(4000);
    freeze();
    frozen = true;
    run(6000);
    const srcs = new Set<string>();
    for (let i = 0; i < 20; i++) {
      run(250);
      srcs.add(bot.state.enterSrc);
      expect(bot.state.dirs).toContain('up');
    }
    expect(srcs.has('circle')).toBe(false);
  });

  it('外掛載入時時鐘就停著（入口早已開啟）：不把當下位置當入口開啟處、不繞圈', () => {
    const { bot, run } = mk({ ticksFirst: false, pointer: () => false });
    run(20000);
    expect(bot.state.frozen).toBe(true);
    expect(bot.state.enterSrc).not.toBe('circle');
  });
});

describe('入口在畫面上：看名稱', () => {
  it('入口開著、看得到入口名稱 → 往名稱下方的傳送門走（不靠光）', () => {
    let t = 0;
    let digit = 0;
    let frozenClock = false;
    const keyboard = createKeyboard(new EventTarget(), { sleep: async () => {} });
    const glyph = () => Uint8Array.from({ length: 300 }, (_, i) => ((i * 7 + digit * 13) % 5 === 0 ? 1 : 0));
    const bot = createBot(
      { ...DEFAULT_SETTINGS.bot, enabled: true },
      {
        keyboard,
        now: () => t,
        clockGlyph: () => {
          if (!frozenClock) digit++;
          return glyph();
        },
        portalLabel: () => (frozenClock ? { x: 0.36, y: -0.22 } : null),
        approachSwirl: () => ['down'],
      },
    );
    const run = (ms: number) => {
      for (let e = 0; e < ms; e += 250) (t += 250), bot.tick();
    };
    run(4000);
    frozenClock = true;
    run(5000);
    expect(bot.state.enterSrc).toBe('label');
    expect(bot.state.dirs).toEqual(['right', 'up']);
  });

  it('看得到入口名稱時優先於指示圓盤（任務「!」圓盤等）', () => {
    let t = 0;
    let digit = 0;
    let frozenClock = false;
    const keyboard = createKeyboard(new EventTarget(), { sleep: async () => {} });
    const glyph = () => Uint8Array.from({ length: 300 }, (_, i) => ((i * 7 + digit * 13) % 5 === 0 ? 1 : 0));
    const bot = createBot(
      { ...DEFAULT_SETTINGS.bot, enabled: true },
      {
        keyboard,
        now: () => t,
        clockGlyph: () => {
          if (!frozenClock) digit++;
          return glyph();
        },
        // 左邊的入口名稱
        portalLabel: () => (frozenClock ? { x: -0.4, y: -0.1 } : null),
        // 右下邊緣的任務圓盤
        findIndicators: () => [{ kind: 'target', x: 0.6, y: 0.3, icon: [40, 40, 40], size: 0.05, face: true }],
      },
    );
    const run = (ms: number) => {
      for (let e = 0; e < ms; e += 250) (t += 250), bot.tick();
    };
    run(4000);
    frozenClock = true;
    run(5000);
    expect(bot.state.enterSrc).toBe('label');
    expect(bot.state.dirs).toContain('left');
  });
});

describe('破關帶回：外掛重新載入後仍記得打倒過 MVP', () => {
  it('巢穴打倒 MVP 後結算、開新局 → 新局不沿用「打倒過 MVP」（實機：新局一開始就又標成打倒，沒打倒死掉會付 zeny 帶）', () => {
    let t = 0;
    let digit = 0;
    let frozenClock = false;
    let bar = 0;
    let phase: 'run' | 'result' | 'next' = 'run';
    const store = { v: false };
    const keyboard = createKeyboard(new EventTarget(), { sleep: async () => {} });
    const glyph = () => Uint8Array.from({ length: 300 }, (_, i) => ((i * 7 + digit * 13) % 5 === 0 ? 1 : 0));
    const bot = createBot(
      { ...DEFAULT_SETTINGS.bot, enabled: true },
      {
        keyboard,
        now: () => t,
        clockGlyph: () => {
          if (phase === 'result') return null;
          if (!frozenClock) digit++;
          return glyph();
        },
        bossBar: () => (phase === 'run' ? bar : 0),
        approachExit: () => ['up'],
        readHp: () => (phase === 'result' ? null : { fill: 20, low: false }),
        readMinimap: () => (phase === 'result' ? null : { player: { x: 40, y: 40 }, boss: null }),
        detectScreen: () => (phase === 'result' ? { kind: 'result', x: 0.47, y: 0.94, keep: [], keepTabs: [] } : null),
        pointer: { tap: async () => {} },
        wonMvp: { get: () => store.v, set: (v) => void (store.v = v) },
      },
    );
    const run = (ms: number) => {
      for (let e = 0; e < ms; e += 250) (t += 250), bot.tick();
    };
    run(4000);
    frozenClock = true;
    run(4000);
    bar = 0.003;
    for (let i = 0; i < 24; i++) (bar -= 0.0001), run(500);
    bar = 0;
    run(8000);
    expect(store.v).toBe(true);
    phase = 'result';
    run(20000);
    phase = 'next';
    frozenClock = false;
    run(15000);
    expect(store.v).toBe(false);
  });

  it('wonMvp.get() 為 true → 結算頁先帶物品再點再玩一次', () => {
    let t = 0;
    let inRun = false;
    const taps: string[] = [];
    const store = { v: true };
    const keyboard = createKeyboard(new EventTarget(), { sleep: async () => {} });
    const bot = createBot(
      { ...DEFAULT_SETTINGS.bot, enabled: true },
      {
        keyboard,
        now: () => t,
        wonMvp: { get: () => store.v, set: (v) => void (store.v = v) },
        readHp: () => (inRun ? { fill: 20, low: false } : null),
        detectScreen: () => (inRun ? null : { kind: 'result', x: 0.47, y: 0.94, keep: [{ x: 0.3, y: 0.8 }, { x: 0.34, y: 0.8 }, { x: 0.38, y: 0.8 }], keepTabs: [] }),
        pointer: { tap: async (x) => void taps.push(`${x}`) },
      },
    );
    for (let e = 0; e < 20000; e += 250) (t += 250), bot.tick();
    expect(taps.slice(0, 4)).toEqual(['0.3', '0.34', '0.38', '0.47']);
    // 點了再玩一次但還在結算頁（「不存放就離開？」退回）→ 不清掉，下一局 HP 條出現才清
    expect(store.v).toBe(true);
    inRun = true;
    for (let e = 0; e < 3000; e += 250) (t += 250), bot.tick();
    expect(store.v).toBe(false);
  });
});
