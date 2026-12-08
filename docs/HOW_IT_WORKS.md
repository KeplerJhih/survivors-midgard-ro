# 這支外掛怎麼運作、怎麼改

## 1. 為什麼能改 Godot Web 遊戲

`midgardsurvivors.com` 的遊戲是 **Godot 4.7.2 Web export**，不是一般 JS 遊戲。

- 遊戲邏輯在 `index.wasm` + `index.pck` 裡。
- PCK 目錄**沒有加密**；`.gdc` 是 zstd 壓縮的 GDScript token buffer。
- 我們**沒有改 WASM、沒有改 PCK、沒有改伺服器**。
- 做法是：在遊戲啟動前，把一小段 GDScript 寫進 Godot 的虛擬檔案系統，
  再用 `override.cfg` 的 `[autoload]` 讓它隨著遊戲啟動。

Godot 的 export build 仍然支援：

- 讀 `res://override.cfg`
- 載入文字 `.gd`
- 透過 `JavaScriptBridge` 和網頁 JS 互通

這三個就是整個掛件的基礎。

---

## 2. 注入流程

```text
Chrome extension
├─ content.js  (ISOLATED world)
│  ├─ 設 localStorage.midgard_any = 1（桌面繞過 iOS 檢查）
│  ├─ 建立右上角面板
│  └─ 讀取 game/*.gd，postMessage 給 page
└─ inject.js   (MAIN world, document_start)
   ├─ 攔截 window.__midgardEngine 的指派
   ├─ 包裝 engine.start()
   └─ start 前用 engine.copyToFS() 寫入：
      /midgard_loader.gd
      /midgard_module.gd
      /override.cfg
      /mc_settings.json
```

`override.cfg` 內容：

```ini
[autoload]
MidgardCheat="*res://midgard_loader.gd"
```

Godot 啟動時把它當 autoload 載入；loader 再載入 `res://midgard_module.gd`。

---

## 3. 執行時的角色

### `midgard_loader.gd`（穩定層）

- 保存所有功能開關 `features`（boolean／number／string）。
- 建立/替換 module。
- 透過 `JavaScriptBridge` 暴露：
  - `window.__midgardCheatCmd(...)`
  - `window.__midgardCheatReload(source)`
  - `window.__midgardCheatReady`
- 每秒把 `features` + module 的 `status()` postMessage 給面板。

這一層很少改；改它要重開遊戲。

### `midgard_module.gd`（功能層，可熱替換）

- `process_mode = PROCESS_MODE_ALWAYS`
- `process_priority = 1000`（在遊戲 Main 之後執行）
- 每幀找 `Main` 和 `Main.heroes[0]`，依 `features` 套用：

| 功能 | 寫入的遊戲屬性 |
|---|---|
| 全圖打怪 | `area_mult` / `area_over` |
| 全圖吸物 | `magnet` / `pickup_area`、pickup `pull`、node 位置 |
| 無敵 | `dodge` / `perfect_dodge` / `shield` / `aegis_charges` / `revives` |
| 技能無冷卻 | `cd_mult`、`skills[*].cd` |
| 傷害倍率 | `dmg_mult` / `dmg_sum` |
| 轉職方向 | `job_path`（0=第一分支、1=第二分支） |
| 自動繼續／輪迴／傳送點／NPC 任務 | 掃可見 `BaseButton`，用文字白名單按 `pressed` |

**不直接改玩家 HP**：遊戲有 `tampered` 標記，會把「HP 在遊戲傷害流程外被改」記錄下來。
無敵改用 `dodge`、`shield` 等遊戲自己的屬性，所以 `tampered` 保持 false。

---

## 4. 遊戲資料從哪裡來

PCK 解包：

```bash
python3 tools/pck.py recon/index.pck recon/extracted
```

`.gdc` 是 token buffer（前 12 bytes 是 header）：

```bash
tail -c +13 file.gdc | zstd -d > file.bin
strings -n 4 file.bin
```

我們先用字串找 identifier / UI 文案，再用 runtime 診斷確認節點與屬性。

### Runtime 診斷指令

在 DevTools Console：

```js
window.__midgardCheatCmd('diagjson')      // 玩家/關卡狀態 → window.__mcDiag
window.__midgardCheatCmd('buttonsjson')   // 可見按鈕 → window.__mcButtons
window.__midgardCheatCmd('methods:/root/Main')
window.__midgardCheatCmd('methodsall:/root/Main')
window.__midgardCheatCmd('props:/root/Main')
window.__midgardCheatCmd('find:player.gd')
window.__midgardCheatCmd('setprop:/root/Main:time:100')
window.__midgardCheatCmd('call:/root/Main:autopilot_input')
```

這是「逆向」最快的方式：不用反編譯全部 218 個腳本，先用 token 字串 + runtime 場景樹找出實際屬性。

---

## 5. 怎麼加一個新功能

以「插件總開關」為例：

1. **Loader**：`features` 加 `"enabled": true`。
2. **Module**：`_process()` 最前面檢查：
   ```gdscript
   if not bool(f.get("enabled", true)):
       return
   ```
   關閉時可順便還原常用數值（`_restore_defaults`）。
3. **Panel**：`content.js` 加 checkbox，送出：
   ```js
   post({ type: 'MC_SET', key: 'enabled', value: checked });
   ```
4. **inject.js**：`MC_SET` 已存在，呼叫：
   ```js
   window.__midgardCheatCmd('set:enabled:' + (value ? '1' : '0'));
   ```
5. 熱更新 module／面板，測試。

目前支援的命令格式：

| 型別 | JS 訊息 | GDScript 命令 |
|---|---|---|
| boolean | `MC_SET` | `set:key:0/1` |
| number | `MC_SETNUM` | `setnum:key:value` |
| string | `MC_SETSTR` | `setstr:key:value` |

新增「數值型」功能（例如傷害倍率）就是 `features.damage_mult` + 面板滑桿 + `MC_SETNUM`。
新增「下拉型」功能（例如轉職方向）就是 `features.job_choice` + 面板 `<select>` + `MC_SETSTR`。

> 如果新增了新的 message type，或改了 `inject.js` 的注入流程，**要重開一次遊戲頁**；
> MAIN world 的 `inject.js` 只在頁面載入時執行。

---

## 6. 熱更新

- 面板只有一個按鈕「熱更新（面板＋功能）」：
  - **module**：抓最新 `midgard_module.gd` → loader 寫 `user://mc_module_<n>.gd` → `load()` → 換 Node。
  - **面板 UI**：再送 `REINJECT_PANEL` → background 重新注入 `content.js`；面板自動重開。
  - 遊戲不重開。
- **loader**：autoload 只在啟動時載入；改它要重開遊戲。
- **inject.js**：MAIN world 只在頁面載入時執行；改它要重開遊戲頁；面板按鈕不會處理。

---

## 7. 限制與安全

- 遊戲更新可能改節點/屬性名稱；先用 `[MC]` console log、`diagjson`、`buttonsjson` 排查。
- 不要直接設玩家 HP；會觸發 `tampered`。
- 線上 co-op／排行榜／雲端存檔可能受影響；本工具不繞過伺服器驗證、不反偵測。
- 插件總開關關閉時會停止套用並盡量還原常用數值；技能字典中已被歸零的 `cd` 可能在該局內保留，重開一局最乾淨。

---

## 8. 檔案責任

| 檔案 | 責任 | 改完要 |
|---|---|---|
| `extension/inject.js` | 引擎 hook、copyToFS、JS bridge | 重開遊戲頁 |
| `extension/content.js` | 面板 UI、設定、訊息 | 熱更新（面板＋功能） |
| `extension/game/midgard_loader.gd` | 穩定 loader、features、熱替換 | 重開遊戲 |
| `extension/game/midgard_module.gd` | 所有功能邏輯 | 熱更新（面板＋功能） |
| `extension/manifest.json` | MV3 權限、content scripts | 重載擴充功能 |
| `tools/pck.py` | PCK 解包 | 不用 |
| `docs/DEVELOPMENT.md` | 屬性、測試清單、踩坑 | 不用 |
