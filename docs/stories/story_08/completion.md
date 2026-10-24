# Story 08 完成紀錄：本機備份與 Phase 1 驗收

- 狀態：完成
- 開始／完成日期：2026-10-24（Asia/Taipei）
- 實作者：Codex
- Commit／PR：本機提交（雜湊見 Git 紀錄）；尚無遠端 PR

## 實作結果與變更檔案

- [format.ts](../../../src/features/backup/format.ts)：`schemaVersion: 1` 的備份格式，包含 Program、完整 DailyRecord 與 activeProgramId；逐項驗證日期、組別、識別鍵、原定動作快照及重複項目，錯誤附路徑。
- [service.ts](../../../src/features/backup/service.ts)：匯出 JSON、比較新／相同／衝突項目、逐筆選擇匯入。先提交本機快照，再以單一交易套用選取項目；來源的 `synced` 紀錄在新裝置標記 `dirty`。
- [migrations.ts](../../../src/db/migrations.ts)、[schema.ts](../../../src/db/schema.ts)：v3 新增 `backupSnapshots` store，不清除既有資料。
- [BackupPanel.tsx](../../../src/features/backup/BackupPanel.tsx)、[useWorkspace.ts](../../../src/app/useWorkspace.ts)、[App.tsx](../../../src/App.tsx)：匯出、檔案／文字匯入、驗證、差異勾選、確認前提示及可重開下載的匯入前快照。
- [service.test.ts](../../../src/features/backup/service.test.ts)、[BackupPanel.test.tsx](../../../src/features/backup/BackupPanel.test.tsx)：round trip、損壞資料、版本、重複、衝突、升級及 UI 測試。

## 靜態驗證紀錄

| 項目／命令 | 檔案與行號或環境 | 結果 | 證據 |
|---|---|---|---|
| `npm run lint` | Node 24.22.1、本機專案 | 通過／0 | ESLint 無錯誤或警告。 |
| `npm run typecheck` | 同上 | 通過／0 | TypeScript strict 檢查通過。 |
| 備份格式與輸入驗證 | `src/features/backup/format.ts:7-116` | 通過 | 版本、識別鍵、完整動作快照、合法日期／組別及重複鍵均檢查，錯誤不默默捨棄資料。 |
| 秘密與非清庫匯入 | `src/features/backup/service.ts:60-75`、`src/features/backup/service.ts:117-183`、`src/db/migrations.ts:24-26` | 通過 | 匯出只列白名單欄位，不含 settings 的試算表 ID／token；匯入與 migration 無 clear/deleteDatabase。 |
| 匯入前備份與同步狀態 | `src/features/backup/service.ts:128-183` | 通過 | 快照獨立交易先提交，再套用選取項目；匯入每日紀錄改為 dirty。 |
| Phase 1 AC 對照 | 本文件下一節 | 通過 | AC-01～03 逐條列出證據；AC-04／05 的 Google／部署部分不列 Phase 1 通過。 |

## 執行驗證紀錄

| 測試／操作 | 命令或步驟 | 結果 | 證據 |
|---|---|---|---|
| 備份測試 | `npm run test -- src/features/backup` | 通過／0 | 5 個測試：匯出→新 DB 還原、同步狀態重標、快照、破損 JSON、版本、重複／不完整資料、衝突逐筆選擇、v2→v3 升級。 |
| Phase 1 全套測試 | `npm run test` | 通過／0 | 11 個測試檔、48 個測試通過。 |
| 靜態與正式建置 | `npm run lint`、`npm run typecheck`、`npm run build` | 全部通過／0 | 無 lint 警告，TypeScript 與 Vite 正式建置成功。 |
| 手機寬度操作 | IAB `127.0.0.1:5174`，390×844 viewport，虛構課表 | 通過 | 匯入預覽與確認、八肌群 0/4→4/4→3/4、當日編輯及本機保存；表單與動作卡在單欄顯示、無水平溢位。 |
| 已載入頁面斷線 | 5174 頁面載入後停止 Vite，再把深蹲 4 組改為 3 組；重啟服務並刷新 | 通過 | 停止服務期間顯示已存到本機及 3/4；刷新後仍有 3 組與 3/4。測試埠與使用者原本的 5173 資料隔離，測完已停止服務。 |

## Phase 1 驗收條件對照

| 條件 | 結果與證據 |
|---|---|
| AC-01 合法匯入顯示週期與日期動作 | 通過；本機瀏覽器虛構課表預覽、確認、週期／當日畫面。 |
| AC-01 缺肌群、日期越界、負組數、重複 sessionId | 通過；`src/domain/schemas.test.ts` 及 `src/features/programs/service.test.ts` 的欄位路徑測試。 |
| AC-01 同 ID 不同內容不覆蓋 | 通過；`src/features/programs/service.test.ts` 驗證 conflict。 |
| AC-02 原定只由 Program 計算 | 通過；`src/domain/progress.test.ts` 及週面板測試。 |
| AC-02 完成、取消、部分組、自訂動作立即更新 | 通過；`src/features/training/WeeklyProgressPanel.test.tsx` 重現 `0/7→8/7`；瀏覽器觀察 `0/4→4/4→3/4`。 |
| AC-02 自然週切分、零目標 | 通過；`src/domain/progress.test.ts`、週面板換週／0/0／2/0 測試。 |
| AC-03 單日編輯不改他日／原課表 | 通過；`src/db/repository.test.ts`、`src/features/training/DailyPanel.test.tsx`。 |
| AC-03 取消完成保留編輯 | 通過；資料庫與每日面板測試。 |
| AC-03 換日、刷新、換週期保留紀錄 | 通過；資料庫與面板測試；瀏覽器離線編輯後刷新讀回。 |
| AC-03 無課表日提示，不顯示前日 | 通過；每日面板元件測試。 |

## 問題、修正與重驗

資料驗證測試最初預期只有一筆錯誤，實際同時回報缺少肌群及 activeProgramId 無法對應；改為檢查所需路徑並保留完整錯誤輸出。開發時 HMR 在舊 service 實例上暫時顯示 `listCheckpoints` 不存在；乾淨載入後頁面正常，瀏覽器錯誤日誌為空。完成後重跑 lint、typecheck、全部測試及 build，均通過。

## 未完成項目與限制

- 390×844 是瀏覽器手機寬度模擬，尚未在實體手機做觸控與螢幕閱讀器驗收。
- 已載入頁面斷線可保存已驗證；離線冷啟動需要 PWA，屬 Phase 3，未宣稱完成。
- Google 授權、雲端同步與 GitHub Pages 部署屬 Phase 2；AC-04 與 AC-05 的相關條目仍待後續 stories 驗證。
- 獨立測試埠 5174 的瀏覽器儲存空間留有虛構課表，不影響 5173 來源的資料；程式與文件不含私人訓練紀錄。

## 完成判定

本機備份、逐筆還原與匯入前快照已通過測試。Phase 1 的 AC-01～03、全套自動檢查、手機寬度操作和頁面載入後斷線保存均通過；可開始 Phase 2 的授權實作準備。
