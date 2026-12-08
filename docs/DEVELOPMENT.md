# 開發與維護筆記

## 遊戲技術棧（調查結果）

- 入口：`https://midgardsurvivors.com/play/`；`/` 只是行銷首頁。
- **Godot 4.7.2 Web export**，不是 JS 遊戲。
- 主要檔案：
  - `https://updates.midgardsurvivors.com/web/0.3.5/index.wasm`（約 1.5MB）
  - `index.pck`（約 33.6MB；518 個檔案、218 個 `.gdc` GDScript）
  - 啟動包：`ui` / `sprites` / `fx` / `sfx`（約 111MB）
  - 後續載入：地圖、BGM、mobs / models / robes。
- PCK 格式 v4，flags=2（relative file base），**目錄沒有加密**。
- `.gdc` 是 zstd 壓縮的 GDScript token buffer；可用 `tools/pck.py` 解包，
  用 `tail -c +13 file.gdc | zstd -d` 取得 token buffer。
- Autoload：`Updater`、`GameData`、`RoAssets`、`Save`。
- 遊戲有線上功能：`net_sync`、relay、town channel、party、leaderboard、cloud save；
  `user://server_flags.json` 有 `banned` 欄位。
- 遊戲內已有部分 QoL：`auto_pick`、`endless_auto_pick`、`autocast`、`auto_upgrade`、
  `auto_equip`、`auto_sell`；debug menu 在正式版按 `Alt+F1` 無效。

## 注入方式

不用改 `index.pck`、不用下載整包、不用本機 server。

1. `inject.js`（MAIN world）在 `document_start` 攔截 `window.__midgardEngine` 的指派。
2. 包裝 engine 的 `start()`，在真正啟動前用 `engine.copyToFS()` 寫入：
   - `/midgard_loader.gd`
   - `/midgard_module.gd`
   - `/override.cfg`（`[autoload] MidgardCheat="*res://midgard_loader.gd"`）
   - `/mc_settings.json`（面板儲存的開關）
3. Godot 啟動時讀 `res://override.cfg`，把 loader 當 autoload 載入。
4. loader 載入 `res://midgard_module.gd`，並透過 `JavaScriptBridge` 暴露
   `window.__midgardCheatCmd` / `window.__midgardCheatReload`。

`override.cfg` 在 Web export 會被讀取（POC 已驗證）；文字 `.gd` 在 export build
也能由 GDScript loader 載入（POC 已驗證）。

## 熱更新

`midgard_loader.gd` 只負責：

- 保存 `features` 狀態（開關 + 傷害倍率）。
- 載入/替換 module。
- 提供 JS bridge。
- 每秒 publish 狀態給面板。

`midgard_module.gd` 每次熱更新時：

1. 面板抓最新的 `.gd` 原始碼，post `MC_RELOAD_MODULE`。
2. `inject.js` 呼叫 `window.__midgardCheatReload(source)`。
3. loader 把 source 寫到 `user://mc_module_<n>.gd`。
4. `load()` 新腳本、`queue_free()` 舊節點、建立新 `Node` 並掛上新腳本。
5. `features` 保留在 loader，新 module 直接沿用。
6. 同一個「熱更新（面板＋功能）」按鈕再送 `REINJECT_PANEL`，background 重新注入 `content.js`；面板自動重開。

用不同檔名（`<n>`）避免 GDScript 的 script cache 問題。
`inject.js` 與 `midgard_loader.gd` 不在這個流程內；改到它們時由使用者自行重開遊戲頁。

新的 feature key 要同時加在 `midgard_loader.gd` 的 features。舊頁面的 loader 可能沒有新 key，面板在熱更新／重注入後會再送 `MC_APPLY_FEATURES`，把新 key 補回 module；否則會出現「面板有勾、module 沒生效」。

## 已驗證的遊戲屬性

玩家節點（`Main.heroes[0]`，實際路徑類似
`/root/Main/@Node3D@164/@Node3D@...`）：

- `hp` / `max_hp`
- `dodge`、`perfect_dodge`、`shield`、`aegis_charges`、`revives`
- `cd_mult`、`skills`（Dictionary，每個技能有 `level`、`cd`）
- `dmg_mult`、`dmg_sum`
- `magnet`、`pickup_area`
- `area_mult`、`area_over`
- `tampered`（遊戲自己的「HP 被外部修改」標記）
- `pending_levels`、`offer`（升級選項）
- `job_path`（0=Knight／Lord Knight，1=Crusader／Paladin）
- `job2`（目前二轉資料）、`job_auto_skill`、`auto_job`
- `look.job2` / `look.job2_alt`（兩個分支的 `id`、`start`、`trans`）

遊戲的「Cambiar de oficio solo（自動轉職）」會搭配「Elegir al azar（隨機選擇）」，
在 Base Lv 門檻時轉到**所選分頁的路線**，所以面板的「轉職方向」就是寫 `job_path`。

`Main`：

- `heroes`（Array）
- `enemies`（Array of Node3D，`enemy.gd`；有 `hp`、`max_hp`、`dead`、`def`）
- `pickups`（Array of Dictionary；有 `node`、`kind`、`id`、`pull`、`hop_from`、`hop_to`）
- `kills`、`time`、`running`、`autopilot`
- `meter_stats`（傷害統計）

`Main/MvpRaid`（`mvp_raid.gd`）：

- `state`（`idle`／進行中）、`mvp`、`portal_pos`、`portal_sealed`、`center`、`radius`
- 方法：`open_portal(args=1)`、`unseal_portal()`、`to_center()`、`active()`、
  `in_arena()`、`hud_state()`、`on_boss_killed(args=1)`、`offer_exits()`。
- 傳送點未開時 `portal_pos = (inf, inf, inf)`；開門後應為有限座標。
- 自動進傳送點的邏輯在 `midgard_module.gd` 的 `_auto_interact()`。

## 功能對應

| 功能 | 實作 |
|---|---|
| 插件總開關 | `features.enabled`；關閉時 module 停止套用，把 area／cd／magnet／dodge／shield／dmg 等常用值還原，並設 `Main.autopilot=false`、取消「隨機選擇」 |
| 全圖打怪 | `area_mult` / `area_over` 設 9999，每幀重設 |
| 全圖吸物 | `magnet` 9999、`pickup_area` 999，pickup `pull=true` |
| 自動撿物到腳下 | 把 pickup 的 `node.global_position` 設到玩家位置 |
| 無敵 | `dodge` / `perfect_dodge` = 1、`shield` 99999、`aegis_charges`/`revives` 99 |
| 技能無冷卻 | `cd_mult` = 0，技能字典 `cd` = 0 |
| 自動按繼續 | `pending_levels>0` + `offer` 非空時送 `KEY_1`；結算與進行中的寶箱／獎勵彈窗按含「繼續」的按鈕；暫停選單（放棄本局／隱藏選單／回報）不按 |
| 自動輪迴 | `running=false` 且 `time>0` 時，優先按 Rebirth／輪迴，其次按繼續／下一／死亡結算的「再玩一次」；「不存放就離開？」不自動按，避免丟失戰利品 |
| 自動進傳送點／選項 | `Main/MvpRaid` 的 `portal_sealed`／`portal_pos`／`state`；必要時 `unseal_portal()`、`to_center()`、把玩家移到 `portal_pos`；再按「進入／Entrar／確認」白名單按鈕 |
| 自動進 MVP 下一層傳送門 | `auto_next_portal`：MvpRaid `state` 非 idle 且 `portal_pos` 有限時，把玩家移到 `portal_pos` 並按進入／確認；不處理「返回地圖」NPC |
| 自動接 NPC 任務 | 掃可見按鈕，偵測「我來幫忙！／先不要／Te ayudo／Ahora no」等任務選項；`auto_quest` 開啟時按接受，關閉時不動作 |
| 自動勾選：隨機選擇 | 掃可見 `CheckBox`，只勾「隨機選擇」並送 `toggled`；累積強化／累積寶箱不碰 |
| 轉職方向 | `job_choice` = none／left／right；left 寫入 `job_path=0`，right 寫入 `job_path=1`。搭配遊戲內「自動轉職（Cambiar de oficio solo）」在所選分頁轉職 |
| 腐化寶箱選擇 | `chest_choice` = none／left／right／random；掃兩個「選擇這條路」按鈕，依 x 排序，按左／右／隨機；「赫爾（尼芙菲姆）」在左、「英靈殿」在右 |
| 傷害倍率 | `dmg_mult` / `dmg_sum` = 面板數值（1–100） |
| 自動戰鬥 | `Main.autopilot = true`（實驗） |

`process_mode = PROCESS_MODE_ALWAYS` + `process_priority = 1000`：升級畫面會暫停
SceneTree，掛件仍要能跑，且要在遊戲結算屬性之後覆寫。

## 測試清單

- [x] `override.cfg` + 文字 GDScript autoload 在 Web export 可載入。
- [x] `JavaScriptBridge` 雙向通訊。
- [x] 場景樹 dump / 玩家、敵人、pickup 屬性。
- [x] 全圖打怪：擊殺數快速上升、敵人數維持低檔。
- [x] 全圖吸物：pickups 歸零。
- [x] 無敵：`taken=0`、HP 滿、`tampered=false`。
- [x] 技能無冷卻：`cd_mult=0`、傷害次數明顯增加。
- [x] 自動按繼續：`pending_levels` 自動歸零；進行中的寶箱獎勵彈窗「繼續」實測會按（Lv12→13、時間 52→58）。
- [x] 熱更新（面板＋功能）：loader 換 module + `content.js` 重新注入，未重新載入 Godot。
- [x] 傷害倍率：`dmg_mult` 可穩定寫入 10.0；`tampered=false`（實際傷害數字待實機比對）。
- [x] 自動接 NPC 任務：實機「主廚的推車」對話自動按「我來幫忙！」，任務開始、遊戲繼續。
- [x] 插件總開關：關閉後 `enabled=false`、area/cd/magnet/dodge 還原，且 `autopilot=false`、隨機選擇取消；再開啟恢復套用。
- [x] 轉職方向：Base Lv 20 轉職畫面自動按右邊卡片，`job2=Crusader`、`job_path=1`；面板下拉只接受 `none/left/right`，不再變空白。
- [ ] 腐化寶箱：選左／右／隨機會按對應的「選擇這條路」；左為赫爾（尼芙菲姆）、右為英靈殿。
- [x] 自動勾選：只勾「隨機選擇」；累積強化／累積寶箱維持 false。
- [ ] 自動輪迴：死亡結算的「再玩一次」已加入白名單；「不存放就離開？」不自動按（避免丟失戰利品），需決定是否加自動放棄開關。
- [ ] 自動進傳送點／選項：需實際 MVP／Boss 傳送點確認 `portal_pos`、`portal_sealed` 與按鈕文字；本次在 MVP 戰死亡，兩個傳送點未開啟。
- [ ] 自動進 MVP 下一層傳送門：MVP 打完 `state=won`、`portal_pos=(-87,0,84.8)`；開關開啟後應走尼芙菲姆傳送門，不走「返回地圖」。
- [ ] 自動戰鬥：`Main.autopilot=true` 的行為需實機確認。
- [ ] 面板 + popup 在 Chrome / Edge 載入測試。

## 遊戲更新時怎麼修

1. 先看 Console 的 `[MC]` 錯誤與面板狀態。
2. 用 `window.__midgardCheatCmd('diag')` 看 `Main` / `heroes` / `enemies` / `pickups`。
3. 若屬性改名，改 `midgard_module.gd` 裡的屬性字串；不用動 loader/inject。
4. 若是 Godot loader 或 `override.cfg` 行為改變，才需要改 loader/inject，並重開遊戲。
5. 重新測試「無敵是否 `tampered=false`」與「全圖打怪是否仍會掉寶」。
