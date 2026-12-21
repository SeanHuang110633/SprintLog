# Story 02：課表資料模型與 JSON 驗證

> 歷史 Phase 1 Story：本機功能與已勾選驗收保留有效；雲端與部署的現行目標依 [Cloudflare Stories](../README.md)及[TECHSTACK 2.0](../../techstack.md)。

- 狀態：完成
- 階段：Phase 1
- 前置相依：[story_01](../story_01/README.md)
- 規格對照：SPEC §2–5、AC-01；TECHSTACK §4
- 原始依據：[業務規格](../../spec.md)、[技術規格](../../techstack.md)

## 目標與交付範圍

完成「課表資料模型與 JSON 驗證」，交付以下實作內容與可重現的驗證證據。本 story 不代表現在已實作。

## 實作方法

1. 建立 Program、PlannedSession、SetGroup、MuscleGroup 與 DailyRecord 型別；以 Zod 做執行期驗證。
2. 驗證真實日曆日期、週期範圍、ID 唯一性、非空名稱、固定八肌群、有限非負重量及正整數次數／組數。
3. 建立無碰撞的 instanceId 編碼，例如 JSON.stringify([sessionId, exerciseId])。
4. 建立課表內容比較／hash 的正規化規則；將不可變課表內容與可編輯 name、goal 分開，避免更名造成誤判；記錄此規則。
5. 定義錯誤回傳為欄位路徑與原因，不接受部分成功或未知 schemaVersion。

## 靜態驗證方式

遵循[共同驗證規則](../README.md#共同驗證規則)。本 story 完成後執行 `npm run lint`、`npm run typecheck`，保存退出碼與摘要；另外逐項審查：

- [x] 核對每個 SPEC §5.2 欄位都有 schema 規則，TypeScript 型別不能取代解析。
- [x] 檢查 Program 的 sessions 更新入口被限制，ID 不能靠名稱或直接字串相加產生。
- [x] 確認錯誤保留完整陣列索引路徑，沒有以 any 或型別斷言繞過驗證。

靜態審查在完成紀錄填入對應檔案與行號、判定結果；任何缺漏均須修正或記為未完成。

## 執行驗證與驗收條件

以下屬實際執行驗證，不以靜態檢查通過代替。用相關單元、整合或人工操作覆蓋；另執行 `npm run build`。

- [x] 測試合法 JSON、閏日、非法日期、日期越界、重複 ID、缺肌群、負數與無限重量。
- [x] 測試相同課表內容比較穩定、不同 ID tuple 不碰撞；名稱變更不改課表內容識別。

## 完成與紀錄

- [x] 前置 story 已通過對應 gate。
- [x] 實作、靜態驗證與執行驗收全部完成。
- [x] 已填寫 [completion.md](completion.md)，附實際命令、結果、變更檔案與限制。
- [x] 更新本頁及 [stories 索引](../README.md) 狀態；未通過或未執行的項目不可勾選。
