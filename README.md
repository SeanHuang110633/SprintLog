# SprintLog

單人使用、手機優先的重訓週期紀錄網站。目前完成 Story 01 的專案骨架與空白首頁；課表匯入、每日紀錄和同步功能將依 [開發 stories](docs/stories/README.md) 實作。

## 本機啟動

使用 Node.js 24 LTS（`.nvmrc`）與 npm：

```bash
npm ci
npm run dev
```

瀏覽器開啟終端顯示的本機網址。`.env.example` 列出可用的公開設定；若要修改 Vite base，可複製為 `.env.local` 後設定 `VITE_BASE_PATH`。

## 品質檢查

```bash
npm run lint
npm run typecheck
npm run test
npm run build
```

需求與技術依據在 [docs](docs/README.md)。
