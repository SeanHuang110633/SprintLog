# SprintLog — 技術架構與技術棧（TECHSTACK）

> 版本：2.0（Cloudflare 轉向目標）
> 日期：2026-11-17（Asia/Taipei）
> 對應：[業務規格](spec.md)
> 狀態：本機 Worker／D1 API、同步與還原已實作；Access、正式 D1 與部署待配置和驗證。現有 Google 程式碼只供舊資料遷移，completion.md 為舊方案紀錄。

## 1. 技術選擇

維持 React + Vite + TypeScript、IndexedDB 本機優先操作，將雲端改為 Cloudflare Workers API + D1。同一個 Worker 的 Static Assets 提供網站，Cloudflare Access 限制只有核准的使用者能開啟網站和呼叫 API。使用 Wrangler 從本機部署；也可連接私人 GitHub repo 自動部署。程式碼無須公開。

| 層級 | 技術 | 用途 |
|---|---|---|
| 前端 | React、Vite、TypeScript、Tailwind CSS | 手機優先介面 |
| 本機資料 | IndexedDB + idb | 即時保存、待同步、備份快照 |
| 驗證與計算 | Zod、domain 純函式 | 資料驗證與訓練量重算 |
| 網站與 API | Cloudflare Workers + Static Assets | 同一來源提供 dist/ 與 /api/* |
| 雲端資料 | Cloudflare D1（SQLite） | Program、Daily Record、伺服器修訂版本 |
| 存取控制 | Cloudflare Access | 只允許指定 email；Worker 取得已驗證身分 |
| 部署 | Wrangler；可選私人 Git 整合 | 不依賴 GitHub Pages 或公開 repo |

## 2. 架構與資料責任

```text
瀏覽器 React UI → IndexedDB（即時保存；斷網可繼續編輯）
                     │ 手動同步／還原
                     ▼
              Cloudflare Access
                     ▼
         Worker /api/* → D1（私有資料）

同一 Worker 的 Static Assets 提供 HTML/CSS/JS。
```

- Program 的原定 session 是預計量來源；Daily Record 是當日實際結果。週統計每次重算，不另存累計值。
- 本機保存成功才顯示「已儲存」；雲端確認成功且本機修訂版本相符才顯示「已同步」。
- D1 是跨裝置主副本，IndexedDB 是本機工作副本。資料衝突需明確解決。
- 已開啟頁面可斷網操作；離線冷啟動仍屬後續 PWA 範圍。

## 3. 專案模組邊界

現有 src/domain/、src/db/、src/features/programs/、src/features/training/、src/features/backup/ 保留。新的 src/features/cloud/ 處理 API、同步與還原；worker/ 提供 API，migrations/ 保存 D1 schema。React 元件不直接執行 SQL。舊 src/features/sync/ 的 Google 模組只供試算表資料讀取與本機遷移，遷移完成後可移除。

## 4. 資料模型

沿用 [SPEC §2、§5、§8](spec.md) 的 Program、DailyRecord、programId、date、localRevision。D1 至少包含：

| 表 | 主鍵／欄位 | 用途 |
|---|---|---|
| programs | user_id + program_id；program_json、program_hash、revision、updated_at | 原定課表與受控 metadata |
| daily_records | user_id + program_id + date；record_json、revision、updated_at | 每日完整原始紀錄 |

user_id 由 Worker 從 Access 驗證的身分取得，所有查詢都限定該 ID。單人 MVP 仍保留隔離欄位。D1 保存完整 JSON；API 入站／出站驗證 schema 並限制大小。伺服器 revision 與本機 localRevision 分開。exerciseKey 只用於辨識動作，不再生成 Sheets 欄位。

## 5. 存取控制與安全

1. Access 保護整個 Worker 的正式與預覽網址，只允許指定 email。個人使用可選 email 一次性驗證碼，不需自建密碼或 Google OAuth。
2. Worker 的 /api/* 必須檢查 Access 身分；未驗證一律拒絕。不能只靠前端隱藏按鈕、網址難猜或 CORS。
3. API 使用同來源請求；修改資料時檢查 Origin、方法與 Content-Type。私人回應禁止公開快取。
4. D1 只由 Worker binding 存取；參數化 SQL，讀寫都按身分與主鍵限定。前端不包含 API token 或 D1 憑證；日誌不記課表、cookie 或完整訓練內容。
5. 登入 email 變更時需明確遷移資料歸屬，不能無聲產生第二個資料空間。

## 6. 同步與衝突

- API 提供列出、按鍵讀取、條件式 upsert 與還原所需操作；路徑與 payload 在 Story 09–12 定稿。
- 每筆寫入帶 expectedRevision；新增要求雲端不存在，更新要求目前 revision 相同。D1 以條件式 SQL 比較並寫入；版本不符回 409 與版本／修改時間摘要。不得先讀再無條件寫。
- 同一筆重試使用穩定請求 ID 或讀取內容雜湊，避免回應遺失後重複新增。成功後只有本機 revision 仍等於上傳快照時才標為 synced。
- 409 顯示本機／雲端版本供逐筆選擇；採用雲端前保存本機快照。失敗、逾額與離線時保留本機資料。
- 原定 Program session 不因每日衝突處理而改寫；相同 programId 不同課表需明確拒絕或以新 ID 匯入。

## 7. 備份與舊資料遷移

現有 JSON 匯出／匯入繼續作獨立備份。D1 免費方案的 Time Travel 只保留 7 天，不能取代長期備份。轉換前先匯出本機 JSON，檢查 Google Sheets 是否有本機未含的紀錄；預覽導入 D1，按 programId + date 去重與處理衝突。完成數量與抽樣內容核對後才在 UI 切換雲端來源。不得清除 IndexedDB 或原 Google Sheet 來完成遷移。

## 8. 部署與免費額度

- Vite base 使用 /，dist/ 由 Worker Static Assets 提供；SPA fallback；/api/* 優先交給 Worker。
- Wrangler 管理 Worker 設定與 D1 binding。D1 schema 使用版本化 migration；先在本機模擬環境驗證，再建立正式 D1 與 Access policy。
- 可從本機部署，不需 repo；自動部署可連私人 Git repo。不得提交 D1 資料、秘密或個人紀錄。
- 官方免費額度：Workers 動態請求 100,000／日；D1 讀取 5,000,000 列／日、寫入 100,000 列／日，單一資料庫 500 MB、帳戶總儲存 5 GB；Access 免費方案適用少於 50 人。達上限時 API／D1 可能失敗，UI 保留待同步資料。上線前重查額度。
- 靜態資產請求免費且不計入動態 Worker 請求；只對 /api/* 執行 Worker 邏輯。

## 9. 驗證與完成條件

執行 lint、typecheck、test、build；新增 Worker API、D1 migration、未授權拒絕、條件式寫入、重試、跨裝置衝突與舊資料匯入測試。以虛構資料在正式網址驗證登入、匯入、編輯、同步、還原、斷網與 iPhone Safari。部署與實帳驗收前，Phase 2 不標完成。詳見 [Story 索引](stories/README.md)及[部署文件](deployment.md)。

## 10. 官方參考

- [Workers Static Assets](https://developers.cloudflare.com/workers/static-assets/)
- [Static Assets 路由與 SPA 設定](https://developers.cloudflare.com/workers/static-assets/binding/)
- [Workers 免費限制](https://developers.cloudflare.com/workers/platform/limits/)
- [D1 價格與免費額度](https://developers.cloudflare.com/d1/platform/pricing/)
- [D1 限制](https://developers.cloudflare.com/d1/platform/limits/)
- [Workers 搭配 Cloudflare Access](https://developers.cloudflare.com/workers/configuration/cloudflare-access/)
- [Workers Git 整合](https://developers.cloudflare.com/workers/ci-cd/builds/git-integration/)
