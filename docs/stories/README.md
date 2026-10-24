# 開發 Stories

以單人、手機優先、本機優先與手動 Sheets 同步為範圍。每個 story 獨立一個資料夾，內含實作與驗證規格 `README.md`、完成紀錄 `completion.md`。目前只有規劃，全部尚未實作。

## 開發順序

按照編號與前置相依執行。story_01–08 為 Phase 1，story_08 驗收通過後才能開始 Google 串接；story_09–14 完成 Phase 2 與交付。Phase 3 不納入本輪 stories。

| Story | 範圍 | Phase | 前置 story | 狀態 |
|---|---|---|---|---|
| [story_01](story_01/README.md) | 專案骨架與品質檢查 | 1 | — | 完成 |
| [story_02](story_02/README.md) | 課表資料模型與 JSON 驗證 | 1 | 01 | 待開始 |
| [story_03](story_03/README.md) | 日期與訓練量計算 | 1 | 02 | 待開始 |
| [story_04](story_04/README.md) | 本機資料庫與每日紀錄服務 | 1 | 02, 03 | 待開始 |
| [story_05](story_05/README.md) | 課表匯入與週期管理 | 1 | 02, 03, 04 | 待開始 |
| [story_06](story_06/README.md) | 每日課表操作與當日編輯 | 1 | 04, 05 | 待開始 |
| [story_07](story_07/README.md) | 每週八肌群進度與首頁整合 | 1 | 03, 06 | 待開始 |
| [story_08](story_08/README.md) | 本機備份與 Phase 1 驗收 | 1 | 05, 06, 07 | 待開始 |
| [story_09](story_09/README.md) | Google 授權與試算表連接 | 2 | 08 | 待開始 |
| [story_10](story_10/README.md) | Sheets 結構與資料投影 | 2 | 09 | 待開始 |
| [story_11](story_11/README.md) | 手動同步與可重試 Upsert | 2 | 10 | 待開始 |
| [story_12](story_12/README.md) | 雲端還原與衝突解決 | 2 | 11 | 待開始 |
| [story_13](story_13/README.md) | 手機介面與完整錯誤狀態驗收 | 2 | 12 | 待開始 |
| [story_14](story_14/README.md) | GitHub Pages 部署與交付 | 2 | 13 | 待開始 |

## 共同驗證規則

1. **靜態驗證**：執行 `npm run lint`、`npm run typecheck`；依各 story 清單審查程式、設定與資料流，留下檔案／行號和判定理由。工具警告也需記錄處置。
2. **建置驗證**：執行 `npm run build` 檢查編譯與打包結果；建置成功不等於瀏覽器、OAuth 或同步功能正確。
3. **執行驗證**：以 `npm run test -- <實際測試路徑>` 執行相關非 watch 測試，並做 story 要求的人工驗收。測試與瀏覽器操作不歸類為靜態驗證。
4. **階段 gate**：story_08、story_13、story_14 執行完整 `npm run test`，加 lint、typecheck、build。新變更或未解風險才擴大重跑。
5. **環境尚未建立**：目前沒有 package.json，以上為 story_01 必須建立的命令契約；不得聲稱命令已存在或已通過。Google 與實機條件不足時，標示待驗證／阻塞。
6. **證據與狀態**：狀態採待開始、進行中、待驗證、阻塞、完成；每項檢查記錄日期、命令／步驟、環境、退出碼或結果及摘要。不把未執行當成通過。
7. **完成規則**：實作、靜態與執行驗收都通過，填妥 completion.md，再同步更新 story README 與本索引。若範圍變更，記下原因及替代 story，不可直接略過必要驗收。
8. **資料保護**：驗證使用虛構訓練資料；不將 token、授權 header、私人紀錄或憑證貼入任何文件與測試輸出。

## 需求追蹤

| SPEC 驗收條件 | 主要 stories |
|---|---|
| AC-01 課表導入 | 02、05、08 |
| AC-02 週組數 | 03、07、08 |
| AC-03 當日編輯與日期切換 | 04、06、08 |
| AC-04 Google 同步 | 09、10、11、12 |
| AC-05 基本安全與部署 | 01、08、09、13、14 |

story_13 彙整全體 AC 證據，story_14 驗證部署與交付。首次頁面載入後的離線資料操作與離線冷啟動分開驗收，後者的 PWA 擴充仍屬 Phase 3。
