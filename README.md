# SprintLog

單人使用、手機優先的重訓週期紀錄網站。課表匯入、每日紀錄、週進度與本機備份已完成；Cloudflare Workers、D1 API、同步與還原的本機實作已加入。Cloudflare 帳號、Access 與正式 D1 尚未配置或部署，詳見[開發 Stories](docs/stories/README.md)。

## 本機啟動

使用 Node.js 24 LTS（`.nvmrc`）與 npm：

```bash
npm ci
npm run dev
```

瀏覽器開啟終端顯示的本機網址。此 Vite 頁面可操作本機資料；雲端 API 需由 Worker 提供。目前 `.env.example` 不含 Cloudflare 憑證。若須從舊 Google 試算表補回紀錄，可在 `.env.local` 暫時設 `VITE_ENABLE_LEGACY_GOOGLE_MIGRATION=true` 並保留原 Google 公開設定；介面只提供讀取與本機還原。現有 `.github/workflows/deploy.yml` 仍是舊 GitHub Pages 流程，不用於新部署。

## 品質檢查

```bash
npm run lint
npm run typecheck
npm run test
npm run build
```

需求與技術依據在 [docs](docs/README.md)。
