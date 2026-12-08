# Midgard Cheats（本機 Chrome / Edge 擴充功能）

給 `https://midgardsurvivors.com/` 的本機掛件。測試版本：遊戲 `0.3.5`、Godot `4.7.2`。

> 建議單人使用。線上 4 人 co-op、排行榜、雲端存檔可能受影響，風險自負。
> 本工具不繞過伺服器驗證、不偽造排行榜、不做反偵測。

## 安裝

1. Chrome 或 Edge 打開 `chrome://extensions`（Edge 是 `edge://extensions`）。
2. 開啟「開發人員模式」。
3. 按「載入未封裝項目」，選這個 `extension/` 資料夾。
4. 第一次安裝後，開一次遊戲：
   - 用擴充功能彈窗的「開啟遊戲（/?any）」按鈕，或
   - 直接開 `https://midgardsurvivors.com/play/?any`。
5. 遊戲載入後，畫面右上角會出現 `MS` 按鈕；點它或按 `Alt+M` 開面板。

macOS / Windows 的 Chrome、Edge 都可以用同一份資料夾。

## 功能

| 開關 | 作用 |
|---|---|
| 插件總開關 | 面板最上方「插件啟用」；關閉後停止套用所有功能，並還原 `autopilot` 與「隨機選擇」，面板保留可再開 |
| 全圖打怪 | 把玩家的 `area_mult` / `area_over` 拉到極大，讓技能打全圖 |
| 全圖吸物 | 把 `magnet` / `pickup_area` 拉到極大，掉落物直接飛到腳下 |
| 自動撿物到腳下 | 對每個 pickup 設 `pull` 並把節點移到玩家位置 |
| 無敵 | `dodge` / `perfect_dodge` = 1、護盾與復活數拉高；不改 HP，避免 `tampered` |
| 技能無冷卻 | `cd_mult` = 0，並把技能字典的 `cd` 歸零 |
| 自動按繼續 | 升級時自動送 `1` 選第一張；結算與進行中的寶箱／獎勵彈窗自動按「繼續」（暫停選單不按） |
| 自動輪迴 | 破關／死亡結算後自動按 Rebirth／輪迴，其次按繼續、下一、再玩一次；可關閉 |
| 自動進傳送點／選項 | Boss 戰的 MVP 傳送點、`portal` 節點、「進入／Entrar」與確認選項自動處理；預設關閉 |
| 自動進 MVP 下一層傳送門 | MVP 打完後只走 `MvpRaid.portal_pos` 的下一層傳送門，不選返回地圖；預設關閉 |
| 自動接 NPC 任務 | 偵測「我來幫忙！／先不要」等任務對話，自動按接受；關閉時把對話留給你選 |
| 自動勾選：隨機選擇 | 只勾暫停選單的「隨機選擇」，不碰累積強化／累積寶箱 |
| 轉職方向 | 不處理／左（第一分支）／右（第二分支），寫入玩家 `job_path` 0／1；搭配遊戲內自動轉職 |
| 腐化寶箱選擇 | 不處理／左：赫爾（尼芙菲姆）／右：英靈殿／隨機；自動按對應的「選擇這條路」 |
| 傷害倍率 | 可調 1–100 倍；寫入 `dmg_mult` / `dmg_sum` |
| 自動戰鬥（實驗） | 設定 `Main.autopilot = true`，使用遊戲內建 autopilot |

面板下方會顯示 HP、等級、擊殺、敵人數、掉落數；若 `tampered` 被標記會變紅。

## 熱更新（不重開遊戲）

面板只有一個更新按鈕：**「熱更新（面板＋功能）」**。

掛件分成兩層：

- `game/midgard_module.gd`：所有功能邏輯，可按鈕熱替換。
- `game/midgard_loader.gd`：穩定 loader，只在遊戲啟動時注入；**改它需要重開遊戲頁**。

流程：

1. 改 `game/midgard_module.gd` 或 `content.js`。
2. 到 `chrome://extensions`，按這個擴充功能的「重新載入」。遊戲頁面不用動。
3. 回遊戲面板，按「熱更新（面板＋功能）」：換 module 並重新注入面板（面板會自動重開）；Console 會出現 `[MC] module reloaded n=...`。
4. 只有改 `inject.js` 或 `game/midgard_loader.gd` 時，才需要自行重新整理遊戲頁。

## 桌面開啟 / UA

`/play/` 會用 `navigator.userAgent` 判斷 iOS，但原始碼有隱藏開關 `?any`，會設定
`localStorage.midgard_any=1` 後放行。這是桌面最順的方式，保留鍵盤滑鼠與畫質設定。

彈窗的「假裝 iPhone UA」是選配：會讓頁面以為是手機，可能套用觸控 UI／手機畫質；開啟後需重新整理頁面。

## 除錯

- 開 DevTools Console，看 `[MC]` 開頭的訊息。
- 面板的「熱更新（面板＋功能）」失敗時，先確認擴充功能已重新載入。
- 遊戲更新後若功能失效，通常是節點/屬性改名；用 Console 的 `[MC]` 日誌與
  `window.__midgardCheatCmd('diag')` 檢查 `Main`、`heroes`、`enemies`、`pickups`。
- 遊戲內建 `tampered` 旗標：本掛件用遊戲自己的屬性（dodge、cd_mult、magnet、area_mult）
  而不是直接改 HP，正常情況不應觸發。

## 檔案結構

```text
extension/
├─ manifest.json          MV3
├─ background.js          面板重注入
├─ inject.js              MAIN world：引擎 hook、注入 loader/module
├─ content.js             ISOLATED world：面板 UI、設定、來源傳遞
├─ popup.html / popup.js  擴充功能彈窗
├─ game/
│  ├─ midgard_loader.gd   穩定 loader
│  └─ midgard_module.gd   可熱替換的功能模組
└─ README.md
```

## 解除安裝

到 `chrome://extensions` 移除擴充功能即可；遊戲存檔不會被自動刪除。
若想清掉熱更新留下的 `user://mc_module_*.gd`，可在遊戲的存檔資料中手動清理（通常不需要）。
