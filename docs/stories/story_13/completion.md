# Story 13 驗證紀錄：手機介面與完整錯誤狀態驗收

- 狀態：待驗證
- 日期：2026-10-25（Asia/Taipei）
- 實作者：Codex；尚未提交或部署

## 實作與證據

- `src/features/sync/GoogleConnectionPanel.tsx`：加入離線、未授權、待同步、同步成功、部分失敗、衝突及還原預覽狀態；失敗與衝突保留重試或修復入口。
- `src/styles/index.css`：調整還原選擇、長文字換行、鍵盤 focus 與手機寬度，避免窄畫面橫向溢出。
- 既有課表、日期與八肌群畫面的計算由前階段測試覆蓋；本階段新增 Sheets API 失敗、同步衝突與還原錯誤測試。

## 靜態與執行驗證

2026-10-25 執行 `npm ci`、`npm run lint`、`npm run typecheck`、`npm run test`、`npm run build`，退出碼皆為 0；18 個測試檔、72 項測試通過。於本機開發頁使用 390 × 844 桌面瀏覽器視窗檢查空狀態，`innerWidth` 與 `document.documentElement.scrollWidth` 均為 390，沒有頁面橫向溢出。

| AC | 本機證據 | 尚待驗證 |
|---|---|---|
| AC-01 課表導入 | 既有匯入與驗證測試 | 手機實際匯入與錯誤訊息 |
| AC-02 週組數 | 既有計算測試 | iPhone 勾選、改組數後的即時視覺結果 |
| AC-03 當日編輯 | 既有紀錄保存與日期切換測試 | iPhone 重整、長表單與離線操作 |
| AC-04 Google 同步 | 新增 API、同步與還原模擬測試 | 專用試算表的實帳同步、衝突與跨裝置還原 |
| AC-05 安全與部署 | 本機 build、窄螢幕空狀態檢查 | iPhone Safari、正式 Pages 子路徑與 OAuth |

## 待驗證與限制

桌面瀏覽器縮窄不等於 iPhone Safari 實機驗收；主流程、八肌群面板、長週期名稱、編輯表單及授權取消仍需實機檢查。Google 實帳寫入與正式部署亦尚未執行，因此本 story 不標記完成。
