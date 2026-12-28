# Story 12 驗證紀錄：雲端還原與衝突解決

- 狀態：待驗證
- 日期：2026-10-25（Asia/Taipei）
- 實作者：Codex；尚未提交或部署

## 實作與證據

- src/features/sync/restoreService.ts：從 _APP_META 和各日期列原始 JSON 建立雲端備份內容，交給現有 Zod／備份驗證流程。缺少中繼工作表、缺原始 JSON、資料損壞或版本不支援時拒絕還原；不從可見寬表猜測資料。
- GoogleConnectionPanel.tsx 提供逐筆預覽，明確選擇採用雲端、保留本機或暫不處理；套用前再次檢查雲端版本。採用雲端使用 BackupService 的本機快照與匯入交易，再更新同步基線。保留本機後標記 dirty，供下次同步。
- 同 ID 週期的原定課表結構不同時拒絕覆寫，要求改用新 programId 匯入，避免每日紀錄選項暗中改動原課表。

## 驗證

2026-10-25 執行 npm ci、npm run lint、npm run typecheck、npm run test、npm run build，退出碼皆為 0；18 個測試檔、72 項測試通過。restoreService.test.ts 覆蓋完整雲端原始資料還原與快照、過期預覽拒絕、缺原始欄拒絕、保留本機並記錄基線。

## 待驗證與限制

尚未以另一台裝置或獨立瀏覽器實帳執行「同步→還原→衝突」全流程。Google Sheets 無強一致比較，跨裝置同時寫入的既有限制仍存在。
