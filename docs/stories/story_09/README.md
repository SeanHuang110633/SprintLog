# Story 09：Google 授權與試算表連接

- 狀態：待驗證（本機實作與模擬檢查已完成；Google 實帳授權待執行）
- 階段：Phase 2
- 前置相依：[story_08](../story_08/README.md)
- 規格對照：SPEC §9.1、§9.4、AC-04–05；TECHSTACK §7
- 原始依據：[業務規格](../../spec.md)、[技術規格](../../techstack.md)

## 目標與交付範圍

完成「Google 授權與試算表連接」，交付以下實作內容與可重現的驗證證據。實際 Google Cloud 設定參見 [google-setup.md](google-setup.md)。

## 實作方法

1. 使用 GIS Token Model，由使用者點擊觸發授權；預設 drive.file scope，token 只保存在記憶體。
2. 建立 Google API adapter、連接狀態與錯誤分類，401 引導重新授權，403、404 明確呈現原因。
3. 首次連接建立私人「重練訓練紀錄」試算表並保存 ID；既有非 App 檔案必須經 Picker 明確選取授權。
4. 設定公開 Client ID、開發／正式 origins；若 Picker 需要 API key，設定 referrer 與 API 限制並記錄設定步驟。

## 靜態驗證方式

遵循[共同驗證規則](../README.md#共同驗證規則)。本 story 完成後執行 `npm run lint`、`npm run typecheck`，保存退出碼與摘要；另外逐項審查：

- [x] 檢查沒有 Client Secret、Refresh Token、Service Account；token 不進儲存、URL、日誌與備份。
- [x] 確認 scope 預設 drive.file，不能以知道檔名或 ID 取代 Picker 授權。
- [x] 檢查 404 不自動新建另一份試算表；Google 功能不阻擋本機使用。

靜態審查在完成紀錄填入對應檔案與行號、判定結果；任何缺漏均須修正或記為未完成。

## 執行驗證與驗收條件

以下屬實際執行驗證，不以靜態檢查通過代替。用相關單元、整合或人工操作覆蓋；另執行 `npm run build`。

- [x] Mock 授權成功、取消、token 逾期、403、404；確認本機資料不受影響。
- [ ] 以測試帳號驗證建立私人檔案與 Picker 選取；若缺 Google 設定，列為待驗證，不宣稱串接完成。

## 完成與紀錄

- [x] 前置 story 已通過對應 gate。
- [ ] 實作、靜態驗證與執行驗收全部完成。
- [x] 已填寫 [completion.md](completion.md)，附實際命令、結果、變更檔案與限制。
- [ ] 更新本頁及 [stories 索引](../README.md) 狀態；未通過或未執行的項目不可勾選。
