# SprintLog Cloudflare 部署與操作

> 2026-11-17：Worker、D1 schema、前端同步／還原已在本機實作並通過測試；正式 D1、Access、Wrangler 部署尚未完成。現有 `.github/workflows/deploy.yml` 是舊 GitHub Pages 工作流程，不可用來驗證本文件。

## 部署前

1. 備份現有 IndexedDB JSON；若舊 Google Sheet 含有其他裝置紀錄，另保留該檔及資料清單。
2. 檢查 [Story 09–13](stories/README.md) 的本機證據與待驗證項目。Cloudflare Access 和 D1 平台驗收仍需完成。
3. 確認 Cloudflare 帳號可使用 Workers、D1、Zero Trust Access；指定唯一允許登入的 email。不要把 Cloudflare API token、D1 資料或個人訓練紀錄放進 repo 或前端建置環境變數。需要使用者完成此權限設定。

## 目標部署順序

1. 安裝官方 Wrangler CLI（`npm install -D wrangler`）；目前執行環境無法連接 npm registry，尚未把此套件加入 lockfile。安裝後在本機 D1 模擬環境套用 `migrations/0001_initial.sql`，跑完整品質 gate：`npm ci`、`npm run lint`、`npm run typecheck`、`npm run test`、`npm run build`，以及新 Worker／D1 整合測試。
2. 建立正式 D1 資料庫 `sprintlog`，將回傳的 UUID 填入 [wrangler.jsonc](../wrangler.jsonc) 的 `database_id`，取代全零佔位 UUID。套用 migration：`npx wrangler d1 migrations apply sprintlog --remote`。Vite base 為 `/`；Static Assets 指向 `dist/`，SPA fallback 生效，`/api/*` 優先進 Worker。
3. 執行 `npm run build` 後用 `npx wrangler deploy` 從本機部署；若需要自動部署，可改用私人 GitHub repo。兩者均不要求公開 repo。
4. 在 Workers 設定 Cloudflare Access，正式與預覽網址只允許指定 email；Worker API 另驗證已通過 Access 的身分。核對所有可用網址與路由都受到保護。
5. 用未登入瀏覽器測試被拒絕，核准帳號測試可進入。驗證 JS／CSS、重新整理、API、訓練資料讀寫與跨裝置還原，再記錄正式網址和實際結果。

## 日常使用與資料遷移

- 網站已載入時，訓練編輯先寫入 IndexedDB；有網路且通過 Access 登入後，按「同步訓練紀錄」。只有伺服器確認的本機 revision 才標記已同步。
- 新裝置登入後先預覽雲端資料；衝突逐筆選擇，採用雲端前保留本機快照。
- 上線初次轉換時，先匯出本機 JSON。若舊 Google Sheet 有其他裝置獨有紀錄，可暫時在 `.env.local` 設 `VITE_ENABLE_LEGACY_GOOGLE_MIGRATION=true` 並保留 `VITE_GOOGLE_CLIENT_ID` 等舊公開設定，在「從舊 Google 試算表補回紀錄」只讀預覽並還原到本機；此入口不再提供 Google 寫入。核對筆數與內容後，按新的雲端同步寫入 D1。遷移完移除啟用旗標。確認前保留舊來源，不清除 IndexedDB。
- 定期下載 JSON 備份。D1 免費方案的 Time Travel 只保留 7 天；額度達上限時雲端操作可能失敗，本機資料應保持待同步。
- 已載入頁面可在斷網後繼續編輯；離線冷啟動需要後續 PWA，不屬本輪交付。

## 正式驗收（使用虛構資料）

1. 在獨立瀏覽器設定檔登入，匯入[虛構測試課表](fixtures/sync-smoke-program.json)，勾選並修改一日紀錄。
2. 同步兩次，確認 D1 對同一 programId + date 只有一筆；修改歷史日再同步，確認更新同筆資料。
3. 在第二個乾淨瀏覽器設定檔登入、預覽並還原；兩端修改同日，確認版本衝突與明確選擇。
4. 檢查未登入者無法取得靜態網站或 API 私人資料；測離線編輯、失敗重試、iPhone Safari 主要畫面。
5. 將正式 URL、部署版本、品質 gate、Access 驗證和已知限制填入新的 Cloudflare 驗收紀錄；舊 completion.md 保留作歷史。

官方參考：[Workers Static Assets](https://developers.cloudflare.com/workers/static-assets/)、[D1](https://developers.cloudflare.com/d1/)、[Workers Access](https://developers.cloudflare.com/workers/configuration/cloudflare-access/)。
