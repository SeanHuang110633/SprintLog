# Story 03 完成紀錄：日期與訓練量計算

- 狀態：完成
- 開始日期：2026-10-24（Asia/Taipei）
- 完成日期：2026-10-24（Asia/Taipei）
- 實作者：Codex
- Commit／PR：本機提交（雜湊見 Git 紀錄）；尚無遠端 PR

## 實作結果與變更檔案

- 在 [dateOnly.ts](../../../src/domain/dateOnly.ts) 加入指定時間點轉台北日期、日曆日加減、週一至週日範圍及含首尾的日期比較。日期運算先拆解年月日，以 UTC 日曆欄位運算，不將 `YYYY-MM-DD` 字串當 UTC 時間點解析。呼叫端提供時間點，domain 不讀取目前時間。
- 在 [progress.ts](../../../src/domain/progress.ts) 分別由原 Program 計算八肌群原定組數、由所選 Program 的完成每日紀錄計算實際組數。`achievementRate` 是比值，`1` 代表 100%；無目標時為 `null`，條狀圖比例最多為 `1`，實際達成率可超過 `1`。
- 在 [volume.ts](../../../src/domain/volume.ts) 計算已完成、未移除動作的 `weightKg × reps × sets`。無法計算回傳 `null`，供 UI 顯示 N/A；有效的 0kg 訓練回傳 0，是否完成仍由完成組數判斷。
- 在 [exerciseSummary.ts](../../../src/domain/exerciseSummary.ts) 依單日 `exerciseKey` 合併組數、總次數與負荷，同時保留每個原始動作實例及 `source`，讓後續 Sheets 投影不失去原始紀錄。
- 在 [progress.test.ts](../../../src/domain/progress.test.ts) 加入實際業務規則測試。本 story 沒有修改首頁 UI；週進度介面屬 Story 07。

## 靜態驗證紀錄

| 項目／命令 | 檔案與行號或執行環境 | 結果／退出碼 | 證據摘要 |
|---|---|---|---|
| `npm run lint` | Node 24.22.1、本機專案 | 通過／0 | ESLint 無錯誤與警告。 |
| `npm run typecheck` | 同上 | 通過／0 | TypeScript strict 型別檢查通過。 |
| 純函式資料流 | `src/domain/progress.ts:23-72`、`src/domain/volume.ts:15-46`、`src/domain/exerciseSummary.ts:12-49` | 通過 | 所有計算由參數取得 Program、DailyRecords、週範圍；無 `Date.now`、React、IndexedDB、localStorage 或全域 UI 狀態。 |
| 原定／實際來源隔離 | `src/domain/progress.ts:23-50` | 通過 | 原定只走 `program.sessions`；完成只走同 Program、週內且週期內的 DailyRecords 與 `completed && !removedFromDay` 動作。 |
| 時區與零目標 | `src/domain/dateOnly.ts:28-77`、`src/domain/progress.ts:53-70` | 通過 | 台北日期透過 `Intl` 時區格式化；`YYYY-MM-DD` 以年月日構造日曆，不用字串 UTC 解析；除法前對 0 目標回傳 `null`。 |
| 程式差異檢查 | `git diff --check` | 通過／0 | 沒有空白與 patch 格式錯誤。 |

## 執行驗證紀錄

| 測試／操作 | 實際命令或步驟 | 結果／退出碼 | 證據摘要 |
|---|---|---|---|
| 全部測試 | `npm run test` | 通過／0 | 3 個測試檔、24 個測試通過，包含本 story 新增的日期、週統計與負荷案例。 |
| 參考序列 | `src/domain/progress.test.ts` | 通過 | 0/7 → 4/7 → 3/7 → 0/7 → 3/7 → 8/7；最後達成率 `8/7 ≈ 114.3%`，條狀比例封頂 `1`。 |
| 日期與範圍 | `src/domain/progress.test.ts` | 通過 | 台北午夜邊界、跨月／跨年週、閏日、週期只有數日、首尾包含、超出週期與無課表週。 |
| 進度與負荷 | `src/domain/progress.test.ts` | 通過 | 改肌群、移除動作、自訂動作、其他週期排除、0kg 有效訓練、N/A、多重量組別 `2300kg`、同 key 不同實例保留。 |
| 正式建置 | `npm run build` | 通過／0 | TypeScript 與 Vite 正式建置成功。 |
| 瀏覽器操作 | 本 story 無新 UI 入口 | 不適用 | Story 06–07 會接上每日編輯與週進度畫面。 |

## 問題、修正與重驗

靜態檢查時發現極大日期位移可讓 JavaScript Date 失效；已加入有限時間檢查與回歸測試。也補上跨年短週期與完成動作缺組別時的 N/A 測試；修正後重新執行 lint、typecheck、test、build，全部通過。

## 未完成項目與限制

- 每日紀錄的合法性與保存由 Story 04 建立；此處的計算函式以符合資料模型的 Program／DailyRecord 為輸入。
- `null` 代表無目標或無法計算，實際 UI 顯示「—」或「N/A」將由 Story 07／10 接入時驗證。

## 完成判定

通過。Story 03 所需的日期、八肌群組數、達成率、負荷量與單日同種類彙總皆有純函式與邊界測試，靜態檢查、全部測試及建置通過。
