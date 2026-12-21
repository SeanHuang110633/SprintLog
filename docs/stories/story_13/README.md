# Story 13：手機介面與 Cloudflare 錯誤驗收

- 狀態：待驗證（本機實作與測試已進行；Cloudflare 平台及實機驗收待完成）
- 階段：Phase 2
- 前置相依：[story_12](../story_12/README.md)
- 規格對照：SPEC §10–11；TECHSTACK §9
- 原始依據：[業務規格](../../spec.md)、[技術規格](../../techstack.md)

> 舊 Google／GitHub Pages 方案的實作與驗證保留於 [completion.md](completion.md)，屬歷史紀錄，不代表本 Story 已完成。

## 目標與交付範圍

完成「手機介面與 Cloudflare 錯誤驗收」，交付實作、測試與可重現的驗證證據。

## 實作方法

1. 整合空狀態、無課表、離線、Access 未登入、待同步、額度超限、伺服器錯誤與衝突畫面。
2. 調整手機直向、單手操作、長週期名稱、八肌群面板與編輯表單。
3. 完成 label、鍵盤、focus、狀態提示與色彩以外辨識；錯誤提供可行的重試或修復入口。
4. 整理 AC-01 至 AC-05 證據矩陣，標出尚未實測項目。

## 靜態驗證方式

遵循[共同驗證規則](../README.md#共同驗證規則)。完成實作後執行 lint、typecheck，並審查：

- [ ] 審查狀態分支、表單語意、觸控樣式、overflow 與錯誤訊息。
- [ ] 確認 UI 不再以 Google OAuth、試算表或 Picker 作現行同步入口。

## 執行驗證與驗收條件

以相關單元、整合或人工操作驗證，並執行 build；靜態檢查不能代替執行驗收。

- [ ] 執行全部單元／整合測試，iPhone Safari 與桌面 Chrome 驗證主要流程。
- [ ] 驗證斷網編輯、重整保存、Access 登入失敗、同步失敗重試與衝突操作。

## 完成與紀錄

- [ ] 前置 Story 的適用 gate 已通過。
- [ ] 實作、靜態驗證與執行驗收全部完成。
- [ ] 新 Cloudflare 驗證結果已填入 cloudflare-completion.md；既有 [completion.md](completion.md) 保留作舊方案紀錄。
- [ ] 更新本頁與 [Stories 索引](../README.md) 狀態；未通過項目不可勾選。
