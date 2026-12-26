# Sprint Training Log 文件

- [業務需求規格](spec.md)：產品行為、資料規則與驗收條件。
- [技術架構](techstack.md)：技術選型、分層、儲存、授權與部署方式。
- [開發 Stories](stories/README.md)：14 個 stories、相依順序、共同驗證規則與狀態。
- [部署與遷移](deployment.md)：Cloudflare 目標部署、備份與舊資料遷移。
- [Cloudflare 設定與部署操作手冊](cloudflare-setup.md)：Cloudflare 後台設定、Wrangler 指令與 `.env`／config 對照。
- [Cloudflare Workers Builds 自動部署手冊](workers-builds.md)：GitHub 串接、自動建置／部署指令與回滾流程。
- [文件整理紀錄](planning-record.md)：歷次文件規劃與轉向決策。
- 階段部署與開發報告：[第一階段（2026-12-24 準備）](reports/2026-12-24-cloudflare-deployment.md)、[第二階段（2026-12-24 正式部署）](reports/2026-12-24-cloudflare-production.md)、[第三階段（2026-12-26 肌群擴充與 Workers Builds 準備）](reports/2026-12-26-muscle-expansion.md)。

所有開發文件集中於 docs。每個 story 的實作方法、靜態檢查、執行驗收在各資料夾 README.md；Phase 1 的完成證據在 completion.md。新 Phase 2 完成時另建 cloudflare-completion.md，避免覆寫舊方案紀錄。需求行為以 spec.md 為準，技術實作以 techstack.md 為準；實作若需改規格，先記錄決策並同步文件。

2026-11-17 起，SPEC、TECHSTACK、Story 09–14 與部署文件描述 **Cloudflare 方案**。本機 Worker／D1 API、同步與還原已實作；正式權限與部署待驗證。Story 01–08 是已完成的本機功能；既有 completion.md 與 [舊 Google 設定文件](stories/story_09/google-setup.md) 保留作歷史證據。舊 Google 程式碼目前只作資料遷移入口。
