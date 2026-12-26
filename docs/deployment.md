# SprintLog Cloudflare 部署與操作

> 2026-12-26（第三階段）：已完成十一種肌群擴充、Worker 非同步例外處理修正與 Cloudflare Workers Builds 自動部署準備（新增 `npm run check` 與 [Workers Builds 手冊](workers-builds.md)）；詳細紀錄見[第三階段開發報告](reports/2026-12-26-muscle-expansion.md)。
>
> 2026-12-24（第二階段）：已修正 Cloudflare Workers Static Assets 下的身分驗證機制，改由 `worker/accessAuth.ts` 透過 `jose` 驗證 `Cf-Access-Jwt-Assertion` JWT（RS256 + 遠端 JWKS），並完成正式版本部署至 `https://sprintlog.wl110633sean.workers.dev`（Version ID：`2609b312-7a2b-427e-8b0a-0692e7256609`）。完整紀錄見[第一階段準備報告](reports/2026-12-24-cloudflare-deployment.md)與[第二階段正式部署報告](reports/2026-12-24-cloudflare-production.md)。舊 GitHub Pages 工作流程未納入 git，不可用於新部署。

## 部署前

1. 備份現有 IndexedDB JSON；若舊 Google Sheet 含有其他裝置紀錄，另保留該檔及資料清單。
2. 檢查 [Story 09–13](stories/README.md) 的本機證據與待驗證項目。Cloudflare Access 和 D1 平台驗收仍需完成。
3. 確認 Cloudflare 帳號可使用 Workers、D1、Zero Trust Access；指定唯一允許登入的 email。不要把 Cloudflare API token、D1 資料或個人訓練紀錄放進 repo 或前端建置環境變數。需要使用者完成此權限設定。

## 目標部署順序

1. 安裝官方 Wrangler CLI（已納入 `devDependencies` 與 `package-lock.json`）。在本機 D1 模擬環境套用 `migrations/0001_initial.sql`，跑完整品質 gate：`npm ci`、`npm run lint`、`npm run typecheck`、`npm run test`、`npm run build`、`npx wrangler deploy --dry-run`，以及本機 Worker／D1／Access 模擬整合測試。
2. 建立正式 D1 資料庫 `sprintlog`，將回傳的 UUID 填入 [wrangler.jsonc](../wrangler.jsonc) 的 `database_id`（已完成）。套用遠端 migration：`npx wrangler d1 migrations apply sprintlog --remote`（已完成），並以 `npx wrangler d1 migrations list sprintlog --remote` 確認無待套用項目。Vite base 為 `/`；Static Assets 指向 `./dist`，SPA fallback 生效，`/api/*` 優先進 Worker，且明確設定 `workers_dev: true`、`preview_urls: false`、`placement.mode: "off"`。
3. 先部署不含業務功能與 D1 綁定的暫時維護頁 Worker（名稱 `sprintlog`），於 Cloudflare Dashboard 套用 Cloudflare Access Policy（`SprintLog-Owner`）至 `sprintlog` 的 All traffic，確認未登入請求被 Access 攔截。
4. 確認 Access 保護生效後，執行 `npm run build` 與 `npx wrangler deploy` 部署正式版本；若未來需要自動部署，可改用私人 GitHub repo。兩者均不要求公開 repo。
5. 用未登入瀏覽器測試被 Access 拒絕，核准帳號測試可進入。驗證 JS／CSS、重新整理、API、訓練資料讀寫與跨裝置還原，再更新部署報告中的正式版本號與驗收結果。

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
