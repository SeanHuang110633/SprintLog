# Story 05 完成紀錄：課表匯入與週期管理

- 狀態：完成
- 開始／完成日期：2026-10-24（Asia/Taipei）
- 實作者：Codex
- Commit／PR：本機提交（雜湊見 Git 紀錄）；尚無遠端 PR

## 實作結果與變更檔案

- [ProgramPanel.tsx](../../../src/features/programs/ProgramPanel.tsx)：支援 JSON 檔案或貼上文字、精確欄位錯誤、格式範例、確認前預覽、同 ID 衝突提示、週期選取及名稱／目標修改。
- [service.ts](../../../src/features/programs/service.ts)：唯一日期訓練日數、動作總數、自然週八肌群原定組數摘要。只有使用者按確認後才呼叫 repository 匯入。
- [repository.ts](../../../src/db/repository.ts)：加入週期清單、activeProgramId settings 與受控 metadata 更新；更名只改 name／goal，標記 metadata dirty，保留原定課表及每日紀錄。
- [useWorkspace.ts](../../../src/app/useWorkspace.ts)、[App.tsx](../../../src/App.tsx)、[EmptyState.tsx](../../../src/components/EmptyState.tsx)、[index.css](../../../src/styles/index.css)：首頁接入本機資料庫和匯入入口，空狀態不再顯示「建置中」。
- [service.test.ts](../../../src/features/programs/service.test.ts)、[ProgramPanel.test.tsx](../../../src/features/programs/ProgramPanel.test.tsx)、[App.test.tsx](../../../src/test/App.test.tsx)：驗證預覽、匯入界面與持久化。

## 靜態驗證紀錄

| 項目／命令 | 檔案與行號或環境 | 結果 | 證據 |
|---|---|---|---|
| `npm run lint` | Node 24.22.1、本機專案 | 通過／0 | 無錯誤與警告。 |
| `npm run typecheck` | 同上 | 通過／0 | strict 型別檢查通過。 |
| 驗證後才提交 | `src/features/programs/ProgramPanel.tsx:44-84`、`src/features/programs/service.ts:30-52`、`src/db/repository.ts:21-46` | 通過 | UI 只透過 service；按確認才寫入，repository 再驗證並比較衝突。 |
| 唯一日期摘要 | `src/features/programs/service.ts:19-27` | 通過 | `Set(session.date)` 去重；每週目標用既有 domain 函式計算。 |
| 更名隔離 | `src/db/repository.ts:74-96` | 通過 | `withProgramMetadata` 只改 name／goal；programId、sessions 與 dailyRecords 不變。 |

## 執行驗證紀錄

| 測試／操作 | 命令或步驟 | 結果 | 證據 |
|---|---|---|---|
| Story 05 測試 | `npm run test -- src/features/programs/ProgramPanel.test.tsx src/features/programs/service.test.ts` | 通過／0 | 4 個測試：欄位錯誤、確認前不寫入、唯一日期摘要、重複／衝突匯入、切換／更名後重開資料庫仍保留歷史。 |
| 全部測試 | `npm run test` | 通過／0 | 7 個測試檔、38 個測試通過。 |
| 正式建置 | `npm run build` | 通過／0 | TypeScript 與 Vite 建置成功。 |
| 瀏覽器手動操作 | 本輪以元件及 IndexedDB 測試驗證 | 未執行 | Story 06 完成後會整體檢查每日操作流程。 |

## 問題、修正與重驗

首次 lint 出現 React Fast Refresh 對匯出常數的警告；將格式範例改為檔案內私有常數，重跑 lint 無警告。其餘檢查通過。

## 未完成項目與限制

尚未在實際瀏覽器人工操作 JSON 檔案選取；貼上文字與確認流程已由元件測試覆蓋。週期名稱變更只標示本機待同步；雲端同步屬後續 Story 09–12。

## 完成判定

Story 05 的資料驗證、預覽、確認匯入、衝突保護及週期管理已實作並通過靜態、元件、資料庫與建置驗證。
