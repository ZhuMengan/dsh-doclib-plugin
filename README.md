# dsh-doclib-plugin

DeepSeek Harness 文档库插件：在 DSH 左侧栏提供一个文档库，支持 `.docx` / `.md` 导入与导出，点开文档时弹出一个独立的应用窗口（无标签栏、无地址栏）来编辑，内置类 WPS 的正文编辑器，支持 AI 改稿、AI 全文润色、流式续写。

许可证：**MITNC-1.0（MIT + NO CLAUDE）**，见文末「许可」。

## 功能

- **文档库**：分组、标签、搜索、排序；新建文档；导入本地 `.docx`（mammoth 解析，保留标题、列表、表格、链接与内嵌图片）和 `.md` / `.markdown`（标题、段落、强调、删除线、行内代码与围栏代码块、引用、有序/无序/嵌套列表、GFM 表格、链接、图片、分隔线；原始 HTML 一律转义，链接只放行 http/https/mailto/#）。
- **极简浅色界面**：黑白灰配色、细边框、克制的留白与弱阴影；无渐变、无彩色徽标，卡片与工具栏悬停只做轻微底色变化。
- **新窗口编辑**：点开、新建或导入文档时，以 Edge / Chrome 的**应用窗口模式**（`--app=<url>`）打开独立编辑窗口：没有标签栏、地址栏和书签栏，只有标题栏和编辑器，标题栏显示文档名，使用专属窗口配置目录，不混入日常浏览器标签页；改动自动保存回文档库，面板里的文档列表会自动刷新。
- **类 WPS 编辑器**：字体、字号、加粗/斜体/下划线/删除线、文字颜色与底色、对齐、标题层级、引用、分隔线、日期、首行缩进、行距、页边距；编辑自动保存。
- **图片与表格**：内容 → 工具条可插入本地图片（自动缩放压缩后以 data URL 内嵌）和表格（1–12 行、1–8 列）；插入后可直接在单元格内输入文字。
- **右键「AI 修改」**：右键菜单保留剪切/复制/粘贴/全选，末尾多一项「AI 修改」；选中文字改选中部分，不选则改光标所在整段，支持撤销。
- **AI 全文润色**：审阅 → 工具条「AI 全文润色」在确认后把正文逐段交给当前模型润色（保留标题、列表、表格、图片等结构），结束后整篇可一键撤销。
- **空格续写（流式）**：在段末或空行按空格呼出续写建议，文字实时流式写入；生成中可点「停止」取消（会真正中止模型调用）；完成后 `Tab` 采纳、`Esc` 忽略，也可填写续写方向或「换个说法」。
- **导出 `.docx`**：把当前文档（标题、元信息、正文样式、标题层级、引用、分隔线、有序/无序列表、表格、内嵌图片、超链接）导出为真正的 WordprocessingML 包，可直接用 Word / WPS 打开。
- **导出 `.md`**：编辑视图顶栏「导出 MD」或卡片菜单「导出为 Markdown」，把文档转成 GFM Markdown 下载（文件名取自文档标题）。
- **AI 成稿自动入库**：
  - 给 Agent 注册了 `doclib_save` 工具，AI 写出成稿后可直接存入文档库；
  - 定时扫描 `~/Documents/deepseek-harness` 下的 `.docx`，自动归档入库（可在 `DSH_WORKSPACE_ROOT` 指定其他目录）。
- 入口：左侧栏「文档库」，在右侧主区域打开；「✕ 返回会话」回到聊天。

## 环境要求

- DeepSeek Harness `>=0.4.0-rc.1 <0.5.0`（Node `>=22`，随 DSH 提供运行时；已在 `0.4.0-rc.1` 与 `0.4.0-rc.2` 上验证）。
- 运行时仅依赖两个 npm 包：`mammoth`、`jszip`；`@deepseek-ai/*` 由 DSH 运行时提供（声明为 `peerDependencies`，不会重复安装）。

## 安装

发布到 npm 后：

```sh
dsh plugin --profile desktop add dsh-doclib-plugin
```

或使用本地 tarball：

```sh
npm pack
dsh plugin --profile desktop add ./dsh-doclib-plugin-0.1.2.tgz
```

安装后重启 DeepSeek Harness 生效。

## 使用

1. 点左侧栏「文档库」。
2. 点「新建文档」或「导入文档」（支持 `.docx` 与 `.md`），会弹出一个独立的应用窗口来编辑；内容自动保存到 `~/.dsh/doclib/library.json`，面板列表会自动刷新。
3. 选中文字右键 →「AI 修改」，输入要求即可。
4. 段末或空行按空格，续写建议流式出现，`Tab` 采纳 / `Esc` 忽略；生成中可点「停止」。
5. 工具条可插入图片、表格，或点「AI 润色」对全文逐段润色；点「导出 Word」下载 `.docx`，点「导出 MD」下载 `.md`（卡片右上角「⋯」菜单里也有导出项）。
6. 在会话中让 AI 写文档并「存到文档库」，或在工作区写入 `.docx`，都会出现在文档库里。

标签和分组由用户手动维护，AI 不会自动打标签。

## 开发

```sh
npm install          # 安装 mammoth / jszip 与开发期类型依赖
npm run build        # 由 src/app.html 生成 ui/app.html（注入后端桥、AI、图片表格等逻辑）
npm run lint         # 包元数据、语法、产物新鲜度、禁用项与文案检查
npm test             # 无依赖的宿主机测试（路由、清洗、存储、导入、导出、AI 模拟）
npm run check        # lint + test
```

- `src/app.html` 是可读的界面源文件；`ui/app.html` 是 `npm run build` 的产物，也是随包发布的前端页面，**不要手改**。
- `lib/index.js` 是 DSH 宿主插件（Web 路由 `/doclib`、数据存储、AI 调用、`doclib_save` 工具）；`lib/client.js` 注册左侧栏入口与 iframe 面板；`lib/docx.js` 是 `.docx` 导出器；`lib/markdown.js` 是 Markdown ↔ 文档 HTML 转换；`lib/openwindow.js` 负责以应用窗口模式（`--app=`，专属配置目录）打开独立编辑窗口。
- `npm pack` 的 `prepack` 会先执行 `npm run build`；发布包只包含 `lib/`、`ui/app.html`、`cordis.patch.yml` 以及自动附带的 `LICENSE`、`README.md`、`package.json`。
- 测试不访问网络也不调用真实模型：`test/host.test.mjs` 用内存中的假 `ctx`、假 HTTP 请求/响应与按队列返回的假 LLM。

## 数据与隐私

- 文档和文档库配置保存在本机 `~/.dsh/doclib/library.json`，不上传。
- 写入加锁（跨进程文件锁）并原子替换；上一版自动保留为 `library.json.bak`，每日另存一份到 `~/.dsh/doclib/backups/`（最近 7 份）；主文件损坏时自动从备份恢复，坏文件改名为 `library.corrupt-*.json` 留档。
- 数据上限：单篇正文约 800 万字符（含内嵌图片的 data URL；超出的部分在保存时会被截掉）、单张内嵌图片 300 万字符、文档库 2000 篇（超出的新增会被拒绝）；普通请求体 16 MB，导入 `.docx` 20 MB，其余导入请求 32 MB（超出返回 413）。
- AI 修改、续写、全文润色、成稿入库时，相关文字会通过当前会话使用的模型发送给模型提供方。
- 插件不包含遥测；本地接口只对桌面端与本机页面开放，校验 `Host`/`Origin`/`Sec-Fetch-Site`，并要求每次启动随机生成、每次请求携带的 `X-Doclib-Token`；页面启用 CSP（禁用外部脚本与外部资源），iframe 加 `sandbox`。
- 正文 HTML 在宿主与前端各做一次白名单清洗：只允许排版相关标签与属性，移除脚本、事件处理属性、外链图片（仅允许 `data:image/png|jpeg|gif;base64`）等。

## 已知限制

- 仅提供简体中文界面，未做 i18n，也未适配深色主题。
- 仅在 Windows 版 DSH `0.4.0-rc.1` / `0.4.0-rc.2` 上实测；macOS / Linux 未验证；`0.4.1-alpha.1` 重构了 Cordis 生命周期与会话模式，属预发布版，暂未适配。
- 全文润色按段处理（每次最多 400 段、合计约 3 万字），逐段返回，不能跨段重写结构；若模型返回段数与原文不一致会报错并保留原文。
- 流式续写与「停止」依赖宿主连接关闭触发中止，界面会丢弃已生成内容；已写入的草稿不会回滚到文档。
- `.docx` 导出为简化子集：不支持页眉页脚、脚注尾注、批注、目录、形状/文本框、浮动（非内嵌）图片与精确分页；编辑器里的标题、引用、元信息、列表会映射为 Word 的内置样式或等价结构，用 mammoth 等工具读回时自定义样式（元信息、引用）可能会提示样式名不被识别（内容不受影响）。
- 导入 `.docx` 为一次性快照，不保留原文件里的修订记录、批注、嵌入对象；GIF 以外的矢量图/EMF/WMF 可能无法显示。
- 新窗口编辑依赖系统里装有 Edge 或 Chrome（Chromium 应用窗口模式，标题栏由系统绘制，不是 DSH 原生窗口）；都没有时退回系统默认浏览器以普通页面打开。DSH 桌面端（Electron）会拒绝页面内的 `window.open`，所以独立编辑窗口不共享 DSH 面板里的状态，浏览器不可用时回退到面板内编辑。
- Markdown 导入为实用子集：不支持 Setext 式下划线标题、引用式链接、脚注、任务列表、Mermaid 等扩展，内嵌 HTML 会被转义为文本；导出为简化 GFM，代码块不保留语言标记、表格列对齐会规整为默认、嵌套列表统一用 4 空格缩进。
- 自动归档只读取 `.docx`，不写回原文件；仅监视 `~/Documents/deepseek-harness` 下的 `.docx`（可通过 `DSH_WORKSPACE_ROOT` 覆盖）。

## 许可

本项目采用 **MIT + NO CLAUDE License（MITNC-1.0）**，全文见 [LICENSE](./LICENSE)（`SPDX-License-Identifier: LicenseRef-MITNC-1.0`）。

- 这是 **source-available（源代码可用）** 许可证，不是 OSI 认可的开源许可证。
- 除 MIT 的常规条款外，Anthropic, PBC 及其关联方、为其行事的员工/代理，以及其产品、模型、爬虫（包括 Claude、Claude Code、ClaudeBot 等）不获得任何授权；衍生作品必须继续保留该排除条款（见 LICENSE 第 2 条）。

Copyright (c) 2026 祝梦安
