// ISOLATED world: panel UI, saved settings, and source delivery.
(() => {
  const isPlayPage = location.pathname.startsWith('/play');
  // The play page checks localStorage when ?any is absent.
  try { localStorage.setItem('midgard_any', '1'); } catch (e) {}
  if (!isPlayPage) return;

  // Re-injection (hot reload of the panel) must not duplicate the UI.
  const oldRoot = document.getElementById('mc-root');
  if (oldRoot) oldRoot.remove();
  if (window.__mcCleanup) {
    try { window.__mcCleanup(); } catch (e) {}
  }
  window.__mcCleanup = null;

  const FEATURES = [
    { key: 'map_attack', label: '全圖打怪', def: true },
    { key: 'map_vacuum', label: '全圖吸物', def: true },
    { key: 'auto_pickup', label: '自動撿物到腳下', def: true },
    { key: 'invincible', label: '無敵', def: true },
    { key: 'no_cooldown', label: '技能無冷卻', def: true },
    { key: 'auto_continue', label: '自動按繼續', def: true },
    { key: 'auto_loop', label: '自動輪迴（破關自動繼續）', def: false },
    { key: 'auto_interact', label: '自動進傳送點／選項', def: false },
    { key: 'auto_next_portal', label: '自動進 MVP 下一層傳送門', def: false },
    { key: 'auto_quest', label: '自動接 NPC 任務', def: true },
    { key: 'auto_checks', label: '自動勾選：隨機選擇', def: true },
    { key: 'damage_boost', label: '傷害倍率', def: false },
    { key: 'autopilot', label: '自動戰鬥（實驗）', def: false },
  ];
  const DEFAULTS = Object.fromEntries(FEATURES.map((f) => [f.key, f.def]));
  DEFAULTS.damage_mult = 10;
  DEFAULTS.job_choice = 'none';
  DEFAULTS.chest_choice = 'none';
  DEFAULTS.enabled = true;

  let state = { ...DEFAULTS };
  let status = null;
  let panelOpen = false;
  let keyHandler = null;
  let messageHandler = null;

  const loadSettings = () => new Promise((resolve) => {
    try {
      chrome.storage.local.get(['features'], (r) => {
        if (r && r.features && typeof r.features === 'object') {
          state = { ...DEFAULTS, ...r.features };
        }
        resolve();
      });
    } catch (e) { resolve(); }
  });

  const saveSettings = () => {
    try { chrome.storage.local.set({ features: state }); } catch (e) {}
  };

  const post = (msg) => window.postMessage(msg, '*');

  const sendJobChoice = () => {
    try {
      chrome.runtime.sendMessage(
        { type: 'MC_MAIN_CMD', cmd: 'setstr:job_choice:' + (state.job_choice || 'none') },
        () => { if (chrome.runtime.lastError) {} }
      );
    } catch (e) {}
  };

  const sendChestChoice = () => {
    try {
      chrome.runtime.sendMessage(
        { type: 'MC_MAIN_CMD', cmd: 'setstr:chest_choice:' + (state.chest_choice || 'none') },
        () => { if (chrome.runtime.lastError) {} }
      );
    } catch (e) {}
  };

  const getSources = async () => {
    const [loader, module] = await Promise.all([
      fetch(chrome.runtime.getURL('game/midgard_loader.gd'), { cache: 'no-store' }).then((r) => r.text()),
      fetch(chrome.runtime.getURL('game/midgard_module.gd'), { cache: 'no-store' }).then((r) => r.text()),
    ]);
    return { loader, module };
  };

  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  const buildPanel = () => {
    const root = document.createElement('div');
    root.id = 'mc-root';
    root.innerHTML = `
      <style id="mc-style">
        #mc-root { position: fixed; z-index: 2147483647; top: 12px; right: 12px; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; font-size: 12px; color: #e8eefc; }
        #mc-root * { box-sizing: border-box; }
        #mc-launcher { position: absolute; top: 0; right: 0; width: 38px; height: 38px; border-radius: 10px; border: 1px solid #4b6a9b; background: rgba(9, 14, 28, .88); color: #9fd0ff; font-weight: 800; cursor: pointer; box-shadow: 0 4px 16px rgba(0,0,0,.45); }
        #mc-launcher:hover { background: rgba(22, 34, 60, .95); }
        #mc-panel { position: absolute; top: 46px; right: 0; width: 286px; max-height: min(78vh, 640px); overflow: auto; background: rgba(9, 14, 28, .94); border: 1px solid #3d557d; border-radius: 12px; box-shadow: 0 12px 36px rgba(0,0,0,.55); padding: 10px 12px 12px; backdrop-filter: blur(8px); }
        #mc-panel[hidden] { display: none; }
        .mc-head { display: flex; align-items: center; justify-content: space-between; margin-bottom: 6px; }
        .mc-title { font-weight: 800; letter-spacing: .02em; color: #cfe2ff; }
        #mc-close { border: 0; background: transparent; color: #8aa0c4; font-size: 18px; line-height: 1; cursor: pointer; padding: 0 2px; }
        #mc-status { min-height: 30px; margin: 2px 0 8px; padding: 6px 8px; border-radius: 8px; background: rgba(30, 48, 78, .55); color: #a9c8f2; white-space: pre-line; line-height: 1.4; }
        .mc-master { display: flex; align-items: center; justify-content: space-between; margin: 2px 0 6px; padding: 6px 8px; border-radius: 8px; background: rgba(42, 70, 112, .5); color: #cfe2ff; font-weight: 700; }
        .mc-master label { display: flex; align-items: center; gap: 6px; cursor: pointer; }
        .mc-master input { width: 16px; height: 16px; accent-color: #5aa9ff; }
        .mc-master span { font-size: 11px; color: #9fd0ff; font-weight: 500; }
        .mc-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 4px 0; }
        .mc-row label { flex: 1; cursor: pointer; color: #d6e3f8; }
        .mc-row input[type=checkbox] { width: 16px; height: 16px; accent-color: #5aa9ff; cursor: pointer; }
        .mc-range { display: flex; align-items: center; gap: 8px; padding: 4px 0 6px; }
        .mc-range input { flex: 1; accent-color: #5aa9ff; }
        .mc-range span { width: 38px; text-align: right; color: #9fd0ff; font-weight: 700; }
        .mc-row select { background: #1e304e; color: #d8e6fb; border: 1px solid #3d557d; border-radius: 6px; padding: 3px 6px; font-size: 12px; }
        .mc-actions { display: flex; gap: 6px; margin-top: 6px; }
        .mc-actions button { flex: 1; border: 1px solid #3d557d; background: rgba(30, 48, 78, .8); color: #cfe2ff; border-radius: 8px; padding: 6px 4px; cursor: pointer; font-size: 12px; }
        .mc-actions button:hover { background: rgba(44, 70, 112, .9); }
        .mc-note { margin-top: 8px; color: #7f92b2; font-size: 11px; line-height: 1.4; }
        .mc-bad { color: #ff9a9a; }
      </style>
      <button id="mc-launcher" title="Midgard Cheats (Alt+M)">MS</button>
      <div id="mc-panel" hidden>
        <div class="mc-head"><span class="mc-title">Midgard Cheats</span><button id="mc-close" title="關閉">×</button></div>
        <div class="mc-master"><label><input id="mc-enabled" type="checkbox"> 插件啟用</label><span id="mc-enabled-state">已啟用</span></div>
        <div id="mc-status">等待遊戲…</div>
        <div id="mc-toggles"></div>
        <div class="mc-range"><span>倍率</span><input id="mc-dmg" type="range" min="1" max="100" step="1"><span id="mc-dmg-val">10x</span></div>
        <div class="mc-row"><label for="mc-job">轉職方向</label><select id="mc-job"><option value="none">不處理</option><option value="left">左（第一分支）</option><option value="right">右（第二分支）</option></select></div>
        <div class="mc-row"><label for="mc-chest">腐化寶箱</label><select id="mc-chest"><option value="none">不處理</option><option value="left">左：赫爾（尼芙菲姆）</option><option value="right">右：英靈殿</option><option value="random">隨機</option></select></div>
        <div class="mc-actions"><button id="mc-all-on">全部開啟</button><button id="mc-all-off">全部關閉</button></div>
        <div class="mc-actions"><button id="mc-hot">熱更新（面板＋功能）</button></div>
        <div class="mc-note">建議單人使用。連線／排行榜風險自負；本工具不繞過伺服器驗證。</div>
      </div>`;
    document.documentElement.appendChild(root);
    return root;
  };

  const root = buildPanel();
  const launcher = root.querySelector('#mc-launcher');
  const panel = root.querySelector('#mc-panel');
  const statusEl = root.querySelector('#mc-status');
  const togglesEl = root.querySelector('#mc-toggles');
  const dmg = root.querySelector('#mc-dmg');
  const dmgVal = root.querySelector('#mc-dmg-val');
  const job = root.querySelector('#mc-job');
  const chest = root.querySelector('#mc-chest');
  const enabled = root.querySelector('#mc-enabled');
  const enabledState = root.querySelector('#mc-enabled-state');
  const allOn = root.querySelector('#mc-all-on');
  const allOff = root.querySelector('#mc-all-off');

  const toggleEls = {};
  const renderToggles = () => {
    if (!togglesEl.childElementCount) {
      for (const f of FEATURES) {
        const row = document.createElement('div');
        row.className = 'mc-row';
        const id = 'mc-' + f.key;
        row.innerHTML = `<label for="${id}">${esc(f.label)}</label><input id="${id}" type="checkbox">`;
        const cb = row.querySelector('input');
        cb.addEventListener('change', () => {
          if (state.enabled === false) {
            cb.checked = !!state[f.key];
            return;
          }
          state[f.key] = cb.checked;
          saveSettings();
          post({ type: 'MC_SET', key: f.key, value: cb.checked });
          renderDamage();
        });
        toggleEls[f.key] = cb;
        togglesEl.appendChild(row);
      }
    }
    for (const f of FEATURES) {
      const cb = toggleEls[f.key];
      if (cb) cb.checked = !!state[f.key];
    }
  };

  const renderDamage = () => {
    dmg.value = String(Math.round(state.damage_mult || 10));
    dmgVal.textContent = `${Math.round(state.damage_mult || 10)}x`;
    dmg.disabled = state.enabled === false || !state.damage_boost;
  };

  const renderJob = () => {
    const valid = ['none', 'left', 'right'];
    if (!valid.includes(state.job_choice)) state.job_choice = 'none';
    job.value = state.job_choice;
  };

  const renderChest = () => {
    const valid = ['none', 'left', 'right', 'random'];
    if (!valid.includes(state.chest_choice)) state.chest_choice = 'none';
    chest.value = state.chest_choice;
  };

  const renderEnabled = () => {
    const on = state.enabled !== false;
    enabled.checked = on;
    enabledState.textContent = on ? '已啟用' : '已停用';
    for (const f of FEATURES) {
      const cb = toggleEls[f.key];
      if (cb) cb.disabled = !on;
    }
    dmg.disabled = !on || !state.damage_boost;
    job.disabled = !on;
    chest.disabled = !on;
    allOn.disabled = !on;
    allOff.disabled = !on;
  };

  const setPanelOpen = (open) => {
    panelOpen = open;
    panel.hidden = !open;
    launcher.style.display = open ? 'none' : 'block';
    try { sessionStorage.setItem('mc_panel_open', open ? '1' : '0'); } catch (e) {}
  };

  launcher.addEventListener('click', () => setPanelOpen(true));
  root.querySelector('#mc-close').addEventListener('click', () => setPanelOpen(false));
  try { if (sessionStorage.getItem('mc_panel_open') === '1') setPanelOpen(true); } catch (e) {}
  allOn.addEventListener('click', () => {
    if (state.enabled === false) return;
    for (const f of FEATURES) state[f.key] = true;
    saveSettings(); renderToggles(); renderDamage(); renderEnabled();
    post({ type: 'MC_APPLY_FEATURES', features: state });
  });
  allOff.addEventListener('click', () => {
    if (state.enabled === false) return;
    for (const f of FEATURES) state[f.key] = false;
    saveSettings(); renderToggles(); renderDamage(); renderEnabled();
    post({ type: 'MC_APPLY_FEATURES', features: state });
  });
  enabled.addEventListener('change', () => {
    state.enabled = enabled.checked;
    saveSettings();
    post({ type: 'MC_SET', key: 'enabled', value: state.enabled });
    renderEnabled();
  });
  dmg.addEventListener('input', () => {
    if (state.enabled === false) return;
    state.damage_mult = Number(dmg.value);
    dmgVal.textContent = `${Math.round(state.damage_mult)}x`;
    saveSettings();
    post({ type: 'MC_SETNUM', key: 'damage_mult', value: state.damage_mult });
  });
  job.addEventListener('change', () => {
    if (state.enabled === false) return;
    state.job_choice = job.value;
    saveSettings();
    post({ type: 'MC_SETSTR', key: 'job_choice', value: job.value });
    // Older pages have an inject.js without MC_SETSTR; call the MAIN-world
    // bridge through the background so the panel still works until reload.
    sendJobChoice();
  });
  chest.addEventListener('change', () => {
    if (state.enabled === false) return;
    state.chest_choice = chest.value;
    saveSettings();
    post({ type: 'MC_SETSTR', key: 'chest_choice', value: chest.value });
    sendChestChoice();
  });
  root.querySelector('#mc-hot').addEventListener('click', async () => {
    try {
      const module = await fetch(chrome.runtime.getURL('game/midgard_module.gd'), { cache: 'no-store' }).then((r) => r.text());
      post({ type: 'MC_RELOAD_MODULE', source: module });
      post({ type: 'MC_APPLY_FEATURES', features: state });
      setTimeout(() => post({ type: 'MC_APPLY_FEATURES', features: state }), 600);
      setTimeout(sendJobChoice, 600);
      setTimeout(sendChestChoice, 600);
      statusEl.textContent = '已更新 module；重新載入面板…';
      setTimeout(() => {
        try {
          chrome.runtime.sendMessage({ type: 'REINJECT_PANEL' }, () => {
            if (chrome.runtime.lastError) {}
          });
        } catch (e) {}
      }, 700);
    } catch (e) {
      statusEl.textContent = '熱更新失敗：' + e;
    }
  });

  keyHandler = (e) => {
    if (e.altKey && (e.code === 'KeyM' || e.key === 'm' || e.key === 'M')) {
      const t = e.target;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA')) return;
      e.preventDefault();
      setPanelOpen(!panelOpen);
    }
  };
  window.addEventListener('keydown', keyHandler, true);

  messageHandler = (ev) => {
    if (ev.source !== window) return;
    const d = ev.data;
    if (d && d.type === 'MC_STATE') {
      const st = d.state || {};
      status = st.status || null;
      if (st.features && typeof st.features === 'object') {
        // The loader is the source of truth after a hot reload, except
        // job_choice: older bridges may send it as a boolean.
        for (const k of Object.keys(st.features)) {
          if (!(k in state)) continue;
          // The dropdowns own job_choice/chest_choice; loader echoes can be
          // stale or boolean on an older bridge and would blank the selects.
          if (k === 'job_choice' || k === 'chest_choice') continue;
          state[k] = st.features[k];
        }
        renderToggles();
        renderDamage();
        renderJob();
        renderChest();
        renderEnabled();
      }
      if (status && status.in_run) {
        const bad = status.tampered ? '  <span class="mc-bad">TAMPERED</span>' : '';
        statusEl.innerHTML = `HP ${Math.round(status.hp)}/${Math.round(status.max_hp)} · Lv ${status.level}\n擊殺 ${status.kills} · 敵人 ${status.enemies} · 掉落 ${status.pickups}${bad}`;
      } else {
        statusEl.textContent = '等待進入遊戲…';
      }
    }
  };
  window.addEventListener('message', messageHandler);

  window.__mcCleanup = () => {
    if (keyHandler) window.removeEventListener('keydown', keyHandler, true);
    if (messageHandler) window.removeEventListener('message', messageHandler);
    const r = document.getElementById('mc-root');
    if (r) r.remove();
  };

  (async () => {
    await loadSettings();
    renderToggles();
    renderDamage();
    renderJob();
    renderChest();
    renderEnabled();
    try {
      const sources = await getSources();
      post({ type: 'MC_SRC', loader: sources.loader, module: sources.module, features: state });
      post({ type: 'MC_APPLY_FEATURES', features: state });
      sendJobChoice();
      sendChestChoice();
    } catch (e) {
      statusEl.textContent = '無法讀取掛件原始碼：' + e;
    }
  })();
})();
