# SprintLog

單人使用、手機優先的重訓週期紀錄網站。課表匯入、每日紀錄、週進度與本機備份已完成；Cloudflare Workers、D1 API、同步與還原皆已通過本機整合測試。正式 D1（`sprintlog`）與 Migration 已就緒，目前已先部署無資料存取的暫時維護頁 Worker，待 Cloudflare Zero Trust Access 政策綁定後即可切換為正式版。詳見[部署與遷移總覽](docs/deployment.md)、[Cloudflare 設定手冊](docs/cloudflare-setup.md)與[2026-12-24 部署報告](docs/reports/2026-12-24-cloudflare-deployment.md)。

## 本機啟動

使用 Node.js 24 LTS（`.nvmrc`）與 npm：

```bash
npm ci
npm run dev
```

瀏覽器開啟終端顯示的本機網址。此 Vite 頁面可操作本機資料；完整 Worker API 與本機 D1 模擬可透過 `npx wrangler dev --local` 啟動。目前 `.env.example` 不含 Cloudflare 憑證。若須從舊 Google 試算表補回紀錄，可在 `.env.local` 暫時設 `VITE_ENABLE_LEGACY_GOOGLE_MIGRATION=true` 並保留原 Google 公開設定；介面只提供讀取與本機還原。舊 GitHub Pages 工作流程未納入版本控制，不用於新部署。

## 品質檢查

```bash
npm run lint
npm run typecheck
npm run test
npm run build
```

需求與技術依據在 [docs](docs/README.md)。
