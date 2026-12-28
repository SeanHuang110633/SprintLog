# Story 14 驗證紀錄：GitHub Pages 部署與交付

- 狀態：進行中
- 日期：2026-10-25（Asia/Taipei）
- 實作者：Codex；尚未提交或部署

## 已完成的部署準備

- `.github/workflows/deploy.yml`：`main` 推送或手動啟動時，依序執行乾淨安裝、lint、typecheck、測試、build，再以 GitHub Pages 官方 Actions 發布；build 僅有內容讀取權，deploy job 才有 Pages 與 OIDC 權限。
- 工作流程根據儲存庫名稱設定 Vite base，支援一般專案的 `/<repo>/` 與 `<owner>.github.io` 根路徑；正式 Google Client ID、API key、App ID 從 GitHub Actions Variables 注入公開前端 build。
- `docs/deployment.md` 記錄 Pages、OAuth origin、Picker key referrer、備份、同步與還原操作，以及 Google Sheets 並行寫入限制。
- `.gitignore` 排除 `.env.local`、下載的 `client_secret_*.json` 與 build 產物。公開前端必須使用已限制 API 與網站來源的 API key。

## 驗證

2026-10-25 於本機執行 `npm ci`、`npm run lint`、`npm run typecheck`、`npm run test`、`npm run build`，退出碼皆為 0；18 個測試檔、72 項測試通過。另執行 `VITE_BASE_PATH=/SprintLog/ npm run build`，退出碼 0，`dist/index.html` 的 JS 與 CSS 引用均以 `/SprintLog/assets/` 開頭。`git diff --check` 退出碼 0。這只證明本機可建置，並非 GitHub Actions 或正式網址已通過。

## 待完成

目前本機沒有 Git remote；GitHub 連線帳號為 `yahappylemon`，尚未決定使用哪個儲存庫。需要先確定儲存庫與公開方式，才可推送、設定 Pages 與 Actions Variables，並在 Google Cloud 新增實際 Pages origin/referrer。完成部署後須驗證正式網址的 JS/CSS、重整、授權、Picker、同步與還原，並補上部署 URL、CI run 與 iPhone Safari 結果。此前本 story 不標記完成。
