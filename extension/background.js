// MV3 service worker: only handles reinjecting the panel without reloading
// the game tab. All cheat logic lives in the page + GDScript.
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || msg.type !== 'REINJECT_PANEL') return;
  const tabId = sender.tab && sender.tab.id;
  if (tabId == null) {
    sendResponse({ ok: false, error: 'no tab' });
    return;
  }
  chrome.scripting.executeScript({ target: { tabId }, files: ['content.js'] })
    .then(() => sendResponse({ ok: true }))
    .catch((e) => sendResponse({ ok: false, error: String(e) }));
  return true;
});
