# Story 14：GitHub Pages 部署與交付

- 狀態：待開始
- 階段：Phase 2
- 前置相依：[story_13](../story_13/README.md)
- 規格對照：SPEC AC-05；TECHSTACK §9–11、§13
- 原始依據：[業務規格](../../spec.md)、[技術規格](../../techstack.md)

## 目標與交付範圍

完成「GitHub Pages 部署與交付」，交付以下實作內容與可重現的驗證證據。本 story 不代表現在已實作。

## 實作方法

1. 設定與實際 repository 相符的 Vite base，採頁內日期／週期切換避免深層路由 404。
2. 建立 GitHub Actions：npm ci → lint → typecheck → test → build → upload-pages-artifact → deploy-pages；配置最小權限。
3. 整理 Google origins、Pages 設定、備份還原、隱藏欄不可刪除與同步限制的操作文件。
4. 核對公開檔案只有程式與虛構資料；正式環境缺少 repo、帳號設定或部署權限時明確記為阻塞。
5. 完成所有 story 紀錄與 AC 證據索引，標示後續 Phase 3：歷史分析、PWA、RPE/RIR 與其他訓練類型。

## 靜態驗證方式

遵循[共同驗證規則](../README.md#共同驗證規則)。本 story 完成後執行 `npm run lint`、`npm run typecheck`，保存退出碼與摘要；另外逐項審查：

- [ ] 審查 workflow 的觸發分支、權限、Node 版本、lockfile 與命令順序；確認使用官方部署動作。
- [ ] 檢查 build 產物引用的 base 路徑及公開環境變數，掃描意外秘密但不得在紀錄中貼出秘密值。
- [ ] 檢查全部文件連結與紀錄狀態；不能把尚未部署、尚未實機驗證標記完成。

靜態審查在完成紀錄填入對應檔案與行號、判定結果；任何缺漏均須修正或記為未完成。

## 執行驗證與驗收條件

以下屬實際執行驗證，不以靜態檢查通過代替。用相關單元、整合或人工操作覆蓋；另執行 `npm run build`。

- [ ] 執行乾淨安裝與完整品質 gate，確認 CI 成功；正式網址驗證 JS／CSS、重整與 OAuth origin。
- [ ] 執行匯入→記錄→同步→新裝置還原流程；將部署 URL、CI run、測試摘要與已知限制寫入交付紀錄。

## 完成與紀錄

- [ ] 前置 story 已通過對應 gate。
- [ ] 實作、靜態驗證與執行驗收全部完成。
- [ ] 已填寫 [completion.md](completion.md)，附實際命令、結果、變更檔案與限制。
- [ ] 更新本頁及 [stories 索引](../README.md) 狀態；未通過或未執行的項目不可勾選。
