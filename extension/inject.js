// MAIN world bootstrap. Injects a stable GDScript autoload into the Godot
// virtual filesystem right before the game starts, and bridges the page panel
// to the in-game loader.
(() => {
  if (window.__mcInstalled) return;
  window.__mcInstalled = true;

  // The play page normally refuses desktop browsers. The official test switch
  // is ?any / localStorage.midgard_any; set it here so /play/ works too.
  try { localStorage.setItem('midgard_any', '1'); } catch (e) {}

  // Optional iPhone UA spoof. Off by default; the official ?any switch is
  // better because it keeps desktop controls and quality settings.
  const uaSpoof = (() => {
    try { return localStorage.getItem('midgard_cheat_ua') === '1'; } catch (e) { return false; }
  })();
  if (uaSpoof) {
    const ua = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';
    const def = (obj, prop, value) => {
      try { Object.defineProperty(obj, prop, { configurable: true, get: () => value }); } catch (e) {}
    };
    def(navigator, 'userAgent', ua);
    def(navigator, 'platform', 'iPhone');
    def(navigator, 'maxTouchPoints', 5);
    console.log('[MC] iPhone UA spoof enabled');
  }

  let src = null;
  let settings = null;
  let srcSeen = false;

  const parseFeatures = (f) => {
    const out = {};
    if (!f || typeof f !== 'object') return out;
    for (const k of Object.keys(f)) out[k] = f[k];
    return out;
  };

  const applySet = (key, value) => {
    // panel checkboxes are booleans; damage_mult is sent through MC_SETNUM
    if (window.__midgardCheatCmd) {
      window.__midgardCheatCmd('set:' + key + ':' + (value ? '1' : '0'));
    }
  };

  const applyNum = (key, value) => {
    if (window.__midgardCheatCmd) {
      window.__midgardCheatCmd('setnum:' + key + ':' + String(value));
    }
  };

  const applyStr = (key, value) => {
    if (window.__midgardCheatCmd) {
      window.__midgardCheatCmd('setstr:' + key + ':' + String(value));
    }
  };

  const applyFeatures = (f) => {
    if (!f) return;
    for (const [k, v] of Object.entries(f)) {
      if (k === 'damage_mult') applyNum(k, v);
      else if (typeof v === 'string') applyStr(k, v);
      else applySet(k, v);
    }
  };

  const handleSrc = (data) => {
    const first = !srcSeen;
    srcSeen = true;
    src = { loader: data.loader, module: data.module };
    settings = parseFeatures(data.features);
    window.__mcSources = src;
    // First delivery is used by engine.start(); later deliveries (panel
    // re-injected) hot-swap the module without restarting the game.
    if (!first && window.__midgardCheatReady && window.__midgardCheatReload) {
      try { window.__midgardCheatReload(src.module); } catch (e) { console.error('[MC] hot reload failed', e); }
    }
    applyFeatures(settings);
  };

  window.addEventListener('message', (ev) => {
    if (ev.source !== window) return;
    const d = ev.data;
    if (!d || typeof d !== 'object') return;
    if (d.type === 'MC_SRC') {
      handleSrc(d);
    } else if (d.type === 'MC_SET') {
      applySet(d.key, d.value);
    } else if (d.type === 'MC_SETNUM') {
      applyNum(d.key, d.value);
    } else if (d.type === 'MC_SETSTR') {
      applyStr(d.key, d.value);
    } else if (d.type === 'MC_RELOAD_MODULE') {
      if (window.__midgardCheatReload && typeof d.source === 'string') {
        try { window.__midgardCheatReload(d.source); } catch (e) { console.error('[MC] hot reload failed', e); }
      }
    } else if (d.type === 'MC_APPLY_FEATURES') {
      applyFeatures(d.features);
    }
  });

  const waitForSource = async (ms) => {
    const until = Date.now() + ms;
    while (!src && Date.now() < until) {
      await new Promise((r) => setTimeout(r, 50));
    }
    return src;
  };

  const injectFiles = (engine) => {
    if (!src) return false;
    try {
      const enc = new TextEncoder();
      engine.copyToFS('/midgard_loader.gd', enc.encode(src.loader).buffer);
      engine.copyToFS('/midgard_module.gd', enc.encode(src.module).buffer);
      const cfg = '[autoload]\nMidgardCheat="*res://midgard_loader.gd"\n';
      engine.copyToFS('/override.cfg', enc.encode(cfg).buffer);
      if (settings) {
        engine.copyToFS('/mc_settings.json', enc.encode(JSON.stringify(settings)).buffer);
      }
      console.log('[MC] files injected');
      return true;
    } catch (e) {
      console.error('[MC] inject failed', e);
      return false;
    }
  };

  let engineRef;
  const hookEngine = (engine) => {
    if (!engine || typeof engine.start !== 'function' || engine.__mcHooked) return false;
    engine.__mcHooked = true;
    const originalStart = engine.start.bind(engine);
    engine.start = async (...args) => {
      await waitForSource(8000);
      if (!injectFiles(engine)) {
        console.warn('[MC] sources unavailable; starting without cheats');
      }
      return originalStart(...args);
    };
    window.__engineHooked = true;
    console.log('[MC] engine hooked');
    return true;
  };

  // The page assigns window.__midgardEngine before downloading packs. Catch
  // that assignment so we can wrap start() before the game begins.
  try {
    Object.defineProperty(window, '__midgardEngine', {
      configurable: true,
      get() { return engineRef; },
      set(v) { engineRef = v; hookEngine(v); },
    });
  } catch (e) {
    // Injected late (extension installed while the page was open).
    const existing = window.__midgardEngine;
    if (existing) hookEngine(existing);
  }

  const poll = setInterval(() => {
    if (window.__engineHooked) { clearInterval(poll); return; }
    const e = window.__midgardEngine;
    if (e && typeof e.start === 'function') { hookEngine(e); clearInterval(poll); }
  }, 50);
  setTimeout(() => clearInterval(poll), 30000);

  // Once the loader is alive, push any saved feature state to it.
  const readyPoll = setInterval(() => {
    if (window.__midgardCheatReady) {
      clearInterval(readyPoll);
      applyFeatures(settings);
    }
  }, 100);
  setTimeout(() => clearInterval(readyPoll), 60000);
})();
