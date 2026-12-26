# SprintLog 第三階段開發報告：肌群擴充、Worker 例外處理修正與 Workers Builds 準備（2026-12-26）

> **文件狀態**：已完成程式開發、自動化測試、文件更新並推送至 `origin/main`；本次依規範**未執行**正式環境 `wrangler deploy`，待使用者設定 Cloudflare Workers Builds 後進行自動部署與實機驗收。  
> **Repository**：`SeanHuang110633/SprintLog`（Branch：`main`）  
> **前置階段報告**：[第一階段準備報告](2026-12-24-cloudflare-deployment.md)、[第二階段正式部署報告](2026-12-24-cloudflare-production.md)

---

## 1. 本次需求摘要

本階段聚焦於三個目標：
1. **肌群分類擴充（8 → 11 種）**：在既有八大肌群基礎上新增 `calves`（小腿肌群）、`glutes`（臀肌）、`adductors`（內收肌群），建立全專案 Single Source of Truth，維持向下相容與既有 `primaryMuscle` 單一肌群統計邏輯。
2. **修正 Worker 非同步例外處理**：修正 `worker/index.ts` 中 `snapshot()`、`putProgram()`、`putRecord()` 未 `await` 導致非同步例外逃逸 `try/catch` 的缺陷，並以明確型別化 `RequestError` 取代脆弱的錯誤訊息文字比對，防止 D1 內部異常被誤判為 400 或洩漏 SQL／堆疊資訊。
3. **Cloudflare Workers Builds 自動部署準備**：在 `package.json` 新增統一品質檢查指令 `check`，確保建置與測試完全不依賴本機憑證或 `.env.local`，並撰寫完整的繁體中文操作手冊 [docs/workers-builds.md](../workers-builds.md)。

---

## 2. 原始問題與根因

1. **肌群清單不足且多處重複硬編碼（已實測確認）**：
   - `src/domain/types.ts` 的 `MUSCLE_GROUPS` 僅包含 8 種肌群，導致包含 `calves`、`glutes`、`adductors` 的課表（如使用者七週 35 個訓練日的 `GPP-1.json` 中五個動作）在匯入驗證時被拒絕並產生 35 筆錯誤。
   - 專案中原本存在 3 份各自維護且用詞不一致的 `MUSCLE_LABELS`（分別位於 `WeeklyProgressPanel.tsx`、`ExerciseForm.tsx`、`ProgramPanel.tsx`），而 `DailyPanel.tsx` 直接顯示英文 key（如 `quads`），`src/domain/progress.ts` 的 `emptyTotals()` 亦手動列出 8 個固定鍵值。
   - 測試檔（`progress.test.ts`、`WeeklyProgressPanel.test.tsx`）與文案（`App.tsx`、`index.html`、`schemas.ts`、`docs/spec.md`）多處寫死「八大肌群」或長度 `8`。
2. **Worker 非同步例外未受 `try/catch` 保護（已實測確認）**：
   - `worker/index.ts` 在 `try` 區塊內直接寫 `return snapshot(...)`、`return putProgram(...)`、`return putRecord(...)` 而未加 `await`。在 JavaScript/TypeScript 中，直接回傳 Promise 會使 rejected Promise 繞過外層 `catch`，導致請求 JSON 錯誤、大小超限或 D1 異常變成未捕捉例外（Cloudflare Worker Error 1101）。
   - 原 `catch` 區塊使用正則 `/資料|JSON|欄位|版本/.test(error.message)` 與 `instanceof SyntaxError` 判別 `400`，若 D1 查詢失敗或資料庫內舊資料反序列化出錯且錯誤訊息含相關字眼，會被誤判為 `400` 客戶端錯誤。

---

## 3. 修改檔案清單及原因

| 檔案路徑 | 變更類型 | 修改原因與摘要 |
|---|---|---|
| [src/domain/types.ts](../../src/domain/types.ts) | 修改 | 擴充 `MUSCLE_GROUPS` 為 11 種肌群；新增 `MUSCLE_LABELS` 作為全專案 Single Source of Truth |
| [src/domain/progress.ts](../../src/domain/progress.ts) | 修改 | `emptyTotals()` 改為依 `MUSCLE_GROUPS` 動態建立；`getAchievementRate` 防護 `plannedSets <= 0` 回傳 `null` |
| [src/domain/schemas.ts](../../src/domain/schemas.ts) | 修改 | 更新 `primaryMuscle` 錯誤訊息，移除寫死的「八大肌群」 |
| [src/features/training/WeeklyProgressPanel.tsx](../../src/features/training/WeeklyProgressPanel.tsx) | 修改 | 移除本地重複 `MUSCLE_LABELS`，改共用 `src/domain/types.ts` 之單一對照表 |
| [src/features/training/ExerciseForm.tsx](../../src/features/training/ExerciseForm.tsx) | 修改 | 移除本地重複 `MUSCLE_LABELS`，改共用單一對照表，使新增／編輯動作選單自動包含 11 種肌群 |
| [src/features/programs/ProgramPanel.tsx](../../src/features/programs/ProgramPanel.tsx) | 修改 | 移除本地重複 `MUSCLE_LABELS`，改共用單一對照表 |
| [src/features/training/DailyPanel.tsx](../../src/features/training/DailyPanel.tsx) | 修改 | 動作卡片改顯示 `MUSCLE_LABELS[exercise.primaryMuscle]` 中文名稱（取代原英文 key） |
| [src/App.tsx](../../src/App.tsx)、[index.html](../../index.html) | 修改 | 文案由「八大肌群」更新為「十一種肌群」 |
| [src/styles/index.css](../../src/styles/index.css) | 修改 | `.preview` 加入 `overflow-wrap: anywhere`、`.exercise-title` 加入 `flex-wrap: wrap`，改善 11 種肌群於手機窄螢幕換行體驗 |
| [worker/index.ts](../../worker/index.ts) | 修改 | `snapshot()`、`putProgram()`、`putRecord()` 補上 `return await`；新增 `RequestError(status, message)` 取代文字比對；補上 `decodeURIComponent` `URIError` 防護；非預期／D1 例外統一回傳受控 `500` JSON |
| [package.json](../../package.json) | 修改 | 新增 `"check": "npm run lint && npm run typecheck && npm run test"` 供 CI 與 Workers Builds 使用 |
| [src/domain/schemas.test.ts](../../src/domain/schemas.test.ts) | 修改 | 補齊 11 肌群驗證、標籤對照、非法肌群拒絕及 GPP-1 最小五動作驗證測試 |
| [src/domain/progress.test.ts](../../src/domain/progress.test.ts) | 修改 | 更新動態長度斷言，新增 `calves`/`glutes`/`adductors` 預計、實際、零目標與超額完成統計測試 |
| [src/features/training/WeeklyProgressPanel.test.tsx](../../src/features/training/WeeklyProgressPanel.test.tsx) | 修改 | 更新為動態 `MUSCLE_GROUPS.length`（11），驗證全部 11 種中文標籤正確呈現 |
| [src/features/training/DailyPanel.test.tsx](../../src/features/training/DailyPanel.test.tsx) | 修改 | 新增自訂動作選取新增肌群（`adductors`）與驗證 11 個下拉選項之測試 |
| [src/features/backup/service.test.ts](../../src/features/backup/service.test.ts) | 修改 | 新增含 `calves`/`glutes`/`adductors` 與舊版八肌群混合備份之匯出／匯入往返測試 |
| [worker/index.test.ts](../../worker/index.test.ts) | 修改 | 新增 3 肌群雲端 API 儲存／還原測試、非同步 `400`/`413` 與非法肌群測試、D1 例外受控 `500`（不洩漏 SQL／Token）測試 |
| [docs/workers-builds.md](../workers-builds.md) | 新增 | Cloudflare Workers Builds 繁體中文串接與自動部署手冊 |
| [docs/reports/2026-12-26-muscle-expansion.md](2026-12-26-muscle-expansion.md) | 新增 | 本第三階段開發報告 |
| [docs/spec.md](../spec.md)、[docs/README.md](../README.md)、[docs/deployment.md](../deployment.md)、[docs/cloudflare-setup.md](../cloudflare-setup.md)、[README.md](../../README.md) | 修改 | 同步更新 11 種肌群規格、Workers Builds 文件與本報告連結 |

---

## 4. 十一種肌群完整對照表

單一來源定義於 [src/domain/types.ts](../../src/domain/types.ts)（`MUSCLE_GROUPS` 與 `MUSCLE_LABELS`）：

| # | JSON Key | 中文名稱 | 狀態 |
|---|---|---|---|
| 1 | `chest` | 胸肌 | 原有 |
| 2 | `back` | 背肌 | 原有 |
| 3 | `biceps` | 二頭肌 | 原有 |
| 4 | `triceps` | 三頭肌 | 原有 |
| 5 | `quads` | 股四頭肌 | 原有 |
| 6 | `hamstrings` | 腿後肌群 | 原有 |
| 7 | `shoulders` | 三角肌 | 原有 |
| 8 | `core` | 核心 | 原有 |
| 9 | `calves` | 小腿肌群 | **本次新增** |
| 10 | `glutes` | 臀肌 | **本次新增** |
| 11 | `adductors` | 內收肌群 | **本次新增** |

---

## 5. 資料模型與統計邏輯調整

- **Single Source of Truth（已實測）**：所有 Zod schema（`src/domain/schemas.ts`、`src/features/training/service.ts`、`src/features/backup/format.ts`、以及共用的 `worker/index.ts`）、進度計算（`src/domain/progress.ts`）與 UI 元件（`WeeklyProgressPanel`、`ExerciseForm`、`ProgramPanel`、`DailyPanel`）全部直接引用 `src/domain/types.ts` 的 `MUSCLE_GROUPS` 與 `MUSCLE_LABELS`。未來若需擴充肌群，僅需修改 `src/domain/types.ts` 一處，TypeScript 編譯器亦會強制檢查對照表完整性。
- **動態統計與防呆（已實測）**：
  - `emptyTotals()` 改由 `Object.fromEntries(MUSCLE_GROUPS.map(...))` 動態初始化全部 11 種肌群為 `0`。
  - 維持原本 `primaryMuscle` 單一主要肌群統計規則，不額外增加次要肌群權重或重複計算訓練量。
  - `getAchievementRate(completedSets, plannedSets)` 在 `plannedSets <= 0` 時回傳 `null`（UI 顯示 `— 無目標`），確保不會出現 `NaN` 或 `Infinity`；超過 100% 時進度條寬度上限為 `100%`（`barFraction = Math.min(1, rate)`），文字百分比顯示實際值（如 `125%`）。

---

## 6. UI/UX 調整

- **統一中文顯示（已實測，透過 React Testing Library 元件測試）**：
  - 每週進度表、匯入預覽、自訂／編輯動作下拉選單與當日動作卡片全面統一使用 11 種完整繁體中文名稱（如「小腿肌群」、「臀肌」、「內收肌群」、「胸肌」、「背肌」、「三角肌」）。
- **響應式排版評估（程式碼推論＋CSS 檢視；實機視覺待人工驗收）**：
  - 桌面版（`> 600px`）：`.progress-grid` 維持 2 欄等寬格線（`repeat(2, minmax(0, 1fr))`），11 項肌群排成 6 列（前 5 列各 2 項、第 6 列 1 項），`tabular-nums` 對齊 `已完成 / 預計 組`。
  - 手機直向（`<= 600px`）：`.progress-grid` 切換為單欄垂直列表（`1fr`），避免窄螢幕擠壓四字肌群名稱與進度條；`.preview` 加入 `overflow-wrap: anywhere`、`.exercise-title` 加入 `flex-wrap: wrap` 防止長動作名稱與中文肌群名稱撐破版面。
  - **說明**：本次執行環境未內建無頭瀏覽器截圖工具，已透過 jsdom 元件測試驗證 DOM 結構與互動，手機與桌面實機視覺排版列於第 13 節「待人工驗收」。

---

## 7. Worker 非同步例外修復

修復於 [worker/index.ts](../../worker/index.ts)：

1. **補上 `return await`（已實測）**：`snapshot()`、`putProgram()`、`putRecord()` 均改為 `return await`，確保所有非同步拋出之例外（包含 `request.text()`、JSON 解析、大小超限、D1 查詢／寫入失敗）必定由外層 `try/catch` 捕捉。
2. **型別化錯誤分類（已實測）**：
   - 新增 `class RequestError extends Error { constructor(readonly status: 400 | 413, message: string) }`，僅由請求格式檢查（Content-Type、大小 > 1,000,000 bytes、JSON 語法、非 object/array、缺 `expectedRevision`/`data`、非法版本號、無效 URI encoding）主動拋出。
   - `catch` 區塊僅對 `error instanceof RequestError` 回傳 `400` / `413`，其餘所有未知錯誤（含 D1 失敗、訊息內含 SQL 或「JSON／資料」字眼之內部錯誤）一律回傳受控的 `500` JSON：`{ "error": "伺服器暫時無法處理" }`（附 `Cache-Control: no-store`），絕不洩漏 SQL、Stack Trace、Token 或原始 `error.message`。
3. **保留既有安全機制（已實測）**：完整保留 Cloudflare Access JWT 驗證（`worker/accessAuth.ts`）、同來源 `Origin` 檢查（`403`）、樂觀鎖 `expectedRevision`（`409`）、`recordFingerprint` 去重與 `user_id` 隔離。

---

## 8. 向下相容性分析

- **原八大肌群課表與紀錄（已實測）**：原 8 個 JSON Key（`chest`、`back`、`biceps`、`triceps`、`quads`、`hamstrings`、`shoulders`、`core`）完全未更名或移除，既有的 8 肌群課表匯入、每日紀錄讀取、每週進度統計、JSON 備份與雲端同步皆可無縫相容；未安排到新三肌群的舊週期在統計上會顯示 `0 / 0 組`（`— 無目標`）。
- **既有本機與雲端資料（已實測／程式碼推論）**：本次不會清除、重寫或修改任何 IndexedDB 或 D1 既有資料列。

---

## 9. 是否需要 IndexedDB 或 D1 Migration

**結論：均不需要（已驗證）。**

| 資料庫 | 是否需要 Migration | 技術依據 |
|---|---|---|
| **IndexedDB**（目前版本 `DATABASE_VERSION = 5`） | **不需要** | `programs` 與 `dailyRecords` store 儲存完整 JS 物件，未針對 `primaryMuscle` 建立索引或資料庫層級列舉限制；新增 3 種合法字串值可直接讀寫，既有資料完全相容。 |
| **Cloudflare D1**（目前套用至 `0001_initial.sql`） | **不需要** | `migrations/0001_initial.sql` 以 `program_json TEXT NOT NULL` 與 `record_json TEXT NOT NULL` 儲存完整 JSON，無欄位層級肌群 `CHECK` 約束，無需新增 `0002_*.sql`。 |

---

## 10. `GPP-1.json` 驗證結果

- **真實檔案狀態**：本專案工作目錄內**無法取得**使用者的真實 `GPP-1.json` 檔案（已搜尋專案目錄確認不存在，亦依規範不跨出專案工作區或提交私人課表）。
- **替代驗證方式（已實測）**：依規格於 [src/domain/schemas.test.ts](../../src/domain/schemas.test.ts) 建立最小測試 fixture，包含原報錯之全部 5 個動作與對應肌群：
  - `站姿單腳提踵`（`calves`）
  - `坐姿提踵`（`calves`）
  - `單腳臀推`（`glutes`）
  - `羅馬椅髖伸`（`glutes`）
  - `短槓桿哥本哈根棒式`（`adductors`）
  實測通過 `parseProgramJson` 驗證，0 筆錯誤。
- **標示**：**尚未使用真實 `GPP-1.json` 檔案驗證**，請使用者於部署上線後或本機直接匯入原始 `GPP-1.json`（35 個訓練日）執行最終人工驗收。

---

## 11. 測試指令、數量及實際結果

| 檢查項目 | 執行指令 | 實際結果 | 詳細證據 | 狀態 |
|---|---|---|---|---|
| 乾淨安裝 | `npm ci` | Exit 0（8s） | 288 套件乾淨安裝完成 | 已實測 |
| 漏洞檢查（全部） | `npm audit` | Exit 0 | `found 0 vulnerabilities` | 已實測 |
| 漏洞檢查（正式） | `npm audit --omit=dev` | Exit 0 | `found 0 vulnerabilities` | 已實測 |
| 統一 CI 檢查 | `npm run check` | Exit 0 | 依序執行以下三項全數通過 | 已實測 |
| ├ Lint | `npm run lint` | Exit 0 | 0 errors, 0 warnings | 已實測 |
| ├ 型別檢查 | `npm run typecheck` | Exit 0 | 0 errors | 已實測 |
| └ 自動化測試 | `npm run test` | Exit 0（5.87s） | **21 / 21 test files passed，99 / 99 tests passed**（較第二階段新增 8 項測試，涵蓋 11 肌群、GPP-1 fixture、UI 選單與標籤、備份、D1 API 與 Worker 非同步 400/413/500 例外處理，以及全部 12 項 JWT 測試） | 已實測 |
| 正式前端建置 | `npm run build` | Exit 0（462ms） | `dist/index.html` (0.57 kB)、CSS (12.25 kB)、JS (368.17 kB) | 已實測 |
| Worker 部署預檢 | `npx wrangler deploy --dry-run` | Exit 0 | Upload `828.72 KiB / gzip: 135.23 KiB`，正確綁定 `env.DB (sprintlog)`、`env.ASSETS`、`env.TEAM_DOMAIN`、`env.POLICY_AUD` | 已實測 |
| 正式環境部署 | 未執行 | — | 依本階段規範不執行正式 `wrangler deploy`，交由後續 Workers Builds 部署 | 依規範略過 |

---

## 12. Workers Builds 建議設定

完整操作步驟與說明請見 [docs/workers-builds.md](../workers-builds.md)，核心設定摘要如下：

- **Repository**：`SeanHuang110633/SprintLog`
- **Production Branch**：`main`
- **Preview Builds（非 `main` 分支）**：**關閉**
- **Root Directory**：`/`
- **Node.js Version**：`24`（已設於 `.nvmrc`，可另設 `NODE_VERSION=24`）
- **Build Command**：`npm run check && npm run build`
- **Deploy Command**：`npx wrangler deploy`
- **環境變數**：不需額外設定密鑰或 `.env.local`（`TEAM_DOMAIN`、`POLICY_AUD`、`DB` 已設定於 `wrangler.jsonc`）

---

## 13. 已知問題與尚待人工驗收事項

1. **設定 Cloudflare Workers Builds（待人工設定）**：依 [docs/workers-builds.md](../workers-builds.md) 於 Cloudflare Dashboard 連結 `SeanHuang110633/SprintLog` 的 `main` 分支，確認首次自動建置成功部署新版 Worker（取代第二階段手動部署版本）。
2. **真實 `GPP-1.json` 匯入驗收（待人工驗證）**：以本機原始 `GPP-1.json`（七週、35 個訓練日）在正式網址執行「驗證並預覽」與匯入，確認原本 35 筆驗證錯誤完全消失，各週 11 種肌群預計組數加總正確。
3. **手機直向與桌面版實機 UI 檢視（待人工驗證）**：於 iPhone Safari 與桌面瀏覽器檢查 11 種肌群在「本週組數」、課表預覽、當日動作卡片與自訂動作下拉選單之文字換行、間距與進度條顯示。
4. **端到端雲端同步驗證（待人工驗證）**：使用新增三肌群的動作勾選完成並執行「同步訓練紀錄」，於另一瀏覽器／裝置預覽並還原，確認正式環境 D1 與 Access JWT 端到端正常。
