# Midgard Survivors 本機掛件

Chrome / Edge 的 Manifest V3 擴充功能，搭配 Godot 遊戲內注入的 GDScript 掛件。
測試版本：遊戲 `0.3.5`、Godot `4.7.2`。

> 建議單人使用。線上 co-op、排行榜、雲端存檔可能受影響，風險自負。
> 本工具不繞過伺服器驗證、不偽造排行榜、不做反偵測。

---

## Chrome 要載入哪個目錄？

載入這個資料夾：

```text
extension/
```

它必須**直接包含** `manifest.json`。請不要選專案根目錄，也不要直接選 `dist/*.zip`；如果用 zip，請先解壓，再選解壓後**內含 `manifest.json` 的那個資料夾**。

```text
survivors-midgard-v2/
├─ extension/          ← Chrome「載入未封裝項目」選這個
│  ├─ manifest.json
│  ├─ content.js
│  ├─ inject.js
│  └─ game/
│     ├─ midgard_loader.gd
│     └─ midgard_module.gd
├─ tools/
├─ docs/
└─ dist/               ← 打包好的 zip（解壓後載入裡面的 extension 內容）
```

---

## 安裝

1. Chrome 打開 `chrome://extensions`（Edge 是 `edge://extensions`）。
2. 開啟右上角「開發人員模式」。
3. 按「載入未封裝項目」。
4. 選擇專案裡的 `extension/` 資料夾。
5. 開遊戲：

```text
https://midgardsurvivors.com/play/?any
```

也可以用擴充功能彈窗的「開啟遊戲（/?any）」按鈕。

6. 遊戲右上角會出現 `MS` 按鈕；點它或按 `Alt+M` 開面板。

macOS / Windows 的 Chrome、Edge 都用同一份 `extension/`。

---

## 功能

| 開關 | 作用 |
|---|---|
| 插件總開關 | 面板最上方「插件啟用」；關閉後停止套用所有功能，並還原 `autopilot` 與「隨機選擇」，面板保留可再開 |
| 全圖打怪 | 把 `area_mult` / `area_over` 拉高，技能打全圖 |
| 全圖吸物 | 掉落物吸到腳下 |
| 自動撿物到腳下 | 直接移動 pickup 節點到玩家位置 |
| 無敵 | 拉高 dodge、護盾、復活數；不改 HP，避免 `tampered` |
| 技能無冷卻 | `cd_mult=0`，技能冷卻歸零 |
| 自動按繼續 | 升級自動選第一張；結算與進行中的寶箱／獎勵彈窗自動按繼續（暫停選單不按） |
| 自動輪迴 | 破關／死亡結算後優先按 Rebirth／輪迴，其次按繼續／下一／再玩一次 |
| 自動進傳送點／選項 | Boss 傳送點、`portal` 節點、進入／確認選項自動處理 |
| 自動進 MVP 下一層傳送門 | MVP 打完後只走 `MvpRaid.portal_pos` 的下一層傳送門，不選返回地圖 |
| 自動接 NPC 任務 | 偵測「我來幫忙！／先不要」等任務對話並自動接受 |
| 自動勾選：隨機選擇 | 只勾暫停選單的「隨機選擇」，不碰累積強化／累積寶箱 |
| 轉職方向 | 不處理／左（第一分支）／右（第二分支），寫入 `job_path` 0／1，搭配遊戲內自動轉職 |
| 腐化寶箱選擇 | 不處理／左：赫爾（尼芙菲姆）／右：英靈殿／隨機；自動按對應的「選擇這條路」 |
| 傷害倍率 | 開關 + 1–100 倍滑桿，寫入 `dmg_mult` / `dmg_sum` |
| 自動戰鬥（實驗） | 設定遊戲內建 `Main.autopilot` |

面板預設開啟：全圖打怪、全圖吸物、自動撿物、無敵、技能無冷卻、自動按繼續、自動接 NPC 任務、自動勾選「隨機選擇」。
預設關閉：自動輪迴、自動進傳送點／選項、自動進 MVP 下一層傳送門、傷害倍率、自動戰鬥；轉職方向與腐化寶箱預設「不處理」，可自行選左／右／隨機。

---

## 熱更新（不重開遊戲）

面板只有一個更新按鈕：**「熱更新（面板＋功能）」**。

- 改 `extension/game/midgard_module.gd` 或 `extension/content.js` 後：
  1. 到 `chrome://extensions` 按擴充功能的「重新載入」（讓擴充功能提供最新檔）。
  2. 回遊戲面板按「熱更新（面板＋功能）」；會換 module 並重新注入面板，遊戲頁不用重開。
- 只有改 `extension/inject.js` 或 `extension/game/midgard_loader.gd` 時，才需要自行重新整理遊戲頁。

---

## 打包

```bash
python3 tools/build_extension.py
```

輸出：

```text
dist/midgard-cheats-<version>.zip
```

解壓後選擇內含 `manifest.json` 的資料夾載入即可。

---

## 目錄說明

| 路徑 | 用途 |
|---|---|
| `extension/` | Chrome / Edge 擴充功能（要載入的目錄） |
| `extension/game/midgard_loader.gd` | 穩定 loader，負責熱替換 module |
| `extension/game/midgard_module.gd` | 所有功能邏輯，可熱更新 |
| `AGENTS.md` | 給 AI 代理的工作規範 |
| `docs/HOW_IT_WORKS.md` | 注入原理、功能對應、怎麼加／改功能 |
| `docs/DEVELOPMENT.md` | 開發、除錯、遊戲屬性筆記 |
| `tools/build_extension.py` | 打包擴充功能 |
| `tools/pck.py` | 調查用的 PCK 解析器 |
| `recon/` | 調查用遊戲檔案（gitignore，不會進版控） |
| `dist/` | 打包輸出（gitignore） |

---

## 注意

- 遊戲有 `tampered` 標記；本掛件用遊戲自己的屬性（dodge、cd_mult、magnet、area_mult），正常情況不應觸發。
- 遊戲更新後若功能失效，先看 DevTools Console 的 `[MC]` 訊息，或用：
  `window.__midgardCheatCmd('diag')`
- 連線／排行榜使用風險自負；不要用來影響其他玩家。
