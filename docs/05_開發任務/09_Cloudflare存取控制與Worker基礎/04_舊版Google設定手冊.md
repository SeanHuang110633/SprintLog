# Google Cloud 測試設定（Story 09）

> 歷史文件：以下為 2026-10 舊 Google 同步方案的測試設定，供資料遷移與舊完成紀錄參照。2026-11-17 起新 Story 09 改為 Cloudflare Access 與 Worker；此文件不是現行部署步驟。請勿因轉向而刪除舊試算表或清除本機資料。

此設定需由 Google Cloud 專案擁有者執行；前端只使用公開 Client ID、受限 API key 與專案編號。**不要提供或放入 Client Secret、Refresh Token 或 Service Account 金鑰。**

1. 在 [Google Cloud Console](https://console.cloud.google.com/) 建立或選擇專案，啟用 **Google Sheets API**。若要選取既有檔案，另啟用 **Google Picker API**；若專案也會直接呼叫 Drive API，再啟用該 API。
2. 在 Google Auth Platform 設定品牌、對象與授權畫面。測試模式時將實際操作的 Google 帳號列為 **Test User**，要求 `https://www.googleapis.com/auth/drive.file`。此權限只涵蓋本 App 建立或使用者透過 Picker 授權的檔案。
3. 建立 **Web application** OAuth Client ID。在 Authorized JavaScript origins 加入實際開發網址的 origin，例如 `http://localhost:5173`；若以 `127.0.0.1` 開啟，還需另外加入 `http://127.0.0.1:5173`。將來部署後再加入正式站點的 `https://網域`，不含路徑。此 Token Model 不用設定 redirect URI。
4. 在專案根目錄複製 `.env.example` 為 `.env.local`，填入 `VITE_GOOGLE_CLIENT_ID`。Vite 環境變數會進入瀏覽器打包結果，只能填公開值。重啟開發伺服器後，在「Google 試算表連接」按 **授權 Google**，接著按 **建立私人試算表**。用測試帳號在 Google Drive 確認檔名與分享權限；程式不呼叫分享 API。
5. 如需 Picker，建立 API key，將 `VITE_GOOGLE_API_KEY` 填入 `.env.local`；將同一 Cloud 專案的 **project number** 填入 `VITE_GOOGLE_APP_ID`。Key 的網站限制需涵蓋實際網站與 `https://docs.google.com/*`（Picker iframe），API 限制設為 Google Picker API；若有直接 Drive API 呼叫，再加入 Drive API。OAuth Client ID 與 App ID 必須來自同一專案。
6. 在介面按 **透過 Google Picker 選取既有試算表**，從 Picker 選一份測試檔案。App 只在 Picker 回傳 ID 後檢查檔案並存 ID。關閉 Picker 不改本機連接。測試 401、403、404 時，應仍能操作本機資料；404 不會自動新建第二份。

2026-10-25 已完成本機開發環境的實帳授權、新建私人試算表、限制共用權限檢查與 Picker 選取既有試算表。正式部署網址與其 OAuth origin／金鑰網站限制將在 Story 14 設定。建立或選取試算表只建立連接；訓練資料寫入屬 Story 10–11。

參考：[GIS Token Model](https://developers.google.com/identity/oauth2/web/guides/use-token-model)、[Sheets `spreadsheets.create`](https://developers.google.com/workspace/sheets/api/reference/rest/v4/spreadsheets/create)、[Google Picker Web](https://developers.google.com/workspace/drive/picker/guides/web-picker)。
