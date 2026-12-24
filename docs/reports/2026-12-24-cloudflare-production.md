# SprintLog 第二階段：JWT 驗證修正與 Cloudflare 正式部署報告（2026-12-24）

> **文件狀態**：正式版本已部署並完成自動化與外部安全驗證；真人登入互動項目列於「待人工驗收清單」  
> **Repository**：`SeanHuang110633/SprintLog`（Branch：`main`）  
> **前次階段報告**：[2026-12-24 第一階段部署準備報告](2026-12-24-cloudflare-deployment.md)（Commit：`29f9ce1`）  
> **正式網址**：`https://sprintlog.wl110633sean.workers.dev`

---

## 1. 執行摘要

本階段接續使用者於 Cloudflare Dashboard 完成 Zero Trust Access 綁定（`SprintLog-Owner` 套用至 `sprintlog` 之 All traffic），完成以下核心工作並正式上線：

- **修正 Access 身分驗證架構（已驗證）**：因 Cloudflare Workers Static Assets 內部 Router 不會傳遞 `ctx.access` 至使用者 Worker，導入零傳遞相依的 `jose@6.3.1` 正式套件，新增獨立驗證模組 [worker/accessAuth.ts](../../worker/accessAuth.ts)，於 [worker/index.ts](../../worker/index.ts) 改以 `Cf-Access-Jwt-Assertion` + 遠端 JWKS 驗證 Cloudflare Access JWT（限制 `RS256`、驗證 `iss` / `aud` / `exp` / `nbf` / `email`）。
- **更新 Wrangler 驗證設定（已驗證）**：於 [wrangler.jsonc](../../wrangler.jsonc) 加入 `vars.TEAM_DOMAIN` 與 `vars.POLICY_AUD`，並完整保留既有 D1 binding、`workers_dev: true`、`preview_urls: false`、`placement.mode: "off"` 與 Static Assets 設定。
- **補齊自動化測試與回歸驗證（已驗證）**：新增 [worker/accessAuth.test.ts](../../worker/accessAuth.test.ts)（12 項測試）並更新 [worker/index.test.ts](../../worker/index.test.ts)（4 項測試），全專案 **21 個測試檔、91 項測試全數通過**；`npm audit` 與 `npm audit --omit=dev` 均為 **0 vulnerabilities**。
- **完成正式版本部署與部署後驗證（已驗證）**：執行 `npx wrangler deploy` 部署正式版本，取得正式 Worker Version ID **`2609b312-7a2b-427e-8b0a-0692e7256609`**。實測確認正式網址 HTTPS 正常、首頁與 `/api/snapshot` 未登入時均受 Cloudflare Access 攔截（`HTTP/2 302` 導向 Access 登入頁）、Preview URLs 維持關閉（`HTTP/2 404`）、JWKS 端點可達且發佈 `RS256` 金鑰、正式 D1 保持 0 筆無測試資料污染。

---

## 2. `ctx.access` 相容性問題與官方依據

第一階段部署報告已將「`ctx.access.getIdentity()` 與 Workers Static Assets 結合時的相容性」列為待驗證風險。經查閱 Cloudflare 官方文件與獨立 Code Review 確認：

- 當 Worker 啟用 Static Assets（`assets` 設定）時，請求會先經過 Cloudflare 內部的 **assets router Worker**，再轉發至使用者 Worker（即便設定 `run_worker_first: ["/api/*"]`）。
- 在此拓撲中，Cloudflare Access 雖仍於邊界正確攔截未登入流量，但內部 assets router 會消耗 Access context，**不會將 `ctx.access` 傳遞至使用者 Worker**（`ctx.access` 為 `undefined`）。
- 因此，Static Assets + Worker API 架構不能依賴 `ctx.access.getIdentity()`，必須改為在 Worker 內讀取請求標頭 `Cf-Access-Jwt-Assertion`，並向團隊的 JWKS 端點（`https://<TEAM_DOMAIN>/cdn-cgi/access/certs`）驗證 JWT 簽章與標準宣告。

官方參考文件：
- [Cloudflare Workers — Cloudflare Access](https://developers.cloudflare.com/workers/configuration/cloudflare-access/)
- [Cloudflare Workers — Static Assets Routing (Worker Script)](https://developers.cloudflare.com/workers/static-assets/routing/worker-script/)
- [Cloudflare Zero Trust — Validate JWTs](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/authorization-cookie/validating-json/)

---

## 3. JWT 驗證機制及流程圖

### 驗證規格（實作於 [worker/accessAuth.ts](../../worker/accessAuth.ts)）

- **標頭來源**：僅讀取 `Cf-Access-Jwt-Assertion`，不信任未經驗證之 `Cf-Access-Authenticated-User-Email` 或其他標頭。
- **JWKS 端點與快取**：透過 `jose` 的 `createRemoteJWKSet` 存取 `https://withered-silence-d203.cloudflareaccess.com/cdn-cgi/access/certs`，以模組層級 `Map` 在 Worker isolate 內快取（`cacheMaxAge: 600_000 ms`、`cooldownDuration: 30_000 ms`、`timeoutDuration: 5_000 ms`），同時自動支援未知 `kid` 時重新抓取金鑰輪替。
- **嚴格驗證條件**：
  - 演算法白名單：僅允許 `['RS256']`（已實測線上 JWKS 端點回傳 2 把 `RS256` 金鑰）。
  - Issuer（`iss`）：必須完全符合 `env.TEAM_DOMAIN`（強制為合法 HTTPS origin）。
  - Audience（`aud`）：必須完全符合 `env.POLICY_AUD`。
  - 有效期限（`exp`）：透過 `requiredClaims: ['exp']` 強制要求存在且未過期。
  - 生效時間（`nbf`）：若存在則由 `jwtVerify` 驗證不可早於生效時間。
  - 使用者識別（`email`）：必須存在且符合基本 Email 格式，正規化為小寫後作為 `user_id` 進行 D1 資料隔離。
- **錯誤分類與最小揭露**：
  - 設定缺失或非 HTTPS `TEAM_DOMAIN` → `500`
  - JWT 缺失、簽章無效、過期、演算法不符、iss/aud 不符、缺少 `exp` 或無效 `email` → `401`
  - JWKS 網路異常、逾時、非 200 回應或無效 JSON → `503`（絕不放行，且與驗證失敗 `401` 明確區分）
  - 全程不記錄 JWT、Cookie 或任何敏感憑證內容，且無任何正式環境驗證繞過開關。

### 驗證流程圖

```mermaid
flowchart TD
    A["HTTP 請求進入 Worker"] --> B{"路徑是否為 /api/* ?"}
    B -- 否 --> C["轉交 env.ASSETS (靜態資產 / SPA fallback)"]
    B -- 是 --> D{"TEAM_DOMAIN (HTTPS) 與 POLICY_AUD 是否完整?"}
    D -- 否 --> E["回傳 500 Access 驗證設定不完整"]
    D -- 是 --> F{"是否含 Cf-Access-Jwt-Assertion Header?"}
    F -- 否 --> G["回傳 401 缺少登入憑證"]
    F -- 是 --> H["createRemoteJWKSet 取得/快取 JWKS<br/>(/cdn-cgi/access/certs)"]
    H --> I{"JWKS 取得/解析是否成功?"}
    I -- 失敗/逾時/非200 --> J["回傳 503 無法取得驗證金鑰 (不放行)"]
    I -- 成功 --> K["jose.jwtVerify<br/>RS256 + iss + aud + exp + nbf"]
    K --> L{"簽章與 Claims 均合法且含有效 email?"}
    L -- 否 --> M["回傳 401 驗證失敗或憑證過期"]
    L -- 是 --> N["email 正規化為小寫作為 user_id"]
    N --> O{"非 GET 請求之 Origin === url.origin ?"}
    O -- 否 --> P["回傳 403 請求來源不允許"]
    O -- 是 --> Q["執行既有 D1 API (user_id 隔離 + revision 衝突控制)"]
```

---

## 4. 修改檔案與原因

| 檔案路徑 | 變更類型 | 修改原因與摘要 |
|---|---|---|
| [worker/accessAuth.ts](../../worker/accessAuth.ts) | 新增 | 獨立 Cloudflare Access JWT 驗證模組（`jose` `jwtVerify` + `createRemoteJWKSet` 快取、錯誤分類、Email 正規化） |
| [worker/accessAuth.test.ts](../../worker/accessAuth.test.ts) | 新增 | 12 項 JWT 驗證單元測試（涵蓋合法 JWT、快取、金鑰輪替、缺 JWT、未驗證 Email Header、過期、`nbf`、錯誤 `iss`/`aud`、偽造簽章/HS256、缺 Email、缺 `exp`、JWKS 失敗 `503`、設定缺失 `500`） |
| [worker/index.ts](../../worker/index.ts) | 修改 | 移除 `context.access.getIdentity()`，改呼叫 `createAccessVerifier` 驗證 `Cf-Access-Jwt-Assertion`，更新 `Env` 型別並匯出 `createWorker` 供測試注入 mock JWKS fetcher；完整保留既有 Origin、Revision、Fingerprint 與 D1 邏輯 |
| [worker/index.test.ts](../../worker/index.test.ts) | 修改 | 由原本 `context.access` mock 改為本機 RSA 金鑰簽發之真實 JWT 與模擬 JWKS，驗證未登入 `401`、跨使用者隔離、跨來源 `403`、JWKS 失敗 `503`、Revision 衝突 `409` 與去重 |
| [wrangler.jsonc](../../wrangler.jsonc) | 修改 | 加入 `vars.TEAM_DOMAIN` 與 `vars.POLICY_AUD`；維持既有 `DB`、`ASSETS`、`workers_dev: true`、`preview_urls: false`、`placement.mode: "off"` |
| [package.json](../../package.json) / [package-lock.json](../../package-lock.json) | 修改 | 新增正式相依套件 `jose@6.3.1` |
| [README.md](../../README.md)、[docs/deployment.md](../deployment.md)、[docs/cloudflare-setup.md](../cloudflare-setup.md) | 修改 | 更新正式部署狀態、JWT 驗證架構與第二階段報告連結 |
| [docs/reports/2026-12-24-cloudflare-production.md](2026-12-24-cloudflare-production.md) | 新增 | 本第二階段正式部署報告（保留第一階段報告） |

---

## 5. 新增及變更的相依套件

| 套件名稱 | 區段 | 原版本 | 新版本 | 傳遞相依數 | 說明 |
|---|---|---|---|---|---|
| `jose` | `dependencies` | 未安裝 | `6.3.1` | 0 | Web Crypto 原生 JWT/JWKS 驗證套件，官方推薦於 Cloudflare Workers 驗證 Access JWT |

---

## 6. 自動化測試結果及測試數量

| 項目 | 指令 | 結果 | 詳細證據 | 狀態 |
|---|---|---|---|---|
| 乾淨安裝 | `npm ci` | Exit 0（18s） | 安裝 288 套件 | 已驗證 |
| Lint | `npm run lint` | Exit 0 | 0 errors, 0 warnings | 已驗證 |
| 型別檢查 | `npm run typecheck` | Exit 0 | 0 errors | 已驗證 |
| 單元與整合測試 | `npm run test` | Exit 0（5.26s） | **21 / 21 test files passed，91 / 91 tests passed**（含 `worker/accessAuth.test.ts` 12 項、`worker/index.test.ts` 4 項，以及全部 19 個既有前端/domain/DB/backup/cloud/sync/restore 測試檔共 75 項回歸測試） | 已驗證 |
| 正式前端建置 | `npm run build` | Exit 0（1.56s） | `dist/index.html` (0.57 kB)、CSS (12.16 kB)、JS (368.34 kB) | 已驗證 |
| 部署預檢 | `npx wrangler deploy --dry-run` | Exit 0 | Upload 828.28 KiB（gzip 135.18 KiB），載入 `env.DB`、`env.ASSETS`、`env.TEAM_DOMAIN`、`env.POLICY_AUD` | 已驗證 |
| 本機 Worker 整合驗證 | `wrangler dev --local` | Exit 0 | `GET /` 200、SPA fallback 200、無 JWT `/api/snapshot` 401、偽造 Email Header 401、格式錯誤 JWT 401 | 已驗證 |

---

## 7. `npm audit` 結果

- `npm audit`：**`found 0 vulnerabilities`**（已驗證）
- `npm audit --omit=dev`：**`found 0 vulnerabilities`**（已驗證）

---

## 8. Cloudflare 正式部署結果

- **部署前確認（已驗證）**：
  - Wrangler OAuth 登入帳號正確。
  - 遠端 D1 Migration 無待套用項目（`✅ No migrations to apply!`）。
  - 正式網址與 `/api/snapshot` 於部署前已確認受 Cloudflare Access 攔截（`HTTP/2 302`）。
  - 前次維護版本 `b9375111-3d5a-489f-887a-6eef28608b7c` 存在於 `wrangler deployments list` 可供回滾。
- **部署指令**：`npx wrangler deploy`（Exit 0）
- **靜態資源上傳**：讀取 5 檔，上傳 4 個新/變更資產（1.75 sec）
- **總上傳大小**：`828.28 KiB / gzip: 135.18 KiB`
- **Worker Startup Time**：`38 ms`
- **部署後外部驗證（已驗證）**：
  - 正式網址 `https://sprintlog.wl110633sean.workers.dev`：HTTPS 正常，未登入回傳 `HTTP/2 302` 導向 `https://withered-silence-d203.cloudflareaccess.com/cdn-cgi/access/login/...`。
  - API 端點 `https://sprintlog.wl110633sean.workers.dev/api/snapshot`：未登入回傳 `HTTP/2 302` 導向 Access 登入頁，不回傳任何資料。
  - Preview URL `https://2609b312-sprintlog.wl110633sean.workers.dev`：回傳 `HTTP/2 404`（確認維持關閉）。
  - 線上 JWKS 端點 `https://withered-silence-d203.cloudflareaccess.com/cdn-cgi/access/certs`：回傳 `200`，包含 2 把 `RS256` 公鑰。

---

## 9. 正式 Worker Version ID

- **正式版本（Production）Version ID**：`2609b312-7a2b-427e-8b0a-0692e7256609`
- **前次維護版本（可回滾安全基線）Version ID**：`b9375111-3d5a-489f-887a-6eef28608b7c`

---

## 10. D1 Binding 與 Migration 狀態

- **Binding**：`env.DB` → D1 Database `sprintlog`（Region：APAC，UUID：`79d29649-46bd-4755-ac7c-baafacea3d5d`）
- **遠端 Migration 狀態**：`npx wrangler d1 migrations list sprintlog --remote` → `✅ No migrations to apply!`
- **部署後唯讀筆數確認**：`programs_count = 0`、`records_count = 0`（未於正式 D1 寫入任何測試或假資料）。

---

## 11. 安全性檢查

| 檢查項目 | 結果 | 狀態 |
|---|---|---|
| 未登入訪問首頁受到 Access 攔截 | `HTTP/2 302` 導向 `withered-silence-d203.cloudflareaccess.com` | 已驗證 |
| 未登入訪問 `/api/snapshot` 受到 Access 攔截 | `HTTP/2 302` 導向 Access 登入頁 | 已驗證 |
| Preview URLs 關閉 | `https://2609b312-sprintlog.wl110633sean.workers.dev` 回傳 `404` | 已驗證 |
| Worker 環境變數載入 | `TEAM_DOMAIN` 與 `POLICY_AUD` 已正確綁定（部署輸出確認） | 已驗證 |
| 前端建置產物機密掃描 | `dist/assets/*.js` 不含 `.env.local` Google 設定值或任何 Cloudflare 憑證 | 已驗證 |
| Worker JWT 安全規則 | 強制驗證 `RS256` 簽章、`iss`、`aud`、`exp`、`nbf`、`email`，拒絕未驗證 Email Header，JWKS 異常回傳 `503` 不放行，無繞過開關、無敏感日誌 | 已驗證 |
| 舊 GitHub Pages 工作流程隔離 | `.github/workflows/deploy.yml` 維持未追蹤、未提交 | 已驗證 |

---

## 12. 待人工驗收清單

以下項目需要使用者親自透過 One-time PIN 登入 Cloudflare Access 才能實測，**目前標記為待人工驗收**：

1. **登入存取首頁**：使用核准的個人 Email 登入 `https://sprintlog.wl110633sean.workers.dev`，確認畫面、CSS/JS 載入正常，重新整理子路徑 SPA fallback 正常。
2. **登入後 JWT 與 API 實測**：開啟瀏覽器 DevTools Network，於頁面觸發「同步訓練紀錄」或「預覽雲端資料」，確認 `GET /api/snapshot` 回傳 `200 OK` 且 `userId` 為本人 Email（小寫），代表正式環境 `Cf-Access-Jwt-Assertion` 驗證與 JWKS 取得完全正常。
3. **端到端寫入與跨瀏覽器還原**：
   - 建議先匯入 [docs/fixtures/sync-smoke-program.json](../fixtures/sync-smoke-program.json)（或您備份後的真實課表），勾選並修改一日紀錄後執行雲端同步。
   - 重複同步確認不產生重複紀錄；修改同一日再同步確認更新原紀錄。
   - 以第二個瀏覽器設定檔或手機 Safari 登入同網址，測試「預覽雲端資料」與還原，以及兩端修改同日時的衝突選擇介面。
4. **舊資料遷移（若需要）**：如需從本機 IndexedDB 或舊 Google Sheet 匯入既有訓練紀錄，請先下載本機 JSON 備份，再依 [docs/deployment.md](../deployment.md) 流程遷移。

---

## 13. 已知限制及風險

1. **JWKS 端點可用性相依**：若 Cloudflare Access 團隊的 `/cdn-cgi/access/certs` 端點短暫異常且本機 isolate 快取尚未建立或已過期，API 會安全地拒絕存取並回傳 `503`（不放行）；已透過 isolate 層級 10 分鐘快取降低外部請求頻率。
2. **免費方案額度與備份**：Cloudflare Workers Free 與 D1 Free 均有每日請求與讀寫額度上限，D1 Time Travel 僅保留 7 天，建議定期使用內建功能匯出本機 JSON 備份。
3. **離線冷啟動**：已載入頁面支援斷網編輯並暫存於 IndexedDB，但離線冷啟動屬後續 PWA 範圍。

---

## 14. 後續重新部署及回滾方式

### 重新部署

```bash
npm ci
npm run lint
npm run typecheck
npm run test
npm run build
npx wrangler deploy
```

### 快速回滾（Rollback）

若正式環境發現任何異常，可立即回滾至前一個版本或第一階段已知安全的維護頁版本：

```bash
# 查看部署歷史
npx wrangler deployments list

# 回滾至前一個版本（或指定維護頁版本）
npx wrangler rollback b9375111-3d5a-489f-887a-6eef28608b7c
```
