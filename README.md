# telegram-channel-web

![telegram-channel-web screenshot](image.png)

將 Telegram 公開頻道轉換為可搜尋、可訂閱的網站。`telegram-channel-web` 以 Astro server rendering 建置，提供文章頁、RSS、日期瀏覽與可選的任意頻道模式。

## 功能

- 讀取 Telegram 公開頻道內容，不需要 Bot。
- 產生文章、標籤、日期、連結與搜尋路由。
- 提供 RSS XML、RSS JSON 與 sitemap。
- 支援單一頻道與任意公開頻道瀏覽模式。
- 內建響應式時間軸、按日期分組的文章清單與日曆導覽。
- **2md.aiurl.tw 風格左側目錄側邊欄 (TOC)**：支援 ScrollSpy 即時閱讀定位、單篇文章章節解析、行動版抽屜式導覽與平滑捲動跳轉。
- **Clef-Flash SystemOne AI 推廣廣告過濾**：整合主推論端點（`CLEF_PRIMARY_URL`），30 秒逾時保護、Fail-Open 永不阻塞與瀏覽即記憶持久化機制。
- 首頁提供近七天熱門公開頻道 Top 10，並支援繁體中文／English 介面切換。
- 提供完整 Open Graph、Twitter Card、JSON-LD、PWA manifest、8 品牌 favicon 與 `/llms.txt`。
- 支援 `HEADER_INJECT`、`FOOTER_INJECT`、`SIDEBAR_INJECT` 等自訂嵌入內容。
- 英文品牌字型使用自託管 `Outfit`，英文、數字、username、URL 與程式碼使用自託管 `JetBrains Mono`；中文閱讀使用系統清晰黑體 fallback，並以較大的字級與行高優先。

## 快速開始

需求：Node.js LTS 與 pnpm 10。

```bash
corepack enable
pnpm install --no-frozen-lockfile
cp .env.example .env
pnpm dev
```

開啟 `http://localhost:4321`。修改 `.env` 的 `CHANNEL` 後，重新啟動開發伺服器即可切換資料來源。

## Docker 部署

Docker image 使用 Node adapter，資料庫檔案保存在 `/app/data`。請保留 volume，避免容器重建後遺失快取資料。
容器啟動時會初始化 `/app/data` 的 owner，然後降權以 `node` 使用者執行服務。

```bash
docker build -t telegram-channel-web .

docker run -d \
  --name telegram-channel-web \
  --env-file .env \
  -p 3333:4321 \
  -v telegram-channel-web-data:/app/data \
  telegram-channel-web
```

更新部署時，重建 image 後以相同的 env file 與 volume 重新建立容器。`.env`、`.env2`、`.env3` 及 `key/` 均被 Docker build context 排除，避免設定值進入 image。

## 環境變數

複製 `.env.example` 後，依需求調整下列設定。

| 變數                                                   | 用途                                                        | 範例                       |
| ------------------------------------------------------ | ----------------------------------------------------------- | -------------------------- |
| `CHANNEL`                                              | 單一頻道模式的 Telegram channel handle。                    | `oliservice`               |
| `ANYCHANNEL`                                           | 設為 `true` 時，首頁可輸入任意公開頻道。                    | `true`                     |
| `LOCALE`                                               | 日期與相對時間語系。                                        | `zh-tw`                    |
| `TIMEZONE`                                             | 顯示與日期分組使用的時區。                                  | `Asia/Taipei`              |
| `TELEGRAM`、`TWITTER`、`GITHUB`、`DISCORD`、`PODCASRT` | Header 社群連結。                                           | `oliservice`               |
| `TAGS`                                                 | 啟用標籤清單，以逗號分隔。                                  | `台股,美股,AI`             |
| `LINKS`                                                | 側邊欄連結，格式為 `名稱,URL;名稱,URL`。                    | `網站,https://example.com` |
| `STATIC_PROXY`                                         | Telegram 媒體代理前綴；留空時使用內建 `/static/`。          | `https://wsrv.nl/?url=`    |
| `GOOGLE_SEARCH_SITE`                                   | 啟用 Google 站內搜尋的網域。                                | `example.com`              |
| `RSS_BEAUTIFY`                                         | 設定非空值時，RSS XML 使用內建 XSLT 顯示。                  | `true`                     |
| `COMMENTS`                                             | 設定非空值時，在單篇文章頁顯示 Telegram discussion widget。 | `true`                     |
| `GA_MEASUREMENT_ID`                                    | Google Analytics 4 measurement ID。                         | `G-XXXXXXXXXX`             |
| `ANALYTICS_SCRIPT_URL`                                 | 自訂分析腳本 HTTPS URL（例如 InsightFlare / 888GA）。留空則不載入。 | `https://analytics.example.com/script.js` |
| `ANALYTICS_SITE_ID`                                    | 搭配 `ANALYTICS_SCRIPT_URL` 附加的 `siteId` 參數。         | `your_site_id_here`        |
| `TURNSTILE_SITE_KEY`                                   | Cloudflare Turnstile 前端 Site Key（預設已有預設值）。       | `0x4AAAAAAEvqf7unH6MrhIv2` |
| `TURNSTILE_SECRET`                                     | Cloudflare Turnstile 後端 Secret Key（設定後啟用人機防護）。 | `0x4AAAAAA...`             |
| `TURNSTILE_ENABLED`                                    | 是否啟用 Turnstile 防爬蟲人機驗證（預設 `true`）。          | `true`                     |
| `AD_DETECTION_DISABLED`                                | 設為 `true` 時停用 Clef-Flash AI 廣告過濾。                 | `false`                    |
| `CLEF_PRIMARY_URL`                                     | Clef-Flash SystemOne 推論端點。                             | `https://clef.create360.ai/v1/systemone` |
| `NOINDEX` / `NOFOLLOW`                                 | 控制全站 `<meta name="robots">` 的 `noindex` / `nofollow`（`true`/`false`）。 | `false` |
| `DB_DRIVER`                                            | 資料庫後端驅動：`sqlite`（預設）、`postgres`、`memory`、`none`。設定 `DATABASE_URL` 時會自動啟用 `postgres`。 | `sqlite` |
| `DB_PATH`                                              | SQLite 資料庫檔案路徑（相容舊版 `posts.json` 設定並自動對應 `.sqlite`；僅在未設定 `DB_DRIVER` 時，設為 `:memory:` 會自動切換為純 JS `memory` 驅動，若設 `DB_DRIVER=sqlite` 則開啟 `node:sqlite` 記憶體庫）。 | `/app/data/posts.sqlite` |
| `DATABASE_URL`                                         | PostgreSQL 連線字串（設定後未指定 `DB_DRIVER` 時自動切換為 `postgres`）。 | `postgres://user:pass@host:5432/tg` |
| `PG_SSL` / `PG_POOL_MAX`                               | PostgreSQL 是否強制啟用 SSL（預設依 `sslmode=require` 判斷）與連線池上限（預設 `10`）。 | `true` / `10` |
| `MAX_POSTS_PER_CHANNEL`                                | 單一頻道保留的最新文章上限（`ANYCHANNEL=true` 預設 `500`，單頻道預設 `1000`）。 | `500` |
| `MAX_TOTAL_POSTS`                                      | 文章總筆數上限，超過時自動淘汰最舊資料（`ANYCHANNEL=true` 預設 `50000`）。 | `50000` |
| `DB_PUBLIC_POST_WRITE`                                 | 設為 `false` 時，`ANYCHANNEL=true` 僅寫入主頻道文章，停用任意頻道寫入。 | `true` |
| `DB_READ_ONLY`                                         | 設為 `true` 時停用所有資料庫寫入（保留讀取現有快取資料）。 | `false` |
| `RATE_LIMIT_ENABLED`                                   | 是否啟用應用層每 IP 滑動視窗限流（支援 `CF-Connecting-IP`）。 | `true` |
| `RATE_LIMIT_DEEP_MAX` / `RATE_LIMIT_BOT_DEEP_MAX`      | 深層分頁／文章／日期路由每分鐘請求上限（預設一般 `40`、爬蟲 `15`）。 | `40` / `15` |
| `HEADER_INJECT`、`FOOTER_INJECT`、`SIDEBAR_INJECT`     | 插入受信任的 HTML 或 script。                               | 見下方說明                 |

### 資料庫模式選擇（`DB_DRIVER`）

本專案採用可插拔的資料庫驅動介面，開發者與部署者可依環境需求透過環境變數切換，**不限於只能使用 SQLite**：

| 模式 (`DB_DRIVER`) | 適用場景 | 需要額外服務 | 說明 |
| :--- | :--- | :--- | :--- |
| **`sqlite`**（預設） | 單機 Docker / VPS（需 Node `>=22.13` / `24.x`） | 否（Node 內建 `node:sqlite`） | 預設模式。使用 WAL 模式與索引，零設定、支援自動從小型舊版 `posts.json` 無痛遷移。 |
| **`postgres`** | 多副本水平擴展、大型 `ANYCHANNEL=true` 公開站點、集中式資料庫 | 是（PostgreSQL / Neon / Supabase 等） | 設定 `DATABASE_URL` 即會自動切換（或指定 `DB_DRIVER=postgres`），啟動時自動建立資料表與索引。 |
| **`memory`** | 本機測試、無本地磁碟權限環境、Edge／短暫快取容器 | 否（純 JavaScript `Map`） | 資料僅存於記憶體，同樣遵守 `MAX_POSTS_PER_CHANNEL` 與 `MAX_TOTAL_POSTS` 上限；延遲載入架構下不會引入 `node:sqlite` 或 `node:fs`（需注意若部署至 Edge 仍需考量執行時期對其餘 Node 模組的相容性）。 |
| **`none`** | Serverless / Cloudflare Workers / 完全無狀態代理 | 否 | 停用資料庫持久化，僅依賴記憶體內 `lru-cache`（10 分鐘 TTL）與即時抓取 Telegram，避免磁碟與原生 DB 依賴。 |

```env
# 範例 1：預設 SQLite（單機容器最省事）
DB_DRIVER=sqlite
DB_PATH=/app/data/posts.sqlite

# 範例 2：切換 PostgreSQL（設定 DATABASE_URL 亦可省略 DB_DRIVER）
DB_DRIVER=postgres
DATABASE_URL=postgresql://user:password@db:5432/telegram-channel-web

# 範例 3：純記憶體或無狀態模式（Serverless / 防止爬蟲寫爆磁碟）
DB_DRIVER=memory
# 或 DB_DRIVER=none
```

### 嵌入內容

`HEADER_INJECT`、`FOOTER_INJECT` 與 `SIDEBAR_INJECT` 會直接輸出 HTML。只應填入可信任的內容，例如 Analytics、AdSense 或自行維護的 script；不要接受使用者輸入後直接寫入這些設定。

```env
HEADER_INJECT='<script async src="https://example.com/analytics.js"></script>'
SIDEBAR_INJECT='<ins class="adsbygoogle" data-ad-slot="1234567890"></ins>'
```

## 路由與訂閱

| 路徑                    | 說明                     |
| ----------------------- | ------------------------ |
| `/`                     | 頻道首頁與最新文章。     |
| `/posts/:id`            | 單篇文章。               |
| `/date/:date`           | 指定日期的文章。         |
| `/tags`                 | 標籤頁。                 |
| `/rss.xml`、`/rss.json` | 訂閱來源。               |
| `/sitemap.xml`          | Sitemap。                |
| `/llms.txt`             | 給 AI agent 讀取的網站摘要與重要入口。 |
| `/:channel/...`         | 任意頻道模式的對應路徑。 |

Agent 與 crawler 可參考 [`public/docs/agent-guide.md`](public/docs/agent-guide.md)；版本異動請看 [CHANGELOG.md](CHANGELOG.md)。

## 字體與介面

- `public/fonts/Outfit-Latin.woff2`：自託管品牌標題字型（`Outfit`）。
- `public/fonts/JetBrainsMono-Medium.woff2`：自託管英文、數字、handle 與程式碼字型（`JetBrains Mono`）。
- 中文介面與正文使用系統清晰黑體（`system-ui` / `PingFang TC` / `Microsoft JhengHei` / `Noto Sans TC`）。
- 目錄內亦保留 `GenJyuuGothic-Medium.woff2`、`jf-openhuninn-2.1.ttf` 與 `OFL-1.1.txt`（SIL Open Font License 1.1）。

資料／程式區塊在寬螢幕會使用完整內容欄寬；只有內容實際超出窄螢幕時才顯示水平捲動。

## 專案結構

```text
src/components/  頁面元件與時間軸
src/layouts/     全站 layout 與 metadata
src/lib/         Telegram、資料庫與環境設定
src/pages/       Astro routes、RSS 與 sitemap
src/assets/      全站與文章樣式
public/          靜態資產、字體與 agent 文件
```
