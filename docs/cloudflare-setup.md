# Cloudflare 設定與部署操作手冊

本文件記錄 SprintLog 首次部署到 **Cloudflare Workers + D1 + Zero Trust Access** 時，需要在 Cloudflare 網頁後台與本機終端機分別執行的操作步驟，以及 `.env` 與設定檔的管理方式。

---

## 一、Cloudflare 網頁後台（Dashboard）手動步驟

以下為需要親自登入 Cloudflare Dashboard 點選的項目：

### 1. 開通 Workers 子網域（初次使用才需要）
1. 登入 Cloudflare Dashboard，進入左側 **Workers & Pages**。
2. 若尚未建立過，設定一組免費的 `*.workers.dev` 子網域。

### 2. 開通 Zero Trust 免費方案（初次使用才需要）
1. 左側選單進入 **Zero Trust**。
2. 選擇 **Free Plan**（免費額度內不收費，初次開通會需要填寫付款方式作驗證）並設定 Team Name。
3. 登入方式預設已啟用 **One-time PIN**（寄 6 位數驗證碼到信箱）；若想使用 Google 登入，可至 **Settings → Authentication** 新增。

### 3. 替 `sprintlog` 開啟 Cloudflare Access 保護（先部署暫時維護頁 Worker，再綁定 Access，最後部署正式版）
為避免正式業務 API 與 D1 在 Access 尚未生效前短暫暴露，建議採兩階段部署：
1. 先部署僅回傳 `503` 維護訊息、不連接 D1、無靜態資產的暫時 Worker（名稱 `sprintlog`），使 Worker 名稱在 Cloudflare Dashboard 中出現。
2. 進入 **Workers & Pages → `sprintlog` → Settings → Domains & Routes**（或 **Zero Trust → Access → Applications**）。
3. 針對 `sprintlog` 的 **All traffic**（正式網址 `sprintlog.<你的子網域>.workers.dev`）啟用 **Cloudflare Access**，並套用 Reusable Access Policy（`SprintLog-Owner`）：
   - **Action**：`Allow`
   - **Include**：`Emails`，**僅填入你自己的 Email**。
4. 確認 **Preview URLs** 已關閉（[wrangler.jsonc](../wrangler.jsonc) 已明確設定 `"preview_urls": false`）。
5. 確認 **Smart Placement** 維持關閉（[wrangler.jsonc](../wrangler.jsonc) 已明確設定 `"placement": { "mode": "off" }`，避免干擾 `ctx.access` 身分注入）。
6. 以未登入環境確認 `https://sprintlog.<你的子網域>.workers.dev` 已被 Access 攔截（導向登入頁）後，再於專案根目錄執行 `npx wrangler deploy` 部署正式版本。

### 4. （選配）建立 API Token
- 若都在本機執行 `npx wrangler deploy`，**不需要**此步驟。
- 僅在未來改用 GitHub Actions 自動部署時，才需到 **My Profile → API Tokens** 建立具備 Workers 與 D1 權限的 Token，並放入 GitHub Repository Secrets（`CLOUDFLARE_API_TOKEN`、`CLOUDFLARE_ACCOUNT_ID`）。

---

## 二、本機終端機（Wrangler CLI）操作步驟

以下項目皆由本機指令完成，不需進 Cloudflare 網頁手動建立：

### 1. 安裝並登入 Wrangler
```bash
npm install -D wrangler
npx wrangler login
```
執行 `wrangler login` 會開啟瀏覽器，點選授權即可。

### 2. 建立 D1 資料庫並更新設定
```bash
npx wrangler d1 create sprintlog
```
將終端機回傳的真實 `database_id`（UUID）填入 [wrangler.jsonc](../wrangler.jsonc) 的 `d1_databases[0].database_id`，取代原本的 `00000000-0000-0000-0000-000000000000`。

### 3. 套用遠端資料庫 Schema
```bash
npx wrangler d1 migrations apply sprintlog --remote
```
此指令會將 [migrations/0001_initial.sql](../migrations/0001_initial.sql) 套用到正式 D1 資料庫。

### 4. 建置前端並部署 Worker
```bash
npm run lint
npm run typecheck
npm run test
npm run build
npx wrangler deploy
```
部署完成後，回到上方「**一、步驟 3**」替 `sprintlog` 開啟 Cloudflare Access 保護。

---

## 三、設定檔與環境變數對照

| 位置 | 應該放什麼 | 說明 |
|---|---|---|
| [wrangler.jsonc](../wrangler.jsonc) | `d1_databases[0].database_id`、（選配）`routes`、（選配）本機開發模擬 `access.dev` | D1 `database_id` 為資源識別碼，非機密，可放進設定檔。 |
| `.env.local`（不進 git） | 一般情況**不需額外設定**（預設 `VITE_BASE_PATH=/`、`VITE_ENABLE_LEGACY_GOOGLE_MIGRATION=false`） | 僅在需要從舊 Google Sheet 補回紀錄時，暫時填入 `VITE_ENABLE_LEGACY_GOOGLE_MIGRATION=true`、`VITE_GOOGLE_CLIENT_ID`、`VITE_GOOGLE_API_KEY`、`VITE_GOOGLE_APP_ID`，遷移完成後移除。範本見 [.env.example](../.env.example)。 |
| Cloudflare Access Policy | 允許登入的 Email | 由 Access 控管權限，不寫入程式碼或 `.env`。 |
| **不可放入前端 / `.env`** | Cloudflare API Token、Account ID、D1 憑證 | Vite 會將 `VITE_*` 變數打包進前端 JS，絕不可存放敏感憑證。 |

---

## 四、上線後驗證與已知注意事項

1. **未登入阻擋檢查**：用無痕視窗開啟正式網址與 `/api/snapshot`，確認會被導向 Cloudflare Access 登入頁或拒絕存取。
2. **登入後 API 與同步檢查**：使用核准的 Email 登入，匯入測試課表（如 [docs/fixtures/sync-smoke-program.json](fixtures/sync-smoke-program.json)）並測試同步與跨瀏覽器還原。
3. **`ctx.access` 與 Static Assets 相容性注意**：
   - 目前 [worker/index.ts](../worker/index.ts) 透過 `context.access.getIdentity()` 取得登入者 Email。
   - 若部署後登入成功但呼叫 `/api/*` 仍回傳 `401 Access 驗證尚未設定`（可能因 Workers Static Assets 內部路由未將 `ctx.access` 傳遞至使用者 Worker），需改為驗證請求標頭 `Cf-Access-Jwt-Assertion` 並驗證 Access JWT。

相關參考：[部署與遷移總覽](deployment.md)。
