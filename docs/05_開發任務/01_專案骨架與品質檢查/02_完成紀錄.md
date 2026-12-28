# Story 01 完成紀錄：專案骨架與品質檢查

- 狀態：完成
- 開始日期：2026-10-24（Asia/Taipei）
- 完成日期：2026-10-24（Asia/Taipei）
- 實作者：Codex
- Commit／PR：本機初始提交（雜湊見 Git 紀錄）；尚無遠端 PR

## 實作結果與變更檔案

- 建立 [package.json](../../../package.json)、[package-lock.json](../../../package-lock.json)、[.nvmrc](../../../.nvmrc)、[tsconfig.json](../../../tsconfig.json)、[eslint.config.js](../../../eslint.config.js) 與 [vite.config.ts](../../../vite.config.ts)。React、Vite、TypeScript strict、Tailwind、lucide-react、idb、Zod、Vitest、React Testing Library、fake-indexeddb 均已安裝並鎖定版本。
- 建立 [首頁](../../../src/App.tsx) 與 [空狀態元件](../../../src/components/EmptyState.tsx)，繁體中文且手機優先。尚未實作的匯入功能明確標示建置中，沒有無效操作按鈕。建立 app、features、domain、db、integrations/google、hooks 與 test 分層目錄，後續 story 會填入各層邏輯。
- 建立 [入口](../../../src/main.tsx)、[樣式](../../../src/styles/index.css)、[首頁測試](../../../src/test/App.test.tsx)、[環境變數範例](../../../.env.example)、[忽略規則](../../../.gitignore) 及 [本機操作說明](../../../README.md)。Vite base 讀取 `VITE_BASE_PATH`，首頁連結使用相同 base。
- 初始化本機 Git repository；尚未設定遠端。沒有加入 Google 憑證或私人訓練資料。

## 靜態驗證紀錄

| 項目／命令 | 檔案與行號或執行環境 | 結果／退出碼 | 證據摘要 |
|---|---|---|---|
| `npm run lint` | Node 24.22.1、macOS、本機專案 | 通過／0 | ESLint 無警告或錯誤。 |
| `npm run typecheck` | 同上 | 通過／0 | `tsc --noEmit` 無型別錯誤。 |
| strict、scripts、lockfile | `tsconfig.json:15`、`package.json:6`、`package-lock.json` | 通過 | strict 已啟用；五個 scripts 對應工具；`npm ci --offline` 退出碼 0，證明 lockfile 可重現安裝。 |
| 忽略規則與公開設定 | `.gitignore:1-7`、`.env.example:1-5` | 通過 | 排除環境檔、依賴、建置與覆蓋率；只有公開 OAuth Client ID 欄位與 base path。 |
| UI 分層及真實狀態 | `src/App.tsx:1-33`、`src/components/EmptyState.tsx` | 通過 | 元件無 IndexedDB／Google API 呼叫；未實作匯入顯示「建置中」。 |
| Node 版本 | `.nvmrc:1` | 通過 | Node 24 為官方 LTS；[Node.js 發行資訊](https://nodejs.org/en/about/previous-releases)。 |

## 執行驗證紀錄

| 測試／操作 | 實際命令或步驟 | 結果／退出碼 | 證據摘要 |
|---|---|---|---|
| 鎖檔安裝 | `npm ci --offline` | 通過／0 | 安裝 249 個套件。可選的 `fsevents` 安裝腳本提示未影響後續檢查。 |
| 首頁 smoke test | `npm run test` | 通過／0 | 1 個測試檔、1 個測試通過；確認空狀態、繁體中文及無假匯入按鈕。 |
| 建置 | `npm run build` | 通過／0 | Vite 正式建置成功；另以 `/sprint-training-log/` base 建置成功，輸出資源路徑帶正確前綴。 |
| 瀏覽器驗收 | 啟動 `npm run dev -- --host 127.0.0.1`，在 Codex 內建瀏覽器檢查預設與 375×812 viewport | 通過 | 標題與空狀態完整顯示；375px 下 `document.documentElement.scrollWidth === innerWidth === 375`，無水平溢出；console error 0。 |
| 完整品質檢查 | `npm ci --offline` 後再次執行 lint、typecheck、test、build | 通過／皆 0 | 重新安裝後仍通過。 |

## 問題、修正與重驗

- 初次設定 `loadEnv` 時從 `vitest/config` 匯入，型別、測試及建置失敗；改為從 `vite` 匯入後，四項品質檢查皆通過。
- 沙箱首次拒絕啟動本機 port；按環境權限流程重新執行後開發伺服器正常啟動。

## 未完成項目與限制

- 課表匯入、每日資料、統計與同步功能屬後續 stories；此首頁只呈現空狀態。
- 尚無 GitHub 遠端或正式部署網址；部署及外部 OAuth 驗證屬 story_14 與 Phase 2。
- 真正 iPhone Safari 尚未測試；本 story 已完成瀏覽器 375px viewport 驗證，實機驗收安排於 story_13。

## 完成判定

通過。Story 01 的實作、靜態驗證、測試、建置及瀏覽器空狀態驗收均完成；上述後續功能與外部環境條件不屬本 story 的完成條件。
