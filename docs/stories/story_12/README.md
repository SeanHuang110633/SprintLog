# Story 12：雲端還原與舊資料遷移

- 狀態：待驗證（本機實作與測試已進行；Cloudflare 平台及實機驗收待完成）
- 階段：Phase 2
- 前置相依：[story_11](../story_11/README.md)
- 規格對照：SPEC §9.3、AC-04；TECHSTACK §7
- 原始依據：[業務規格](../../spec.md)、[技術規格](../../techstack.md)

> 舊 Google／GitHub Pages 方案的實作與驗證保留於 [completion.md](completion.md)，屬歷史紀錄，不代表本 Story 已完成。

## 目標與交付範圍

完成「雲端還原與舊資料遷移」，交付實作、測試與可重現的驗證證據。

## 實作方法

1. 新裝置登入後從 D1 讀取 Program 與 Daily Record，驗證 schema 後建立差異預覽。
2. 只匯入不存在項目，衝突逐筆選採用雲端或保留本機；採用前保留本機快照。
3. 建立現有本機 JSON 與舊 Google Sheets 資料遷移流程，按 programId + date 去重、核對數量與內容。
4. 遷移確認前保留 IndexedDB 與舊 Google Sheet；不在新同步 UI 繼續要求 Google OAuth／Picker。

## 靜態驗證方式

遵循[共同驗證規則](../README.md#共同驗證規則)。完成實作後執行 lint、typecheck，並審查：

- [ ] 檢查還原與遷移必經驗證、預覽及明確選擇，無靜默 last-write-wins。
- [ ] 確認 Program 原定課表差異不能被 Daily Record 衝突選項覆寫。

## 執行驗證與驗收條件

以相關單元、整合或人工操作驗證，並執行 build；靜態檢查不能代替執行驗收。

- [ ] 測新裝置還原、只補缺項、雙向衝突、損壞／舊版本資料、舊 Google 資料缺漏。
- [ ] 以虛構資料實測遷移並比對筆數、主鍵及抽樣內容；確認原來源仍可回復。

## 完成與紀錄

- [ ] 前置 Story 的適用 gate 已通過。
- [ ] 實作、靜態驗證與執行驗收全部完成。
- [ ] 新 Cloudflare 驗證結果已填入 cloudflare-completion.md；既有 [completion.md](completion.md) 保留作舊方案紀錄。
- [ ] 更新本頁與 [Stories 索引](../README.md) 狀態；未通過項目不可勾選。
