# Sprint Training Log — 技術架構與技術棧（TECHSTACK）

> 版本：1.0（MVP）  
> 日期：2026-10-24  
> 對應業務規格：[spec.md](./spec.md)

## 1. 技術選擇結論

本專案採 **Static SPA + Local-first + 手動 Google Sheets 同步**，不架設 Node／Java／Python 後端、不自行建立雲端資料庫，並以個人正常用量零付費為目標。

| 層級 | 技術 | 用途 | 階段 |
|---|---|---|---|
| 語言 | TypeScript（`strict`） | 型別與編輯期錯誤檢查 | Phase 1 |
| 前端 | React | 元件化與互動狀態 | Phase 1 |
| 建置 | Vite | 本機開發與靜態檔建置 | Phase 1 |
| UI | Tailwind CSS | 響應式手機優先介面 | Phase 1 |
| 圖示 | lucide-react | 日期切換、勾選、收合圖示 | Phase 1 |
| 表單驗證 | Zod | 課表 JSON 與輸入資料 runtime 驗證 | Phase 1 |
| 本機資料庫 | IndexedDB + `idb` | Program、Daily Record、同步中繼資料 | Phase 1 |
| 日期處理 | date-fns（或少量自寫日期工具） | 自然週、格式化、日期比較 | Phase 1 |
| 測試 | Vitest + React Testing Library | 純函式、儲存與 UI 行為測試 | Phase 1 |
| 版本管理 | Git + GitHub Public Repo | 程式碼與文件 | Phase 1 |
| 部署 | GitHub Pages + GitHub Actions | 免費 HTTPS 靜態網站 | Phase 1 |
| 身分與權限 | Google Identity Services（GIS） | OAuth 2.0 使用者同意與短效 token | Phase 2 |
| 雲端 API | Google Sheets API v4 | 工作表建立、讀取、更新、批次寫入 | Phase 2 |
| 原有檔案選取 | Google Picker API（+必要的 Drive API 設定） | 透過 `drive.file` 連接既有試算表 | Phase 2 |
| 雲端儲存 | 個人 Google Sheets | 每週期一個可見分頁、隱藏還原資料 | Phase 2 |
| E2E（可選） | Playwright | 端到端回歸測試 | Phase 2/3 |

> **不要額外導入** Spring Boot、Express、Firebase、Supabase、Prisma、Docker、Kubernetes 或伺服器端 Secret 儲存機制。此規模不需要，也會增加成本與維運複雜度。

---

## 2. 架構圖與責任分界

```text
┌─────────────────────────────────────────────┐
│ Browser (Mac / iPhone / Android)            │
│ React + TypeScript + Vite                   │
│                                             │
│ UI / Program Import / Daily Editor          │
│               │                             │
│        Domain Services                      │
│ (純函式：週組數、當日覆寫、驗證)           │
│               │                             │
│       IndexedDB (idb)                       │
│ (Programs / Daily Records / Sync Metadata)  │
│               │ 手動同步                    │
│   Google Identity Services (OAuth token)   │
└───────────────┼─────────────────────────────┘
                │ HTTPS + Bearer token
                ▼
       Google Sheets API v4
                │
                ▼
     私人 Google 試算表：重練訓練紀錄
       ├─ 20261006三週肌肥大訓練（可見）
       ├─ 其他週期名稱（可見）
       └─ _APP_META（隱藏）

Static Hosting: GitHub Pages（只部署 HTML / CSS / JS）
```

### 2.1 Source of Truth

- **原定訓練計畫**：匯入後保存在本機 Program。雲端 `_APP_META` 保存備份；不可被單日編輯覆蓋。
- **實際訓練紀錄**：編輯當下以 IndexedDB 為主，立即保存；只有使用者明確同步才送雲端。
- **跨裝置交換**：Google Sheets 中保存的完整原始資料，用來還原本機與處理版本差異。
- **統計數字**：每次由 Program + Daily Record 即時計算，**不另外儲存可變的每週總數**，避免勾選／取消後出現累計漂移。
- 只允許**單人資料模型**；Google OAuth 主要用途是取得使用者對其私人試算表的授權，不是另建會員登入系統。

---

## 3. 專案目錄與模組切分

```text
sprint-training-log/
├── docs/
│   ├── README.md
│   ├── spec.md
│   ├── techstack.md
│   ├── planning-record.md
│   └── stories/
│       ├── README.md
│       └── story_xx/
│           ├── README.md
│           └── completion.md
├── .env.example
├── .gitignore
├── package.json
├── vite.config.ts
├── index.html
├── src/
│   ├── main.tsx
│   ├── App.tsx
│   ├── app/
│   │   └── providers.tsx
│   ├── components/
│   │   ├── ProgramHeader.tsx
│   │   ├── WeeklyMuscleSummary.tsx
│   │   ├── DateNavigator.tsx
│   │   ├── DailySession.tsx
│   │   ├── ExerciseItem.tsx
│   │   ├── ExerciseEditor.tsx
│   │   └── SyncStatusBar.tsx
│   ├── features/
│   │   ├── programs/          # 匯入、選取、週期名稱/目標
│   │   ├── training/          # 當日覆寫、勾選、取消
│   │   └── sync/              # Google 授權、Upsert、還原、衝突
│   ├── domain/
│   │   ├── types.ts
│   │   ├── schemas.ts
│   │   ├── date.ts
│   │   ├── progress.ts       # 純函式：完成組數與預定組數
│   │   ├── volume.ts
│   │   └── records.ts        # 原課表 + 當日覆寫投影
│   ├── db/
│   │   ├── index.ts
│   │   ├── migrations.ts
│   │   └── repositories.ts
│   ├── integrations/google/
│   │   ├── auth.ts
│   │   ├── sheetsApi.ts
│   │   ├── spreadsheetLayout.ts
│   │   ├── syncService.ts
│   │   └── picker.ts
│   ├── hooks/
│   ├── styles/
│   └── test/
├── public/
└── .github/workflows/
    └── deploy.yml
```

不要讓 React 元件直接呼叫 Sheets API 或拼接 IndexedDB 查詢；UI 呼叫 feature/service，持久化交給 repository，計算交給 domain 純函式。

---

## 4. 建議 TypeScript Domain Model

以下為核心資料型別概念；**輸入 JSON 使用 Zod 驗證，這些型別不能取代 runtime 驗證**。

```ts
type MuscleGroup =
  | 'chest' | 'back' | 'biceps' | 'triceps'
  | 'quads' | 'hamstrings' | 'shoulders' | 'core';

type DateOnly = string; // YYYY-MM-DD, Zod 必須驗證為實際存在的日期

type SetGroup = {
  sets: number;      // 正整數
  reps: number;      // 正整數
  weightKg: number;  // >= 0
};

type PlannedExercise = {
  exerciseId: string;
  exerciseKey: string;
  name: string;
  primaryMuscle: MuscleGroup;
  plannedGroups: SetGroup[];
};

type PlannedSession = {
  sessionId: string;
  date: DateOnly;
  title: string;
  exercises: PlannedExercise[];
};

type Program = {
  schemaVersion: 1;
  programId: string;
  name: string;
  goal: string;
  startDate: DateOnly;
  endDate: DateOnly;
  sessions: PlannedSession[];
};

type DailyExerciseRecord = {
  instanceId: string;             // planned: sessionId + exerciseId;
                                 // custom: 本機產生穩定 ID
  source: 'planned' | 'custom';
  exerciseKey: string;
  name: string;
  primaryMuscle: MuscleGroup;
  actualGroups: SetGroup[];
  completed: boolean;
  removedFromDay?: boolean;       // 僅隱藏當日，原 Program 不變
};

type SyncStatus =
  | 'local_only' | 'dirty' | 'syncing'
  | 'synced' | 'error' | 'conflict';

type DailyRecord = {
  programId: string;
  date: DateOnly;
  exercises: DailyExerciseRecord[];
  updatedAt: string;              // ISO-8601 UTC timestamp
  localRevision: number;          // 單裝置遞增版本
  syncStatus: SyncStatus;
};
```

**必要規則**：

- `Program` 在 domain 中視為訓練內容不可變；週期名稱／目標修改以受控的 metadata 更新執行，不可修改 `sessions`。
- 初次讀取某日但尚無 DailyRecord 時，用 Program 產生**畫面投影**，預設未完成，不必因此立刻新增空紀錄。
- 首次編輯或勾選時建立 DailyRecord，寫入預定動作的快照，後續獨立更新。
- 原始動作實例鍵 `sessionId + exerciseId` 必須用可逆或無碰撞的編碼（例如 JSON tuple 序列化），不可簡單字串相加造成碰撞。
- 允許同一 Program 的不同日期有相同 `exerciseKey`；Google 表格以 `exerciseKey` 分欄，但每日操作以 `instanceId` 分辨。
- 完成量只從 `completed && !removedFromDay` 的動作計算；`removedFromDay` 不得刪除原定量。
- 若沒有後續補充，所有重量統一使用 kg。無負重運動可填 `weightKg=0`，但不得把 0kg 總負荷量解讀為「沒有完成訓練」。

---

## 5. IndexedDB 設計

建議用輕量套件 `idb` 封裝 IndexedDB，不使用 LocalStorage 保存主要訓練內容。

| Object Store | Key | 欄位／用途 |
|---|---|---|
| `programs` | `programId` | `Program` 與 `programHash`、匯入時間。 |
| `dailyRecords` | `[programId, date]` | `DailyRecord`、本機修訂版本。 |
| `syncMetadata` | `programId` | `spreadsheetId`、`sheetId`、已同步版本、雲端 hash、最後同步時間。 |
| `settings` | `key` | activeProgramId、試算表檔案 ID、介面偏好。 |

資料庫版本由 IndexedDB schema version 管理，升級透過 migration 逐版處理；版本升級不得清空原資料。對勾選、編輯及 sync 狀態修改使用單次 transaction 更新，成功後 UI 顯示已保存。`settings` 裡的 Google spreadsheet ID **不是權杖**；可以保留，但不可因此假定授權有效。

### 5.1 UI state 與持久化邏輯

- 小範圍 UI 狀態可用 React `useState` / `useReducer`。**MVP 不需 Redux**。
- 需要跨元件的資料由 feature hooks/service 統一載入；不要在不同元件各自維持獨立版本的訓練紀錄。
- 變更動作：`updateDailyRecord()` → IndexedDB transaction → re-query/selectors → 即時重新計算。
- Sync 按鈕只能針對已成功寫入 IndexedDB 的快照操作。
- 可使用 `localStorage` 保存無敏感性的收合 UI 偏好；**不得儲存 Access Token**。

---

## 6. 日期計算、統計與測試邊界

1. `DateOnly` 使用明確解析／格式化，不依賴 `new Date('YYYY-MM-DD')` 的 UTC 解析結果來推算台灣當日。
2. 自然週起始固定 Monday，週末 Sunday；`getWeekRange(date)` 以本地日曆處理。
3. 所有 domain 函式都接受 Program、DailyRecords、指定週範圍作參數並返回值；不可讀取現在時間或 UI 全域狀態。
4. `getPlannedSetsByMuscle()` 對原始 Program 遍歷求和。
5. `getCompletedSetsByMuscle()` 對當日完成動作的 `actualGroups` 遍歷求和。
6. `getVolumeLoadByExercise()` 只處理可計算且已完成的重量組別。
7. 同一週跨兩個月份、年度交界、週期僅涵蓋數日、沒有課表的週、超出目標等情況都要測試。

範例測試名稱：

```text
weekly-progress.spec.ts
  ✓ importing a plan computes target sets by primary muscle
  ✓ checking an exercise counts its actual sets
  ✓ unchecking removes contribution without deleting edits
  ✓ partial completion counts three sets instead of four
  ✓ custom exercise increases actual but not target sets
  ✓ editing one date does not mutate Program or another date
  ✓ zero-target week never divides by zero
  ✓ week boundary is Monday-Sunday in Asia/Taipei
```

---

## 7. Google OAuth：在 Public Repo 下的安全方案

### 7.1 授權模式

使用 Google Identity Services **OAuth 2.0 Token Model**，由使用者在瀏覽器**主動點擊登入／連線**取得短效 Access Token，再透過 HTTPS 直接呼叫 Google Sheets API。沒有後端就不能安全保存 Client Secret、Refresh Token 或 Service Account 私鑰，因此**一律不使用**此類憑證。

設定清單：

1. 建立 Google Cloud Project，啟用 Google Sheets API；若使用 Google Picker 選既有檔案，另設定所需的 Drive API／Picker API 與受限 API Key。
2. 設定 Google Auth Platform／OAuth consent screen，單人測試期間加入自己的 Google 帳號為 Test User（依實際授權政策調整）。
3. 建立 OAuth 2.0 Client，類型為 Web application。
4. Authorized JavaScript origins：開發用如 `http://localhost:5173`；上線用 `https://<user>.github.io`（只包含 origin，不帶 `/repo/` 子路徑）。
5. 前端只設定 OAuth **Client ID**；不是 Client Secret。
6. 由使用者動作觸發授權；token 僅留在記憶體，重新整理／逾期需再次取得；不可放 localStorage、IndexedDB、Git Repo、分析追蹤或 URL query string。
7. 不宣稱「只限制網域就保護資料」：真正能存取資料的是 Google 使用者授予的 OAuth 範圍與檔案權限。任何能訪問網站的人只會授權自己的檔案，不應取得其他使用者資料。

### 7.2 最小權限策略

**優先使用：**

```text
https://www.googleapis.com/auth/drive.file
```

- App **自行新建**的私人 Google 試算表，可在 `drive.file` 權限內持續存取。
- 若要寫入**既有、非 App 建立**的試算表：讓使用者透過 Google Picker 明確選取並授權該檔案；不能只靠知道 Spreadsheet ID 就存取。
- `https://www.googleapis.com/auth/spreadsheets` 能存取使用者全部 Sheets，屬更廣且敏感的權限，**不列為 MVP 預設方案**；若未來確有需求，另行評估 OAuth 驗證流程和個人使用風險。
- 在 Google 尚未驗證／正式發佈前，可能出現測試使用者、未驗證 App、授權使用者限制等情況；必須明確區分個人測試與公開提供多用戶使用。
- API Key（若 Google Picker 需要）也不是身分憑證，仍應設定 HTTP Referrer 與 API restriction；不能當私密密碼。

### 7.3 Token 安全、失敗情境

- `401`：Token 逾期／失效 → 請使用者重新授權，再重試。
- `403`：範圍不足、檔案未授權或配額問題 → 清楚標示原因，不能一律當成網路錯誤。
- `404`：雲端檔案不存在或權限不足 → 提示重新選檔，不要自動建立第二份造成分裂。
- `429/5xx`：有上限的 exponential backoff，最後失敗仍保留 dirty 資料。
- 不將 Google 回傳的 token、完整 Authorization header、訓練資料內容或個人身分資訊寫入 console／遠端監控。

---

## 8. Google Sheets API：儲存格式與 Upsert 設計

### 8.1 試算表定位

- 建立私人試算表，預設檔名 `重練訓練紀錄`；記錄 Google 回傳的 `spreadsheetId` 到本機 settings。
- **不要**依名稱搜尋猜測檔案身分；名稱不是唯一鍵。
- `_APP_META` 隱藏工作表：一筆 Program 包含 `programId`、`sheetId`、完整 Program JSON、schemaVersion、updatedAt 等欄位。
- 一個 Program 對應一個可見 worksheet；使用 `sheetId` 作穩定定位，`title` 可修改。

### 8.2 日期 Row 與欄位

| 內容 | 儲存方式 |
|---|---|
| 日期 | ISO `YYYY-MM-DD`（同一 Program 每日期唯一）。 |
| 各動作 | 依 `exerciseKey` 穩定產生「重量／次數明細、完成組數、總次數、Volume Load」欄。 |
| 未完成動作 | 不列入完成組數與負荷量；當日改動仍存在原始 JSON。 |
| 隱藏資料 | `__record_json`、`__record_updated_at`、`__record_version`；承載完整每日紀錄。 |
| 週期資料 | `_APP_META` 的原始 Program JSON；不依賴可見欄位推回原課表。 |

- 同一日同種類多個動作實例，Google 可見欄位會依 `exerciseKey` 合併；原始 JSON 仍保留獨立實例。
- 新動作首次出現才追加新欄位；新增欄位不能重新排序或破壞舊列。
- 寫入值使用 `valueInputOption: 'RAW'`，避免使用者輸入以 `=` 開頭的動作名稱被當公式執行；要顯示計算值由前端計算後當數字寫入。
- 若日紀錄 JSON 超出 Google 單一儲存格大小限制，不可截斷；應阻擋同步、顯示錯誤並留待後續 schema 分段支援。

### 8.3 手動同步流程（建議 Service 拆分）

```text
user clicks Sync
  ├─ check online + user gesture OAuth + known spreadsheetId
  ├─ ensure workbook / _APP_META / program sheet exists
  ├─ read remote metadata and existing row-key index
  ├─ compare remote revision/hash with last synced snapshot
  │    └─ conflict → stop affected row, require user decision
  ├─ generate human-readable row + raw JSON
  ├─ update existing date row OR append a missing date row
  ├─ update corresponding Program metadata
  ├─ verify API success (+ optionally reread critical values)
  └─ mark local snapshot revision as synced
```

- 支援日期 `programId + date` 的**邏輯 Upsert**，不使用盲目 Append。
- 執行中鎖定同裝置的重複同步按鈕，避免併發寫入同日兩列。
- Google Sheets 沒有完整的跨呼叫交易／CAS。可以批次化同類更新減少請求，但讀取比對後寫入仍可能與其他裝置競爭；MVP 顯示衝突與風險，不保證嚴格雙向即時一致。
- 當 `localRevision` 在網路請求期間又被更新，**只能標記已上傳的快照版本已同步，較新的本地版本仍為 dirty**，避免資料遺失。
- 重試與錯誤回報應攜帶 record key 和失敗階段，但不可紀錄敏感的 token。

### 8.4 雲端還原

1. 使用者在新裝置授權並選擇本 App 建立或 Picker 授權的 Spreadsheet。
2. 讀取 `_APP_META`，驗證 Program JSON schemaVersion。
3. 讀取所有工作表日期列的 `__record_json`，重建 `DailyRecord`。
4. 使用 `programId + date` 比對本機：缺少 → 匯入；本機有差異 → 顯示衝突選項。
5. 成功後顯示還原數量，保留原資料的備份與同步修訂資訊。

**資料完整性限制**：Google Sheets 的可見寬表提供查閱與人工分析；雲端還原依賴 `_APP_META` 與隱藏 JSON 欄位。使用者若刪除這些結構，不能保證完整還原。必要時可加入獨立 JSON 備份匯出。

---

## 9. 環境變數與 GitHub 安全規範

建議 `.env.example`：

```bash
# 這是公開的 OAuth Client ID，不是 Secret。
VITE_GOOGLE_CLIENT_ID=YOUR_GOOGLE_OAUTH_CLIENT_ID

# 專案 GitHub Pages 子路徑，依實際 repository 名稱設定
VITE_BASE_PATH=/sprint-training-log/
```

注意：**Vite 所有 `VITE_*` 變數最終都會被打包到前端 JavaScript，任何人都能查看。** 不要把任何秘密放進去。

`.gitignore` 至少包含：

```gitignore
node_modules/
dist/
.env
.env.local
.env.*.local
coverage/
playwright-report/
```

- Public Repo **只能提交程式、示意 JSON、文件**；不能提交真正的私人訓練紀錄、Google Access Token、Service Account JSON、Client Secret。
- Client ID 公開本身可接受，仍須設定 Authorized JavaScript origins；必要時將正式／開發環境使用不同 OAuth Client。
- GitHub Actions 裡用來做靜態部署的 `GITHUB_TOKEN` 依 GitHub 官方最小權限配置，不另配置私人 Google 憑證。
- 不從未受信任 CDN 動態執行額外 JavaScript；盡量固定依賴版本並使用 lockfile。

---

## 10. GitHub Pages 部署

GitHub Free 帳號的 GitHub Pages 預設使用 Public Repository；站點前端程式碼與部署資產皆可被外界檢視。**資料不放在 Repo 中，Google Sheets 也維持私人。**

### 10.1 Vite base 設定

專案頁面網址如 `https://<user>.github.io/sprint-training-log/`，則 `vite.config.ts` 必須指定：

```ts
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  base: '/sprint-training-log/',
});
```

若改部署到根網址 `https://<user>.github.io/` 或自訂網域，`base` 才改 `/`。採用**單頁面頁內日期／週期切換**，MVP 不必加 React Router，避免 Pages 靜態託管下直接開深層 URL 的 404 問題。

### 10.2 CI/CD

- 使用 Node.js 正式受支援的 LTS 版本；以專案 `.nvmrc` 鎖定 major 版本，搭配 committed `package-lock.json`。
- GitHub Actions：checkout → `npm ci` → `npm run test` → `npm run build` → `actions/upload-pages-artifact` → `actions/deploy-pages`。
- Repo → **Settings → Pages → Build and deployment → Source: GitHub Actions**。
- workflow 預設 `contents: read`、`pages: write`、`id-token: write`，依官方 GitHub Pages 動作設定；main branch push 部署。
- 部署後檢查 CSS／JS asset 路徑、OAuth origin、iPhone Safari、Chrome、無課表日期與重新整理的功能。

---

## 11. 測試策略與品質門檻

### 11.1 單元測試（Vitest）

必測：

- JSON 驗證、合法／非法日期、週一跨週與年底跨年。
- 同肌群多動作的 `plannedSets` 加總。
- 完成、取消完成、編輯部分組數後的完成量。
- 每日覆寫不影響原始 Program 或其他日期。
- 同日同 `exerciseKey` 跨 session 合併到 Sheets 欄位。
- Volume Load 多重量區間計算。
- 空週、0 組、超過目標、當日新增動作。

### 11.2 整合測試

- 使用 fake-indexeddb 測試 IndexedDB repository 的新增、更新、升級與刷新還原。
- Mock Google Sheets API 驗證首次同步、重複同步、歷史日期更新、失敗重試、revision 變更與衝突處理。
- 測試 token 逾期／取消授權／403／404／429；不可丟失本機變更。

### 11.3 UI 驗收

- iPhone Safari 與桌面 Chrome 上，勾選後統計即時變動，日期切換正確。
- 長週期名稱或 8 個肌群畫面不橫向溢出。
- 所有完成勾選、編輯入口、收合箭頭具清晰操作狀態與可達性（含鍵盤）。
- 無網路時仍能編輯並標示待同步。

### 11.4 完成定義（Definition of Done）

1. `npm run lint`、`npm run typecheck`、`npm run test`、`npm run build` 全部通過。
2. 需求功能對應 SPEC 的 AC 驗收條件；未做的 AC 必須明確標記為後續階段。
3. 沒有未處理 TypeScript 型別錯誤、靜默忽略的同步錯誤或未告知使用者的資料覆寫。
4. GitHub Pages 可存取，程式碼沒有暴露秘密與真正的使用者資料。

---

## 12. 開發順序與 Agent 工作分派

| 順序 | 開發任務 | 驗收成果 |
|---|---|---|
| 1 | 建置 React/Vite/TS/Tailwind + 靜態首頁 | GitHub Pages 可正常開啟。 |
| 2 | Zod 課表格式、JSON 匯入與預覽 | 合法匯入、非法顯示欄位錯誤。 |
| 3 | Domain 純函式：日期、八大肌群組數、Volume Load | 單元測試涵蓋關鍵邊界。 |
| 4 | IndexedDB repository + 每日覆寫模型 | 重整後保留勾選與修改，不改 Program。 |
| 5 | UI：日期切換、動作編輯、週組數收合 | 完整本機記錄操作流程。 |
| 6 | 本機 JSON 備份匯出／匯入 | 不依賴雲端可備份還原。 |
| 7 | GIS OAuth + 建立新 Google Spreadsheet | 使用者授權、試算表保持私人。 |
| 8 | Sheets 工作表、metadata、Upsert | 同日重複同步不重複列。 |
| 9 | Google Picker、雲端還原、衝突處理 | 舊檔選取與跨裝置還原。 |
| 10 | 回歸測試、錯誤處理與手機 UI 精修 | 全部 MVP AC 通過。 |

**給 Agent 的實作指令原則**：先完成 Phase 1 並通過測試，再做 Google 雲端串接；不應以「先接好 Sheets」為由跳過本機資料模型、單日覆寫與計算測試。

---

## 13. 已知限制／風險／未來延伸

| 風險 | 對策 |
|---|---|
| Public Repo 前端可查看 | 不放秘密與私人資料；只用 Google 使用者短效授權。 |
| 瀏覽器資料可能被清除 | 提供 JSON 本機備份與手動 Sheets 同步／還原。 |
| Sheets 無強一致的多裝置交易 | 本機先保存、雲端版本偵測、衝突提示與避免同時修改。 |
| OAuth 測試與驗證政策會變動 | 上線前檢查 Google 官方 OAuth 狀態與授權畫面。 |
| Sheets 配額／費率可能調整 | 僅手動同步、限制請求、API 批次、設合理重試上限；不啟用額外付費計費。 |
| 原有 Google Sheet 非 App 建立 | 以 Google Picker 明確授權，不假設知道 ID 即可存取。 |
| 動作重量的語意不一 | 以組數為核心；Volume Load 只作參考而非絕對訓練強度。 |
| 舊紀錄手動改寫可見欄位 | 指明人類可見表為投影；還原以隱藏原始 JSON 為準。 |

---

## 14. 官方參考文件（截至 2026-10-24 查核）

- [GitHub Pages — What is GitHub Pages?](https://docs.github.com/en/pages/getting-started-with-github-pages/what-is-github-pages)
- [Vite — Deploying a Static Site / GitHub Pages](https://vite.dev/guide/static-deploy)
- [Google Sheets API — JavaScript Quickstart](https://developers.google.com/workspace/sheets/api/quickstart/js)
- [Google Sheets API — Choose Scopes](https://developers.google.com/workspace/sheets/api/scopes)
- [Google Drive API — Choose Scopes / drive.file + Picker](https://developers.google.com/workspace/drive/api/guides/api-specific-auth)
- [Google Sheets API — Create Spreadsheet](https://developers.google.com/workspace/sheets/api/reference/rest/v4/spreadsheets/create)
- [Google Sheets API — Batch Requests](https://developers.google.com/workspace/sheets/api/guides/batch)
- [Google Sheets API — Usage Limits and Pricing](https://developers.google.com/workspace/sheets/api/limits)
- [Google Sheets API — Values Batch Update](https://developers.google.com/workspace/sheets/api/reference/rest/v4/spreadsheets.values/batchUpdate)
