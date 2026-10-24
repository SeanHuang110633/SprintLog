# Story 04 完成紀錄：本機資料庫與每日紀錄服務

- 狀態：完成
- 開始日期：2026-10-24（Asia/Taipei）
- 完成日期：2026-10-24（Asia/Taipei）
- 實作者：Codex
- Commit／PR：本機提交（雜湊見 Git 紀錄）；尚無遠端 PR

## 實作結果與變更檔案

- [schema.ts](../../../src/db/schema.ts)、[migrations.ts](../../../src/db/migrations.ts)、[index.ts](../../../src/db/index.ts)：四個 IndexedDB stores、複合日期鍵、查詢索引與 v1→v2 逐版 migration。升級只新增 store／索引，不清除舊資料。
- [dailyRecords.ts](../../../src/domain/dailyRecords.ts)：依同日所有 session 生成未完成的畫面投影，複製組別物件。讀取時不寫入資料庫。
- [repository.ts](../../../src/db/repository.ts)：驗證後匯入 Program；以同一個 readwrite transaction 讀取、建立／修改每日紀錄，每次提交增加 `localRevision`、寫入 UTC `updatedAt` 並設為 `dirty`。只有 `transaction.done` 後才回傳成功；同步狀態更新需符合預期 revision。
- [service.ts](../../../src/features/training/service.ts)：統一當日編輯入口，支援完成／取消、當日內容覆寫、移除／恢復與自訂動作。取消完成保留實際組別；空組別不能完成。
- [useDailyTraining.ts](../../../src/features/training/useDailyTraining.ts)：供畫面共用的讀取、保存、錯誤與重試狀態。失敗時不改已保存的畫面紀錄，保留一份待重試的輸入。
- [repository.test.ts](../../../src/db/repository.test.ts)、[useDailyTraining.test.tsx](../../../src/features/training/useDailyTraining.test.tsx)：以虛構資料測試持久化及 hook 行為。

## 靜態驗證紀錄

| 項目／命令 | 檔案與行號或執行環境 | 結果／退出碼 | 證據摘要 |
|---|---|---|---|
| `npm run lint` | Node 24.22.1、本機專案 | 通過／0 | ESLint 無錯誤或警告。 |
| `npm run typecheck` | 同上 | 通過／0 | TypeScript strict 檢查通過。 |
| store、索引、migration | `src/db/schema.ts:25-34`、`src/db/migrations.ts:4-23` | 通過 | 四個 store 主鍵符合 TECHSTACK；dailyRecords 有 program 與 sync status 索引；逐版升級不清庫。 |
| Program／每日快照隔離 | `src/domain/dailyRecords.ts:5-17`、`src/db/repository.ts:81-99` | 通過 | 投影複製所有預定組別；修改前後再複製當日資料，沒有修改 `program.sessions` 的路徑。 |
| 保存／同步 revision | `src/db/repository.ts:89-105`、`src/db/repository.ts:109-131` | 通過 | 每次本機變更加一並設 dirty；交易完成後才回傳；舊 revision 無法將新版本標為 synced。 |
| 錯誤與重試輸入 | `src/features/training/useDailyTraining.ts:38-69` | 通過 | 保存失敗保留 pendingEdit 並暴露錯誤，不提前更新 view；重試成功才清除。 |
| 程式差異檢查 | `git diff --check` | 通過／0 | 無空白或 patch 格式錯誤。 |

## 執行驗證紀錄

| 測試／操作 | 實際命令或步驟 | 結果／退出碼 | 證據摘要 |
|---|---|---|---|
| Story 04 資料庫測試 | `npm run test -- src/db/repository.test.ts` | 通過／0 | 9 個測試：首次投影、快照隔離、同日多 session、修改／讀回、取消完成、零組阻擋、交易失敗、日期／週期隔離、併發更新、v1→v2 升級、revision 保護。 |
| 全部測試 | `npm run test` | 通過／0 | 5 個測試檔、34 個測試通過，包含 hook 保存失敗與重試。 |
| 正式建置 | `npm run build` | 通過／0 | TypeScript 與 Vite 正式建置成功。 |
| 瀏覽器操作 | 本 story 尚無每日課表畫面 | 不適用 | Story 06 接入 hook 後驗證錯誤訊息與實際編輯操作。 |

## 問題、修正與重驗

首次測試發現同步 Zod 驗證錯誤被測試誤當成 Promise 拒絕，且主動中止的 transaction `done` rejection 未被收尾；已修正測試斷言與交易錯誤處理。React lint 指出 effect 中同步清理 state，改用週期／日期 key 隔離畫面狀態。修正後 lint、typecheck、全部測試及 build 通過。

## 未完成項目與限制

- 可用的每日編輯畫面與錯誤訊息視覺呈現屬 Story 06；本 story 已提供單一 hook 的 `error`、`pendingEdit`、`retryEdit`，並以 hook 測試驗證失敗保留輸入。尚未做實際瀏覽器操作，不能以單元測試宣稱 UI 驗收完成。
- `programHash` 目前是可重現的內容簽章字串，並非加密雜湊；後續雲端同步若需要加密 hash，須在 Story 10–12 明確轉換。

## 完成判定

本機資料層與每日紀錄服務通過 Story 04 的靜態、交易、升級、隔離及重試狀態驗收。畫面接入與實際錯誤呈現由 Story 06 驗收。
