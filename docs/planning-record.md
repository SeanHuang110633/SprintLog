# 文件整理與 Story 規劃紀錄

> 本文件前半部記錄 2026-10-24 的原始規劃；當時尚未建立 App。現況與 Cloudflare 轉向見文末新增紀錄。

- 日期：2026-10-24（Asia/Taipei）
- 範圍：文件整理與開發規劃，未進行 App 實作。

## 已完成內容

1. 將根目錄 spec.md、techstack.md 搬到 docs，保留兩份文件之間的相對連結。
2. 更新技術文件的建議目錄結構，使文件路徑與實際 docs 結構一致。
3. 建立 docs/README.md 與 stories 索引，按相依順序規劃 14 個 stories。
4. 每個 story_xx 獨立目錄，包含實作方法、靜態驗證、執行驗收與 completion.md 待填模板。
5. 定義 Phase 1 gate、共同品質檢查、完成紀錄要求及 AC-01 至 AC-05 對照。

## 驗證結果

已使用 Python 文件結構檢查，退出碼 0：

- 33 份 Markdown 文件的本機相對連結皆指向存在的檔案。
- story_01 至 story_14 連續且各有 README.md、completion.md。
- 每份 story 均含實作方法、靜態驗證、執行驗收與完成紀錄要求。
- 所有前置相依均指向較早 story，無循環相依。
- 原根目錄兩份規格已移除並搬至 docs。

本次只驗證文件；沒有執行 App lint、typecheck、test 或 build，因專案尚未建立。

## 後續工作

依 story_01 開始實作，每完成一個 story，填寫其 completion.md 並同步更新狀態。不得將本次規劃完成解讀為功能已完成。

## 2026-11-17 Cloudflare 轉向

- 決策：保留單人、手機優先、本機優先與手動同步的產品行為；雲端改為 Cloudflare Workers + D1，Access 限制登入，使用 Wrangler 本機部署或私人 Git repo。Google Sheets 與 GitHub Pages 不再是目標方案。
- 更新 [SPEC](spec.md)、[TECHSTACK](techstack.md)、[部署文件](deployment.md)、[Stories 索引](stories/README.md)及 Story 09–14 的目標與驗收。Story 01–08 的本機成果保持完成；所有舊 completion.md 保留為歷史證據，未改寫或冒充新方案驗收。
- 原 Google 實作仍在程式碼中。Cloudflare Worker、D1、Access、遷移與正式部署尚未完成，Story 09–14 重新標為待開始。
- 遷移原則：先匯出本機 JSON 並核對舊 Google 資料，逐筆預覽與去重，完成驗證前保留原資料。

## 2026-11-17 本機實作進度

- 已建立 Worker API、D1 migration、前端 Cloudflare 同步與還原，以及舊 Google 只讀遷移入口。資料庫 revision、重試冪等與未授權拒絕有本機測試。
- lint、typecheck、完整測試與 build 已通過；本機瀏覽器確認新介面可載入。正式 Cloudflare 帳號、D1、Access 與 iPhone Safari 尚未驗收。
- npm registry 在此執行環境無法取得 Wrangler，因此尚未進行 Wrangler 本機模擬或正式部署；詳見 [部署文件](deployment.md)。
