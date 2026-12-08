# Midgard Survivors 本機掛件

> 本檔案是專案地圖，供後續 Claude / 開發者快速理解結構。
> 遊戲：`https://midgardsurvivors.com/play/`（Godot 4.7.2 Web export，測試版本 0.3.5）
> Agent 工作規範：`AGENTS.md`；原理與修改指南：`docs/HOW_IT_WORKS.md`。

---

## 🗺️ 子專案地圖

| 目錄 | 說明 | 主要技術 | 文件 |
|------|------|---------|------|
| `extension/` | Chrome / Edge MV3 擴充功能 | JavaScript + Godot GDScript 注入 | `extension/README.md` |
| `docs/` | 開發、維護、測試筆記 | Markdown | `docs/DEVELOPMENT.md` |
| `tools/` | PCK 解析、擴充功能打包 | Python | 腳本內註解 |
| `recon/` | 調查用遊戲檔案（不進版控） | — | — |

> **狀態**：✅ 已實作 / 🧪 待實機驗證

---

## 📐 工作目錄變數

```
{EXT_DIR}       = extension
{LOADER}        = extension/game/midgard_loader.gd   # 穩定，改動需重開遊戲
{MODULE}        = extension/game/midgard_module.gd   # 可熱替換
{INJECT}        = extension/inject.js                # MAIN world 引擎 hook
{CONTENT}       = extension/content.js               # 面板 UI
```

---

## 🤝 核心慣例

### 注入方式
- **不改 `index.pck`**、不下載整包、不開本機 server。
- `inject.js` 攔截 `window.__midgardEngine`，包裝 `start()`。
- `start()` 前用 `engine.copyToFS()` 寫入 `midgard_loader.gd`、`midgard_module.gd`、
  `override.cfg`、`mc_settings.json`。
- `override.cfg` 的 `[autoload]` 載入 loader；loader 再載入 module。

### 熱更新
- loader 保存 `features` 狀態，module 只放功能邏輯。
- 面板只有一個按鈕「熱更新（面板＋功能）」：
  - 抓最新 module → `window.__midgardCheatReload(source)` → loader 寫
    `user://mc_module_<n>.gd` → 換 Node。
  - 再送 `REINJECT_PANEL` → background 重新注入 `content.js`；面板自動重開。
- 改 `MODULE` / `CONTENT` 後：chrome://extensions 重新載入擴充功能（**不用重開遊戲**）→ 面板按一次「熱更新（面板＋功能）」。
- 改 `INJECT` / `LOADER` 後：兩者只在頁面載入時生效，由使用者自行重新整理遊戲頁。

### 遊戲屬性（已驗證）
- 玩家：`hp`、`max_hp`、`dodge`、`perfect_dodge`、`shield`、`aegis_charges`、
  `revives`、`cd_mult`、`skills`、`dmg_mult`、`dmg_sum`、`magnet`、`pickup_area`、
  `area_mult`、`area_over`、`tampered`、`pending_levels`、`offer`。
- Main：`heroes`、`enemies`、`pickups`、`kills`、`time`、`running`、`autopilot`、
  `meter_stats`。
- 注意 `tampered`：不要直接改玩家 HP；用 dodge / shield / 屬性倍率。

---

## 🚀 快速啟動

1. `chrome://extensions` → 開發人員模式 → 載入未封裝項目 → 選 `extension/`。
2. 開 `https://midgardsurvivors.com/play/?any`（或用彈窗的「開啟遊戲」）。
3. 遊戲右上角 `MS` 按鈕，或 `Alt+M`。
4. 打包：`python3 tools/build_extension.py` → `dist/midgard-cheats-<version>.zip`。

---

## 🚫 禁區

- `recon/` 是調查用遊戲檔案，已 gitignore；不要 commit。
- 不繞過伺服器驗證、不偽造排行榜、不反偵測。
- 文件與面板要保留「單人使用、連線風險自負」警告。
- 不要直接把玩家 `hp` 設滿來做無敵；會觸發遊戲的 `tampered` 標記。
