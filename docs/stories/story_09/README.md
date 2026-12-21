# Story 09：Cloudflare Access 與 Worker 基礎

- 狀態：待驗證（本機實作與測試已進行；Cloudflare 平台及實機驗收待完成）
- 階段：Phase 2
- 前置相依：[story_08](../story_08/README.md)
- 規格對照：SPEC §9.1、AC-04–05；TECHSTACK §5、§8
- 原始依據：[業務規格](../../spec.md)、[技術規格](../../techstack.md)

> 舊 Google／GitHub Pages 方案的實作與驗證保留於 [completion.md](completion.md)，屬歷史紀錄，不代表本 Story 已完成。

## 目標與交付範圍

完成「Cloudflare Access 與 Worker 基礎」，交付實作、測試與可重現的驗證證據。

## 實作方法

1. 建立 Worker 入口與 Static Assets 設定，同一來源提供網站與 /api/*；設定 SPA fallback。
2. 設定 Cloudflare Access 只允許指定 email，保護正式與預覽網址；Worker API 驗證 Access 身分，未授權一律拒絕。
3. 建立本機 Worker 測試環境及安全回應；前端不包含 D1 憑證、Cloudflare API token 或私人資料。
4. 保留舊 Google 模組供遷移；新介面不得誤顯示 Google 為現行雲端。

## 靜態驗證方式

遵循[共同驗證規則](../README.md#共同驗證規則)。完成實作後執行 lint、typecheck，並審查：

- [ ] 檢查所有 /api/* 路徑都需身分驗證，資料歸屬不從瀏覽器傳入的 userId 決定。
- [ ] 檢查 Origin、方法、Content-Type、快取與日誌處理，靜態資產不包含私人資料。

## 執行驗證與驗收條件

以相關單元、整合或人工操作驗證，並執行 build；靜態檢查不能代替執行驗收。

- [ ] 測試未授權拒絕、核准／非核准使用者、API 與 SPA 路由。
- [ ] 在測試部署確認 Access 保護正式及預覽網址；未實際驗證前保持待驗證。

## 完成與紀錄

- [ ] 前置 Story 的適用 gate 已通過。
- [ ] 實作、靜態驗證與執行驗收全部完成。
- [ ] 新 Cloudflare 驗證結果已填入 cloudflare-completion.md；既有 [completion.md](completion.md) 保留作舊方案紀錄。
- [ ] 更新本頁與 [Stories 索引](../README.md) 狀態；未通過項目不可勾選。
