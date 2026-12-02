# FimTale 只读契约检查（本地手工工具）

- 文件：`contract.html`、`contract.js`、本说明
- 用途：在**你自己的浏览器**中，用**你自己的专用 APIKey / APIPass**，主动验证 FimTale `/api/v1` 的真实读取契约与浏览器 CORS。
- 定位：测试工具，不是产品页面。它必须被排除在 GitHub Pages 生产 artifact 之外（见设计文档 13.1），也不会进入 CI 自动流程。
- 禁止：把真实密钥交给 Claude、写进 issue/PR/聊天、提交到仓库或 GitHub Secrets；用本工具执行任何写操作。

自动测试全部使用合成 fixture，**fixture 通过不等于真实 API、CORS 或 POST 兼容性已验证**。只有你按本说明真实运行并记录结果，才算完成本地契约检查。

## 1. 准备

1. 在 FimTale 设置页确认账号具备 API 权限，并生成一对**专用**测试密钥（文档说明每个账号最多 3 对）。不要复用日常密钥。
2. 在仓库根目录启动仅监听本机的静态服务器，例如：

   ```bash
   node tests/server.mjs
   # 然后打开 http://127.0.0.1:4173/tests/manual/contract.html
   ```

   或：

   ```bash
   python3 -m http.server 8080 --bind 127.0.0.1
   # 然后打开 http://127.0.0.1:8080/tests/manual/contract.html
   ```

   不要用 `file://` 打开：脚本加载、CSP 与跨域行为都会和真实静态托管不一致。

## 2. 运行

1. 在“专用凭据”区域输入 APIKey / APIPass，点击“载入到当前标签页会话”。
   - 凭据只写入当前标签页的 `sessionStorage`，不会写入 `localStorage`。
   - 输入框会被清空；页面不会回显密钥。
2. **先运行“核心 CORS / 首页读取”**，这是核心发布门（默认 POST 模式）。
   - 页首始终显示**首页认证模式**（从生产存储 `NovelStore` 实时读取，斜杠后的检查不会修改它）。它只决定 `/` 的读取方式：`/topics` 与 `/t/{id}` 已由真实契约确认固定使用 GET，其余未验证读取端点也保守使用 GET。
   - 每条结果以 `[首页模式=POST|GET]` 标注记录时的首页模式，并在 `detail` 中写明本次检查的「有效方法」（例如 `有效方法：GET /topics`）。不要把这个首页模式理解成所有检查的方法。
   - 若失败：再单独运行“POST / GET 对照”。该检查对 `/`、`/topics（page=1）`、`/t/4` 分别显式发送 POST 与 GET（共六次），逐项列出 `方法 + 端点` 与状态分类（如 `HTTP 403`、`ERR_NETWORK`）。不要把部分成功当作通过。
   - 两者都失败：停止后续检查，按第 5 节立即报告“方案 A 核心阻断”；不要用代理、mock 或“应该可以”替代结论。
   - POST 失败但 GET 成功：该端点应使用 GET；生产传输已对 `/topics` 与 `/t/{id}` 固定 GET，并保留“密钥会进入请求 URL”的风险提示。
   - 若成功：再按需逐项点击其余按钮。
3. 每次只点击一个检查；工具没有“全部运行”，也不会在页面加载时发请求。
4. 完成后点击“清除本页凭据”，然后关闭标签页。

## 3. 检查项与判定

结果统一为 `{name, ok, status, detail, fields}`：

- `name`：检查名；`ok`：本次检查是否通过；`status`：`read-ok`、`comparison-ok`、`comparison-partial`、`comparison-failed`、`field-missing`、`HTTP 403`、`ERR_NETWORK` 等分类。
- `detail`：以 `[首页模式=POST|GET]` 开头，随后写明本次检查的「有效方法」，再给出布尔判断、数量和字段缺失说明，经 `NovelSecurity.redactSecrets` 脱敏；不会复制上游 `ErrorMessage` 原文。
- `fields`：响应顶层字段名列表，**不包含字段值**。

| 按钮 | 检查内容 | 判定要点 |
|---|---|---|
| 核心 CORS / 首页读取 | 用生产传输层读取 `/`（`detail` 显示首页模式决定的 `有效方法`） | 成功解析 JSON 对象即说明本次会话下核心读取与 CORS 可用 |
| POST / GET 对照 | 对 `/`、`/topics（page=1）`、`/t/4` 分别显式发送 POST 与 GET，共六次请求 | 每项单独列出方法与状态分类；只有六种组合全部成功才是 `comparison-ok`，部分成功为 `comparison-partial`，全部失败为 `comparison-failed`。POST 的凭据与参数只放在 urlencoded 请求体、不出现在 URL；GET 走官方查询串，会把凭据放进 URL，属已知风险。该检查不读取也不修改当前首页认证模式 |
| topics 参数 | `/topics` 的 `page`、`q`、候选 `sortby`（`default/publish/update/lasttime/wordcount/replies/views/rating`），固定 GET，凭据在 URL | 无匹配词的 `q` 仍返回条目，说明 `q` 很可能被忽略；sortby 候选逐个尝试，记录被接受/失败与数量；只统计数量，不读取标题或正文，被接受不等于已确认排序方向；`q/sortby` 语义仍属未验证 |
| 章节 Menu / ParentInfo | `/t/4` 等探测作品，固定 GET，凭据在 URL | 看 `TopicInfo`、`Menu`、`ParentInfo`、`IsChapter` 是否存在；缺失时目录/上下章需降级 |
| 评论 | `/comments/topic/4` | `CommentArray` / `MainComment` 是否存在 |
| 收藏 | `/favorites`（page=1） | 收藏数组是否存在（账号相关，可能需要登录态） |
| 历史 | `/history`（page=1） | `HistoryTopics` 是否存在；本工具只读，不写回进度 |
| 标签 | `/tags`（page=1） | `TagArray` 是否存在；标签详情仍按标签名路径，本按钮不探测该路径 |
| 频道 | `/channels`（page=1） | `ChannelArray` 是否存在 |
| 用户 | `/u/{公开用户名}` | 需在输入框填写公开用户名；看 `IsUser` / `UserInfo` / `UserArray` 结构，并记录公开作品字段名（`TopicArray`/`Topics`/`WorksArray`/`Works`）是否存在 |

说明：

- 若“topics 参数”中无匹配词的 `q` 仍返回条目，且后续确认 `q` 并未过滤，生产适配器应把搜索契约状态设为 `unsupported`；界面只能提供 FimTale 主站搜索外链，不能对当前页做客户端过滤后冒充搜索。
- `ok=false` 可能是权限、Cookie、CORS、字段改名或该账号没有数据，不代表页面可以伪造成功。请记录 `status` 与 `detail`。
- 本工具不检查任何写接口，也不会调用 `/settings` 的 `Action`。

## 4. 结果记录

点击“生成脱敏摘要”后，复制文本框内容。摘要只包含：

- 检查名、PASS/FAIL、状态分类；
- 数量、字段存在性和顶层字段名；
- 不含密钥、完整请求 URL、响应正文、标题、用户名或评论内容。

建议在报告中额外写上：浏览器与版本、操作系统、日期、运行的是 POST 模式还是 GET 对照、失败项的状态分类。截图前确认没有露出密钥或完整 URL。

## 5. 失败分级

- **核心 CORS / 首页读取失败**：先看 POST / GET 对照。只有 POST 与 GET 都失败，才是核心发布门失败；此时立即停止阶段 2 的端点接线，报告“方案 A 在纯静态 Pages 下无法满足核心读取目标”，不得静默切换到代理或继续宣称可用阅读器。
- **POST / GET 对照中只有 POST 失败**：该端点的 POST 读取不可用。生产传输已按端点固定策略：`/topics` 与 `/t/{id}` 只用 GET，首页按配置；不要为此增加运行时 POST→GET 自动回退。若首页 POST 也失败，首页可改用 GET 模式，并在 UI 明确提示“密钥会进入请求 URL”；不得声称 POST 风险已消除。
- **章节字段缺失**：正文可读时优先从主作品响应恢复目录；无法恢复则禁用目录/上下章控件并解释。
- **附属功能（评论/收藏/历史/标签/频道/用户）失败**：可隐藏对应视图并提供 FimTale 主站入口，记录限制，不展示破损页面或 mock 成功。

## 6. 安全边界

- 不自动运行、不批量运行、不执行写操作、不保存响应正文。
- 不显示密钥、完整请求 URL 或私有正文；错误信息统一脱敏。
- 页面 CSP 只允许 `connect-src https://fimtale.com`，脚本全部来自本仓库。
- 生产 artifact 构建时必须排除整个 `tests/` 目录；本工具不得发布到 Pages。
