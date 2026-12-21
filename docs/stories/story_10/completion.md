# Story 10 驗證紀錄：Sheets 結構與資料投影

- 狀態：待驗證
- 日期：2026-10-25（Asia/Taipei）
- 實作者：Codex；尚未提交或部署

## 實作與證據

- src/features/sync/sheets.ts：建立隱藏 _APP_META、以 programId → sheetId 定位週期；日期列固定 A 欄，原始 JSON／更新時間／版本固定 B–D 欄且隱藏。新增 exerciseKey 的四欄只追加在後面。
- 同日相同 exerciseKey 的完成組數、總次數和 Volume Load 合併投影；未完成動作保留於原始 JSON，但數值投影為零。API 寫入使用 RAW，避免文字被解析成公式。
- 工作表名稱先檢查非法字元與重名；更名使用 sheetId。原始 JSON 與欄位映射超過保守的 45,000 字元界限時拒絕寫入，保留本機紀錄。
- sheets.test.ts、sheetsApi.test.ts、syncService.test.ts 覆蓋聚合、欄位順序、RAW、隱藏欄、長 JSON、追加欄位與更名。

## 驗證

2026-10-25 執行 npm ci、npm run lint、npm run typecheck、npm run test、npm run build，退出碼皆為 0；全套 18 個測試檔、72 項測試通過。靜態審查確認原始紀錄採 JSON 保存，可重建未完成與多 session 資料；欄位鍵使用 exerciseKey，而非顯示名稱。

## 待驗證與限制

尚未以 Google 實帳執行新建 _APP_META、週期工作表、隱藏欄與資料列寫入；目前不宣稱雲端格式已實測通過。正式驗收使用專用測試試算表，避免改動已連接的既有個人檔案。
