# Story 01：專案骨架與品質檢查

> 歷史 Phase 1 Story：下方已勾選項目代表當時實作驗收；Google 相關分層與舊 TECHSTACK 章節引用不屬於現行 Cloudflare 目標。

- 狀態：完成
- 階段：Phase 1
- 前置相依：無
- 規格對照：SPEC §10、AC-05；TECHSTACK §1–3、§9–11
- 原始依據：[業務規格](../../spec.md)、[技術規格](../../techstack.md)

## 目標與交付範圍

完成「專案骨架與品質檢查」，交付以下實作內容與可重現的驗證證據。本 story 不代表現在已實作。

## 實作方法

1. 建立 React + Vite + strict TypeScript、Tailwind CSS、lucide-react；加入 idb、Zod 與測試工具，提交 lockfile。
2. 建立 app、components、features、domain、db、integrations/google 分層；先提供繁體中文空白首頁與手機版布局。
3. 設定 lint、typecheck、test（非 watch）、build scripts；鎖定 Node LTS major，建立 .env.example 與 .gitignore。
4. 建立 Vitest、React Testing Library、fake-indexeddb 測試環境；用虛構 fixture，禁止放私人紀錄。

## 靜態驗證方式

遵循[共同驗證規則](../README.md#共同驗證規則)。本 story 完成後執行 `npm run lint`、`npm run typecheck`，保存退出碼與摘要；另外逐項審查：

- [x] 檢查 tsconfig 啟用 strict，package scripts 可對應實際工具，lockfile 與套件清單一致。
- [x] 確認 .gitignore 排除 .env、node_modules、dist、coverage；前端設定只有公開 Client ID。
- [x] 檢查元件沒有直接呼叫 IndexedDB 或 Google API；尚未實作的功能不顯示成功狀態。

靜態審查在完成紀錄填入對應檔案與行號、判定結果；任何缺漏均須修正或記為未完成。

## 執行驗證與驗收條件

以下屬實際執行驗證，不以靜態檢查通過代替。用相關單元、整合或人工操作覆蓋；另執行 `npm run build`。

- [x] 執行 lint、typecheck、build；執行首頁 smoke test。
- [x] 啟動開發頁面，確認空狀態、繁體中文與窄螢幕不橫向溢出。

## 完成與紀錄

- [x] 前置 story 已通過對應 gate（本 story 無前置相依）。
- [x] 實作、靜態驗證與執行驗收全部完成。
- [x] 已填寫 [completion.md](completion.md)，附實際命令、結果、變更檔案與限制。
- [x] 更新本頁及 [stories 索引](../README.md) 狀態；未通過或未執行的項目不可勾選。
