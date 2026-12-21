# Story 04：本機資料庫與每日紀錄服務

> 歷史 Phase 1 Story：本機功能與已勾選驗收保留有效；雲端與部署的現行目標依 [Cloudflare Stories](../README.md)及[TECHSTACK 2.0](../../techstack.md)。

- 狀態：完成
- 階段：Phase 1
- 前置相依：[story_02](../story_02/README.md), [story_03](../story_03/README.md)
- 規格對照：SPEC §6、§8、AC-03；TECHSTACK §4–5
- 原始依據：[業務規格](../../spec.md)、[技術規格](../../techstack.md)

## 目標與交付範圍

完成「本機資料庫與每日紀錄服務」，交付以下實作內容與可重現的驗證證據。實作與驗證結果見 [完成紀錄](completion.md)。

## 實作方法

1. 建立 IndexedDB programs、dailyRecords、syncMetadata、settings stores 與逐版 migration；主鍵遵循 TECHSTACK。
2. 新增 repository 與每日更新 service；首次查看僅生成投影，首次修改才建立獨立動作快照。
3. 更新採 transaction，成功後才回報已保存；每次修改增加 localRevision、更新 updatedAt 並標記 dirty。
4. 完成、取消、當日覆寫與 removedFromDay 都更新 DailyRecord；取消完成保留 actualGroups。
5. 讓 UI 透過統一 service／hook 讀取資料，保存失敗時呈現錯誤並保留可重試的輸入。

## 靜態驗證方式

遵循[共同驗證規則](../README.md#共同驗證規則)。本 story 完成後執行 `npm run lint`、`npm run typecheck`，保存退出碼與摘要；另外逐項審查：

- [x] 逐一核對 store key、索引與 migration，禁止用清庫替代升級。
- [x] 檢查 DailyRecord 深層資料不共用可變 Program 物件；沒有改寫 sessions 的路徑。
- [x] 確認本機保存與同步狀態更新同樣受 revision 規則管理；沒有保存前就顯示成功。

靜態審查在完成紀錄填入對應檔案與行號、判定結果；任何缺漏均須修正或記為未完成。

## 執行驗證與驗收條件

以下屬實際執行驗證，不以靜態檢查通過代替。用相關單元、整合或人工操作覆蓋；另執行 `npm run build`。

- [x] 使用 fake-indexeddb 測新增、修改、讀回、升級、transaction 失敗與紀錄隔離。
- [x] 測試取消完成保留編輯、刷新讀回、匯入新週期不刪舊資料；零實際組數不能完成。

## 完成與紀錄

- [x] 前置 story 已通過對應 gate。
- [x] 資料層實作、靜態驗證與執行驗收完成；實際畫面接入由 Story 06 驗證。
- [x] 已填寫 [completion.md](completion.md)，附實際命令、結果、變更檔案與限制。
- [x] 更新本頁及 [stories 索引](../README.md) 狀態；未通過或未執行的項目不可勾選。
