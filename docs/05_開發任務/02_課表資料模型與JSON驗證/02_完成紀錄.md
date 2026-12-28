# Story 02 完成紀錄：課表資料模型與 JSON 驗證

- 狀態：完成
- 開始日期：2026-10-24（Asia/Taipei）
- 完成日期：2026-10-24（Asia/Taipei）
- 實作者：Codex
- Commit／PR：本機提交（雜湊見 Git 紀錄）；尚無遠端 PR

## 實作結果與變更檔案

- 在 [types.ts](../../../src/domain/types.ts) 定義 Program、Session、動作、每日紀錄、八肌群與同步狀態；所有 Program 巢狀資料以 TypeScript `readonly` 表示。
- 在 [dateOnly.ts](../../../src/domain/dateOnly.ts) 直接驗證 YYYY-MM-DD 與格里曆日期，不透過 UTC 解析推算日曆日。
- 在 [schemas.ts](../../../src/domain/schemas.ts) 建立 Zod 課表驗證、`validateProgram(unknown)` 與 `parseProgramJson(string)`。驗證失敗只回傳錯誤，沒有部分 Program；錯誤以 `$.sessions[0].exercises[1].primaryMuscle` 等完整路徑定位。未知欄位也定位到該欄位本身。
- 在 [programs.ts](../../../src/domain/programs.ts) 建立以 JSON tuple 編碼的動作實例 ID、受控 name／goal 更新、課表內容簽章與匯入比對。簽章保留課表陣列順序與固定欄位順序，排除可編輯的 name／goal；這是用於精確比較的序列化字串，並非密碼學雜湊。相同 ID 且課表相同為 `duplicate`，相同 ID 但課表不同為 `conflict`。
- 在 [schemas.test.ts](../../../src/domain/schemas.test.ts) 加入規格邊界測試；目前尚未將匯入介面接上 UI，該工作屬 Story 05。

## 靜態驗證紀錄

| 項目／命令 | 檔案與行號或執行環境 | 結果／退出碼 | 證據摘要 |
|---|---|---|---|
| `npm run lint` | Node 24.22.1、本機專案 | 通過／0 | ESLint 無錯誤與警告。 |
| `npm run typecheck` | 同上 | 通過／0 | TypeScript strict 型別檢查通過。 |
| SPEC §5.2 全欄位對照 | `src/domain/schemas.ts:6-80` | 通過 | schemaVersion、ID、名稱、日期、sessions、動作、肌群、組別、次數及重量皆有執行期規則；重複 ID 與日期範圍在 superRefine 檢查。 |
| 課表唯讀與穩定 ID | `src/domain/types.ts:15-44`、`src/domain/programs.ts:4-13` | 通過 | Program 及其巢狀陣列採 readonly；更新 helper 只接受 name／goal；實例 ID 使用具邊界的 JSON tuple。 |
| 精確錯誤路徑 | `src/domain/schemas.ts:82-115` | 通過 | 陣列索引保留；未知欄位展開為完整路徑；未使用 `any` 或型別斷言繞過驗證。 |
| 課表內容正規化 | `src/domain/programs.ts:15-50` | 通過 | 固定物件欄位順序、保留 session／exercise／group 陣列順序、排除 name／goal；以完整字串比較避免短 hash 碰撞。 |

## 執行驗證紀錄

| 測試／操作 | 實際命令或步驟 | 結果／退出碼 | 證據摘要 |
|---|---|---|---|
| JSON 與 schema 驗證 | `npm run test` | 通過／0 | 2 個測試檔、共 12 個測試通過；涵蓋合法課表、閏日／世紀年、非法日期、週期越界、重複 ID、缺肌群、負組數、無限重量、未知欄位、格式錯誤。 |
| 身分與內容比對 | `npm run test` | 通過／0 | tuple 歧義不碰撞；更名不改內容簽章；新週期／重複／衝突正確區分；陣列順序差異視為內容差異。 |
| 正式建置 | `npm run build` | 通過／0 | TypeScript 與 Vite 建置成功。 |
| 人工操作 | 本 story 沒有新增 UI 入口 | 不適用 | 匯入操作介面由 Story 05 實作並驗收。 |

## 問題、修正與重驗

靜態審查發現 Zod 對未知欄位原先只回報物件根路徑；已改為逐一展開未知鍵的完整欄位路徑，加入巢狀欄位測試後重新執行 lint、typecheck、test、build，全部通過。

## 未完成項目與限制

- Program 的 readonly 是 TypeScript 編譯期約束，持久化層應繼續透過受控 service 更新，不直接改寫原課表；Story 04–05 處理資料保存與匯入流程。
- 內容簽章目前是完整序列化字串。若 Story 04 的資料庫欄位需儲存固定長度 hash，可對此簽章再取 SHA-256，不能以短、可能碰撞的 hash 取代精確比對。

## 完成判定

通過。Story 02 的型別、執行期 schema、日曆驗證、實例 ID、內容比較、靜態檢查與測試均完成；後續 UI／儲存整合依各自 story 驗收。
