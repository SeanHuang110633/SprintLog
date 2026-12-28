# Story 07 完成紀錄：每週八肌群進度與首頁整合

- 狀態：完成
- 開始／完成日期：2026-10-24（Asia/Taipei）
- 實作者：Codex
- Commit／PR：本機提交（雜湊見 Git 紀錄）；尚無遠端 PR

## 實作結果與變更檔案

- [WeeklyProgressPanel.tsx](../../../src/features/training/WeeklyProgressPanel.tsx)：呈現所選日期自然週週一至週日、固定八肌群完成／原定組數、達成率與進度條。無目標顯示「— 無目標」，超標顯示真實百分比但進度條封頂。
- [App.tsx](../../../src/App.tsx)、[DailyPanel.tsx](../../../src/features/training/DailyPanel.tsx)、[useDailyTraining.ts](../../../src/features/training/useDailyTraining.ts)：日期切換改變週範圍；每日交易成功後通知首頁重新讀取本週紀錄。不保存可變週總數。
- [repository.ts](../../../src/db/repository.ts)、[service.ts](../../../src/features/training/service.ts)：以複合鍵讀取指定 Program 與週範圍的每日紀錄；收合偏好存入 settings。
- [index.css](../../../src/styles/index.css)：兩欄／手機單欄進度排版，長名稱可換行。
- [WeeklyProgressPanel.test.tsx](../../../src/features/training/WeeklyProgressPanel.test.tsx)：數值序列、切換、偏好持久化及無目標測試。

## 靜態驗證紀錄

| 項目／命令 | 檔案與行號或環境 | 結果 | 證據 |
|---|---|---|---|
| `npm run lint` | Node 24.22.1、本機專案 | 通過／0 | ESLint 無錯誤或警告。 |
| `npm run typecheck` | 同上 | 通過／0 | TypeScript strict 檢查通過。 |
| 八肌群及來源 | `src/features/training/WeeklyProgressPanel.tsx:69-81` | 通過 | 依 `MUSCLE_GROUPS` 固定呈現八列；肌群來自資料模型，不由動作名稱推斷。 |
| 純函式計算 | `src/features/training/WeeklyProgressPanel.tsx:41-43`、`src/domain/progress.ts:23-72` | 通過 | 每次從已保存紀錄呼叫 `getWeeklyProgress`；UI 沒有增減累計值。 |
| 日期與可達性 | `src/features/training/WeeklyProgressPanel.tsx:21-25`、`src/features/training/WeeklyProgressPanel.tsx:59-80`、`src/styles/index.css` | 通過 | 選定日期決定週起訖；收合按鈕具 `aria-expanded`，有效目標的進度條具名稱與數值，長名稱可換行。 |

## 執行驗證紀錄

| 測試／操作 | 命令或步驟 | 結果 | 證據 |
|---|---|---|---|
| Story 07 元件／資料庫測試 | `npm run test -- src/features/training/WeeklyProgressPanel.test.tsx` | 通過／0 | 2 個測試：`0/7→4/7→3/7→0/7→3/7→8/7`、改肌群、換週／週期、0/0、2/0、114% 與條長封頂、收合後重開。 |
| 全部測試 | `npm run test` | 通過／0 | 9 個測試檔、43 個測試通過。 |
| 正式建置 | `npm run build` | 通過／0 | TypeScript 與 Vite 建置成功。 |
| 人工瀏覽器 | 本 story 未啟動新瀏覽器操作 | 未執行 | Story 08 Phase 1 gate 會執行手機操作。 |

## 問題、修正與重驗

初次檢查發現 `DailyContent` 未轉交保存回呼造成型別錯誤，以及 effect 依賴警告；已補上回呼、改用穩定週起訖值，重跑 lint、typecheck、全部測試與 build 均通過。

## 未完成項目與限制

未做真機觸控與螢幕閱讀器人工測試；Story 08 執行 Phase 1 手機操作時一併驗證。

## 完成判定

八肌群週進度與首頁日期／保存資料流已接通，靜態、計算、元件、持久化和正式建置驗證通過。
