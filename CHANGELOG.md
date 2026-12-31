# Changelog

## 2026-12-31

### Security

- **全面修復 Dependabot 警報與 `pnpm audit` 漏洞 (`package.json`, `pnpm-lock.yaml`)**：
  - 升級 `pnpm.overrides` 安全下限並更新鎖定版本：`tar`（`>=8.2.1`，鎖定 `8.2.3`，修復 Dependabot #499 / `GHSA-4fq2-59rh-c7cw` 與 `GHSA-q375-c72j-q2hj`）、`minimatch`（`>=11.0.25`，鎖定 `11.0.31`，修復 Dependabot #500 / `GHSA-p9q2-3w37-w9wr`）、`ws`（`>=8.23.4`，鎖定 `8.23.4`，修復 Dependabot #501 / `GHSA-25qv-j4h4-x525` 與 #502 / `GHSA-8862-65x6-997w`）、`glob`（`>=15.0.5`，鎖定 `15.0.20`，修復 `GHSA-c2rc-mfgr-7g6v` 與 `GHSA-ph72-6qx5-m2gq`）與 `js-yaml`（`>=4.3.3 <5.0.0`，鎖定 `4.3.3`，修復 `GHSA-2xrw-5p2q-h55j`）。

### Changed

- **整合 Dependabot 依賴更新並完成全介面相容性驗證 (`package.json`, `pnpm-lock.yaml`)**：
  - 升級 `lru-cache`（`^11.5.3` → `^11.6.8`，取代 PR #39）、`marked`（`^18.4.2` → `^18.4.5`，取代 PR #40）、`@astrojs/node`（`^11.2.1` → `^11.2.3`，取代 PR #36）、`@astrojs/netlify`（`^8.2.15` → `^8.3.1`，取代 PR #37）、`@astrojs/vercel`（`^12.0.1` → `^12.0.3`，取代 PR #38）、`lint-staged`（`^17.7.0` → `^17.7.1`，取代 PR #41）與 `workerd`（`^1.20261217.1` → `^1.20261223.1`，鎖定 `1.20261229.1`，取代 PR #42）。
  - 維持 `pnpm.overrides` 中 `path-to-regexp: ^6.3.0` 相容性鎖定；實測 `pnpm audit` 0 漏洞、`node --test test/*.test.js` 49/49 通過、`pnpm lint` 通過，且全部 5 種 Astro 部署介面（`node`/`DOCKER`、`cloudflare_pages`、`netlify`、`vercel`、`edgeone`）皆建置成功。

## 2026-12-24

### Changed

- **整合 Dependabot 依賴更新並完成全介面相容性驗證 (`package.json`, `pnpm-lock.yaml`)**：
  - 升級 `astro`（`^7.5.1` → `^7.5.2`，鎖定 `7.5.3`，取代 PR #34）、`@sentry/astro`（`^11.23.0` → `^11.28.0`，鎖定 `11.29.0`，取代 PR #33）、`wrangler`（`^4.173.1` → `^4.176.0`，鎖定 `4.177.0`，取代 PR #29）與 `cssnano`（`^9.9.0` → `^10.2.0`，取代 PR #28）。
  - 維持 `pnpm.overrides` 中 `path-to-regexp: ^6.3.0` 相容性鎖定；實測 `pnpm audit` 0 漏洞、`node --test test/*.test.js` 49/49 通過、`pnpm lint` 通過，且全部 5 種 Astro 部署介面（`node`/`DOCKER`、`cloudflare_pages`、`netlify`、`vercel`、`edgeone`）皆建置成功。

## 2026-12-21

### Fixed

- **Impeccable UI／視覺與無障礙檢查修復**：
  - 消除 `impeccable detect` 偵測到的 `side-tab` 警示：將 `src/assets/style.css` 的 `.toc-link.is-active` 與 `.mobile-toc-item.is-active` 單側 `border-left` 改為完整圓角 pill 淡框與背景強調。
  - 修正 `src/components/list.astro` 在無貼文時（如首頁）仍渲染空白 `.items` 與孤立 `.pages-container` 分隔線的問題，並移除未使用的 `today`/`yesterday` 變數。
  - 改善 `src/components/popular-channels.astro` 黃金席位版型（將徽章移至 handle 列，避免長頻道標題遭截斷），並統一去除 `READER_URL` 尾端斜線。
  - 改善行動版視覺：修正首頁 `390px` 標題 `text-wrap: balance` 斷字問題（`src/pages/index.astro`），並於 `<= 480px` 隱藏溢出省略的 Header `.brand-title`（`src/components/header.astro`）。
  - 修正 `src/components/item.astro` 與 `src/components/toc-sidebar.astro` 未設定 `LOCALE` 時 dayjs 預設為英文（導致中文介面出現 `2 days ago`）與 `post.content?.length` 空值防禦。
  - 修正 `src/components/random-recommendation.astro` 初始無描述時重抽無法顯示描述，並加上 `astro:page-load` 與 `dataset.bound` 防重複綁定。
  - 修正 `src/lib/telegram/toc.js` 注入 `article-heading-anchor` 時可能產生重複 `class` 屬性的問題，並移除 `toc-sidebar.astro` 未使用常數。
- **EGM 安全、穩定性與路由錯誤修復**：
  - 修正 `ANYCHANNEL="false"` 字串被誤判為 truthy 而關閉 `STATIC_PROXY` 的漏洞（`src/lib/telegram/index.js`、`src/components/header.astro`）。
  - 修補 `src/pages/static/[...url].js` 轉址 SSRF 繞過（改用 `redirect: 'manual'` 最多追蹤 3 層並逐層驗證白名單與私有/IPv6-mapped 位址）並隱藏原始 `error.message`。
  - 強化 Turnstile 驗證（`src/pages/api/turnstile-verify.js`、`src/lib/turnstile.js`、`src/scripts/turnstile-forms.js`）：改用精確網域比對取代 `.includes('david888.com')`、要求非空 `verifiedHostname`、複用 `getClientIp()`、修正 `formData` 缺漏 `action`、跳脫挑戰頁 HTML 變數、切換 form action 時重建 widget 並防止並行送出覆蓋 `pendingResolver`。
  - 加固 `src/lib/telegram/index.js` 解析器：`style?.match`、`new URL(href, 'https://t.me')` try/catch、`t.me` 規則回傳 `match`（修正 HTML 內插入 `"false"`）、空 `src` 不輸出 `/static/undefined`、檢查 `prism.languages[language]`、移除 `<video alt>` 無效屬性，以及單篇不存在時不快取 10 分鐘無效結果。
  - 修正 `src/pages/posts/[id].astro` 缺少空值保護與錯誤覆寫 `<Header>` slot 問題；`src/pages/[channel]/posts/[id].astro` 補上 `type: 'post'` 並於文章不存在時回傳 404。
  - 修正 `src/pages/sitemap.xml.js` 空貼文輸出 `NaN.xml` 與 `src/pages/sitemap/[cursor].xml.js` 缺少 `isValidNumericId()`、XML 跳脫及日期有效性檢查。
  - 修正 `src/middleware.js` 標籤 `RSS_URL` 未 `encodeURIComponent` 及對 404/503/POST 誤加公開快取；`src/pages/random.js` 加上 `Cache-Control: no-store` 與空池保護。
  - 修正 `src/pages/rss.xml.js`、`src/pages/[channel]/rss.xml.js`、`src/pages/rss.json.js`、`src/pages/[channel]/rss.json.js`：`RSS_BEAUTIFY="false"` 判斷、補齊 `charset=utf-8` / `application/feed+json`、RSS `description` 回填、JSON Feed 1.1 `id`/`feed_url`/`summary` 與日期防呆。
  - 修正 `src/pages/date/[date].astro` 與 `src/pages/[channel]/date/[date].astro` 移除無效的 `getPostIdsByDate` 查詢，並修正 `[channel]/date/[date].astro` 返回頻道連結的 `data-i18n` 鍵值。
  - 修正 `src/pages/tags.astro` 缺少 `.filter(Boolean)` 與標籤連結格式不一致；`src/pages/search/[q].astro` 與 `src/components/header.astro` 加上 `decodeURIComponent` try/catch。
  - 修正 `src/layouts/base.astro`：404 頁面 `<title>`、單篇 `og:type="article"`、移除重複 favicon 與未使用變數、新增 `application/feed+json` discovery `<link>`、單頻道模式隱藏無效 `⌘K` 按鈕，並同步更新 `src/env.d.ts`。
  - 修正 `src/scripts/webmcp.js` 排除保留路由誤判為頻道 handle；`src/pages/mcp.js` 更新 `serverInfo.name` 為 `telegram-channel-web` 並對未知方法回傳 JSON-RPC `-32601`。

### Changed

- **補齊 `package.json` 測試腳本**：新增 `"test": "node --test test/*.test.js"`。
- **Cloudflare Workers / `@astrojs/cloudflare` v15 相容性強化**：
  - `src/lib/env.js` 支援讀取 `globalThis.__cloudflareEnv` 與 `Astro.locals.cfContext.env`（並保留 `Astro.locals.runtime.env` 相容性）。
  - `src/lib/recommendations/index.js` 移除頂層 `fs`/`path`/`url` 匯入，改以靜態 JSON import 載入 seed 清單，並於 Node 環境下延遲載入 `node:fs`/`node:path`/`node:url`（Edge 環境自動退回記憶體快取）。
- **新增 ESLint flat config (`eslint.config.mjs`)**：補齊支援 ESLint 10 與 `eslint-plugin-astro` 的最小可用規則設定，讓 `pnpm lint` 可正常執行語法與常見錯誤檢查。
- **分析腳本改為環境變數控制 (`src/layouts/base.astro`, `.env.example`, `README.md`)**：移除硬編碼的 `888ga.joinit.tw` script 與 siteId，改由 `ANALYTICS_SCRIPT_URL`（限 `https://`）與 `ANALYTICS_SITE_ID` 控制。
- **移除未使用依賴 (`package.json`, `pnpm-lock.yaml`)**：移除未被 `src/` 引用的 `@lucide/astro` 與 `astro-seo`。
- **Turnstile Cookie 改為嚴格 `HttpOnly` 搭配狀態查詢端點 (`src/pages/api/turnstile-verify.js`, `src/scripts/turnstile-forms.js`)**：`Set-Cookie` 補上 `HttpOnly`，並新增 `GET /api/turnstile-verify` 供前端跨分頁驗證通行狀態（不再讀取 `document.cookie`）。
- **日期頁支援查詢 DB 歷史索引貼文 (`src/lib/telegram/date-posts.js`, `src/pages/date/[date].astro`, `src/pages/[channel]/date/[date].astro`)**：當最新時間線無該日期貼文時，查詢 `getPostIdsByDate` 並分批從快取／Telegram 單篇抓取補齊內容（機器人限 5 筆、一般訪客限 20 筆，失敗時退回 DB 標題卡片）。
- **文件與設定飄移對齊（EGM Drift Sync）**：
  - `.env.example` 將 `NO_INDEX`/`NO_FOLLOW` 對齊程式實際讀取的 `NOINDEX`/`NOFOLLOW`。
  - `README.md` 移除過時的 Clef-Flash CPU 備援節點敘述，並對齊實際載入的自託管字型（`Outfit`、`JetBrains Mono` 與系統中文黑體 fallback）與 `NOINDEX`/`NOFOLLOW`。
  - `public/llms.txt` 與 `public/docs/agent-guide.md` 補齊第 8 個 WebMCP 工具 `add-channel-recommendation`。

## 2026-12-14

### Changed

- **移除 Clef-Flash 備援端點設定 (`src/lib/ad-detector.js`, `test/ad-detector.test.js`, `README.md`)**：刪除已失效的 `CLEF_FALLBACK_URL`（`https://clef.aiurl.tw/v1/systemone`）與備援切換邏輯，僅保留 `CLEF_PRIMARY_URL`（`https://clef.create360.ai/v1/systemone`）與 fail-open 容錯機制。
- **分析追蹤器由 Flow 改為 InsightFlare (`src/layouts/base.astro`)**：移除舊 Flow 追蹤 script，改用 InsightFlare（siteId `ed31fb21-976a-4d37-9c7c-35fac00ecb49`）。

## 2026-12-11

### Security

- **補強 `css-what` 安全漏洞並鎖定相依版本 (`package.json`, `pnpm-lock.yaml`)**：
  - 於 `pnpm.overrides` 新增 `css-what: >=8.1.0`，修復 `GHSA-4x64-245j-54h4`、`GHSA-2xp8-p559-r942`、`GHSA-9j36-46c5-8qff` 共 6 項 moderate 安全漏洞（`astro > svgo > css-what` 與 `cheerio > cheerio-select > css-what`）。
  - 維持 `path-to-regexp: ^6.3.0` 相容性設定；實測 `pnpm audit` 0 漏洞、`cheerio` 選擇器 smoke test 通過、50/50 單元測試全數通過，且全部 5 種 Astro 部署介面（`node`/`DOCKER`、`cloudflare_pages`、`netlify`、`vercel`、`edgeone`）皆建置成功。


## 2026-12-07

### Security

- **全面修復 Dependabot 安全漏洞與待合併依賴 PR (`package.json`, `pnpm-lock.yaml`)**：
  - 升級核心框架與介面套件：`astro` (`^7.4.5` → `^7.4.14`)、`@astrojs/node` (`^11.1.9` → `^11.1.15`)、`@astrojs/cloudflare` (`^14.4.4` → `^14.4.10`)、`@astrojs/netlify` (`^8.2.11` → `^8.2.14`)、`@astrojs/vercel` (`^11.0.18` → `^11.0.20`)、`@edgeone/astro` (`^1.1.5` → `^1.2.0`)、`@astrojs/rss` (`^4.0.19` → `^4.0.20`)、`@sentry/astro` (`^11.10.0` → `^11.23.0`)、`@lucide/astro` (`^1.67.0` → `^1.88.0`)、`typescript` (`^5.9.3` → `^6.0.3`)、`wrangler` (`^4.156.2` → `^4.171.0`)、`workerd` (`^1.20261103.1` → `^1.20261203.1`)。
  - 更新 `pnpm.overrides` 安全下限：`tar` (`>=8.0.2`)、`fast-xml-parser` (`>=5.12.1`)、`minimatch` (`>=11.0.8`)、`cross-spawn` (`>=7.1.1 <8.0.0`)、`glob` (`>=14.0.6 <15.0.0`)、`ws` (`>=8.23.0`)，通過 `pnpm audit` 零漏洞檢查。

### Changed

- **統一專案與映像命名為 `telegram-channel-web`**：
  - 將 `package.json`、`README.md`、`.env.example`、`david.sh`、`.github/workflows/docker.yml`、`public/llms.txt`、`src/pages/static/[...url].js` 及 Agent Skills（`public/.well-known/agent-skills/telegram-channel-web/SKILL.md`、`index.json` 與對應 SHA-256 digest）由舊稱 `broadcastchannel` / `tg-channel-2-web` 統一更新為 `telegram-channel-web`（GitHub 倉庫連結與本地 git remote 更新為 `tbdavid2019/telegram-Channel-web`）。
  - 清除過時主機部署紀錄與相關計畫註記。

### Fixed

- **修正 Vercel Adapter 路由編譯相容性 (`package.json`)**：將 `pnpm.overrides` 中的 `path-to-regexp` 由 `>=6.3.0` 收斂為 `^6.3.0`，避免誤升至 `9.0.0` 導致 `@astrojs/vercel` 產生 `/_astro/(.*)` header pattern 報錯；實測全部 5 種部署介面（`node`、`cloudflare_pages`、`netlify`、`vercel`、`edgeone`）皆建置通過且 50/50 單元測試全數通過。


## 2026-11-18

### Added

- **共用頻道搜尋元件 (`src/components/channel-search-form.astro`)**：抽離首頁與錯誤狀態頁重複的表單樣式與驗證腳本，整合 `<search>` landmark、明確 `<label>`、`aria-describedby`、`aria-invalid` 狀態管理與 `normalizeTelegramTarget()` 導向邏輯。
- **自訂 404 頁面 (`src/pages/404.astro`)**：為未匹配路由回傳 HTTP `404`，提供頻道搜尋表單與返回首頁導覽。
- **自託管品牌字型 (`public/fonts/Outfit-Latin.woff2`)**：搭配既有的 `JetBrainsMono-Medium.woff2` 自託管 `@font-face`（`font-display: swap`）並透過 `<link rel="preload" crossorigin>` 預載，移除外部 Google Fonts 跨網域請求。

### Changed

- **原生 `<dialog>` 與無障礙互動升級 (`src/components/header.astro`, `src/components/toc-sidebar.astro`, `src/layouts/base.astro`, `src/assets/global.css`)**：
  - 將 `#quick-channel-dialog` 與 `#mobile-toc-sheet` 改為原生 `<dialog>` 搭配 `showModal()`、`closedby="any"` 與 Safari 指標點擊外部關閉 fallback，並以 `overscroll-behavior: contain` 取代 `body { overflow: hidden }`。
  - 新增 `.skip-link`（跳至 `#main-container`）、統一 `h1 → h2` 標題階層、為行動端純圖示按鈕補齊 `aria-label` 與 `44px` 觸控命中區。
  - 將 Header 社群圖示由 `filter: invert(...)` 改為 CSS `mask` + `currentColor`，並將 `base.astro` 內嵌 `<svg>` 統一改用 `lucide-astro` 元件。
  - 移除 `global.css` 全域 `0.01ms !important` reduced-motion 覆寫，改為僅停用位移／縮放／旋轉動畫並保留色彩回饋；補上 `@media (prefers-reduced-transparency: reduce)` 實心背景 fallback。
- **設計系統收斂與現代 Web API (`src/assets/style.css`, `src/assets/item.css`, `src/lib/recommendations/index.js`, `src/lib/telegram/index.js`, `src/scripts/turnstile-forms.js`)**：
  - 消除 27 處 `transition: all` 與純白 `#fff`，將散落色票收斂至 `:root` tokens；刪除重複的 `.lang-prompt-*` 樣式與舊版 `#modal` 死碼；移除多餘英文 eyebrow、標籤改回 `--font-ui`、加上 `text-wrap: balance/pretty` 與 `tabular-nums`；將 Turnstile widget 鎖定為 `theme: 'light'`。
  - 以 `AbortSignal.timeout(12000)` 取代手動 `AbortController` + `setTimeout`，以 `structuredClone()` 取代 `JSON.parse(JSON.stringify())`，並移除實驗性 `grid-template-rows: masonry`。

### Fixed

- **三方 Code Review（Codex / OMP / OpenCode）收斂修復**：
  - 修正 `src/pages/[channel]/index.astro` 對無效或無公開預覽單段路徑回傳 HTTP `404`（上游連線失敗回傳 `503`），並移除 `channel-state.astro` 外層過寬的 `aria-live="polite"`。
  - 對齊字型 `<link rel="preload">` 與 `@font-face` URL（去除不一致的 `?v=` 參數），避免雙倍字型下載；移除 `.item` 的 `content-visibility: auto` 避免 TOC 錨點跳轉偏移。
  - 修正 `toc-sidebar.astro` 行動版 `<dialog>` 跳轉後未將焦點移至目標元素與重複綁定事件問題；修正 `turnstile-forms.js` fail-open 分支重複呼叫 `requestSubmit()`；補齊全站中英文切換鍵值與貼文圖片按鈕 `data-i18n-aria-label`（`src/lib/i18n.js`, `src/lib/telegram/sanitize.js`）。

### Deployed

- UI 與現代化改版以 commit `0783ef8` 推送至 `master` 並通過 GitHub Actions（Run `#44266191224`）建置；已於正式主機更新容器至映像 `287cfdc8e5c2`，並實測 `telegram.david888.com`、`stock.david888.com`、`cost.david888.com` 回應 HTTP 200、無效路徑回傳 HTTP 404。


## 2026-11-12

### Security

- **Node.js 執行期環境升級至 Node.js 24 (`v24.22.3`)**:
  - `Dockerfile` 多階段映像基底升級為 `node:24.22.3-slim` 與 `node:24.22.3-alpine`。
  - `.node-version` 更新為 `v24.22.3`。
  - 完整防護 Node.js 官方 2026-11-11 安全公告修復之多項 High severity 安全性漏洞。


## 2026-10-28

### Added

- **2md.aiurl.tw 風格左側目錄側邊欄 (`src/components/toc-sidebar.astro`, `src/lib/telegram/toc.js`)**：
  - 新增經典編輯室左側目錄導航，完美對齊 `2md.aiurl.tw` 溫潤紙本質感（陶土紅 kicker、深藍左側垂直活動指示條、等寬字體時間與來源）。
  - **智慧章節與摘要解析**：單篇文章模式自動解析 `<h2>-<h4>` 與加粗段落小標（如 `The US code`、`Limits` 等）；頻道時間線模式自動截取每篇貼文首句摘要並附加媒體圖示（📷、🎬）。
  - **高效能 ScrollSpy**：滾動時透過 `requestAnimationFrame` 節流即時計算視窗焦點，動態高亮目前閱讀段落，並僅在側欄內部調整捲動位置。
  - **響應式行動版抽屜**：桌面版（$\ge$ 1200px）為三欄固定黏貼，行動版與平板自動轉為左下角懸浮按鈕 `📑 目錄 (篇數)` 與滑出式底部抽屜。
- **Clef-Flash SystemOne AI 雙決策模型推廣廣告過濾 (`src/lib/ad-detector.js`, `src/lib/db/index.js`)**：
  - 整合自建 Clef-Flash SystemOne Typed 決策端點，零 Token 生成消耗，直接輸出 Logits 布林機率判定商業推廣與導流廣告。
  - **雙節點備援機制**：優先呼叫 Primary（`https://clef.create360.ai/v1/systemone`，GPU 極速 <200ms），異常時自動平滑切換至 Fallback 2（`https://clef.aiurl.tw/v1/systemone`，CPU Q4_K_M）。
  - **Fail-Open 彈性與 30 秒逾時保護**：設定 30 秒逾時；若兩台決策節點皆離線或發生錯誤，系統保證正常運作不拋錯、不阻塞頁面。
  - **瀏覽即記憶持久化**：背景佇列非同步判定，並將結果持久化記憶至 `posts.json`（`isAd: boolean`），下次瀏覽或重整直接讀取快取（0ms 開銷）。
  - 前端貼文於時間標籤旁優雅標記 `🛡️ 推廣內容`。

### Fixed

- **滾動死循環卡死修復 (`src/components/toc-sidebar.astro`)**：移除原先在 `scroll` 事件監聽中對 TOC 連結呼叫 `link.scrollIntoView()` 造成的視窗捲軸死循環與跳動問題。
- **行動版抽屜遮擋修復 (`src/assets/style.css`)**：為關閉狀態之抽屜與遮罩加上 `display: none` 與 `pointer-events: none`，並將行動版根節點提升至 `document.body` 避免觸控攔截與捲軸異常。
- **貼文標題錨點滾動邊距 (`src/assets/style.css`)**：為 `.item`、章節錨點及內容 Landmarks 統一設定 `scroll-margin-top: 84px`，確保點擊跳轉時不被上方浮動 Header 遮擋。

## 2026-09-29

### Fixed

- **熱門頻道瀏覽數固定不變 (`src/components/popular-channels.astro`)**：榜單原先混用寫死的預設瀏覽數與近 7 天瀏覽紀錄，並採用兩者較大的數字，導致實際次數低於預設值時畫面長期不變。移除靜態頻道與數字，改以近 7 天實際瀏覽紀錄排序；`oliservice` 無近期紀錄時仍保留黃金席位並顯示 0 次。
- **公開閱讀頁面 Turnstile 攔截**：取消一般公開頁面的整頁驗證；首頁頻道輸入與站內搜尋只在送出時驗證，通過後的 24 小時內沿用 clearance cookie。搜尋結果、標籤連結與公開頻道可直接開啟；設定 `GOOGLE_SEARCH_SITE` 時仍導向原本的 Google 站內搜尋。
- **輸入表單未顯示 Turnstile widget**：在首頁頻道輸入、錯誤頁頻道輸入與側欄站內搜尋表單加入可見 widget。送出時呼叫 Siteverify，並核對回傳的 action 與 hostname；驗證成功後再執行原本的導向或搜尋。
- **搜尋送出與側欄 widget 排版**：Enter 送出搜尋時改用原生 `requestSubmit()`，避免將搜尋輸入欄當成 submit button 傳入；側欄 widget 置中顯示。

### Deployed

- 修正以 commit `3b6b483` 推送至 `master`，GitHub Actions 建置映像成功。正式主機 `broadcastchannel1`、`broadcastchannel2`、`broadcastchannel3` 已更新至映像 `c4e4c1939381`；三個服務端口與公開網域皆回應 HTTP 200。

## 2026-09-11

### Security

- **Cloudflare Turnstile 人機驗證與防爬蟲閘門 (`src/middleware.js`, `src/lib/turnstile.js`, `src/pages/api/turnstile-verify.js`)**：
  - 整合 Cloudflare Turnstile Interstitial Challenge 轉場閘門，保護網站免受惡意爬蟲與自動化程式濫用。
  - 實作後端專屬驗證端點 `/api/turnstile-verify`，強制將 token 送往 Cloudflare 官方 `siteverify` 伺服器驗證，嚴格拒絕前端傳入之任何繞過旗標（Fail-Closed 原則）。
  - 驗證成功後透過 Web Crypto API 採用伺服器密鑰進行 `HMAC-SHA256` 簽章，發放綁定 User-Agent 與時間戳記的 `tg_turnstile_pass` HttpOnly Cookie（有效期 24 小時）。
  - 自動白名單放行 `robots.txt`、`sitemap.xml`、`rss.xml`、`llms.txt`、`/mcp` 及靜態資源。

### Added

- **標準 MCP 伺服器端點 (`src/pages/mcp.js`)**：
  - 新增標準 `/mcp` (JSON-RPC 2.0) HTTP 端點，支援 `tools/list`、`initialize`、`ping` 等協定呼叫。
  - 解決瀏覽器 MCP 擴充套件（如 `[webmcp-interceptor]`）探測 `/mcp` 收到 404 HTML 時解析報錯的問題，讓 AI Client 與擴充套件能透過 HTTP 探索並呼叫網站工具。

### Fixed

- **WebMCP 重複註冊問題修復 (`src/scripts/webmcp.js`)**：
  - 修復在宣告式表單（`toolname="search-articles"`）已於 DOM 註冊後，`initWebMcp()` 再次呼叫 `context.registerTool()` 拋出 `InvalidStateError: Duplicate tool name` 的問題。
  - 增加 `window.__webmcp_initialized` 冪等鎖防止 SPA 轉場重複執行，並針對已註冊工具進行靜默略過處理。

## 2026-09-10

### Changed

- **推薦池與黃金席位規則 (`src/lib/recommendations/index.js`, `src/pages/index.astro`)**：
  - 將核心頻道 `oliservice` 永久鎖定於熱門頻道推薦榜首第 1 名黃金席位。
  - 首頁頻道搜尋框若為空送出，預設自動導向至 `oliservice`。
  - 修復每日午夜跨日統計邊界，採用半開區間（Half-Open Intervals）計算時段，確保計數精準無間斷。
  - 動態擴充隨機頻道推薦池，提升冷門與精選內容曝光率。

## 2026-09-08

### Added

- **WebMCP 瀏覽器 AI Agent 工具支援 (`src/scripts/webmcp.js`, `public/llms.txt`, `public/docs/agent-guide.md`)**：
  - 依據 Chrome / W3C WebMCP 規範實作瀏覽器端結構化工具集：`navigate-channel`、`search-articles`、`get-random-channel`、`navigate-random-channel`、`switch-language`、`get-current-channel-info`、`filter-by-date`、`add-channel-recommendation`。
  - 向 `document.modelContext` / `navigator.modelContext` 註冊工具，並掛載全域 `window.__webmcp` 提供偵錯與檢索。
  - 聲明技術提供者為 `david888.com`，更新 `llms.txt` 與相關 Agent 引導文件。
- **隨機頻道探索與即時推薦池 (`src/lib/recommendations/index.js`, `src/pages/random.js`)**：
  - 整合 `tgnav` 推薦來源與離線持久化快取，增加即時隨機探索 Shuffle 小工具。
  - 狀態頁與錯誤頁面直接嵌入頻道輸入框，簡化重新輸入流程。

### Fixed

- 移除瀏覽計數 1000 上限限制，恢復累加遞增計數邏輯，並統一 Docker Volume 掛載路徑。
- 修正 Favicon 版本號，補上 shortcut icon 標籤與 `must-revalidate` 標頭以避免快取問題。

## 2026-09-07

### Added

- **介面多國語言切換（繁體中文 / EN）**：
  - 頂部 Header 加入語言切換膠囊按鈕（`zh-Hant` / `en`）。
  - 自動偵測瀏覽器語系偏好，並透過 LocalStorage 記憶使用者設定。
  - 切換語系時即時動態更新 Header 品牌標題、麵包屑與 Document Title。
- **階層式麵包屑導航與側邊欄改版**：
  - 於指定頻道站點加入清晰的麵包屑層級導航。
  - 將熱門頻道排行榜移至側邊欄，依照瀏覽量由高至低嚴格排序。

## 2026-09-04

### Changed

- 重做共用閱讀模板：中文使用較大的 `jf open 粉圓` 字級與行高，英文／數字／username／URL／程式碼使用 JetBrains Mono。
- 文章改為獨立 surface，增加文章間距、邊框、日期區段與閱讀層級，避免相鄰文章黏在一起。
- 將 Home、Tags、Links 從右側欄移到 footer，並改善桌面、平板與手機版的導覽與觸控尺寸。
- 品牌統一為「888 Telegram 頻道瀏覽器」，footer 加入「技術提供 david888.com」與繁體中文／English 介面切換。
- 首頁新增近七天公開頻道使用紀錄 Top 10；只儲存頻道識別資料與匿名使用次數，逾七天自動清除。
- 新增根目錄 `/llms.txt` 與 HTTP discovery Link，提供 AI agent 了解網站入口與公開內容限制。

### Fixed

- 修正共用 SEO metadata：所有 canonical／OG／Twitter URL 改用 HTTPS，OG 圖改為 1200×630 並補齊尺寸、alt、site name、JSON-LD、favicon、Apple touch icon 與 Web App Manifest。
- 頻道列表補上唯一 H1，並以固定品牌 OG 圖避免 Telegram 160×160 avatar 造成社群分享預覽失敗。
- 為新品牌圖示與 OG 資產加入版本化 URL，避免 CDN 將部署前的 fallback HTML 快取誤套用到新檔案。
- 修正 Docker volume 由 root 建立後造成的快取寫入權限；entrypoint 會先將 `/app/data` 交給 `node`，再以非 root 身分啟動服務。
- Preserved the `popover` attribute on sanitized image lightboxes so full-size images stay hidden until opened instead of rendering as a full-page overlay.
- Added a regression test covering the lightbox markup sanitization.
- Added Telegram target normalization for `@username`, bare usernames, and `t.me`/`telegram.me`/`telegram.dog` links.
- Added explicit status pages for private links, invite links, unavailable public previews, and Telegram fetch failures instead of redirecting to a blank homepage.
- Added a visible homepage identity and clearer input guidance for ANYCHANNEL deployments.

## 2026-09-03

### Security

- **Remediated Server-Side Open Redirect & SSRF/Open Proxy (`src/pages/static/[...url].js`)**:
  - Enforced strict hostname matching (`hostname === domain || hostname.endsWith('.' + domain)`) against `targetWhitelist`.
  - Blocked loopback and private IP ranges (`127.*`, `10.*`, `172.16-31.*`, `192.168.*`, `169.254.*`, `::1`, `localhost`).
  - Enforced `http:`/`https:` protocols and replaced 302 redirects on non-whitelisted domains with HTTP 403 Forbidden responses.
  - Restricted upstream proxying to safe GET requests with standardized headers.
- **Remediated Stored & DOM Cross-Site Scripting (XSS)**:
  - Created centralized HTML sanitization module in `src/lib/telegram/sanitize.js` using `sanitize-html`.
  - Sanitized `post.content` in `getPost()` and `src/components/item.astro`.
  - Sanitized `channel.descriptionHTML` in `getChannelInfo()` and `src/components/header.astro`.
  - Escaped raw string attributes (`alt`, `title`) in `getImages` and `getLinkPreview` to prevent template string injection breakouts.
- **Fixed Client-Side DOM-Based Open Redirect (`src/pages/index.astro`)**:
  - Sanitized channel search input in `onsubmit` handler to strictly allow alphanumeric identifiers (`/^[a-zA-Z0-9_]+$/`) and stripped leading slashes/backslashes to prevent protocol-relative redirects (`//evil.com`).
- **Fixed Server-Side Open Redirect in Post Fallback (`src/pages/[channel]/posts/[id].astro`)**:
  - Validated `channelName` before calling `Astro.redirect` to prevent backslash path normalization attacks (`/\evil.com/`).
- **Enforced Access Control Policy for `ANYCHANNEL="false"` (`src/middleware.js`)**:
  - Added centralized middleware route guard blocking unauthorized dynamic `[channel]` access when `ANYCHANNEL` is set to `false`.
  - Added security headers (`X-Content-Type-Options: nosniff`, `X-Frame-Options: SAMEORIGIN`, `Referrer-Policy: strict-origin-when-cross-origin`).
- **Partitioned Flat-File Database by Channel (`src/lib/db/index.js`)**:
  - Added channel namespacing across `savePost`, `savePosts`, `getDatesWithPosts`, `getDatesByMonth`, `getPostIdsByDate`, and `getAdjacentDates` to prevent cross-channel post record collisions and calendar corruption.
- **Hardened Secrets & Container Privileges**:
  - Untracked `.env3` from git and updated `.gitignore` with wildcard `.env*` coverage while preserving `.env.example`.
  - Configured `Dockerfile` to create and own `/app/data` under unprivileged user `node` (`USER node`).

### Added

- Added GitHub Actions workflow (`.github/workflows/docker.yml`) to automatically build and push multi-architecture Docker images (`linux/amd64`, `linux/arm64`) to Docker Hub and GitHub Packages (GHCR) with Buildx cache and metadata tagging.

## 2026-07-29

### Added

- Added GenJyuu Gothic as the default Chinese font.
- Added JetBrains Mono as the default English and numeric font.
- Added the bundled font assets under `public/fonts/`.

### Changed

- Expanded data and code blocks to use the available content width; horizontal scrolling now appears only when a viewport is genuinely too narrow.
- Grouped timeline entries by day with distinct opening and closing boundaries.
- Refined the reading layout and color system with a wider content column, warm surfaces, and forest-green navigation accents.

## 2026-07-07

### Added

- Added `GA_MEASUREMENT_ID` environment variable support to inject Google Analytics 4 `gtag.js`

### Changed

- Configured `stock.david888.com` to use GA4 measurement ID `G-81JETJSWLW`
- Configured `cost.david888.com` to use GA4 measurement ID `G-ZPBDGWPCRS`
- Configured `telegram.david888.com` to use GA4 measurement ID `G-PHXY1REP68`

- Updated the deployment repository remote on `webglsoft.com` from the old `BroadcastChannel.git` location to `https://github.com/tbdavid2019/tg-Channel-2-web`
- Rebuilt and restarted the public deployments:
  - `stock.david888.com` on `broadcastchannel1`
  - `cost.david888.com` on `broadcastchannel2`
  - `telegram.david888.com` on `broadcastchannel3`

### Added

- Added homepage `Link` response headers for agent discovery in [src/middleware.js](/Users/david/Documents/git/tbdavid2019/tg-Channel-2-web/src/middleware.js)
- Added AI crawler rules and `Content-Signal` declarations in [public/robots.txt](/Users/david/Documents/git/tbdavid2019/tg-Channel-2-web/public/robots.txt)
- Added agent documentation at [public/docs/agent-guide.md](/Users/david/Documents/git/tbdavid2019/tg-Channel-2-web/public/docs/agent-guide.md)
- Added Agent Skills discovery index at [public/.well-known/agent-skills/index.json](/Users/david/Documents/git/tbdavid2019/tg-Channel-2-web/public/.well-known/agent-skills/index.json)
- Added skill document at [public/.well-known/agent-skills/broadcastchannel-site/SKILL.md](/Users/david/Documents/git/tbdavid2019/tg-Channel-2-web/public/.well-known/agent-skills/broadcastchannel-site/SKILL.md)

### Not Added

- MCP Server Card was intentionally not published because the site does not currently expose a real MCP transport endpoint
