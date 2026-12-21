# Story 10：D1 schema 與資料 API

- 狀態：待驗證（本機實作與測試已進行；Cloudflare 平台及實機驗收待完成）
- 階段：Phase 2
- 前置相依：[story_09](../story_09/README.md)
- 規格對照：SPEC §9.1；TECHSTACK §4–5
- 原始依據：[業務規格](../../spec.md)、[技術規格](../../techstack.md)

> 舊 Google／GitHub Pages 方案的實作與驗證保留於 [completion.md](completion.md)，屬歷史紀錄，不代表本 Story 已完成。

## 目標與交付範圍

完成「D1 schema 與資料 API」，交付實作、測試與可重現的驗證證據。

## 實作方法

1. 建立版本化 D1 migration：programs 與 daily_records，按 user_id + 穩定業務鍵唯一定位。
2. 建立 Program／Daily Record 的讀取與條件式寫入 API；驗證 JSON schema、大小與原定課表不可變條件。
3. 以 Access 身分限定每個 SQL 查詢，使用參數化 SQL；明確回報 400、401/403、404、409、429、5xx。
4. 清楚區分伺服器 revision 與本機 localRevision；更名週期不建立重複資料。

## 靜態驗證方式

遵循[共同驗證規則](../README.md#共同驗證規則)。完成實作後執行 lint、typecheck，並審查：

- [ ] 審查唯一鍵、索引、migration、身分隔離、SQL 條件與資料大小限制。
- [ ] 審查 API 不直接公開 D1 binding 或回傳其他使用者資料。

## 執行驗證與驗收條件

以相關單元、整合或人工操作驗證，並執行 build；靜態檢查不能代替執行驗收。

- [ ] 在本機 D1 測新建、讀取、更新、重複鍵、壞資料、跨使用者隔離與 migration。
- [ ] 驗證更名不改 programId、相同 programId 不同原定課表有明確處理。

## 完成與紀錄

- [ ] 前置 Story 的適用 gate 已通過。
- [ ] 實作、靜態驗證與執行驗收全部完成。
- [ ] 新 Cloudflare 驗證結果已填入 cloudflare-completion.md；既有 [completion.md](completion.md) 保留作舊方案紀錄。
- [ ] 更新本頁與 [Stories 索引](../README.md) 狀態；未通過項目不可勾選。
