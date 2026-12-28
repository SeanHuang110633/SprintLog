# Story 11 驗證紀錄：手動同步與可重試 Upsert

- 狀態：待驗證
- 日期：2026-10-25（Asia/Taipei）
- 實作者：Codex；尚未提交或部署

## 實作與證據

- src/features/sync/syncService.ts：使用者按鈕觸發同步；先保存本機快照、讀取雲端欄位與日期列，按 programId + date 更新原列或使用確定的下一列。先比對雲端原始 JSON 與前次基線，不同時標記衝突並停止該筆寫入。
- src/db/migrations.ts、repository.ts：新增依試算表／週期／日期分隔的同步基線。API 寫入並回讀確認後，才在交易中保存基線及標記目前修訂版已同步；上傳期間的新本機修訂仍為 dirty。
- 429、5xx、網路錯誤有限次重試；失敗後再次讀取日期列，避免回應遺失造成重複新增。單筆失敗保留本機內容與錯誤狀態，其他筆可成功。
- GoogleConnectionPanel.tsx 顯示待同步、執行中、成功與錯誤／衝突，並提供手動同步按鈕。離線時仍可編輯本機資料。

## 驗證

2026-10-25 執行 npm ci、npm run lint、npm run typecheck、npm run test、npm run build，退出碼皆為 0；18 個測試檔、72 項測試通過。syncService.test.ts 覆蓋首次同步、重複同步、歷史修改、回應遺失、遠端衝突、同步期間本機編輯、429 重試、最終失敗、部分成功與穩定 sheetId 更名。

## 待驗證與限制

尚未使用 Google 實帳執行手動同步和重試；正式完成需在專用測試試算表驗證。Google Sheets 沒有跨讀寫呼叫的 CAS／交易式版本比較，並行裝置可能在比對後同時寫入；應避免同時修改同一天。
