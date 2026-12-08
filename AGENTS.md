# AGENTS.md — 給 AI 代理的工作規範

> 本專案是 **Midgard Survivors 的本機 Chrome / Edge 掛件**。
> 動手前先讀：
> - `docs/HOW_IT_WORKS.md`：注入原理、功能對應、怎麼加功能
> - `docs/DEVELOPMENT.md`：遊戲屬性、測試清單、踩坑
> - `CLAUDE.md`：專案地圖
>
> 本檔是 agent 的執行規則；與程式衝突時，以實際可驗證的遊戲行為為準。

---

## 0. 快速事實

- 遊戲：`https://midgardsurvivors.com/play/?any`
- 引擎：**Godot 4.7.2 Web export**；測試版本 `0.3.5`
- 擴充功能目錄：`extension/`（必須直接含 `manifest.json`）
- Chrome 載入：`chrome://extensions` → 開發人員模式 → 載入未封裝項目 → `extension/`
- 打包：`python3 tools/build_extension.py` → `dist/midgard-cheats-<version>.zip`
- 目前擴充功能版本：`0.2.2`
- 分支：`v2`；remote：`origin` / `git@github.com:KeplerJhih/survivors-midgard-ro.git`

---

## 1. 核心架構

```text
content.js（面板） ──postMessage──> inject.js（MAIN world）
inject.js：攔截 window.__midgardEngine，包裝 start()
          start() 前 engine.copyToFS() 寫入 loader / module / override.cfg
Godot：override.cfg 的 [autoload] 載入 loader
loader：保存 features、熱替換 module、JavaScriptBridge
module：每幀找 Main / player，套用遊戲屬性
```

**不要**改成 patch WASM、patch PCK、改伺服器，或猜記憶體位址。
本專案刻意走 Godot 的物件模型：

- `Object.get()` / `Object.set()` 改遊戲屬性
- `BaseButton.emit_signal("pressed")` 模擬 UI
- `engine.copyToFS()` 寫虛擬檔案系統

---

## 2. 檔案責任

| 檔案 | 責任 | 改完要 |
|---|---|---|
| `extension/inject.js` | 引擎 hook、`copyToFS`、JS bridge | **重開遊戲頁** |
| `extension/content.js` | 面板 UI、設定、訊息 | 熱更新（面板＋功能；遊戲不用重開） |
| `extension/game/midgard_loader.gd` | 穩定 loader、features、熱替換 | **重開遊戲** |
| `extension/game/midgard_module.gd` | 所有功能邏輯 | 熱更新（面板＋功能；遊戲不用重開） |
| `extension/manifest.json` | MV3 權限、content scripts | 重載擴充功能 |
| `tools/pck.py` | PCK 解包 / 調查 | 不用 |
| `docs/HOW_IT_WORKS.md` | 原理與修改指南 | 不用 |

---

## 3. 加／改功能的標準流程

1. **找遊戲槓桿**
   - Console 執行：
     ```js
     window.__midgardCheatCmd('diagjson')
     window.__midgardCheatCmd('buttonsjson')
     window.__midgardCheatCmd('methods:/root/Main')
     window.__midgardCheatCmd('props:/root/Main')
     window.__midgardCheatCmd('find:player.gd')
     ```
   - 需要更多字串時：`tools/pck.py` 解 PCK、`.gdc` 用 zstd 解 token buffer、比對 `locale/*.po` 的 UI 文案。
2. **加 feature key**
   - `midgard_loader.gd` 的 `features`
   - `midgard_module.gd` 的 `local_features`
3. **加面板控制**
   - `content.js` 加 checkbox／滑桿／下拉。
   - 訊息型別：
     - boolean → `MC_SET` → `set:key:0/1`
     - number → `MC_SETNUM` → `setnum:key:value`
     - string → `MC_SETSTR` → `setstr:key:value`
4. **module 實作**
   - 在 `_process()` 內套用；module 是 `PROCESS_MODE_ALWAYS`、`process_priority=1000`，會在遊戲 `Main` 之後執行。
   - 優先用遊戲自己的屬性（`area_mult`、`cd_mult`、`magnet`、`dodge`、`job_path`…）。
5. **熱更新測試**
   - 面板按一次「熱更新（面板＋功能）」：確認 module 換版，且 `content.js` 重新注入。
   - `inject.js`／`midgard_loader.gd` 的改動不在這個按鈕內，需自行重開遊戲頁。
   - 改到 `inject.js` 或 message type：重開遊戲頁。
6. **更新文件與版本**
   - 更新 `README.md` / `docs/DEVELOPMENT.md` / `docs/HOW_IT_WORKS.md`。
   - 發版時 bump `manifest.json` 的 `version`。
   - Commit 用 `[extension]: ...`；推 `v2`。

---

## 4. 必守規則

- **不要直接改玩家 HP**：遊戲有 `tampered` 標記。用 `dodge`、`shield`、`area_mult`、`cd_mult`、`magnet`、`dmg_mult`、`job_path`。
- 每次改完無敵相關功能，確認 `window.__mcDiag.tampered === false`。
- **loader 保持穩定**：功能放 module；loader 只放 features、熱替換、bridge。
- **不要 commit**：`recon/`、`dist/`、`.claude/`、任何金鑰／`.env`／存檔。
- **不要做**：繞過伺服器驗證、偽造排行榜、反偵測／防 ban、影響其他玩家。
- 線上 co-op／排行榜／雲端存檔有風險；文件與面板要保留警告。
- 遊戲更新可能改節點／屬性名稱；先看 `[MC]` log 與 `diagjson`，不要盲猜。

---

## 5. 目前測試狀態

已驗證：

- `override.cfg` + 文字 GDScript autoload 可載入
- `JavaScriptBridge` 雙向
- 全圖打怪／全圖吸物／無敵（`taken=0`、`tampered=false`）／技能無冷卻／自動繼續
- 熱更新：loader 換 module，未重載 Godot
- 自動接 NPC 任務：實際「主廚的推車」對話自動接受
- 插件總開關：關閉後 `area_mult=1`、`cd_mult=1`、`magnet=5`、`dodge=0`；再開恢復
- 轉職方向：`job_path=1` 可由 `setstr:job_choice:right` 寫入

待實機驗證：

- 自動輪迴在真正破關／結算畫面的按鈕文字
- 自動進傳送點在真正 MVP／Boss 傳送點的行為
- 遊戲內「自動轉職（Cambiar de oficio solo）」在 Base Lv 門檻的實際轉職結果
- 面板「轉職方向」下拉在**重開頁面**後走新的 `inject.js`（舊頁面的 `MC_SETSTR` 不會被舊 inject 轉送）

---

## 6. 常用指令

```bash
python3 tools/pck.py recon/index.pck recon/extracted
python3 tools/build_extension.py
node --check extension/content.js
node --check extension/inject.js
python3 -m json.tool extension/manifest.json
```

Console：

```js
window.__midgardCheatCmd('diagjson')
window.__midgardCheatCmd('buttonsjson')
window.__midgardCheatCmd('set:map_attack:1')
window.__midgardCheatCmd('setnum:damage_mult:50')
window.__midgardCheatCmd('setstr:job_choice:right')
```
