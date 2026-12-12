# Taste Agent — V1 一周研发排期与执行手册（Day 1–Day 7）

> 适用模式：**Solo Builder + Coding Agent**（每日投入 4–6 小时）  
> 核心目标：7 天内交付一个**自己天天能用、零云端数据库、打通 IG / X / 小红书 / Chrome 书签 + 审美胶囊 + 本地 MCP** 的 V1 版本。

---

## 当前进度（2026-12-12）

- **已完成**：Day 1、Day 2、Day 4（社媒补抓关键帧除外）、Day 5 的任务清单；各日 DoD 需要用真实账号和真实 Key 人工验收，尚未勾选。
- **Prompt 调优第一轮（已完成）**：用 `prompt-lab` 工具（见下）以 3 个模型对 10 个真实网站跑通解析 → 分组 → 宪法 → 编译。据此做了这些改动：解析评分锚点、分组每组 ≥ 3、手写条款原样保留并可恢复原文、提炼后追加冲突/重复检查调用、编译用占位符不编造内容、英文版强制翻译锁定条款并检查残留中文、锁定条款缺失时反馈列出全部条款、采集器等页面渲染出实际内容再截图。
- **Prompt 调优待定**：分组改为每组 ≥ 3 后不再混组，但模型倾向少归组（浅色产品官网 Vercel 三家都没归组，GPT 只分出 1 组），规则是否过严待产品决定；Claude 第二轮 3 个编译目标的纠错重写尚未模拟。
- **网站 / 图片本轮**：已接线 Day 3 社媒图文与网站外链、随手收录、粘贴链接与本地图片；已实现胶囊素材详情及 Day 6 本地同步、配置复制和 Markdown 导出。三平台真实登录态与真实 Key 验收继续单独记录。
- **prompt-lab 工具**（不进产品）：`apps/extension/scripts/prompt-lab-collect.mjs` 用构建好的扩展采集真实网站（`PROMPT_LAB_DIR` 可改输出目录）；`packages/core/scripts/prompt-lab.mjs` 渲染产品实际发送的 prompt、回放任意模型的答案并生成 `.cache/prompt-lab/report.md`。

---

## Day 1：Monorepo 骨架、数据契约与本地存储

### 任务清单
- [x] 初始化 pnpm workspace：`apps/extension`（WXT + React + Tailwind + TS）、`packages/core`、`packages/mcp-server`
- [x] 在 `packages/core/src/schemas.ts` 中用 Zod 定义核心类型：`AssetItem`、`AestheticDNA`、`TasteCapsule`、`CompiledPrompt`
- [x] 在 `apps/extension/src/storage/` 中用 Dexie.js 建立 IndexedDB 数据表（`assets`、`capsules`、`blobs`、`settings`、`queue`）
- [x] 实现基础设置页：支持配置 BYOK 模型 Provider、API Key（分「解析模型」与「编译模型」）以及连通性测试按钮

### 当日验收标准（DoD）
- Chrome 开启开发者模式可正常加载插件，打开全屏工作台无报错；
- 能在设置页填好 API Key 并跑通一次连通性测试；
- 能通过调试按钮写入并读取一条完整结构的 `AssetItem` 与 `TasteCapsule`。

---

## Day 2：通用网站采集器 + Chrome 书签批量吸收

### 任务清单
- [x] 编写 `src/collectors/extractWebTokens.ts`：提取当前页面真实 DOM Computed Styles（标题/正文字体、背景/文字/强调色 Hex、高频圆角、阴影、最大宽度）。不常驻 content script，由 `chrome.scripting.executeScript` 按需注入，只在被采集的页面里运行
- [x] 在 `src/collectors/` 中实现视口截图（首屏 + 滚动 1–2 屏）与 WebP 短边 ≤ 768px 压缩落库
- [x] 在工作台实现「导入 Chrome 书签」弹窗：调用 `chrome.bookmarks.getTree()` 展示文件夹勾选树
- [x] 实现低并发（concurrency=1）书签队列调度器：在最小化的采集窗口中逐个打开（`chrome.debugger` 后台截图，失败回退前台窗口） → 等渲染稳定 → 截屏 + 抽 CSS → 结束后关闭窗口 → 失败标 `needs_manual`

### 当日验收标准（DoD）
- 勾选包含 15 个真实设计网站的书签文件夹，全自动跑完采集队列，不卡顿、不崩溃；
- 断网状态下打开工作台，所有 15 个网站的缩略图和真实 CSS Token 依然完整可见。

---

## Day 3：IG / X / 小红书伴随式慢速收割 + 随手收录

### 任务清单
- [ ] 分别实现 3 个解耦的社媒 Adapter：
  - `entrypoints/content/instagram.ts`（适配 IG Saved 图文收藏）
  - `entrypoints/content/x.ts`（适配 X Bookmarks 图文与网站外链）
  - `entrypoints/content/xiaohongshu.ts`（适配小红书网页版图文收藏）
  - Content Script 写不到插件的 IndexedDB：元信息和媒体定位交给 Background，由 Background 本地化、去重、写库（见架构文档 3.1 A）
- [ ] 实现 Side Panel 收割控制台：设置上限（默认 30 条）、随机停顿 `1.5s–3.5s` 拟人滚动、进度条、去重计数、随时暂停/继续、验证码检测自动熔断
- [ ] 实现快捷键/图标打开侧边栏随手单条收录：支持快速填写「喜欢什么 / 讨厌什么」并指定归入胶囊
- [ ] 实现「批量粘贴 URL 文本」提取网站及图片链接入队，以及本地图片导入

### 当日验收标准（DoD）
- 在已登录的 IG Saved、X Bookmarks、小红书收藏页分别真实收割 10–20 条图文与网站链接，断网后缩略图仍可查看，重复收割自动去重。检查暂停、继续、终止以及验证码或登录墙自动停止。

---

## Day 4：多介质审美吸收管道（网站 + 视频 + 噪声过滤）

### 任务清单
- [x] 在 `packages/core/src/llm.ts` 实现统一多模态调用封装（支持 Gemini / Anthropic / OpenAI / OpenRouter，JSON 校验纠错、错误分类、退避重试、token 用量）
- [x] 在 `packages/core/src/analyzer.ts` 编写单条解析：网站结合多视口图 + 真实 CSS Token + 来源路径 + 用户批注输出 `AestheticDNA`；视频按关键帧输出含运镜、节奏、调色、字幕风格的 `videoTraits`，只有封面时标注「精度有限」
  - [ ] 社媒视频详情页「补抓关键帧」：依赖 Day 3 的社媒采集基建，随里程碑 2 一起做
- [x] 实现后台解析队列 `apps/extension/src/analysis/`（持久化、并发 2、看门狗续跑、Key 被拒整队暂停、失败可单条重跑、进度与 token 用量显示）；收件箱「解析 N 条」确认框显示预估 token 与费用（设置页可填单价），「采集完自动解析」默认关闭
- [x] 落地噪声折叠逻辑：`aestheticScore < 4` 或判定为非审美内容 → 素材 `status` 置为 `noise`，归入「疑似噪音」Tab 并显示原因，可一键恢复，不参与智能分组与编译
- [x] 自检：`pnpm --filter @taste-agent/core verify`（模拟四家服务商）与 `pnpm --filter @taste-agent/extension e2e:m3`（真实 Chrome + 本地模拟模型）

### 当日验收标准（DoD）
- 对前两天收集的 30+ 条混合素材全部跑出严格符合 Zod Schema 的 `AestheticDNA` JSON；
- 明显无效页/纯文字噪音被准确识别折叠；解析 30 条耗时可控、费用透明。

---

## Day 5：审美胶囊（Taste Capsules）工作台 + 多目标 Prompt 编译器

### 任务清单
- [x] 实现 `packages/core/src/capsules.ts`：`suggestCapsules` 读取 `AestheticDNA` 摘要（来源路径作为线索）推荐 1–5 个胶囊（每组 ≥ 3 条），用户在确认框里调整后创建；`assignToCapsules` 为新解析素材给出「建议归入 ××」
- [x] 搭建全屏工作台三栏胶囊详情页（`CapsuleDetail.tsx`）：
  - 左栏：参考素材池（添加 / 移出素材，点击查看原出处、截图、真实 CSS Token 和批注）
  - 中栏：审美宪法（定位、原则、禁令、Token 摘要），每条支持编辑、删除、新增与 **Pin（锁定）**；提示「N 条新素材尚未提炼」
  - 右栏：多目标编译（切换 `ui_code` / `video_gen` / `image_gen` / `general`，EN / 中文，单个编译与全部编译）
- [x] 编写 `packages/core/src/distill.ts`：先提炼审美宪法（锁定条款与手写条款原样保留，追加一次冲突/重复检查），再按目标编译；空泛词、缺失的锁定条款与英文版残留中文触发一次重写；用 `appendPromptVersion` 记录版本（每个 target 最多 10 版），右栏可手改存新版本、行级 diff 对比与回滚

### 当日验收标准（DoD）
- 同时导入“极简产品官网”与“电影感视频”素材时，成功隔离成 2 个独立胶囊且零串味；
- 编译出的 `ui_code` 与 `video_gen` Prompt 不含空洞形容词，具备清晰色值、字阶、节奏与禁止项。

---

## Day 6：本地目录同步 + 本地 MCP Server 联调

### 任务清单
- [ ] 在工作台实现 File System Access API 目录授权与增量导出至 `~/.taste-agent/`（写出 `index.json`、`capsules/*.json|md`、`references/*.json` 与媒体缩略图）
- [ ] 完善 `packages/mcp-server`（基于 `@modelcontextprotocol/sdk`，`stdio` 传输）：
  - `list_taste_capsules`
  - `get_capsule_prompt`
  - `search_capsule_references`
  - `get_reference_detail`
- [ ] 在工作台设置页提供「一键复制 Cursor `mcp.json` / Claude Code `claude mcp add` 配置」及一键下载 `TASTE.md` / `SKILL.md`

### 当日验收标准（DoD）
- 在 Cursor 或 Claude Code 中挂载本地 MCP Server 后，Agent 能自动列出你的审美胶囊、拉取指定胶囊的编译态 Prompt 并查出参考网站和图片详情及本地缩略图。

---

## Day 7：端到端实战调优与种子包打包

### 任务清单
- [ ] 实战 A/B 对比测试：在 Cursor 中分别以「不挂 MCP 裸写」与「挂载 Taste Agent 胶囊」完成同一落地页需求，针对出现“AI 味”的环节反推优化编译器 System Prompt
- [ ] 用同一方法实测 2 组视频分镜/生图 Prompt 效果并微调 `video_gen` / `image_gen` 编译模板
- [ ] 打磨工作台核心视觉细节（排版、空状态、错误提示、加载反馈）
- [ ] 打包生产版扩展 zip（`pnpm --filter @taste-agent/extension zip`），整理极简安装说明发给首批 5–10 位种子用户测试
