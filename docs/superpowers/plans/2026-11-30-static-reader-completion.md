# LCARS-FimTale Static Reader Completion Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在纯 GitHub Pages 静态架构内，完成安全、可测试的 FimTale 阅读器核心及阅读相关只读功能，并对未验证或不可用的上游能力明确降级。

**Architecture:** 保留无框架、无应用构建的 HTML/CSS/JavaScript 和 LCARS 24.2。将活动页内联业务脚本拆为职责明确的外部脚本；以统一凭据存储、API 传输/端点适配、安全渲染、查询串路由和请求 generation 支撑各视图。CI 使用本地静态服务器与 API fixtures，真实 API 只通过用户主动运行的本地契约工具验证。

**Tech Stack:** 原生 HTML/CSS/JavaScript、Node.js 内置测试工具、Playwright、GitHub Actions、GitHub Pages。

**Spec:** `docs/superpowers/specs/2026-11-30-static-reader-completion-design.md`

## Global Constraints

- 生产 endpoint 固定为 `https://fimtale.com/api/v1`，不把真实凭据发送到自定义主机。
- 新凭据默认存 `sessionStorage`；只有用户明确选择 remember 才写 `localStorage`；旧持久密钥按设计迁移。
- `credentials: 'omit'`；生产 UI 不包含账号写操作；真实 API 测试不执行写 Action。
- 搜索或附属端点未验证时不得伪装成功；核心 CORS 失败停止纯 Pages 发布，附属失败按设计隐藏并转主站。
- 保留 LCARS 24.2，不复制 v26/v27 CSS 直接替换；所有发布页面保留静态署名和 `with modifications`。
- 测试 fixtures 不含真实身份、密钥或私有正文；CI 不配置 FimTale 密钥。
- Pages 仅在用户确认私有化及 Pages 可见性后部署；私有检查失败不得回退到公开部署。
- 当前授权不包括 `git commit` 或 `git push`。各任务的 checkpoint 只检查 diff；若用户以后明确授权提交，才按任务边界分别提交，提交信息末尾使用指定 Co-Authored-By 行。
- 每个任务结束立即报告实现项、测试证据、失败和契约未知项。任何失败在依赖任务开始前告知用户，不静默缩小范围。

## Review Focus

1. **恶意/畸形远端 HTML 与 URL**：控制字符、相对 URL、协议相对 URL、data/file/javascript scheme 都不能绕过用途白名单；由 Task 2 的浏览器与单元测试覆盖。
2. **存储不可用和凭据迁移竞争**：禁用存储、旧 local/session 同时有值、切换账号、清除操作不能泄密或串号；由 Task 3/4 覆盖。
3. **上游字段缺失和契约漂移**：空数组、缺 `Menu`、未知分页、`Status:0`、非 JSON、被忽略的搜索参数要显式降级；由 Task 4/5 及本地契约检查覆盖。
4. **快速导航与输入状态**：连续点击、Back/Forward、中文 IME、慢响应和重复请求不能出现旧视图覆盖或误提交；由 Task 6/7 覆盖。
5. **发布与设备边界**：窄屏长中文、键盘操作、artifact 混入调试工具或私有信息、公开仓库 deploy 都必须失败可见；由 Task 11/12 覆盖。

---

### Task 1: 建立测试基线并外移活动页业务脚本

**Files:**
- Create: `package.json`, `package-lock.json`, `playwright.config.mjs`
- Create: `tests/server.mjs`, `tests/helpers/api-mock.mjs`, `tests/fixtures/api.mjs`
- Create: `tests/browser/baseline.spec.mjs`
- Create: `assets/novel-reader.js`, `assets/page-home.js`, `assets/page-api-config.js`
- Modify: `index.html`, `classic-standard.html`, `novel-reader.html`, `api-config.html`, `about.html`
- Modify: `assets/lcars-ui.js`, `.gitignore`（忽略 node/test report/`.pages-dist/`）

**Interfaces:**
- npm scripts：`test:unit = node --test tests/unit/*.test.mjs`；`test:browser = playwright test`；`test:static = node scripts/prepare-pages.mjs .pages-dist && node tests/static/check.mjs .pages-dist`（后两个文件在 Task 12 创建）。
- `installApiMock(page, overrides = {}) -> { calls: Array<{method,path,query,hasCredentials}> }`：拦截 `https://fimtale.com/api/v1/**`，只记录脱敏请求信息。
- `LCARSUI.bindActions(root = document)`：处理 `data-href`、`data-sound`、`data-action="top"`，替代活动页 inline `onclick`。
- `NovelReader.init()`、`HomePage.init()`、`ApiConfigPage.init()`：各页面唯一初始化入口。

- [x] **Step 1: 写首页、章节、搜索、配置和无凭据的 characterization 测试**

使用 fixtures 让 `?id=4`、首页四板块和搜索路径有确定结果；断言无凭据时 FimTale 请求数为 0。测试先对未重构页面运行，记录现有行为，不为已知竞态写错误预期。

- [x] **Step 2: 启动本地服务器并运行基线**

Run: `npm install && npx playwright install chromium && npx playwright test tests/browser/baseline.spec.mjs --project=chromium`
Expected: 基线断言通过；任何已有失败先报告并作为显式待修项，不能修改测试掩盖。

- [x] **Step 3: 机械外移脚本和事件绑定**

保持现有函数行为，将三段内联业务脚本移到对应文件；用 `data-*` 和 `LCARSUI.bindActions` 替换活动页 `onclick`。`index.html` 使用 meta refresh 和普通链接，不保留内联跳转脚本。此任务不实现新路由或新 API。

- [x] **Step 4: 验证重构无行为回归**

Run: `npx playwright test tests/browser/baseline.spec.mjs --project=chromium && git diff --check`
Expected: 同一基线全部通过，活动页不存在内联业务脚本或 `onclick=`。

- [x] **Step 5: Checkpoint**

记录测试结果和未解决的基线缺陷；不提交，除非用户另行明确授权。

### Task 2: 统一安全渲染、CSP 和调试页下线

**Files:**
- Create: `assets/novel-security.js`
- Create: `tests/unit/security.test.mjs`, `tests/browser/security.spec.mjs`
- Modify: `assets/novel-reader.js`, `classic-standard.html`, `novel-reader.html`, `api-config.html`, `about.html`, `index.html`
- Modify: `assets/lcars-ui.js`, `assets/classic.css`
- Delete: `legacy/test-api.html`
- Modify: `apikey-login.html`（只保留到 `api-config.html` 的兼容跳转）

**Interfaces:**
- `NovelSecurity.safeUrl(value, {kind: 'link'|'image', base}) -> string|null`。
- `NovelSecurity.sanitizeHtml(html) -> DocumentFragment`。
- `NovelSecurity.redactSecrets(value, credentials?) -> string`。
- 所有正文、评论、封面、作者和后续视图只使用上述接口处理远端 HTML/URL。

- [x] **Step 1: 写危险输入失败测试**

覆盖 `java\tscript:`、换行/回车、大小写混合、`data:`、`file:`、协议相对 URL、合法相对路径、事件属性、iframe/script/style、封面和作者主页。另写 artifact 静态断言：不存在 `legacy/test-api.html` 的密钥输入/URL 回显实现。

- [x] **Step 2: 证明旧实现失败**

Run: `node --test tests/unit/security.test.mjs && npx playwright test tests/browser/security.spec.mjs --project=chromium`
Expected: 至少控制字符、作者/封面 URL 和旧配置页重复逻辑相关断言失败。

- [x] **Step 3: 实现安全模块并接入所有现有渲染路径**

拒绝 ASCII 控制字符后用 `new URL()` 解析；链接和图片使用独立协议白名单。保留合法排版，非法元素解包为文本，非法 URL 不生成可点击/可加载属性。所有日志和错误经 `redactSecrets`。

- [x] **Step 4: 加 CSP、静态署名和安全兼容跳转**

活动页脚本 CSP 不允许 `unsafe-inline`；`connect-src` 仅 self 和 FimTale。记录必要的样式例外。补齐 `with modifications`，删除公开调试凭据工具，旧配置页不再加载 API 客户端或保存表单。

- [x] **Step 5: 验证与 checkpoint**

Run: `node --test tests/unit/security.test.mjs && npx playwright test tests/browser/{baseline,security}.spec.mjs --project=chromium && git diff --check`
Expected: 全部通过，无危险 URL 被保留，无 inline script/onclick 回归。

### Task 3: 凭据存储、迁移与统一认证状态

**Files:**
- Create: `assets/novel-store.js`, `tests/unit/store.test.mjs`, `tests/browser/config.spec.mjs`
- Modify: `assets/novel-api.js`, `assets/page-api-config.js`, `assets/page-home.js`, `assets/novel-reader.js`
- Modify: `api-config.html`, `classic-standard.html`, `novel-reader.html`

**Interfaces:**
- `NovelStore.getCredentials() -> {apiKey, apiPass, persistence: 'session'|'local'|'memory'|'none'}`。
- `NovelStore.saveCredentials(key, pass, {remember:false}) -> {ok, persistence, problems}`。
- `NovelStore.clearCredentials()`；`migrateLegacyCredentials() -> {migrated}`。
- `getAuthState()` / `setAuthState(state, detail?)` / `subscribe(listener)`；状态限定为 `unconfigured|saved|validating|verified|failed`。
- `getAuthMode()` / `setAuthMode('post'|'get')`，默认 `post`，GET 模式显示 URL 风险。

- [x] **Step 1: 写存储和状态失败测试**

覆盖默认 session、显式 remember、旧 local 迁移、存储抛异常时 memory 降级、账号切换清验证、两种存储清除、不回填 APIPass、无效格式不能进入 saved/verified。

- [x] **Step 2: 运行并确认旧逻辑不满足**

Run: `node --test tests/unit/store.test.mjs && npx playwright test tests/browser/config.spec.mjs --project=chromium`
Expected: 旧 local 默认、假在线和 endpoint 覆盖断言失败。

- [x] **Step 3: 实现统一存储并保留临时兼容委托**

`NovelAPI` 的旧凭据方法暂时委托 `NovelStore`，避免页面迁移期间分叉；固定 endpoint，删除旧自定义覆盖。存储写失败必须可见，不得报告持久保存成功。

- [x] **Step 4: 统一首页、阅读器和配置页状态 UI**

加入 FimTale 设置入口、APIPermission/最多 3 对说明、remember 风险提示和清除按钮。只有主动测试或真实成功响应可进入 verified。

- [x] **Step 5: 验证与 checkpoint**

Run: `node --test tests/unit/{store,security}.test.mjs && npx playwright test tests/browser/{baseline,security,config}.spec.mjs --project=chromium && git diff --check`
Expected: 全部通过；测试报告和 DOM 不出现测试 APIPass 的值。

### Task 4: 安全 API 传输和本地只读契约工具

**Files:**
- Create: `tests/unit/api-transport.test.mjs`, `tests/manual/contract.html`, `tests/manual/contract.js`, `tests/manual/README.md`
- Modify: `assets/novel-api.js`, `assets/novel-store.js`, `assets/page-api-config.js`

**Interfaces:**
- `NovelAPI.requestRead(endpoint, params = {}, {ttlMs = 0, dedupe = true} = {}) -> Promise<Object>`。
- `NovelAPI.makeRequest(endpoint, params, options)` 保留兼容；支持 `method`、`body`、`authPlacement`、`kind:'read'|'write'`。
- `NovelAPI.clearCache()`；凭据或 auth mode 变化必须调用。
- 契约工具输出 `{name, ok, status, detail, fields}`，不得包含密钥、完整请求 URL 或私有正文。

- [x] **Step 1: 写传输失败测试**

断言 POST 模式 URL 不含凭据、body 含配对凭据且非 JSON 预检；GET 兼容模式有明确风险；所有请求即使 `dedupe:false` 也进节流；读最多三次总尝试，写不自动重试；HTTP/信封 403 都停止探测；body 读取失败可分类。

- [x] **Step 2: 运行并确认旧实现失败**

Run: `node --test tests/unit/api-transport.test.mjs`
Expected: URL 凭据、POST 节流、403 探测和写重试相关断言失败。

- [x] **Step 3: 重构传输并增加短期内存缓存**

读请求按 auth mode 构造 simple POST 或官方 GET；缓存键包含非秘密的凭据 revision，切换账号立即清空。日志只输出 path 和脱敏参数。保留无 UI 的旧写包装时，数组字段 JSON 编码且禁止自动重试。

- [x] **Step 4: 实现用户主动运行的契约工具**

依次提供核心 CORS、POST/GET 对照、topics 参数、章节 Menu/ParentInfo、评论/收藏/历史/标签/频道/用户检查；每项独立按钮，不默认批量运行，不执行写操作。明确指导用户在自己浏览器输入专用密钥，结果可复制为脱敏文本。

- [x] **Step 5: 自动验证并提前报告真实契约状态**

Run: `node --test tests/unit/{api-transport,store,security}.test.mjs && npx playwright test tests/browser/{baseline,security,config}.spec.mjs --project=chromium && git diff --check`
Expected: 自动测试通过。随后请用户按 `tests/manual/README.md` 运行核心检查；若核心 CORS/读取失败，立即暂停阶段 2 并报告方案 A 的核心阻断。

### Task 5: 端点适配器、topics 搜索和响应边界

**Files:**
- Create: `tests/unit/api-adapters.test.mjs`
- Modify: `assets/novel-api.js`, `tests/fixtures/api.mjs`, `tests/manual/contract.js`

**Interfaces:**
- `getTopics({q = '', page = 1, sortby = 'default'} = {}) -> Promise<{TopicArray, Page, TotalPage, ...}>`。
- `searchNovels(query, options = {})` 委托 `getTopics({...options, q: query})`。
- `getTag(tagName, {page = 1} = {})` 和 `getUpdates(tagName = '', {page = 1} = {})` 使用编码后的标签名路径段。
- `getComments(type, id, {page = 1} = {})`、`getFavorites({page = 1} = {})`、`getHistory({page = 1} = {})`、`getTags({page = 1} = {})`、`getChannels({page = 1} = {})`、`getChannel(channelId, {page = 1} = {})`、`getUser(userName)`。
- 这些 `page` 参数只在对应契约验证后发送；未验证时不显示内部翻页，提供主站“更多”链接，不再沿用通用 `limit/sort/order`。
- `paginationFrom(data) -> {page, totalPage, hasPrevious, hasNext}`；UI 不把 TotalPage 或本页条数夸大为精确总数。

- [x] **Step 1: 写参数白名单和响应边界失败测试**

覆盖 `q/page/sortby`，拒绝 `keyword/sort/order/limit`；候选 sortby 精确限定为 `default/publish/update/lasttime/wordcount/replies/views/rating`，且只有契约确认的值才进入生产 UI；标签名中文编码、页码正整数、空数组、缺字段、非 JSON 和 `Status:0`。

- [x] **Step 2: 运行并确认旧适配失败**

Run: `node --test tests/unit/api-adapters.test.mjs`
Expected: keyword、通用排序和标签路由断言失败。

- [x] **Step 3: 实现逐端点适配并记录契约来源**

每项注释区分“官方文档”“主站观察”“本地实测”。如果真实 topics 验证显示 q 无效，返回 `ERR_UNSUPPORTED_SEARCH`，UI 只能转主站，不能对当前页过滤冒充搜索。

- [x] **Step 4: 验证与 checkpoint**

Run: `node --test tests/unit/*.test.mjs && git diff --check`
Expected: 全部通过；报告 topics、章节、标签和动态各自“已实测/仅 fixture/不支持”的状态。

### Task 6: 查询串路由和异步 generation

**Files:**
- Create: `assets/novel-router.js`, `tests/unit/router.test.mjs`, `tests/browser/routing.spec.mjs`
- Modify: `assets/novel-reader.js`, `novel-reader.html`

**Interfaces:**
- `NovelRouter.parse(url) -> {view,id,type,q,sortby,page,chapter}`；view 仅允许 `home/topics/hot/latest/search/read/comments/favorites/history/tags/tag/channels/channel/user/updates`。
- `NovelRouter.toUrl(route) -> string`、`navigate(route, {replace:false})`、`start(handler) -> unsubscribe`。
- `NovelReader` 每次导航递增 generation；所有异步 DOM、滚动和 loading 更新接受当前 generation 守卫。

- [x] **Step 1: 写路由和竞态失败测试**

覆盖所有批准视图、旧 `id/novel/chapter` 兼容、非法页码/排序回退、刷新、Back/Forward；延迟章节请求后切 HOT，最终只能有一个活动 section；旧请求的 finally 不得滚动或改 loading。

- [x] **Step 2: 证明旧行为失败**

Run: `node --test tests/unit/router.test.mjs && npx playwright test tests/browser/routing.spec.mjs --project=chromium`
Expected: pushState/popstate 和异步覆盖断言失败。

- [x] **Step 3: 实现集中路由与 generation**

所有导航经 Router，不再从卡片直接拼接 DOM 状态。只在请求仍属当前 generation 时渲染；缓存命中也走相同守卫。非法路由显示可恢复错误而非空白页。

- [x] **Step 4: 验证与 checkpoint**

Run: `node --test tests/unit/*.test.mjs && npx playwright test tests/browser/{baseline,security,config,routing}.spec.mjs --project=chromium && git diff --check`
Expected: 全部通过，无多个活动 section。

### Task 7: 发现页、搜索/排序/分页和统一状态组件

**Files:**
- Create: `assets/novel-ui.js`, `tests/browser/discovery.spec.mjs`
- Modify: `assets/novel-reader.js`, `novel-reader.html`, `assets/classic.css`

**Interfaces:**
- `NovelUI.renderState(container, {kind, message, action})`，kind 为 `loading|empty|error|no-credentials|unsupported`。
- `NovelUI.renderTopicList(container, items, {onOpen})`。
- `NovelUI.renderPagination(container, {page,totalPage,hasPrevious,hasNext}, onPage)`。
- 搜索使用 Router 的 `q/sortby/page`；手动刷新使用 `dedupe:false` 且绕过 TTL，但仍节流。

- [x] **Step 1: 写发现页失败测试**

覆盖真实过滤结果、空结果、失败、无凭据单一 CTA、unsupported 转主站、上下页、排序、刷新、中文 IME Enter 不提交、本页 N 项而非全站总数、官方热门顺序和 LCARS Score 命名。

- [x] **Step 2: 运行并确认旧 UI 失败**

Run: `npx playwright test tests/browser/discovery.spec.mjs --project=chromium`
Expected: 分页、IME、状态区分和路由恢复断言失败。

- [x] **Step 3: 实现通用卡片、分页和视图状态**

移除生产 Mock Data 标记；目录回退不得继续标题为 Novel Catalog。保留官方 NewlyPostTopicArray 顺序，派生分仅在字段存在时计算并明确为 LCARS Score。

- [x] **Step 4: 验证与 checkpoint**

Run: `npx playwright test tests/browser/{baseline,routing,discovery}.spec.mjs --project=chromium && node --test tests/unit/*.test.mjs && git diff --check`
Expected: 全部通过；若真实搜索不支持，unsupported 路径及主站外链必须有测试和明确报告。

### Task 8: 作品阅读、只读评论和本地续读

**Files:**
- Create: `assets/novel-progress.js`, `tests/unit/progress.test.mjs`, `tests/browser/reading.spec.mjs`
- Modify: `assets/novel-ui.js`, `assets/novel-reader.js`, `novel-reader.html`, `assets/classic.css`

**Interfaces:**
- `NovelProgress.save({mainId,chapterId,title,scrollRatio})`、`get(mainId)`、`list()`、`remove(mainId)`、`clear()`；key 为 `lcars_reading_progress_v1`，最多 50 部。
- `NovelUI.renderComments(container, comments, {onPage, externalReplyUrl})`。
- 阅读视图支持 `view=comments&type=topic&id=...&page=...`，正文与评论共用安全渲染。

- [x] **Step 1: 写阅读与评论失败测试**

覆盖评论作者/时间/分页/危险 HTML、回复只跳主站、章节 Menu 缺失降级、进度保存/恢复/清除、损坏 JSON、存储拒绝、50 部淘汰、滚动恢复在正文渲染后执行且不响应旧 generation。

- [x] **Step 2: 运行并确认功能缺失**

Run: `node --test tests/unit/progress.test.mjs && npx playwright test tests/browser/reading.spec.mjs --project=chromium`
Expected: 评论 UI 和进度接口相关断言失败。

- [x] **Step 3: 实现垂直切片**

评论仅在用户主动打开时请求；收藏/回复等写行为使用明确主站链接。远程 `/history` 不在本任务写回；本地进度包含 schema 校验和隐私清除入口。

- [x] **Step 4: 验证并报告契约降级**

Run: `node --test tests/unit/*.test.mjs && npx playwright test tests/browser/{routing,discovery,reading}.spec.mjs --project=chromium && git diff --check`
Expected: 全部通过。若评论或 Menu 真实契约失败，隐藏/禁用对应能力并保留主站入口，立即报告，不称该项完成。

### Task 9: 收藏、历史、标签、频道、用户和条件动态视图

**Files:**
- Create: `tests/browser/account-and-taxonomy.spec.mjs`
- Modify: `assets/novel-ui.js`, `assets/novel-reader.js`, `novel-reader.html`, `tests/fixtures/api.mjs`

**Interfaces:**
- `renderFavorites(container, data, {onOpen,onPage,externalManageUrl})`、`renderHistory(container, items, {onOpen,onPage})`、`renderTags(container, items, {onOpen,onPage})`。
- `renderChannel(container, data, {onOpenTopic,onPage})`、`renderUser(container, data, {onOpenTopic})`、`renderUpdates(container, items, {onOpen,onPage})`。
- 所有视图复用 `renderState`、安全 URL、分页和 generation；没有通用未校验的 `innerHTML` 捷径。

- [x] **Step 1: 为每个视图写入口、成功、空、错误和分页测试**

另覆盖频道 ID 不进入 `/t/{id}`、标签名而非数字 ID、作者公开资料、收藏/历史仅主动只读加载、管理操作跳主站、动态契约不支持时不显示内部导航。

- [x] **Step 2: 运行并确认缺失**

Run: `npx playwright test tests/browser/account-and-taxonomy.spec.mjs --project=chromium`
Expected: 新视图入口及频道/标签正确路由断言失败。

- [x] **Step 3: 逐视图实现并在每个失败点分级降级**

优先收藏/历史，再标签/频道/用户，最后条件动态。不要把一个视图的失败掩盖成其他视图空数据；每项记录实际契约状态。

- [x] **Step 4: 运行完整浏览器回归并 checkpoint**

Run: `npx playwright test --project=chromium && node --test tests/unit/*.test.mjs && git diff --check`
Expected: 全部通过；交付清单逐项标明“完成并 fixture 验证 / 真实契约验证 / 降级及原因”。

### Task 10: 请求预算和跨视图回归加固

**Files:**
- Create: `tests/browser/request-budget.spec.mjs`
- Modify: `assets/novel-api.js`, `assets/novel-reader.js`

**Interfaces:**
- 只读短期缓存默认 TTL 300000ms，仅用于 home/topics/tags/channels 等可安全复用的数据；凭据 revision 变化立即失效。
- 每个视图提供手动刷新，绕过缓存但不绕过节流。

- [x] **Step 1: 写缓存、切号和退避失败测试**

HOME/HOT/LATEST 往返不重复请求；手动刷新只增加必要请求；切号不能读到旧账号收藏；429/5xx 有限退避，403/404 不重试；失败缓存不得伪装成功。

- [x] **Step 2: 运行并确认重复请求或串号风险**

Run: `npx playwright test tests/browser/request-budget.spec.mjs --project=chromium`
Expected: 未缓存视图或凭据 revision 相关断言失败。

- [x] **Step 3: 最小实现并跑全部回归**

Run: `npx playwright test --project=chromium && node --test tests/unit/*.test.mjs && git diff --check`
Expected: 全部通过，请求计数符合断言。

### Task 11: LCARS 组件、移动端和可访问性

**Files:**
- Create: `tests/browser/responsive-accessibility.spec.mjs`
- Modify: `assets/classic.css`, `assets/lcars-responsive.js`, `assets/lcars-ui.js`, `assets/novel-ui.js`
- Modify: `classic-standard.html`, `novel-reader.html`, `api-config.html`, `about.html`

**Interfaces:**
- 所有卡片/分页/面板使用原生 link/button 或完整等价键盘语义。
- 保留 24.2 的 `lcars-text-bar`、`buttons justify-*`、`lcars-list` 组件边界；不引入 v26-only DOM 依赖。

- [x] **Step 1: 写窄屏、长文本和键盘失败测试**

在 360/375/390/414/768/1024/1440px 断言主要导航矩形位于视口内、无页面横向溢出；长中文标题和错误换行；Tab/Enter/Space 可打开卡片和分页；搜索有名称、aria-live 适度、IME 安全、reduced-motion 无平滑滚动。

- [x] **Step 2: 运行并记录当前失败截图**

Run: `npx playwright test tests/browser/responsive-accessibility.spec.mjs --project=chromium`
Expected: 首页/关于页右侧导航裁切和键盘卡片断言失败；保存前后截图供审查。

- [x] **Step 3: 采用官方 24.2 组件并修复布局**

迁移分区标题、章节按钮和状态列表；按官方支持范围转换面板，不机械替换所有 panel。移除装饰列造成的多余滚动高度，保留 LCARS 视觉比例。

- [x] **Step 4: 跨浏览器与完整回归**

Run: `npx playwright install firefox webkit && npx playwright test --project=chromium && npx playwright test tests/browser/{security,baseline,responsive-accessibility}.spec.mjs --project=firefox --project=webkit && node --test tests/unit/*.test.mjs && git diff --check`
Expected: 全部通过；若某浏览器无法运行，报告实际错误，不写成通过。

### Task 12: 生产 artifact、CI/CD、许可与文档

**Files:**
- Create: `.github/workflows/ci.yml`, `.github/workflows/pages.yml`, `scripts/prepare-pages.mjs`, `tests/static/check.mjs`
- Create: `.nojekyll`, `404.html`, `assets/OFL-Antonio.txt`
- Modify: `README.md`, `docs/superpowers/specs/2026-11-30-static-reader-completion-design.md`（只更新实际验证状态）
- Test: `tests/static/check.mjs`, 全部现有测试

**Interfaces:**
- `node scripts/prepare-pages.mjs <output-dir>`：从显式 allowlist 生成临时发布目录，不含源码文档、tests、legacy 和无入口模板示例 HTML。
- `pages.yml` deploy 仅在 `main` 且 `github.event.repository.private == true` 时运行；公开仓库或可见性未知时跳过并说明，不自动公开回退。

- [x] **Step 1: 写 artifact 与部署门失败测试**

断言产物有所需 HTML/assets/404/.nojekyll/OFL，排除 `legacy/`、测试工具、fixtures、文档和示例 HTML；检查内部链接、静态署名、无调试密钥输入。检查 deploy 的 private 条件与最小权限。

- [x] **Step 2: 生成产物并验证检查能发现问题**

Run: `check_dir=$(mktemp -d) && node tests/static/check.mjs "$check_dir"`
Expected: FAIL，明确指出缺失的生产文件；不得向该目录复制任何真实本地凭据。

- [x] **Step 3: 实现 artifact allowlist、CI、Pages 工作流和文档**

PR/分支只测试；只有私有 main 可 deploy。permissions 最小化，Actions 版本固定，Pages 并发防止相互覆盖。README 写明功能限制、契约结果、存储、本地测试、部署和回滚；补全 OFL 和静态署名。

- [x] **Step 4: 全量本地验收**

Run: `npm run test:unit && npm run test:browser && npm run test:static && git diff --check && git status --short`
Expected: 全部通过；若真实契约尚未运行，最终报告明确列出未验证项，不能声称完整端到端完成。

- [x] **Step 5: 发布前独立审查与用户门**

进行全分支安全/正确性 review 和真实浏览器走查；先给出变更、测试、失败、降级和未验证清单。未经用户明确授权不 commit/push/deploy；仓库私有化或 Pages 可见性未确认时保持仅本地。

## Final Reporting Format

每个任务及最终交付都使用四段事实清单：

1. **已实现**：具体文件与用户可见行为。
2. **验证证据**：实际运行的命令、通过数量和浏览器范围。
3. **失败/降级**：失败端点、错误、影响视图、主站替代入口；没有则写“无”。
4. **仍未验证**：真实 API、字段、Pages 设置或设备范围；没有则写“无”。

不得用“应该可用”“理论上完整”替代证据，也不得在功能失败时继续称为“完整版”。
