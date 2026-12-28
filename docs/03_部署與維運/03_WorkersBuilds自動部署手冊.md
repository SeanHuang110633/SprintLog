# Cloudflare Workers Builds 自動部署操作手冊

本文件說明如何將 `SeanHuang110633/SprintLog` GitHub Repository 串接至 Cloudflare Workers Builds，讓推送至 `main` 分支時自動執行品質檢查、前端建置並部署至正式 Worker（`sprintlog`）。

> 本專案採用 Cloudflare 原生 **Workers Builds（Git Integration）**，不需額外建立 GitHub Actions Workflow，避免重複觸發部署；舊版未追蹤的 `.github/workflows/deploy.yml` 亦不應納入版本控制。

---

## 一、建議設定值總覽

| 設定欄位 | 建議值 | 說明 |
|---|---|---|
| Git Provider / Repository | GitHub：`SeanHuang110633/SprintLog` | 支援私人或公開 Repository |
| Worker Name | `sprintlog` | 與 [wrangler.jsonc](../../wrangler.jsonc) 一致，沿用既有正式 Worker |
| Production Branch | `main` | 僅 `main` 分支推送會觸發正式環境部署 |
| Non-production / Preview Builds | **關閉（Disabled）** | 避免非 `main` 分支觸發預覽部署或產生未受保護預覽網址；`wrangler.jsonc` 亦已設 `preview_urls: false` |
| Root Directory | `/`（留空或根目錄） | `package.json` 與 `wrangler.jsonc` 皆位於專案根目錄 |
| Node.js 版本 | `24`（自動讀取 `.nvmrc` 或設 `NODE_VERSION=24`） | 與專案 `.nvmrc`（`24`）一致 |
| Build Command | `npm run check && npm run build` | 依序執行 `eslint`、`tsc --noEmit`、`vitest run`、`vite build`；任一失敗即回傳非零 exit code 中止部署 |
| Deploy Command | `npx wrangler deploy` | 使用 `package-lock.json` 鎖定之專案內 `wrangler` 版本，依 `wrangler.jsonc` 部署 |
| Build Environment Variables | `NODE_VERSION=24`（選配，若系統未自動套用 `.nvmrc` 時填寫） | **不需要**設定 `.env.local` 或任何 Google／Cloudflare 機密變數 |

---

## 二、Cloudflare Dashboard 串接步驟

1. 登入 Cloudflare Dashboard，進入左側 **Workers & Pages**，點選既有 Worker **`sprintlog`**。
2. 進入 **Settings → Build**（或 **Builds** 分頁），點選 **Connect** 連結 Git 儲存庫。
3. 選擇 **GitHub**，授權 Cloudflare Workers Builds App 存取 `SeanHuang110633/SprintLog`（可僅授權此單一 Repository）。
4. 填入建置與部署設定：
   - **Repository**：`SeanHuang110633/SprintLog`
   - **Production branch**：`main`
   - **Root directory**：`/`（預設專案根目錄）
   - **Build command**：`npm run check && npm run build`
   - **Deploy command**：`npx wrangler deploy`
5. 展開 **Branch control（分支控制）**：
   - 確認 **Production branch** 為 `main`。
   - 將 **Enable Preview Builds / Non-production branch deployments** 設為**關閉**，確保其他開發分支或 Pull Request 不會意外覆蓋正式環境，也不會建立未經授權的預覽部署。
6. 展開 **Build variables and secrets**：
   - 可新增純文字變數 `NODE_VERSION` = `24`（確保與專案 `.nvmrc` 一致）。
   - **無需**加入 `TEAM_DOMAIN`、`POLICY_AUD` 或 `DB` 綁定（已定義於 [wrangler.jsonc](../../wrangler.jsonc) 中，部署時自動套用）。
   - **無需**加入 `.env.local` 或任何 `VITE_GOOGLE_*` 變數（`VITE_BASE_PATH` 預設即為 `/`）。
7. 儲存設定後，確認 Cloudflare Access（`SprintLog-Owner` 套用至 `sprintlog` 的 All traffic）與既有 D1 Binding（`DB` → `sprintlog`）均維持不變。

---

## 三、為何本專案可安全在 Workers Builds 執行測試與建置

- `npm ci` 由 Cloudflare Workers Builds 自動於建置前執行（依 `package-lock.json` 乾淨安裝，確保套件版本一致）。
- `npm run check`（`eslint` + `tsc --noEmit` + `vitest run`）所有測試皆在記憶體 SQLite / fake-indexeddb / 本機產生之臨時 RSA 金鑰下執行：
  - 不依賴本機 Wrangler OAuth 登入憑證。
  - 不依賴本機絕對路徑或 `.env.local`。
  - 不會連線或寫入正式 D1 資料庫。
- 若 Lint、型別檢查或任何一項測試失敗，指令會回傳非零 exit code，Workers Builds 會立即中止該次建置，**不會執行 `npx wrangler deploy`**，保護線上版本。

---

## 四、如何避免非 `main` 分支意外部署正式環境

1. **僅將 `main` 設為 Production Branch**：Workers Builds 只會對 Production Branch 執行 `npx wrangler deploy`。
2. **關閉 Preview Builds**：避免非 `main` 分支自動觸發預覽建置；且 [wrangler.jsonc](../../wrangler.jsonc) 已明確設定 `"preview_urls": false`。
3. **日常開發習慣**：新功能先在 feature branch 開發並於本機執行 `npm run check && npm run build` 通過後，再合併至 `main` 觸發正式部署。
4. **可選 GitHub Branch Protection**：可在 GitHub Repository Settings 對 `main` 啟用防 force push 保護，避免誤推未完成程式碼。

---

## 五、驗證部署成功與查看 Build Logs

### 查看 Build Logs
1. 進入 Cloudflare Dashboard → **Workers & Pages → `sprintlog` → Deployments**。
2. 點選最新一次 Build 紀錄即可查看完整步驟輸出，包含：
   - 依賴安裝（`npm ci`）
   - `npm run check`（確認全部測試通過）
   - `npm run build`（確認 `dist/` 產出）
   - `npx wrangler deploy`（確認新 Version ID 與綁定 `env.DB`、`env.ASSETS`、`env.TEAM_DOMAIN`、`env.POLICY_AUD`）

### 驗證部署成功
1. **未登入安全檢查**：以無痕視窗開啟 `https://sprintlog.wl110633sean.workers.dev` 與 `/api/snapshot`，確認仍導向 Cloudflare Access 登入頁。
2. **登入功能驗證**：以核准 Email 登入，確認前端新版功能正常（如 11 種肌群顯示與統計）、DevTools Network 中 `GET /api/snapshot` 回傳 `200 OK`。
3. **Preview URL 檢查**：確認 `<version-id>-sprintlog.wl110633sean.workers.dev` 回傳 `404`。

---

## 六、版本回滾（Rollback）

### 方法 A：透過 Cloudflare Dashboard（最快速）
1. 進入 **Workers & Pages → `sprintlog` → Deployments**。
2. 找到前一個已知穩定的部署版本，點選右側選單 **`Rollback to this deployment`** 並確認即可立即切回。

### 方法 B：透過本機 Wrangler CLI
```bash
# 查看歷史部署版本
npx wrangler deployments list

# 回滾至前一個版本，或指定特定 Version ID
npx wrangler rollback
npx wrangler rollback <VERSION_ID>
```

> 若因程式碼問題需緊急切回安全基線，亦可在 Git 端執行 `git revert <commit>` 並 push 至 `main`，讓 Workers Builds 自動重新驗證並部署乾淨版本。

---

## 七、未來資料庫 Migration 的處理方式

**重要原則：不建議在 Workers Builds 的 Build/Deploy Command 中自動執行遠端 D1 Migration**，原因如下：
- Migration 屬於不可逆或高影響的資料庫結構變更，若在未審核下自動執行可能影響既有資料。
- 若後續 Worker 部署失敗或回滾，已套用的資料庫 Schema 變更不會自動復原。

**建議標準流程**：
1. 先於本機建立新 Migration（例如 `migrations/0002_xxx.sql`）並在本機 D1 測試：
   ```bash
   npx wrangler d1 migrations apply sprintlog --local
   ```
2. 設計向下相容的 Schema 變更（先新增欄位／索引，避免直接刪除舊版仍在讀寫的欄位）。
3. 確認備份完成（從前端匯出 JSON 備份，並確認 D1 Time Travel 可用）後，於本機手動套用遠端 Migration：
   ```bash
   npx wrangler d1 migrations list sprintlog --remote
   npx wrangler d1 migrations apply sprintlog --remote
   ```
4. 遠端 Migration 成功後，再將對應程式碼 push 至 `main`，交由 Workers Builds 自動建置與部署新版 Worker。

---

## 八、Workers Builds 自動部署與本機 Wrangler 部署差異

| 比較項目 | Cloudflare Workers Builds（自動部署） | 本機 `npx wrangler deploy`（手動部署） |
|---|---|---|
| 觸發方式 | Push 至 GitHub `main` 分支自動觸發 | 開發者於本機終端機手動執行 |
| 認證方式 | Cloudflare 後台直接連結 GitHub App，無需管理本機 OAuth Token | 依賴本機 `wrangler login` OAuth 憑證 |
| 建置環境 | Cloudflare 雲端乾淨容器（不受本機 `.env.local` 或未追蹤檔案影響） | 開發者本機環境（需自行注意 `.env.local` 與乾淨依賴） |
| 品質把關 | 每次部署強制執行 `npm run check && npm run build` | 需開發者手動執行 `npm run check && npm run build` |
| 適用情境 | 日常功能更新與正式發佈（推薦） | 緊急手動部署、遠端 D1 Migration 或 CLI 診斷 |

> 兩者皆讀取同一份 [wrangler.jsonc](../../wrangler.jsonc)，且會記錄在同一份 Cloudflare Deployments 歷史中，可互相回滾。

官方參考：[Cloudflare Workers Builds](https://developers.cloudflare.com/workers/ci-cd/builds/)、[Build Configuration](https://developers.cloudflare.com/workers/ci-cd/builds/configuration/)。
