# Story 06 完成紀錄：每日課表操作與當日編輯

- 狀態：完成
- 開始／完成日期：2026-10-24（Asia/Taipei）
- 實作者：Codex
- Commit／PR：本機提交（雜湊見 Git 紀錄）；尚無遠端 PR

## 實作結果與變更檔案

- [DailyPanel.tsx](../../../src/features/training/DailyPanel.tsx)：台北今天、前後日、日期選擇、返回今天；按 session 呈現當日動作，區分無課表與週期外，支援完成／取消、移除／恢復及自訂動作。
- [ExerciseForm.tsx](../../../src/features/training/ExerciseForm.tsx)：當日名稱、肌群、組數、次數、重量的多組編輯；保存、取消、錯誤與初始 focus。未儲存離開日期／週期會提示。
- [service.ts](../../../src/features/training/service.ts)、[useDailyTraining.ts](../../../src/features/training/useDailyTraining.ts)：新增自訂動作刪除，以及所有每日操作的單一 hook 更新與錯誤通道；成功提交後才更新畫面紀錄。
- [App.tsx](../../../src/App.tsx)、[ProgramPanel.tsx](../../../src/features/programs/ProgramPanel.tsx)、[index.css](../../../src/styles/index.css)：首頁接入每日面板、週期切換前的未儲存提示及手機版觸控樣式。
- [DailyPanel.test.tsx](../../../src/features/training/DailyPanel.test.tsx)：以 fake-indexeddb 驗證 UI 操作與重新載入。

## 靜態驗證紀錄

| 項目／命令 | 檔案與行號或環境 | 結果 | 證據 |
|---|---|---|---|
| `npm run lint` | Node 24.22.1、本機專案 | 通過／0 | ESLint 無錯誤與警告。 |
| `npm run typecheck` | 同上 | 通過／0 | TypeScript strict 檢查通過。 |
| 表單驗證、取消與標籤 | `src/features/training/ExerciseForm.tsx:21-85`、`src/features/training/DailyPanel.tsx:152-178` | 通過 | 欄位有 label、數值限制與 service Zod 驗證；取消不提交；勾選及移除按鈕有動作名稱。 |
| instanceId 與原課表隔離 | `src/features/training/DailyPanel.tsx:106-125`、`src/features/training/service.ts:68-93` | 通過 | 同 session 以無碰撞 instanceId 對應；預定動作移除只標記 DailyRecord，自訂動作才可刪除。 |
| 日期與資料隔離 | `src/features/training/DailyPanel.tsx:36-55`、`src/features/training/DailyPanel.tsx:58-104`、`src/db/repository.ts:74-105` | 通過 | 日期變更重建 DailyContent 並重新讀取，週期外不掛載編輯面板；repository 再檢查日期範圍。 |
| 保存狀態與離開提示 | `src/features/training/useDailyTraining.ts:37-88`、`src/features/training/DailyPanel.tsx:20-41`、`src/App.tsx:38-44` | 通過 | 交易完成後更新 view；未儲存編輯在日期、週期切換或頁面卸載時提示。 |

## 執行驗證紀錄

| 測試／操作 | 命令或步驟 | 結果 | 證據 |
|---|---|---|---|
| Story 06 元件測試 | `npm run test -- src/features/training/DailyPanel.test.tsx` | 通過／0 | 3 個測試：勾選／取消、部分組數與多重量、保存／取消、刷新讀回、自訂新增／刪除、當日移除／恢復、無課表、週期外、未儲存離開與零組錯誤。 |
| 全部測試 | `npm run test` | 通過／0 | 8 個測試檔、41 個測試通過。 |
| 正式建置 | `npm run build` | 通過／0 | TypeScript 與 Vite 建置成功。 |
| 本機瀏覽器 | Vite `127.0.0.1:5173`、Codex in-app browser | 部分通過 | 觀察 648px 寬空狀態與匯入入口，排版可讀；測完已關閉頁籤及開發服務。未在瀏覽器導入合成週期，以免在使用者瀏覽器留下測試資料。每日操作由元件＋模擬 IndexedDB 驗證。 |

## 問題、修正與重驗

測試初次失敗是 Testing Library 未清理前一個 render，以及日期切換後立即查詢尚未完成的非同步載入；補上 cleanup 與等待後重測通過。開發服務在 sandbox 內綁定埠被拒，取得執行許可後啟動並完成空狀態的瀏覽器檢查，之後停止服務。加入每個動作名稱的專屬 ARIA 標籤及 44px 勾選觸控區，再重跑所有檢查，全部通過。

## 未完成項目與限制

- 本 story 的每日操作未使用實際訓練資料做瀏覽器人工驗收；元件與 fake-indexeddb 測試已覆蓋核心流程。Story 08 Phase 1 驗收時應用使用者選定的測試課表走一次手機瀏覽器流程。
- 每週八肌群進度區由 Story 07 接入；目前首頁的「追蹤每週完成組數」仍只是功能概覽文案。

## 完成判定

Story 06 所需的日期、當日編輯、完成、移除與自訂動作流程均已實作；靜態檢查、元件／資料庫測試與正式建置通過。瀏覽器人工驗收限制已記錄。
