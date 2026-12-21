# Story 14：Cloudflare 部署與交付

- 狀態：進行中（本機 wrangler.jsonc 與部署文件已準備；正式權限與部署待完成）
- 階段：Phase 2
- 前置相依：[story_13](../story_13/README.md)
- 規格對照：SPEC AC-05；TECHSTACK §8–9
- 原始依據：[業務規格](../../spec.md)、[技術規格](../../techstack.md)

> 舊 Google／GitHub Pages 方案的實作與驗證保留於 [completion.md](completion.md)，屬歷史紀錄，不代表本 Story 已完成。

## 目標與交付範圍

完成「Cloudflare 部署與交付」，交付實作、測試與可重現的驗證證據。

## 實作方法

1. 以 Wrangler 建立 Worker Static Assets、D1 binding 與版本化 migration；Vite base 使用 /。
2. 設定 Access 只允許核准 email，正式與預覽網址均受保護；可本機直接部署或連接私人 Git repo。
3. 整理部署、資料匯出、還原、額度與安全操作文件；不提交秘密或個人紀錄。
4. 完成所有 Story 與 AC 證據索引；標示 Phase 3 的歷史分析與 PWA。

## 靜態驗證方式

遵循[共同驗證規則](../README.md#共同驗證規則)。完成實作後執行 lint、typecheck，並審查：

- [ ] 檢查 Worker 設定、D1 binding、migration、資產與 API 路由；掃描意外秘密但不輸出秘密值。
- [ ] 檢查全部文件連結、狀態及歷史 completion.md 標記；未部署不得標完成。

## 執行驗證與驗收條件

以相關單元、整合或人工操作驗證，並執行 build；靜態檢查不能代替執行驗收。

- [ ] 執行乾淨安裝與完整品質 gate，驗證正式網址的資產、SPA 重整、Access 與 API。
- [ ] 以虛構資料執行匯入→記錄→同步→新裝置還原，記錄部署網址、驗收結果與已知限制。

## 完成與紀錄

- [ ] 前置 Story 的適用 gate 已通過。
- [ ] 實作、靜態驗證與執行驗收全部完成。
- [ ] 新 Cloudflare 驗證結果已填入 cloudflare-completion.md；既有 [completion.md](completion.md) 保留作舊方案紀錄。
- [ ] 更新本頁與 [Stories 索引](../README.md) 狀態；未通過項目不可勾選。
