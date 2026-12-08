// MV3 service worker: handles panel reinjection and MAIN-world command
// fallback for pages that were loaded with an older inject.js.
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg) return;
  const tabId = sender.tab && sender.tab.id;
  if (msg.type === 'REINJECT_PANEL') {
    if (tabId == null) {
      sendResponse({ ok: false, error: 'no tab' });
      return;
    }
    chrome.scripting.executeScript({ target: { tabId }, files: ['content.js'] })
      .then(() => sendResponse({ ok: true }))
      .catch((e) => sendResponse({ ok: false, error: String(e) }));
    return true;
  }
  if (msg.type === 'MC_MAIN_CMD') {
    if (tabId == null) {
      sendResponse({ ok: false, error: 'no tab' });
      return;
    }
    chrome.scripting.executeScript({
      target: { tabId },
      world: 'MAIN',
      func: (cmd) => {
        try {
          if (window.__midgardCheatCmd) window.__midgardCheatCmd(cmd);
        } catch (e) {}
      },
      args: [String(msg.cmd || '')],
    })
      .then(() => sendResponse({ ok: true }))
      .catch((e) => sendResponse({ ok: false, error: String(e) }));
    return true;
  }
});
