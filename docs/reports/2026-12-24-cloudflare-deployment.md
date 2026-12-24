# SprintLog Cloudflare 正式部署準備與執行報告（2026-12-24）

> **文件狀態**：階段性完成（暫時維護頁 Worker 已安全部署，待使用者於 Cloudflare Dashboard 綁定 Access Policy `SprintLog-Owner` 後切換正式版）  
> **Repository**：`SeanHuang110633/SprintLog`（Branch：`main`）  
> **預計正式網址**：`https://sprintlog.wl110633sean.workers.dev`

---

## 1. Executive Summary

本次任務完成 SprintLog 正式部署至 Cloudflare Workers + D1 + Zero Trust Access 的全部前置修復、設定審查、自動化品質驗證與安全引導部署（Bootstrap）：

- **套件安全漏洞清零（已驗證）**：原 `npm audit` 回報 13 個漏洞（10 moderate、1 high、2 critical），經執行 `npm audit fix` 並將 `vite`、`eslint`、`typescript-eslint` 升級至同主版本之安全修補版後，`npm audit` 與 `npm audit --omit=dev` 均達到 **0 vulnerabilities**，未使用 `--force` 或停用任何檢查。
- **Cloudflare 設定補強（已驗證）**：審查並更新 [wrangler.jsonc](../../wrangler.jsonc)，明確設定 `workers_dev: true`、`preview_urls: false`、`placement: { "mode": "off" }`，維持 `name: "sprintlog"`、`DB` binding、`dist` 靜態資產、SPA fallback 與 `run_worker_first: ["/api/*"]`。
- **完整品質 Gate 與整合測試通過（已驗證）**：`npm ci`、`npm run lint`、`npm run typecheck`、`npm run test`（20 個測試檔、77 項測試全數通過）、`npm run build`、`npx wrangler deploy --dry-run`、本機 D1 Migration、遠端 D1 唯讀檢查，以及本機 `wrangler dev` + `access.dev` 模擬身分驗證整合測試全數通過。
- **安全分階段部署（已驗證／待人工設定 Access）**：由於 `sprintlog` Worker 尚未綁定 Cloudflare Access Policy（`SprintLog-Owner`），依安全流程先部署**不含業務功能、不連接 D1、僅回傳 `503` 維護訊息**的暫時 Worker（Version ID：`b9375111-3d5a-489f-887a-6eef28608b7c`），並確認 HTTPS 正常、Preview URLs 已關閉（回傳 `404`）、無任何資料外洩。**待使用者於 Cloudflare Dashboard 將 `SprintLog-Owner` 套用至 `sprintlog` 的 All traffic 並確認攔截生效後，即可部署正式版本。**

---

## 2. 執行環境與版本

| 項目 | 實測版本／資訊 | 驗證狀態 |
|---|---|---|
| 作業系統 | macOS（darwin） | 已驗證 |
| Node.js | `v24.22.1` | 已驗證 |
| npm | `11.19.1` | 已驗證 |
| Wrangler CLI | `4.177.0`（安裝於專案 `devDependencies`） | 已驗證 |
| Vite | `8.4.5`（自 `8.3.5` 升級） | 已驗證 |
| Vitest | `5.0.5` | 已驗證 |
| TypeScript | `6.0.3` | 已驗證 |
| ESLint | `10.17.0`（自 `10.13.0` 升級） | 已驗證 |
| typescript-eslint | `8.77.0`（自 `8.72.0` 升級） | 已驗證 |
| Cloudflare Workers 子網域 | `wl110633sean.workers.dev` | 已驗證 |
| Cloudflare D1 正式資料庫 | `sprintlog`（Region：APAC，Binding：`DB`） | 已驗證 |

---

## 3. 原始問題及分析

開始任務前檢查專案狀態，辨識出以下問題與風險：

1. **npm 相依套件存在 13 個安全漏洞（含 2 個 Critical、1 個 High）**：
   - `cross-spawn`（7.0.6，Critical）：Windows 指令與參數注入風險（GHSA-ghv9-86vm-4v8m、GHSA-m6qr-m48x-3xhh、GHSA-w3gc-668g-rf8f）。
   - `vite`（8.3.5，Critical）：開發伺服器網路暴露導致 RCE 風險（GHSA-p4f5-76q4-ffq7），影響範圍 8.3.0–8.3.6。
   - `parse5`（8.0.1，High）：DoS 風險（GHSA-wp8c-jm64-5g84）。
   - `semver`（6.3.1，Moderate）：ReDoS 風險（GHSA-rfgr-cjwv-66j6）。
   - `minimatch`（10.2.6，Moderate）：透過 `eslint@10.13.0`、`@eslint/config-array@0.23.5` 與 `typescript-eslint@8.72.0` 傳遞引入之 globparts 放大 DoS 風險（GHSA-g3hv-75wg-m249、GHSA-c859-jr93-m5j4）。
2. **`wrangler.jsonc` 缺少明確部署安全旗標**：
   - 原本未明確寫入 `workers_dev`、`preview_urls` 與 `placement`，依賴預設值存在未來工具版本行為變動或預覽網址誤開風險。
3. **本機存在未追蹤的舊部署工作流程與本機敏感檔案**：
   - `.github/workflows/deploy.yml` 為舊版 GitHub Pages 部署設定，目前為未追蹤（untracked）狀態；若誤提交並推送至 `main`，會觸發 GitHub Actions 嘗試部署舊站。
   - 根目錄存在本機使用的 `.env.local` 與 `client_secret_*.json`（均已被 `.gitignore` 排除），需確保不會混入 `dist/` 或 git commit。
4. **Cloudflare Access 尚未綁定 `sprintlog` Worker**：
   - 檢查 `https://sprintlog.wl110633sean.workers.dev` 初始回傳 `404`，`wrangler deployments list` 回報 Worker 尚未建立（`code: 10007`）。若直接部署正式版，在人工綁定 Access 前會短暫無 Access 保護（雖 API 本身會因無 `ctx.access` 回傳 `401`，但靜態前端仍會公開暴露）。

---

## 4. npm 漏洞修復前後比較

| 檢查項目 | 修復前 | 執行 `npm audit fix` 後 | 升級 `vite` / `eslint` / `typescript-eslint` 後 |
|---|---|---|---|
| `npm audit` 總計 | 13 vulnerabilities | 9 vulnerabilities | **0 vulnerabilities** |
| Critical | 2（`cross-spawn`, `vite`） | 1（`vite`） | **0** |
| High | 1（`parse5`） | 0 | **0** |
| Moderate | 10（`semver`, `minimatch` 鏈） | 8（`minimatch` 鏈） | **0** |
| Low | 0 | 0 | **0** |
| `npm audit --omit=dev` | 0 vulnerabilities | 0 vulnerabilities | **0 vulnerabilities** |

### `npm install-scripts` 警告檢查（已驗證）

執行 `npm install-scripts ls` 顯示 3 個套件具有未列入 `allowScripts` 的安裝腳本：
- `esbuild@0.28.2`（`postinstall: node install.js`）
- `fsevents@2.3.3`（`install`）
- `workerd@1.20261217.1`（`postinstall: node install.js`）

實測確認：即使在 npm 11 預設未允許 postinstall 腳本的情況下，Vite（`esbuild`）、Vitest 與 Wrangler（`workerd`）於 macOS 上透過平台專屬 optional dependencies 均可正常運作，建置、測試與本機 Worker 模擬皆無異常；因此維持預設安全限制，未放寬全域腳本執行權限。

---

## 5. 套件版本變更清單

以下為相對於 `HEAD`（部署準備前）之實際套件版本變更（來源：`package.json` 與 `package-lock.json`）：

| 套件名稱 | 變更類型 | 原版本 | 新版本 | 變更原因 |
|---|---|---|---|---|
| `wrangler` | 新增（devDependency） | 未安裝 | `4.177.0`（`^4.177.0`） | 使用者已安裝於專案供 Cloudflare 部署與 D1 管理 |
| `vite` | 升級（devDependency） | `8.3.5` | `8.4.5` | 修補 Critical 漏洞 GHSA-p4f5-76q4-ffq7（同主版本 8.x） |
| `eslint` | 升級（devDependency） | `10.13.0` | `10.17.0` | 修補 `minimatch` 漏洞鏈（同主版本 10.x） |
| `typescript-eslint` | 升級（devDependency） | `8.72.0` | `8.77.0` | 修補 `minimatch` 漏洞鏈，相容 ESLint 10 與 TS 6.0（同主版本 8.x） |
| `@typescript-eslint/*`（5 套件） | 傳遞升級 | `8.72.0` | `8.77.0` | 隨 `typescript-eslint@8.77.0` 同步升級 |
| `@eslint/config-array` | 傳遞升級 | `0.23.5` | `0.23.7` | `npm audit fix` 修補 `minimatch` 相依 |
| `minimatch` | 傳遞升級 | `10.2.6` | `11.0.22` | 修補 Moderate 漏洞 GHSA-g3hv-75wg-m249 / GHSA-c859-jr93-m5j4 |
| `cross-spawn` | 傳遞升級 | `7.0.6` | `7.1.2` | `npm audit fix` 修補 Critical 漏洞 |
| `parse5` | 傳遞升級 | `8.0.1` | `8.1.1` | `npm audit fix` 修補 High 漏洞 |
| `semver` | 傳遞升級 | `6.3.1` | `6.3.2` | `npm audit fix` 修補 Moderate 漏洞 |

---

## 6. 原始碼及設定檔修改清單與原因

| 檔案路徑 | 修改摘要 | 修改原因 |
|---|---|---|
| [package.json](../../package.json) | 保留使用者新增之 `wrangler: "^4.177.0"`；更新 `eslint` 至 `10.17.0`、`typescript-eslint` 至 `8.77.0`、`vite` 至 `8.4.5` | 清零 npm 安全漏洞，維持同主版本相容性 |
| [package-lock.json](../../package-lock.json) | 隨上述套件與 `npm audit fix` 更新鎖定檔 | 確保 `npm ci` 可重現且無漏洞 |
| [wrangler.jsonc](../../wrangler.jsonc) | 保留使用者填入之正式 D1 `database_id`；新增明確設定 `workers_dev: true`、`preview_urls: false`、`placement: { "mode": "off" }` | 明確啟用 `workers.dev`、關閉未受保護之 Preview URLs、保持 Smart Placement 關閉以相容 `ctx.access` |
| [README.md](../../README.md) | 更新專案部署進度、本機 Worker 開發說明與報告連結 | 移除過時之「尚未配置」描述 |
| [docs/cloudflare-setup.md](../cloudflare-setup.md) | 補充兩階段安全部署流程與 `preview_urls`／`placement` 設定說明 | 與實際安全部署作法一致 |
| [docs/deployment.md](../deployment.md) | 更新 Wrangler、D1、品質檢查與部署進度說明，並連結至本報告 | 反映最新部署狀態 |
| [docs/reports/2026-12-24-cloudflare-deployment.md](2026-12-24-cloudflare-deployment.md) | 新增本次部署準備與執行報告 | 留存完整稽核與執行證據 |

> **業務程式碼變更**：無。`src/`、`worker/index.ts`、`migrations/0001_initial.sql` 均未進行無關重構，完整保留原有業務邏輯。

---

## 7. Cloudflare 部署架構

```text
[使用者瀏覽器 (HTTPS)]
        │
        ▼
[Cloudflare Zero Trust Access]  <-- Policy: SprintLog-Owner (Allow: 指定個人 Email, Session 1 month)
        │ (待使用者綁定至 sprintlog All traffic)
        ▼
[Cloudflare Worker: sprintlog]  (https://sprintlog.wl110633sean.workers.dev)
  ├── workers_dev: true
  ├── preview_urls: false
  ├── placement.mode: "off" (Smart Placement 關閉)
  ├── 非 /api/*  ──► Workers Static Assets (./dist, SPA fallback)
  └── /api/*     ──► run_worker_first -> worker/index.ts
                       ├── 驗證 ctx.access.getIdentity().email
                       ├── 非 GET 請求驗證 Origin === url.origin
                       └── 讀寫 Cloudflare D1 (binding: DB, name: sprintlog, APAC)
```

---

## 8. Access 身分驗證機制

- **邊界防護（Edge）**：透過 Cloudflare Zero Trust Access（One-time PIN + Reusable Policy `SprintLog-Owner`）在請求進入 Worker 前攔截所有未驗證流量（All traffic）。
- **應用層驗證（Worker）**：[worker/index.ts](../../worker/index.ts) 於所有 `/api/*` 路由執行：
  1. 檢查 `context.access` 是否存在，否則回傳 `401 Access 驗證尚未設定`。
  2. 呼叫 `await context.access.getIdentity()` 取得 `email` 並正規化為小寫作為 `user_id`，若缺失則回傳 `401 無法確認登入身分`。
  3. 所有非 `GET` 請求（`PUT /api/programs/:id`、`PUT /api/records/:programId/:date`）強制驗證 `Origin === url.origin`，否則回傳 `403 請求來源不允許`。
  4. 所有 SQL 查詢皆以 `user_id` 隔離資料，並使用 `expectedRevision` 樂觀鎖避免跨裝置覆蓋。
- **本機模擬驗證結果（已驗證）**：透過 Wrangler 4.177.0 原生支援之 `access.dev`（於暫存設定檔模擬，未寫入正式 `wrangler.jsonc`）驗證 `ctx.access.getIdentity()` 與 `run_worker_first: ["/api/*"]` 在 `workerd`／Miniflare 中可正常運作。
- **正式環境相容性提醒（待人工驗證）**：正式上線並綁定 Access 後，仍需由使用者實際登入確認 `ctx.access.getIdentity()` 於 Cloudflare 線上環境結合 Static Assets 時能正確注入身分；若正式環境出現已登入但 `/api/snapshot` 仍回傳 `401`，需依 [docs/cloudflare-setup.md](../cloudflare-setup.md) 改讀並驗證 `Cf-Access-Jwt-Assertion`。

---

## 9. D1 Schema 及 Migration 狀態

- **資料庫名稱**：`sprintlog`（Binding：`DB`，Region：APAC）
- **資料庫 ID**：`79d29649-46bd-4755-ac7c-baafacea3d5d`（D1 資源識別碼，非機密）
- **遠端 Migration 狀態（已驗證，唯讀查詢）**：
  - `npx wrangler d1 migrations list sprintlog --remote` → `✅ No migrations to apply!`
  - 資料表與索引檢查結果：
    - Tables：`programs`、`daily_records`、`d1_migrations`、`_cf_KV`、`sqlite_sequence`
    - Indexes：`daily_records_by_user_program` 及主鍵自動索引
  - 資料筆數檢查結果：`programs_count = 0`、`records_count = 0`（未寫入任何測試或假資料）。
- **本機 Migration 狀態（已驗證）**：
  - `CI=true npx wrangler d1 migrations apply sprintlog --local` → `0001_initial.sql ✅`（4 commands executed successfully）。

---

## 10. 測試指令、實際結果及通過數量

| 測試項目 | 執行指令 | 實際結果 | 通過數量／細節 | 狀態 |
|---|---|---|---|---|
| 乾淨安裝 | `npm ci` | Exit 0（15s） | 安裝 287 套件，建置工具正常 | 已驗證 |
| 安全稽核（全部） | `npm audit` | Exit 0 | `found 0 vulnerabilities` | 已驗證 |
| 安全稽核（正式相依） | `npm audit --omit=dev` | Exit 0 | `found 0 vulnerabilities` | 已驗證 |
| Lint 檢查 | `npm run lint` | Exit 0 | 0 errors, 0 warnings | 已驗證 |
| TypeScript 型別檢查 | `npm run typecheck` | Exit 0 | 0 errors | 已驗證 |
| 單元與元件測試 | `npm run test` | Exit 0（7.01s） | **20 / 20 test files passed，77 / 77 tests passed**（涵蓋 domain、IndexedDB repository、backup、cloud service、sync/restore、UI 元件及 `worker/index.test.ts`） | 已驗證 |
| 正式前端建置 | `npm run build` | Exit 0（1.41s） | `dist/index.html` (0.57 kB)、CSS (12.16 kB)、JS (368.34 kB)，`base="/"` | 已驗證 |
| Worker 部署預檢 | `npx wrangler deploy --dry-run` | Exit 0 | 讀取 5 個靜態資產檔，Upload 787.24 KiB（gzip 124.55 KiB），Bindings：`env.DB (sprintlog)`、`env.ASSETS` | 已驗證 |
| 本機 D1 Migration | `CI=true npx wrangler d1 migrations apply sprintlog --local` | Exit 0 | `0001_initial.sql ✅` | 已驗證 |
| 遠端 D1 唯讀檢查 | `npx wrangler d1 migrations list/execute sprintlog --remote` | Exit 0 | 無待套用 migration，表結構相符，0 筆資料 | 已驗證 |
| 本機 Worker + D1 + Access 模擬整合測試 | `wrangler dev --local`（含未驗證與 `access.dev` 兩種情境） | Exit 0 | `GET /` 200、SPA fallback 200、未登入 `/api/snapshot` 401、模擬登入 `/api/snapshot` 200、跨來源 `PUT` 403、合法 `PUT` program/record 200、版本衝突 409 全數通過 | 已驗證 |

---

## 11. 正式部署結果及 Worker Version ID

> **目前狀態：已部署暫時維護頁 Worker（安全引導階段）；正式業務版本尚未部署，等待使用者完成 Cloudflare Access 綁定。**

| 項目 | 實際結果 | 狀態 |
|---|---|---|
| 已部署類型 | 暫時維護頁 Worker（不含業務邏輯、不連接 D1、無靜態資產，僅回傳 `503` 維護訊息） | 已驗證 |
| Worker Name | `sprintlog` | 已驗證 |
| 網址 | `https://sprintlog.wl110633sean.workers.dev` | 已驗證 |
| 暫時維護頁 Version ID | `b9375111-3d5a-489f-887a-6eef28608b7c` | 已驗證 |
| HTTPS 連線驗證 | `curl -sSi https://sprintlog.wl110633sean.workers.dev` 回傳 `HTTP/2 503` + `Cache-Control: no-store` | 已驗證 |
| API 匿名存取檢查 | `GET /api/snapshot` 回傳 `HTTP/2 503` 維護訊息，未接觸 D1、未回傳資料 | 已驗證 |
| Preview URLs 關閉檢查 | `https://b9375111-sprintlog.wl110633sean.workers.dev` 回傳 `HTTP/2 404` | 已驗證 |
| 暫時設定清理 | `/tmp/sprintlog-maintenance/` 已於部署驗證後刪除，未混入 repo | 已驗證 |
| 正式業務版部署 | 尚未執行（待 Access 攔截驗證通過後執行 `npx wrangler deploy`） | 待人工前置步驟 |
| 正式業務版 Version ID | 尚無 | 待正式部署 |

---

## 12. 安全性檢查結果

| 檢查項目 | 檢查結果 | 狀態 |
|---|---|---|
| `dist/` 建置產物機密外洩掃描 | 檢查 `dist/assets/*.js`，確認未包含 `.env.local` 中的 `VITE_GOOGLE_*` 設定值或任何 Cloudflare 憑證 | 已驗證 |
| `.gitignore` 審查 | 已排除 `node_modules/`、`dist/`、`.env`、`.env.local`、`.env.*.local`、`client_secret_*.json`、`.wrangler/`、`.dev.vars` | 已驗證 |
| 舊 GitHub Pages 工作流程檢查 | 確認 `.github/workflows/deploy.yml` 不在 `HEAD` 中且本次**未 stage／未提交**，不會觸發舊站部署 | 已驗證 |
| 未驗證 API 存取阻擋 | 本機 `wrangler dev` 實測無 Access 時 `/api/snapshot` 回傳 `401`；單元測試驗證跨使用者隔離與跨來源 `403` | 已驗證 |
| 遠端 D1 零污染 | 僅對正式 D1 執行唯讀查詢，確認 `programs` 與 `daily_records` 均為 0 筆 | 已驗證 |
| Preview URLs 防護 | `wrangler.jsonc` 明確設 `preview_urls: false`，線上實測預覽網址回傳 `404` | 已驗證 |
| Cloudflare Access 邊界攔截 | 尚未綁定 `SprintLog-Owner` 至 `sprintlog`，待使用者手動設定後驗證 | 待人工操作 |

---

## 13. 尚未完成或需要人工操作的事項

1. **【必要・下一步】於 Cloudflare Dashboard 綁定 Cloudflare Access**：
   - 登入 Cloudflare Dashboard → **Workers & Pages → `sprintlog` → Settings → Domains & Routes**（或 **Zero Trust → Access → Applications**）。
   - 將已建立之 Reusable Access Policy **`SprintLog-Owner`** 套用至 `sprintlog` 的 **All traffic**（確保涵蓋 `https://sprintlog.wl110633sean.workers.dev` 及其下所有路徑）。
   - 完成後通知助理，以驗證未登入請求確實被 Access 攔截（導向 Access 登入頁），隨後立即執行正式版本部署（`npx wrangler deploy`）並更新本報告。
2. **【正式部署後・人工驗收】登入後端到端功能驗證**：
   - 使用核准的個人 Email 透過 One-time PIN 登入 `https://sprintlog.wl110633sean.workers.dev`。
   - 確認靜態資源（HTML/CSS/JS）與重新整理 SPA fallback 正常。
   - 確認登入後呼叫 `/api/snapshot` 回傳 `200`（而非 `401`，以實測驗證線上 `ctx.access.getIdentity()` 與 Static Assets 相容性）。
   - 使用 [docs/fixtures/sync-smoke-program.json](../fixtures/sync-smoke-program.json) 驗證課表匯入、每日紀錄儲存、雲端同步與跨瀏覽器／無痕視窗還原。
3. **【建議清理】本機未追蹤之舊工作流程檔案**：
   - 若確認不再需要 GitHub Pages 部署，使用者可自行決定是否刪除本機未追蹤的 `.github/workflows/deploy.yml`（本次依規範未更動亦未提交）。

---

## 14. 已知風險與限制

1. **`ctx.access.getIdentity()` 與 Workers Static Assets 線上相容性風險（推測／待實測）**：
   - 本機 `wrangler dev` + `access.dev` 已驗證通過，但 Cloudflare 線上正式環境在 Static Assets 結合 Access 時仍須實測確認 `ctx.access` 有正確傳遞至 `worker/index.ts`；若線上登入後 `/api/*` 仍回傳 `401 Access 驗證尚未設定`，需改以驗證 `Cf-Access-Jwt-Assertion` JWT 標頭。
2. **免費方案額度限制**：
   - Cloudflare Workers Free 與 D1 Free 皆有每日請求／讀寫列數上限；D1 Time Travel 免費方案僅保留 7 天，建議定期使用內建「備份匯出」下載本機 JSON 備份。
3. **無 PWA 離線冷啟動**：
   - 已載入頁面可於斷網後繼續編輯並暫存於 IndexedDB，但離線冷啟動屬後續 PWA 範圍。

---

## 15. 後續維護、重新部署及回滾方式

### 重新部署（正式環境）

```bash
npm ci
npm run lint
npm run typecheck
npm run test
npm run build
npx wrangler deploy
```

若有新增資料庫 Migration（`migrations/*.sql`），請於 `wrangler deploy` 前先執行：

```bash
npx wrangler d1 migrations list sprintlog --remote
npx wrangler d1 migrations apply sprintlog --remote
```

### 版本檢視與回滾（Rollback）

1. 查看近期部署版本：
   ```bash
   npx wrangler deployments list
   ```
2. 回滾至前一個穩定版本：
   ```bash
   npx wrangler rollback
   ```
   或指定特定 Version ID：
   ```bash
   npx wrangler rollback <VERSION_ID>
   ```
3. 若為資料庫誤操作需還原（7 天內）：可使用 Cloudflare D1 Time Travel（`npx wrangler d1 time-travel info sprintlog` / `restore`），或由前端匯入本機 JSON 備份後重新同步。
