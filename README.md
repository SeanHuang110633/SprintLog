# SprintLog

單人使用、手機優先的重訓週期紀錄網站。支援十一種肌群課表匯入、每日紀錄、週進度、本機備份與 Cloudflare Workers + D1 + Zero Trust Access（`Cf-Access-Jwt-Assertion` JWT 驗證）正式部署。詳見[部署與遷移總覽](docs/deployment.md)、[Cloudflare 設定手冊](docs/cloudflare-setup.md)、[Workers Builds 自動部署手冊](docs/workers-builds.md)，以及歷次階段報告（[第一階段](docs/reports/2026-12-24-cloudflare-deployment.md)｜[第二階段](docs/reports/2026-12-24-cloudflare-production.md)｜[第三階段](docs/reports/2026-12-26-muscle-expansion.md)）。

## 本機啟動

使用 Node.js 24 LTS（`.nvmrc`）與 npm：

```bash
npm ci
npm run dev
```

瀏覽器開啟終端顯示的本機網址。此 Vite 頁面可操作本機資料；完整 Worker API 與本機 D1 模擬可透過 `npx wrangler dev --local` 啟動。目前 `.env.example` 不含 Cloudflare 憑證。若須從舊 Google 試算表補回紀錄，可在 `.env.local` 暫時設 `VITE_ENABLE_LEGACY_GOOGLE_MIGRATION=true` 並保留原 Google 公開設定；介面只提供讀取與本機還原。舊 GitHub Pages 工作流程未納入版本控制，不用於新部署。

## 品質檢查

```bash
npm run check   # 等同依序執行 lint、typecheck、test
npm run build
```

或個別執行 `npm run lint`、`npm run typecheck`、`npm run test`、`npm run build`。需求與技術依據在 [docs](docs/README.md)。
