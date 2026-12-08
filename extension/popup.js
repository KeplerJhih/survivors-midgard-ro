const msg = document.getElementById('msg');
const ua = document.getElementById('ua');

const say = (s) => { msg.textContent = s; };

const getActiveTab = () => new Promise((resolve) => {
  chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => resolve(tabs && tabs[0]));
});

const onGameTab = (tab) => tab && tab.id != null && /^https:\/\/midgardsurvivors\.com\//.test(tab.url || '');

document.getElementById('open').addEventListener('click', () => {
  chrome.tabs.create({ url: 'https://midgardsurvivors.com/play/?any' });
});

document.getElementById('reload').addEventListener('click', async () => {
  const tab = await getActiveTab();
  if (!onGameTab(tab)) { say('請先切到 Midgard Survivors 的頁面'); return; }
  try {
    await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['content.js'] });
    say('已重載面板；遊戲沒有重新載入');
  } catch (e) {
    say('重載失敗：' + e);
  }
});

chrome.storage.local.get(['uaSpoof'], (r) => {
  ua.checked = !!(r && r.uaSpoof);
});

ua.addEventListener('change', async () => {
  const value = ua.checked;
  chrome.storage.local.set({ uaSpoof: value });
  const tab = await getActiveTab();
  if (onGameTab(tab)) {
    try {
      await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        func: (v) => { try { localStorage.setItem('midgard_cheat_ua', v ? '1' : '0'); } catch (e) {} },
        args: [value],
      });
      say(value ? '已開啟 UA 偽裝；請重新整理頁面生效' : '已關閉 UA 偽裝；請重新整理頁面生效');
    } catch (e) {
      say('設定失敗：' + e);
    }
  }
});
