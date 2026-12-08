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
    { key: 'auto_quest', label: '自動接 NPC 任務', def: true },
    { key: 'damage_boost', label: '傷害倍率', def: false },
    { key: 'autopilot', label: '自動戰鬥（實驗）', def: false },
  ];
  const DEFAULTS = Object.fromEntries(FEATURES.map((f) => [f.key, f.def]));
  DEFAULTS.damage_mult = 10;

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
        .mc-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 4px 0; }
        .mc-row label { flex: 1; cursor: pointer; color: #d6e3f8; }
        .mc-row input[type=checkbox] { width: 16px; height: 16px; accent-color: #5aa9ff; cursor: pointer; }
        .mc-range { display: flex; align-items: center; gap: 8px; padding: 4px 0 6px; }
        .mc-range input { flex: 1; accent-color: #5aa9ff; }
        .mc-range span { width: 38px; text-align: right; color: #9fd0ff; font-weight: 700; }
        .mc-actions { display: flex; gap: 6px; margin-top: 6px; }
        .mc-actions button { flex: 1; border: 1px solid #3d557d; background: rgba(30, 48, 78, .8); color: #cfe2ff; border-radius: 8px; padding: 6px 4px; cursor: pointer; font-size: 12px; }
        .mc-actions button:hover { background: rgba(44, 70, 112, .9); }
        .mc-note { margin-top: 8px; color: #7f92b2; font-size: 11px; line-height: 1.4; }
        .mc-bad { color: #ff9a9a; }
      </style>
      <button id="mc-launcher" title="Midgard Cheats (Alt+M)">MS</button>
      <div id="mc-panel" hidden>
        <div class="mc-head"><span class="mc-title">Midgard Cheats</span><button id="mc-close" title="關閉">×</button></div>
        <div id="mc-status">等待遊戲…</div>
        <div id="mc-toggles"></div>
        <div class="mc-range"><span>倍率</span><input id="mc-dmg" type="range" min="1" max="100" step="1"><span id="mc-dmg-val">10x</span></div>
        <div class="mc-actions"><button id="mc-all-on">全部開啟</button><button id="mc-all-off">全部關閉</button></div>
        <div class="mc-actions"><button id="mc-hot">熱更新掛件</button><button id="mc-reload-panel">重載面板</button></div>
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
    dmg.disabled = !state.damage_boost;
  };

  const setPanelOpen = (open) => {
    panelOpen = open;
    panel.hidden = !open;
    launcher.style.display = open ? 'none' : 'block';
  };

  launcher.addEventListener('click', () => setPanelOpen(true));
  root.querySelector('#mc-close').addEventListener('click', () => setPanelOpen(false));
  root.querySelector('#mc-all-on').addEventListener('click', () => {
    for (const f of FEATURES) state[f.key] = true;
    saveSettings(); renderToggles(); renderDamage();
    post({ type: 'MC_APPLY_FEATURES', features: state });
  });
  root.querySelector('#mc-all-off').addEventListener('click', () => {
    for (const f of FEATURES) state[f.key] = false;
    saveSettings(); renderToggles(); renderDamage();
    post({ type: 'MC_APPLY_FEATURES', features: state });
  });
  dmg.addEventListener('input', () => {
    state.damage_mult = Number(dmg.value);
    dmgVal.textContent = `${Math.round(state.damage_mult)}x`;
    saveSettings();
    post({ type: 'MC_SETNUM', key: 'damage_mult', value: state.damage_mult });
  });
  root.querySelector('#mc-hot').addEventListener('click', async () => {
    try {
      const module = await fetch(chrome.runtime.getURL('game/midgard_module.gd'), { cache: 'no-store' }).then((r) => r.text());
      post({ type: 'MC_RELOAD_MODULE', source: module });
      statusEl.textContent = '已送出熱更新…';
    } catch (e) {
      statusEl.textContent = '熱更新失敗：' + e;
    }
  });
  root.querySelector('#mc-reload-panel').addEventListener('click', () => {
    try {
      chrome.runtime.sendMessage({ type: 'REINJECT_PANEL' }, (res) => {
        if (chrome.runtime.lastError) statusEl.textContent = '重載面板失敗：' + chrome.runtime.lastError.message;
        else if (res && !res.ok) statusEl.textContent = '重載面板失敗：' + (res.error || 'unknown');
      });
    } catch (e) {
      statusEl.textContent = '重載面板失敗（擴充功能已更新？請重新載入擴充功能）';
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
        // The loader is the source of truth after a hot reload.
        for (const k of Object.keys(st.features)) {
          if (k in state) state[k] = st.features[k];
        }
        renderToggles();
        renderDamage();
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
    try {
      const sources = await getSources();
      post({ type: 'MC_SRC', loader: sources.loader, module: sources.module, features: state });
    } catch (e) {
      statusEl.textContent = '無法讀取掛件原始碼：' + e;
    }
  })();
})();
