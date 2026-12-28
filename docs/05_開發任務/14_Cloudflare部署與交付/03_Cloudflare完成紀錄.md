# Story 14 Cloudflare 部署紀錄

- 狀態：進行中
- 日期：2026-11-17（Asia/Taipei）
- 舊 GitHub Pages 證據：[completion.md](02_舊版Google完成紀錄.md)

## 本機準備

- 已建立 `wrangler.jsonc`，指定 Worker、Static Assets、SPA fallback、`/api/*` 路由、D1 binding 與 migration 路徑；`database_id` 仍是全零佔位 UUID。
- `docs/deployment.md` 已記錄部署與舊資料遷移順序。
- lint、typecheck、77 項測試、前端 build 與本機瀏覽器頁面檢查通過。

## 待完成

- 此環境的 npm registry 無法取得 Wrangler，尚未進行 Wrangler 打包或 D1 本機模擬。
- 需使用者完成 Cloudflare 帳號／Zero Trust 權限設定，再建立正式 D1、填入 UUID、套用 migration、部署 Worker 並設定 Access policy。
- 正式網址、未登入拒絕、兩裝置同步、iPhone Safari 與資料遷移尚未驗收。不得標記完成。
