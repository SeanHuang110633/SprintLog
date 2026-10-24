# Story 09 驗證紀錄：Google 授權與試算表連接

- 狀態：待驗證
- 開始／紀錄日期：2026-10-24（Asia/Taipei）
- 實作者：Codex
- Commit／PR：本機提交；尚無遠端 PR

## 實作結果

- [googleAuth.ts](../../../src/features/sync/googleAuth.ts)：GIS Token Model，僅 `drive.file`，由按鈕點擊觸發；token 與到期時間只在記憶體。取消、關閉視窗與過期均有處理。
- [googleApi.ts](../../../src/features/sync/googleApi.ts)：Sheets API 建立預設名稱試算表、驗證已知檔案；401／403／404／429／5xx／網路錯誤使用固定訊息，不呈現 Google 回應內容。
- [googlePicker.ts](../../../src/features/sync/googlePicker.ts)：只接受 Picker 回傳的 Google 試算表 ID，採 `SPREADSHEETS` 檢視與 `LIST` 模式。取消不變更連接。
- [GoogleConnectionPanel.tsx](../../../src/features/sync/GoogleConnectionPanel.tsx)：授權、明確建立私人檔案、檢查原檔、Picker 選取；404 不自動建立。沒有 Google 設定仍可獨立操作本機功能。
- [repository.ts](../../../src/db/repository.ts)：只儲存試算表 ID，沒有 token 欄位；[.env.example](../../../.env.example) 只列公開 Client ID、Picker API key 與 project number。
- [google-setup.md](google-setup.md)：專案擁有者需完成的 Google Cloud 設定和測試步驟。

## 靜態驗證紀錄

| 項目／命令 | 檔案與行號或環境 | 結果 | 證據摘要 |
|---|---|---|---|
| `npm run lint` | Node 24.22.1、本機專案 | 通過／0 | ESLint 無錯誤或警告。 |
| `npm run typecheck` | 同上 | 通過／0 | TypeScript strict 檢查通過。 |
| 無私密憑證與 token 持久化 | `src/features/sync/googleAuth.ts:36-87`、`src/db/repository.ts:74-82`、`.env.example` | 通過 | token 是類別私有記憶體欄位；settings 僅寫入 spreadsheetId；無 Client Secret、Refresh Token、Service Account 或儲存 token 的程式。備份白名單排除 settings，Story 08 已驗證。 |
| 最小權限與 Picker 來源 | `src/features/sync/googleAuth.ts:1-48`、`src/features/sync/googlePicker.ts:36-58`、`src/features/sync/GoogleConnectionPanel.tsx:90-105` | 通過 | scope 為 `drive.file`，原有檔案 ID 只能由 Picker 回傳，經 Sheets API 檢查後才保存。 |
| 404 與本機隔離 | `src/features/sync/googleApi.ts:21-26`、`src/features/sync/GoogleConnectionPanel.tsx:60-108`、`src/App.tsx` | 通過 | 查既有檔案失敗僅呈現錯誤；新建只在明確按鈕觸發，沒有背景同步或清除本機資料。 |

## 執行驗證紀錄

| 測試／操作 | 命令或步驟 | 結果 | 證據摘要 |
|---|---|---|---|
| 授權、API、Picker 模擬 | `npm run test -- src/features/sync` | 通過／0 | 成功、拒絕／關閉、token 過期、401／403／404、建立請求、Picker 選取／取消／錯誤型別。 |
| 全套回歸 | `npm run test` | 通過／0 | 14 個測試檔、56 個測試通過。 |
| 正式建置 | `npm run build` | 通過／0 | TypeScript 與 Vite 建置成功。 |
| 未設定 Google 的瀏覽器畫面 | IAB `127.0.0.1:5174`，既有虛構測試資料 | 通過 | Google 區塊清楚顯示缺少 Client ID；訓練週期、3/4 週進度、當日紀錄與本機備份仍正常顯示。檢查後已停止 5174 開發服務。 |
| Google 測試帳號授權、新建與 Picker | [設定步驟](google-setup.md) | **待執行** | 目前沒有 OAuth Client ID、API key／project number 與使用者帳號授權，不能宣稱實際串接成功或雲端權限已驗證。 |

## 問題、修正與重驗

初次檢查發現測試 fetch 替身的函式型別不符合瀏覽器 `fetch`，已修正；重新執行 lint、typecheck、全套測試與 build 均通過。沒有把 Google 回傳 token 或私人資料寫入測試輸出。

## 未完成項目與限制

Google Cloud 專案設定、實際帳號 OAuth、私人檔案分享狀態、Picker 開啟及既有檔案授權尚未驗證。此項需要專案擁有者設定公開值並在瀏覽器主動授權，完成後才能把 Story 09 標記「完成」並開始依賴實際 Google 連接的後續 story 驗收。Story 10–11 才實作資料結構與寫入，Story 09 建立連接後不會立即上傳訓練資料。

## 完成判定

本機實作與模擬驗證通過；實際 Google 驗收待執行，因此 Story 09 維持「待驗證」。
