# Story 08：本機備份與 Phase 1 驗收

> 歷史 Phase 1 Story：下方已勾選項目代表當時本機功能驗收。Google 相關步驟與舊 TECHSTACK 章節引用保留作實作背景；現行 Phase 2 依 [Cloudflare Stories](../README.md)。

- 狀態：完成
- 階段：Phase 1
- 前置相依：[story_05](../story_05/README.md), [story_06](../story_06/README.md), [story_07](../story_07/README.md)
- 規格對照：SPEC §8、§12 Phase 1、AC-01–03；TECHSTACK §11
- 原始依據：[業務規格](../../spec.md)、[技術規格](../../techstack.md)

## 目標與交付範圍

完成「本機備份與 Phase 1 驗收」，交付以下實作內容與可重現的驗證證據。結果見 [完成紀錄](completion.md)。

## 實作方法

1. 定義版本化 JSON 備份格式，包含 Program、DailyRecord 與還原必要資訊，排除 OAuth token。
2. 實作匯出、匯入驗證與預覽；可只匯入不存在資料，差異項目逐筆選擇，套用前保留本機備份。
3. 跨裝置匯入不盲信 synced 標記，依本機／雲端關聯重新標記待核對狀態，避免錯認已同步。
4. 執行 Phase 1 驗收並記錄本機儲存、計算、匯入與 UI 的結果；此 gate 通過後再開發 Google 功能。

## 靜態驗證方式

遵循[共同驗證規則](../README.md#共同驗證規則)。本 story 完成後執行 `npm run lint`、`npm run typecheck`，保存退出碼與摘要；另外逐項審查：

- [x] 核對備份 schemaVersion、識別鍵、完整動作快照與輸入驗證，禁止部分資料默默丟失。
- [x] 檢查備份不包含 token、授權 header 或其他秘密；匯入不採整庫清空。
- [x] 確認 Phase 1 範圍有逐條 AC 對照，未做項目不能標記通過。

靜態審查在完成紀錄填入對應檔案與行號、判定結果；任何缺漏均須修正或記為未完成。

## 執行驗證與驗收條件

以下屬實際執行驗證，不以靜態檢查通過代替。用相關單元、整合或人工操作覆蓋；另執行 `npm run build`。

- [x] 測試匯出→新資料庫匯入的 round trip、破損 JSON、不支援版本、重複與衝突。
- [x] 執行 Phase 1 全套測試與手機操作；已載入頁面斷網仍可保存。離線冷啟動另記限制，不把尚未做的 PWA 宣稱完成。

## 完成與紀錄

- [x] 前置 story 已通過對應 gate。
- [x] 實作、靜態驗證與執行驗收完成；實體手機限制見完成紀錄。
- [x] 已填寫 [completion.md](completion.md)，附實際命令、結果、變更檔案與限制。
- [x] 更新本頁及 [stories 索引](../README.md) 狀態；未通過或未執行的項目不可勾選。
