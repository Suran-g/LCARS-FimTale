# LCARS-FimTale 静态阅读器

基于 LCARS 24.2 视觉语言的 FimTale 只读阅读器。纯 HTML/CSS/原生 JavaScript，
部署形态是 GitHub Pages 静态文件，没有应用构建步骤，也没有后端或共享密钥。

> **当前定位：核心静态阅读器，不是已通过完整线上验收的“完整版”。**
> 自动测试全部使用合成 fixture；真实 FimTale 契约只覆盖下表列出的少数读取。
> 未验证项在界面和本文中均保留限制，不能把 fixture 通过当作线上验证通过。

## 1. 功能状态

### 1.1 已实现并有自动测试覆盖

- 阅读器首页：编辑精选、公告、近日热门、最近更新（使用上游返回顺序）。
- 发现/作品列表：`/topics` 的 `q`、`page` 和受白名单限制的 `sortby`。
- 作品/章节阅读、章节目录、上下章、作者、封面、标签、频道入口。
- 只读评论视图；回复操作跳转 FimTale 主站。
- 收藏、历史：用户主动打开时只读加载；管理操作跳转 FimTale 主站。
- 标签、频道、用户公开资料视图。
- 本地续读：保存章节与滚动比例，可清除；不会上传。
- 浏览器前进/后退/刷新/分享链接恢复路由状态；请求代次防止旧响应覆盖新视图。
- 360–1440 CSS px 响应式布局与键盘操作；Chromium、Firefox、WebKit 全量自动回归。

### 1.2 真实契约验证状态（2026-12-01，用户专用密钥本地运行）

| 端点/行为 | 状态 |
|---|---|
| `POST /` | 真实运行通过 |
| `GET /` | 真实运行通过 |
| `GET /topics?page=1`、`GET /topics?page=2` | 真实运行通过（观察到 20 条/页） |
| `/topics` 的 `q` | 真实运行通过；无匹配查询返回 0 条，确认过滤生效 |
| `/topics` 的 `sortby` | 候选值被接受；**排序方向与精确顺序未验证** |
| `GET /t/4` | 真实运行通过；响应含 `Menu`、`ParentInfo` |
| 评论、收藏、历史、标签、频道、频道详情、用户 | **仅 fixture/自动测试，未做真实契约验证** |
| 动态 `/updates/{标签名}` | **未支持**；不发送请求，只提供主站入口 |
| 匿名 `/api/v1` 读取 | 观察到 403；本应用不内置共享密钥，也不伪造匿名访问 |

自动测试和 fixture 只能证明前端在既定响应结构下的行为，不能替代上表的真实运行。

### 1.3 明确不做

- 不发布评论、不增删收藏、不修改资料、不上传头像或修改密码。
- 不把本地续读进度写回 FimTale，不宣称跨设备同步。
- 不提供代理后端、共享站点密钥或匿名 API。
- 不升级 LCARS v26/v27，不重做主题；保留 24.2。

## 2. 凭据、请求与隐私

### 2.1 你需要自己的 FimTale 凭据

- 在 FimTale 账号设置中确认 API 权限并生成专用 `APIKey` / `APIPass`
  （官方说明每个账号最多 3 对）。不要把密钥提交到仓库、issue、CI Secrets 或聊天中。
- 生产 endpoint 固定为 `https://fimtale.com/api/v1`，页面不允许任意 endpoint。
- 未配置凭据时，阅读器显示配置入口，不发送 FimTale 请求。

### 2.2 存储策略

- 新保存的凭据默认写入 **当前标签页的 `sessionStorage`**：刷新保留，新标签页不共享。
- 只有勾选“记住密钥”后才写入 `localStorage`；同源 XSS 或共享设备会扩大风险。
- 旧版 `localStorage` 凭据会在首次运行时迁移到 `sessionStorage` 并删除旧值。
- “清除凭据”同时删除两种存储中的密钥、验证状态和旧端点记录，保留主题偏好。
- 阅读进度单独保存在 `localStorage` 的 `lcars_reading_progress_v1`，最多约 50 部，
  仅用于本浏览器续读，不包含凭据，也不会发送到任何服务器；可在界面中清除。

### 2.3 GET 请求会把密钥放进 URL（已知风险）

真实契约显示 `/topics` 与 `/t/{id}` 的 POST 读取不可用，因此这两个端点的读取固定使用
GET，`APIKey` / `APIPass` 会进入请求查询串。浏览器历史、上游/代理日志、浏览器扩展和
Referer 策略都可能暴露它；前端无法消除该风险，只能明确提示。

- 首页 `/` 可选择 POST（凭据在 urlencoded 请求体）或 GET（凭据在 URL）。
- 其余尚未完成真实验证的读取保守使用 GET。
- 页面 CSP 将 `connect-src` 限制为 `'self'` 和 `https://fimtale.com`。

### 2.4 搜索与排序限制

`q` 的过滤行为已有真实证据；`sortby` 的候选参数被接受，但**排序方向和精确顺序未验证**。
界面不会把它宣称为已验证的官方排序。动态视图在契约明确前保持不支持，不发送猜测请求。

## 3. 本地运行与测试

```bash
npm install
npx playwright install --with-deps chromium firefox webkit  # Linux；macOS/Windows 可省略 --with-deps

node tests/server.mjs
# 打开 http://127.0.0.1:4173/
```

测试命令：

```bash
npm run test:unit            # Node 单元测试（当前 95 项）
npm run test:static          # 生成 .pages-dist 并检查生产 artifact
npm run test:browser         # Playwright：Chromium + Firefox + WebKit
npm run test:browser:chromium # 仅 Chromium 的快速回归
npm test                     # unit + static + 全浏览器
```

- `test:browser` 会运行三个浏览器项目；CI 同样安装并运行三者。
- 全部自动测试拦截 FimTale 请求并使用合成 fixture，不读取真实密钥，不调用写接口。
- `.pages-dist/` 是忽略的临时产物，不提交。
- 不要并发启动两个 Playwright 套件；它们共享 `test-results/`，可能产生 trace 文件竞争。

### 3.1 本地真实契约检查工具（手工、只读）

工具位于 `tests/manual/contract.html`，**永远不会进入生产 artifact**：

```bash
node tests/server.mjs
# 打开 http://127.0.0.1:4173/tests/manual/contract.html
```

- 使用你自己的专用测试密钥；凭据只写入当前标签页 `sessionStorage`。
- 每次只运行你点击的一项；没有“全部运行”，页面加载时不发请求。
- 只调用只读端点，不执行任何写 Action；不保存响应正文，不回显完整密钥或完整带密钥 URL。
- 先运行“核心 CORS / 首页读取”；失败时运行“POST / GET 对照”，六种组合只有全部成功才是通过，
  部分成功必须记录为 partial，不能当作 PASS。
- 结果摘要只含状态、数量、字段名和脱敏细节，可复制到本地报告。
- 详细判定标准见 `tests/manual/README.md`。

## 4. 生产 artifact 与 GitHub Pages

### 4.1 显式 allowlist

```bash
node scripts/prepare-pages.mjs .pages-dist
node tests/static/check.mjs .pages-dist
```

发布内容仅为：

- 7 个生产 HTML：`index.html`、`classic-standard.html`、`novel-reader.html`、
  `api-config.html`、`apikey-login.html`、`about.html`、`404.html`；
- `.nojekyll`；
- `assets/` 下生产页面实际加载的 `classic.css`、Antonio 字体、提示音、
  共享脚本、阅读器/API/安全/存储模块；
- `assets/OFL-Antonio.txt`。

**不会发布**：`tests/`、`legacy/`、`docs/`、`scripts/`、`.github/`、`.superpowers/`、
fixtures、截图、测试结果、契约工具、`package.json`、lockfile、Playwright 配置、README。
未使用的 LCARS 模板示例页（`classic-ultra`、`lower-decks*`、`nemesis-blue-*`）
及其专属 CSS/音频已从仓库移除；静态检查仍会阻止这些文件被误加入发布产物。

`tests/static/check.mjs` 会实际检查 artifact：


`404.html` 由 GitHub Pages 在任意深度的缺失路径上返回，因此其中所有本地
CSS/恢复链接都使用项目站基路径 `/LCARS-FimTale/` 的绝对地址，而不是相对路径。
静态检查器会把该前缀解析到 artifact 根目录。若仓库/site 改名，或改用自定义域名、
根站点/用户站点，请同时修改 `404.html`、`scripts/prepare-pages.mjs` 的
`PROJECT_BASE_PATH` 和 `tests/browser/not-found.spec.mjs`（根部署时为 `/`）。


- 必需文件齐全，且不存在 allowlist 之外的文件；
- HTML/CSS 内部链接与字体/音频引用可解析；
- 活动页无内联 `<script>`、内联事件属性或 `javascript:` URL；
- 每个页面含静态 `with modifications` 署名和 TheLCARS 链接；
- 无已知 fixture 凭据、GitHub/AWS 令牌或私钥块，无 `tests/manual` 引用；
- Antonio OFL 全文完整；
- 失败时退出码非 0，CI 不会继续部署。

### 4.2 CI 与部署门

- `.github/workflows/ci.yml`：PR、任意 push 和手工触发时运行 unit、static 和
  Chromium+Firefox+WebKit 浏览器测试；权限仅 `contents: read`；不接收 FimTale 密钥。
- `.github/workflows/pages.yml`：只在以下条件同时满足时构建并部署：
  - 触发 ref 为 `refs/heads/main`；
  - `github.event.repository.private == true`。
- 公开仓库、可见性未知或不支持的事件载荷：部署 job 跳过并输出 notice，
  **不会回退到公开部署**。
- 仅 deploy job 拥有 `pages: write` 和 `id-token: write`；构建 job 仅 `contents: read`。
- 使用官方 Pages actions（`upload-pages-artifact`、`deploy-pages`），固定到完整 commit SHA；
  使用 `concurrency: github-pages` 防止并发部署互相覆盖。
- 上传时必须启用 `include-hidden-files: true`，否则 `.nojekyll` 会被打包器排除。
- 部署工作流自身在 build 中运行 unit/static 作为 artifact 门；建议在分支保护中要求 CI 的
  unit/static/browser 检查通过后再合并到 `main`，避免绕过浏览器回归。

### 4.3 部署前用户步骤（本任务未执行）

1. 用户自行将仓库设为私有，并确认当前 GitHub 计划下 Pages 的可用性与**实际可见性**；
   私有仓库不自动等于 Pages 网站私有。
2. 在仓库 Settings → Pages 中把 Source 设为 **GitHub Actions**。
3. 合并到 `main` 后观察 Actions：只有私有仓库门通过才会 deploy。
4. 部署后手工检查 `/`、`/novel-reader.html`、`/404.html` 与静态资源子路径。
   本任务没有执行 commit、push、deploy，也没有修改仓库可见性或 Pages 设置。

### 4.4 回滚

- 在 Actions 历史中重新运行上一份已知可部署的 `pages.yml` 版本；
- 或 revert 引起问题的提交并推送到 `main`，让受门控的部署重新生成 artifact；
- 紧急情况下在仓库 Settings → Pages 停用站点。
- artifact 不提交到仓库，因此回滚依赖 git 历史与 Actions 运行记录，而不是回退生成目录。

## 5. 项目结构

```
index.html                  入口，跳转 classic-standard.html
classic-standard.html       首页
novel-reader.html           阅读器主应用
api-config.html             凭据配置
apikey-login.html           旧入口兼容跳转
about.html                  项目、署名与许可
404.html                    GitHub Pages 404（静态，无内联脚本）
.nojekyll                   关闭 Jekyll 处理
assets/
  classic.css               LCARS 24.2 主题与项目补充样式
  lcars*.js                 模板行为、共享 UI、响应式适配
  novel-*.js                API 传输/适配、安全渲染、路由、存储、进度、视图
  page-*.js                 首页与配置页入口
  Antonio-*.woff            Antonio 字体
  OFL-Antonio.txt           Antonio 上游 OFL 1.1 全文
  beep1-3.mp3               生产页面使用的按键音
scripts/prepare-pages.mjs   生产 artifact allowlist 生成器
tests/
  unit/                      Node 单元与 artifact/workflow 检查
  browser/                   Playwright fixtures 浏览器回归
  static/check.mjs           artifact 静态检查器
  manual/                    本地只读契约工具（不发布）
legacy/                     早期测试页（不发布）
docs/superpowers/           设计/计划（不发布）
```

## 6. 许可与署名

- 视觉模板：**LCARS Inspired Website Template** by Jim Robertus，
  <https://www.thelcars.com>。本项目保留可点击署名，并标注
  `LCARS Inspired Website Template by www.TheLCARS.com, with modifications.`。
- 本项目基于 LCARS 24.2，未升级 v26/v27；修改包括样式适配、页面结构、
  安全渲染、API 集成、路由与可访问性。
- Antonio 字体（Vernon Adams / The Antonio Project Authors）以 SIL Open Font
  License 1.1 授权，完整文本见 `assets/OFL-Antonio.txt`，来源为
  <https://github.com/google/fonts/tree/main/ofl/antonio>（2026-12-01 核验，
  Google Fonts 元数据标注 `license: "OFL"`）。
- LCARS 视觉风格与《星际迷航》相关权利归其权利人；本项目为非商业个人项目，
  不主张相关权利。上述署名与 OFL 不构成对 LCARS 模板公开再分发许可问题的法律结论；
  用户已决定自行将仓库私有化以降低源码再分发风险，仓库设置不由本代理更改。
- FimTale 网站与 API 权利归其运营方；本项目不存储、转发或商用 API 返回内容。

## 7. 仍未验证 / 已知限制

- 真实契约仅覆盖 `/`、`/topics` 的 `q/page/sortby` 接受情况和 `/t/4`；
  评论、收藏、历史、标签、频道、用户等附属端点的真实响应、分页与 CORS 仍未验证。
- `/topics` 的 `sortby` 排序方向/精确顺序未验证；不能宣称官方排序已通过。
- 动态（updates）视图按设计保持不支持，不发送请求。
- 未在本任务中执行真实 GitHub Pages 部署，也未验证私有仓库下 Pages 的实际可见性。
- 响应式自动矩阵覆盖 360/375/390/414/768/1024/1440 CSS px；真实移动设备、
  屏幕阅读器组合与更多浏览器版本未逐一人工验收。
- 私有仓库门依赖 `github.event.repository.private`；若未来 GitHub 事件结构变化，
  部署只会在门不成立时跳过，不会自动公开。
