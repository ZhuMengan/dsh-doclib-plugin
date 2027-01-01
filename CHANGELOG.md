# Changelog

本项目遵循 [Semantic Versioning](https://semver.org/lang/zh-CN/)；日期为本地日期（YYYY-MM-DD）。

## [0.1.2] - 2027-01-01

### 改进

- **界面改为极简浅色风格**：去掉蓝色主色与渐变，统一为黑白灰配色、细边框和克制的留白；主按钮改为深色实心，悬停只做轻微底色变化、不再位移或投影。
- 文档库：卡片去掉彩色文件图标块、阴影与悬浮上浮效果；标签与来源徽标改为无底色的灰字；分组圆点统一为灰阶；没有标签时侧栏不再显示空的「标签」分区。
- 编辑器：工具栏、标签页、保存状态、文档属性面板、续写条与 AI 修改弹出框统一为中性灰阶，聚焦只换边框色、不加蓝色光晕；画布去掉点阵背景；AI 按钮与弹窗图标块改为细边框/深色块；标题与数值改为 600 字重。
- 帮助入口改为右下角白色描边小按钮，弹出面板、右键菜单、弹窗、Toast 统一为低对比阴影与 6px 圆角。
- 应用窗口图标与页面 favicon 改为深色文档图标；面板 iframe 背景改为纯白。

## [0.1.1] - 2026-12-30

### 新增

- **新窗口编辑**：在文档库中新建、点开文档或导入文档时，以 Edge / Chrome 的**应用窗口模式**（`--app=<url>`）打开独立编辑窗口（`/doclib/ui?doc=<id>`）：没有标签栏、地址栏和书签栏，只有标题栏和编辑器，标题栏随文档名变化，并使用专属窗口配置目录，不混入日常浏览器标签页；不再挤在侧栏面板里，也不像一张普通网页。DSH 桌面端（Electron）会拦截 `window.open`，因此由宿主 `lib/openwindow.js` 调用 Edge/Chrome 的 `--app=` 启动，未安装 Edge/Chrome 时退回系统默认浏览器，浏览器不可用时仍回退到面板内编辑；页面补了内联 SVG 图标作为窗口/任务栏图标。
- **Markdown 导入**：`导入文档` 现支持 `.md` / `.markdown`（`lib/markdown.js`，零依赖）：标题、段落、加粗/斜体/删除线、行内代码、围栏代码块、引用（含嵌套）、有序/无序/嵌套列表、GFM 表格（含列对齐）、链接与自动链接、图片（data URL 或 http）、分隔线，忽略 YAML front matter；原始 HTML 一律转义，链接只放行 http/https/mailto/#，解析结果仍会经过白名单清洗。文档标题取首个 `h1`，没有 `h1` 时用文件名并自动补标题与「导入自 xxx.md」。
- **Markdown 导出**：编辑视图顶栏新增「导出 MD」，卡片菜单新增「导出为 Markdown」（`POST /doclib/api/export-md`），把当前文档转回 GFM Markdown 下载（`.md`，文件名取自标题）。
- 主面板停留在文档库时会定时（4 秒）以及窗口重新聚焦/切回前台时从后端刷新列表，独立窗口里的改动和删除能看到。

### 改进

- **界面圆角整体收紧**：按钮、卡片、输入框、弹窗、菜单等 66 处圆角按统一比例缩小（例如按钮 10px→5px、卡片 14px→6px、弹窗 16px→8px），观感更利落。
- 「添加 Word」按钮改名为「导入文档」，文件选择器接受 `.docx / .doc / .md / .markdown / .txt / .html` 等。
- 面板 iframe 的 `sandbox` 增加 `allow-popups allow-popups-to-escape-sandbox allow-downloads`。

### 发布

- **GitHub Actions 发布工作流**（`.github/workflows/publish.yml`）：推送 `v*` 标签后，校验标签与 `package.json` 版本一致、重新构建 UI 并确认无差异、跑 lint 与测试，最后通过 npm Trusted Publishing（OIDC）执行 `npm publish`（自动附带 provenance 证明），不再依赖 npm token 与 2FA。
- `package.json` 补充 `repository` / `homepage` / `bugs` 元数据（Trusted Publishing 要求仓库地址与 GitHub 仓库一致）。

## [0.1.0] - 2026-12-28

首个对外发布的版本。面向 DeepSeek Harness `0.4.0-rc.1`。

### 新增

- **左侧栏「文档库」入口**与内嵌面板（`lib/client.js`），可随时「返回会话」。
- **文档库管理**：新建、导入 `.docx`、分组、标签、搜索、排序，内容自动保存。
- **类 WPS 编辑器**：字体/字号/加粗/斜体/下划线/删除线、颜色、对齐、标题层级、引用、分隔线、日期、首行缩进、行距、页边距。
- **插入图片与表格**：本地图片自动缩放压缩后内嵌；表格支持 1–12 行、1–8 列、表头、`colspan`；单元格内可继续编辑。
- **右键「AI 修改」**：选中文字改选中部分，否则改整段；可撤销。
- **AI 全文润色**（`POST /doclib/api/ai/polish`）：按段交给当前模型润色并逐段回填，整篇可撤销。
- **流式空格续写**（`POST /doclib/api/ai/stream`，SSE）：增量写入续写建议，支持中途「停止」并真正中止模型调用；`Tab` 采纳 / `Esc` 忽略。
- **真正的 `.docx` 导出**（`POST /doclib/api/export`，`lib/docx.js`）：OOXML 打包（样式、标题、列表、引用、代码块、表格、内嵌图片、超链接、页边距与行距）。
- **AI 成稿自动入库**：`doclib_save` Agent 工具，以及工作区 `.docx` 定时扫描归档。
- **`.docx` 导入增强**：mammoth 解析时内嵌 PNG/JPEG/GIF 图片为 data URL。
- 完整工程化配套：`src/app.html`（界面源）+ `scripts/build-ui.mjs`（构建与 `--check`）、`scripts/lint.mjs`、`test/host.test.mjs`（无依赖测试）、`npm run build|lint|test|check`。

### 安全与数据健壮性

- 本地接口来源校验（`Host`/`Origin`/`Sec-Fetch-Site`）与每进程随机 `X-Doclib-Token`（`timingSafeEqual` 校验）。
- 页面 CSP（内联脚本 sha256、禁止外部脚本/样式/连接）、iframe `sandbox`、`referrerpolicy=no-referrer`。
- 宿主与前端双侧 HTML 白名单清洗器：移除脚本、事件属性、外链图片、SVG、`rowspan` 等；`style` 仅保留白名单属性。
- 存储层：`schemaVersion` 校验、跨进程文件锁、临时文件 + `fsync` + 原子重命名、`.bak` 版本、每日备份（7 份）、损坏隔离并从备份恢复。
- 请求体与内容上限：正文 800 万字符、单图 300 万字符、请求体 16/32 MB、导入 `.docx` 20 MB、文档 2000 篇。

### 许可

- 采用 **MITNC-1.0（MIT + NO CLAUDE）**，SPDX：`LicenseRef-MITNC-1.0`。
