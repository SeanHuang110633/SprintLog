# Story 11：手動同步與條件式 Upsert

- 狀態：待驗證（本機實作與測試已進行；Cloudflare 平台及實機驗收待完成）
- 階段：Phase 2
- 前置相依：[story_10](../story_10/README.md)
- 規格對照：SPEC §9.2、§10、AC-04；TECHSTACK §6
- 原始依據：[業務規格](../../spec.md)、[技術規格](../../techstack.md)

> 舊 Google／GitHub Pages 方案的實作與驗證保留於 [completion.md](completion.md)，屬歷史紀錄，不代表本 Story 已完成。

## 目標與交付範圍

完成「手動同步與條件式 Upsert」，交付實作、測試與可重現的驗證證據。

## 實作方法

1. 以前端已保存的快照同步 Program 與 Daily Record，鎖定同裝置重複操作。
2. 寫入附 expectedRevision；D1 條件式比較並寫入，版本不符回 409，避免兩裝置靜默覆蓋。
3. 用穩定請求 ID 或內容比對處理成功回應遺失；逐筆確認上傳的本機 revision 才標 synced。
4. 呈現待同步、同步中、成功時間、失敗與衝突；離線、額度超限與伺服器失敗保留本機紀錄。

## 靜態驗證方式

遵循[共同驗證規則](../README.md#共同驗證規則)。完成實作後執行 lint、typecheck，並審查：

- [ ] 確認不能先讀再無條件寫，所有成功標記僅在雲端確認後發生。
- [ ] 檢查 revision 比對、重試冪等、同步期間再編輯仍 dirty、finally 解鎖。

## 執行驗證與驗收條件

以相關單元、整合或人工操作驗證，並執行 build；靜態檢查不能代替執行驗收。

- [ ] 測首次、重複、歷史修改、部分失敗、回應遺失與兩裝置同時寫入。
- [ ] 測 409、401/403、429、5xx 及離線；每種失敗本機資料不遺失。

## 完成與紀錄

- [ ] 前置 Story 的適用 gate 已通過。
- [ ] 實作、靜態驗證與執行驗收全部完成。
- [ ] 新 Cloudflare 驗證結果已填入 cloudflare-completion.md；既有 [completion.md](completion.md) 保留作舊方案紀錄。
- [ ] 更新本頁與 [Stories 索引](../README.md) 狀態；未通過項目不可勾選。
