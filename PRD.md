# Taste Agent — 产品需求文档（PRD）

> **版本**：v1.0  
> **状态**：Draft → Ready for Build  
> **产品定位**：本地优先（Local-first）的个人审美大脑（Personal Taste Agent）——将散落在 **Instagram、X、小红书与 Chrome 书签** 中的网站、视频与视觉收藏批量吸收，按场景沉淀为**审美胶囊（Taste Capsules）**，内化编译为高质量 Prompt，并通过 **MCP** 实时注入给外部 AI Agent（Cursor、Claude Code、生图/生视频工具等）。

---

## 目录

1. [产品背景与定位](#1-产品背景与定位)
2. [目标用户与核心痛点](#2-目标用户与核心痛点)
3. [产品范围与版本规划](#3-产品范围与版本规划)
4. [核心领域模型](#4-核心领域模型)
5. [功能需求详述](#5-功能需求详述)
   - [5.1 跨平台采集与“吃灰黑洞”导入](#51-跨平台采集与吃灰黑洞导入)
   - [5.2 多介质审美吸收管道（网站 + 视频）](#52-多介质审美吸收管道网站--视频)
   - [5.3 审美胶囊（Taste Capsules）工作台](#53-审美胶囊taste-capsules工作台)
   - [5.4 多目标 Prompt 编译器](#54-多目标-prompt-编译器)
   - [5.5 本地 MCP Server 与外部 Agent 集成](#55-本地-mcp-server-与外部-agent-集成)
6. [核心用户旅程（User Flows）](#6-核心用户旅程user-flows)
7. [技术架构与数据契约](#7-技术架构与数据契约)
8. [风控、隐私与成本控制](#8-风控隐私与成本控制)
9. [V1 一周研发排期与验收标准](#9-v1-一周研发排期与验收标准)
10. [开放问题与后续演进（V1.5 / V2）](#10-开放问题与后续演进v15--v2)

---

## 1. 产品背景与定位

### 1.1 背景洞察
在 AI Coding 与 AIGC 内容生产普及的今天，**生成速度不再稀缺，稀缺的是“符合个人品位、去 AI 味”的审美输出**。大量创作者、独立开发者与设计师平时已经在 Instagram、X、小红书、Chrome 书签里积累了数以百计的高审美网站与视频参考，但这些收藏长期处于“存完就吃灰”的沉睡状态，既无法沉淀为结构化的个人审美体系，也无法直接喂给日常使用的 AI Agent。

### 1.2 一句话定位
**Taste Agent 是你的本地优先个人审美大脑**：一键吸收你在 IG、X、小红书与 Chrome 书签中的吃灰网站和视频收藏，提炼成按场景隔离的**审美胶囊（Taste Capsules）**，编译为可直接驱使下游 AI 的结构化 Prompt 与反偏好禁令，并通过 **MCP** 无缝接入你的日常 Agent 工作流。

### 1.3 产品设计核心原则
1. **本地优先、零云端重资产（Local-first）**：V1 不建云端数据库、不做中心化云端爬虫；所有素材、审美基因、胶囊与 API Key 均存储在用户本机，零账号密码托管风险、近乎零基础设施成本。
2. **复用用户真实浏览器环境**：以 **Chrome 插件（自带全屏工作台）+ 轻量本地 MCP Server** 为载体，在用户已登录的本机浏览器中按需读取页面内容，既解决社媒无官方 API 的难题，又规避云端爬虫封号与移动端 App 沙盒/审核限制。
3. **重“内化输出”而非“再造收藏夹”**：衡量产品价值的唯一标尺不是存了多少素材，而是**编译出的 Prompt 和 MCP 上下文接入 Cursor / Claude Code / 视频与生图工具后，产出质量是否肉眼可见地贴近用户审美**。
4. **场景隔离与人工可校准**：拒绝把所有收藏揉成一团“正确废话”，通过**审美胶囊**隔离不同创作语境，且所有提炼出的审美原则、反偏好与 Prompt 均透明可读、支持用户直接微调锁定。

---

## 2. 目标用户与核心痛点

### 2.1 首期目标用户（Seed Users）
- **Solo Builder / AI 独立开发者**：高频使用 Cursor、Claude Code、Codex 搭建网页与产品，苦恼于 AI 默认生成的页面千篇一律、充满廉价“AI 味”。
- **设计师 / 视觉与视频创作者**：日常在 IG、X、小红书和浏览器书签收集大量网站交互、视频剪辑、光影调色参考，希望把这些灵感稳定迁移到 AIGC（生图/生视频）与设计项目中。

### 2.2 四大核心痛点
| 痛点 | 现状表现 | 本产品解法 |
| :--- | :--- | :--- |
| **碎片收藏黑洞** | 存量高审美参考散落在 IG Saved、X Bookmarks、小红书收藏夹、Chrome 书签中，存完再也不看 | 伴随式慢速收割 + 书签树一键读取，直接把存量吃灰收藏盘活 |
| **非静态图介质难吸收** | 真正有价值的参考往往是**网站（字体/间距/CSS/交互）**与**视频（运镜/节奏/调色/字幕）**，传统截屏工具只留死图 | 网站直抽真实 DOM/CSS Token + 多视口图；视频抽关键画面与视听节奏信号 |
| **审美无法转译给 AI** | 人能一眼分出好坏，但手写 Prompt 只能挤出“简约、高级感、现代”这类无效形容词 | 三阶段蒸馏（单条 DNA → 胶囊正反原则 → 面向目标 Agent 的结构化 Prompt 编译器） |
| **多语境审美串味** | 做克制 SaaS、做杂志风主页、做胶片感短视频需要完全不同的审美，混成一个全局画像会导致 AI 输出分裂 | 引入**审美胶囊（Taste Capsules）**，按场景独立封装、按需插拔调用 |

---

## 3. 产品范围与版本规划

### 3.1 版本路线图

| 版本 | 周期 | 核心目标 | 包含模块 | 明确不做（Out of Scope） |
| :--- | :--- | :--- | :--- | :--- |
| **V1（当前目标）** | **1 周** | 打穿「吃灰收藏导入 → 吸收拆解 → 审美胶囊 → 编译 Prompt → MCP 输出」核心闭环 | Chrome 插件（侧边栏 + 全屏工作台）、IG / X / 小红书伴随式采集、Chrome 书签批量解析、网站/视频 DNA 抽取、**审美胶囊管理**、多目标 Prompt 编译器、本地 MCP Server | 不做云端数据库/多端同步、不做主动发现推流 Agent、不做微信/移动端 Bot、不做社区 |
| **V1.5** | +1–2 周 | 闭环验收与增长传播 | `critique_output`（Taste Critic 审美验收闭环）、本地视频/截屏文件夹批量拖拽、可分享《个人审美诊断报告》长图、Chrome Web Store 公开上架 | 仍保持 Local-first |
| **V2** | +1 个月 | 高频留存与生态扩展 | 主动发现 Agent（高纯度信源每日限量策展 + 旧藏唤醒）、移动端随手收集入口（iOS Share Extension / 飞书/Telegram Bot）、可选云同步与团队共享胶囊 | — |

---

## 4. 核心领域模型

系统由 4 个核心实体构成，结构从第一天即按正式产品设计，后续升级云同步或主动发现 Agent 时无需推倒重来：

```
[AssetItem 原始素材] (网站 / 视频 / 社媒帖)
        │  单条多模态 + 工程特征抽取
        ▼
[AestheticDNA 审美基因] (色板、排版、真实CSS、运镜、节奏、情绪、推断反偏好)
        │  AI 自动聚类建议 + 人工拖拽编排
        ▼
[TasteCapsule 审美胶囊] (独立场景语境：正向原则 + 明确禁止项 + 关联素材集)
        │  面向下游目标定向编译 + 人工微调锁定
        ▼
[CompiledPrompt 编译产物] ──▶ 本地目录同步 ──▶ [Local MCP Server] ──▶ Cursor / Claude Code / 生图与视频 Agent
```

### 4.1 为什么“审美胶囊（Taste Capsules）”是 V1 必选项？
审美天然是**多语境（Context-dependent）**的。用户在 IG 收藏的先锋平面动画、在小红书收藏的暖调生活 Vlog、在 Chrome 书签存的极简开发者文档站，三者都是好审美，但绝不能混在一起指导同一次生成。  
每个**审美胶囊**代表一个自洽的美学语境（例如 `linear-minimal-web`、`japanese-film-vlog`、`brutalist-editorial`）：
- **隔离性**：不同胶囊拥有独立的正向原则、反偏好禁令与参考池，互不污染；
- **可组合性**：下游调用时，既可指定单个胶囊，也可由 Agent 按当前任务自动从胶囊列表中选择最匹配的一个；
- **可进化性**：随着新素材不断加入胶囊，用户可一键触发增量重编译，同时保留自己手工锁定的核心规则不被 AI 覆盖。

---

## 5. 功能需求详述

### 5.1 跨平台采集与“吃灰黑洞”导入

#### F1. 社媒存量收藏“伴随式慢速收割”（Instagram / X / 小红书）
- **支持入口**：
  1. **Instagram**：个人主页 `Saved` 收藏页（支持图文帖、Reels 视频）；
  2. **X (Twitter)**：`Bookmarks` 书签页（支持附带视频、设计录屏、网站链接的推文）；
  3. **小红书网页版**：个人主页「收藏」列表（支持视频笔记、图文笔记）。
- **交互流程**：
  1. 用户在自己已登录的 Chrome 中打开对应平台的收藏列表页；
  2. 唤出插件侧边栏，点击**「收割当前收藏页」**，可设置本次上限（默认 `30` 条，可选 `10 / 30 / 50 / 100`）；
  3. 插件在当前可见标签页内模拟真人节奏缓慢向下滚动（每屏随机停顿 `1.5s–3.5s`），实时解析页面 DOM 中已渲染的条目元信息（标题/正文、作者、原链接、封面图、视频标签/关键帧或媒体源）；
  4. 侧边栏实时展示进度条、已去重数量与预览缩略图，支持**随时暂停 / 继续 / 终止**；
  5. **防失效本地化**：在采集阶段即把封面图与关键画面帧通过浏览器侧转为本地 Blob（WebP 压缩，短边 ≤ 768px）存入 IndexedDB，防止平台 CDN 防盗链或链接过期导致后续裂图。
- **去重机制**：基于 `sourcePlatform + canonicalUrl / postId` 唯一键去重，重复收割同一收藏夹时自动跳过已收录条目。

#### F2. Chrome 书签批量吸收（网站吃灰黑洞）
- **交互流程**：
  1. 在工作台点击**「导入 Chrome 书签」**，调用 `chrome.bookmarks.getTree()` 展示用户的书签目录树；
  2. 用户勾选 1 个或多个灵感书签文件夹（支持预览待导入 URL 数量并手动剔除无效项）；
  3. 点击开始后，插件在后台以低并发（默认并发 `1`，最高 `2`）逐个打开书签页面 → 等待页面稳定渲染（最长超时 `12s`）→ 执行**网站采集器**（视口截图 + DOM/CSS 工程信息提取）→ 自动关闭标签页；
  4. 遇到需登录或加载失败的站点自动标记为 `needs_manual`（允许用户稍后在普通标签页手动打开后一键补录），不阻塞队列。

#### F3. 随手单条采集与“一句话判断”
- 在任意普通网站、IG、X、小红书详情页点击插件图标或快捷键（默认 `⌘+Shift+S` / `Ctrl+Shift+S`），1 秒收录当前网站或视频。
- **低摩擦判断捕捉（关键设计）**：弹出极简浮层，提供两个可选轻输入框与快速标签：
  - `喜欢哪一点`（如：“首屏字体层级与超大留白”“3 秒快切卡点+暖青调色”）
  - `讨厌/避开哪一点`（如：“底部弹窗太吵”“字幕花字太土”）
  - 可直接指定归入已有**审美胶囊**，或暂存进「待整理收件箱（Inbox）」。

#### F4. 兜底导入
- **批量粘贴 URL**：支持粘贴一整段杂乱文本（如微信文件传输助手聊天记录、备忘录链接清单），正则自动提取全部 URL，排队进入采集队列。
- **本地拖入（V1 基础支持）**：支持直接拖入单条/多条本地视频片段（`.mp4/.mov`）或截图。

---

### 5.2 多介质审美吸收管道（网站 + 视频）

#### F5. 网站解析器（Website Analyzer）
区别于只看一张死图的普通工具，网站解析必须同时采集**视觉层**与**工程层**：
1. **视觉层**：在用户浏览器当前标签页截取首屏（Hero）截图 + 自动向下滚动 1–2 屏截取核心内容区块截图（最多 3 张，缩放至短边 768px）。
2. **工程层（通过 Content Script 注入抽取真实样式）**：
   - `typography`：页面实际生效的 `font-family`（区分标题 `h1/h2` 与正文 `body`）、字号阶梯、行高与字重；
   - `colors`：计算背景色、主文字色、次文字色与高频强调色的精确 Hex 列表；
   - `layout & surface`：主容器最大宽度、高频 `border-radius`、`box-shadow` 风格、边框使用密度、留白比例估算；
   - `motion_hints`：检测是否引入动效库特征或高频 CSS `transition/animation` 时长曲线。
3. **VLM 审美解码**：将视口截图 + 真实 CSS 工程数据 + 用户批注合并送入多模态模型，输出结构化 `AestheticDNA`。

#### F6. 视频解析器（Video Analyzer）
面向 IG Reels、X 视频、小红书视频及本地视频，重点吸收**时间与视听美学**：
1. **浏览器端轻量化采样**：
   - 优先获取当前播放 `<video>` 元素或本地视频文件，利用 Canvas / WebCodecs 按策略抽取关键帧拼图（Storyboard：例如每 1.5–2 秒抽 1 帧，上限 12–16 帧）**或**导出低码率短视频片段（480p，≤ 30s 片段），直接控制 API Token 成本；
   - 若因平台 DRM/跨域限制无法直接读取视频流，则自动降级为**定时连续截取播放器视口画面（如 10 秒内每隔 1.5 秒截 1 帧）** + 抓取原帖标题、标签与评论区高赞风格关键词，确保 100% 有兜底可用方案。
2. **多模态视频解码（推荐 Gemini 2.5 Flash 等原生视频/多图高性价比模型）**：
   - 抽取：**调色与光影**（色温、对比度、颗粒/胶片感、布光倾向）、**构图与景别**（主体占比、对称/留白、视角变化）、**剪辑与节奏**（切镜速度、运镜类型如推拉摇移/固定机位、转场方式）、**平面包装**（字幕字体/位置/克制程度、封面风格）与**整体情绪关键词**。

#### F7. 噪声预过滤（Noise Filtering）
- 批量收割社媒旧收藏或书签时，对明显非审美内容（如 404 错误页、纯文字通知公告、二维码/支付截图、纯段子文本）自动打上 `low_aesthetic_signal` 标记并折叠至「疑似噪音」分组，默认不参与胶囊编译，用户可一键确认删除或恢复。

---

### 5.3 审美胶囊（Taste Capsules）工作台

这是产品的核心操作台（以 Chrome 插件全屏页面形式打开，体验等同独立 Web 应用）：

#### F8. 胶囊创建与智能聚类
- **AI 一键分组建议**：当收件箱积累 ≥ 5 条已解析素材时，点击**「智能归纳为审美胶囊」**，系统根据每条素材的 `domain`、`tags`、`style_summary` 与视觉/视听特征聚类，自动提出 2–5 个候选胶囊方案（含建议胶囊名、适用场景说明、建议归入的素材列表），由用户一键确认或调整。
- **手动编排**：
  - 支持随时新建空白胶囊（填写名称、适用场景、目标介质如 Web UI / Video / Mixed）；
  - 支持在素材墙多选素材拖入/添加到指定胶囊（一条素材允许属于多个胶囊，例如一个极简时尚品牌官网既可供 UI 胶囊参考排版，也可供视觉胶囊参考配色）；
  - 支持从胶囊中一键移除某条会“带偏味道”的素材。

#### F9. 胶囊内的“判断与反偏好”编辑
每个胶囊详情页分为 3 栏清晰结构：
1. **左栏 — 参考素材池**：展示胶囊内所有网站/视频卡片，点击可看原出处链接、抓取的截图/帧序列、真实 CSS Token 以及用户的单条批注。
2. **中栏 — 提炼出的审美宪法（Taste Constitution）**：
   - **核心风格定位**（2–3 句精准界定，严禁空洞形容词）；
   - **正向设计原则（Do's）**：带具体参数的可执行条目（如“大标题与正文比例 ≥ 2.4x，留白占屏比 ≥ 40%，主色严格限制为 1 个低饱和强调色”）；
   - **反偏好禁令（Anti-Patterns / Don'ts）**：明确列出绝对禁止的“AI 味”或用户厌恶项（如“禁止紫蓝赛博渐变、禁止多层霓虹发光阴影、禁止超过 3 种字体、禁止每张卡片都套重边框”）；
   - **可编辑与锁定**：每一条原则都支持用户**直接改文字、删掉、手写补充，或点击“锁定（Pin）”**——锁定条款在后续重新编译时强制保留。
3. **右栏 — 目标 Prompt 预览与导出**：实时切换不同下游 Agent 的编译结果（见 5.4）。

---

### 5.4 多目标 Prompt 编译器

同一个审美胶囊，支持按目标场景一键编译出**即插即用、无废话、强约束**的 Prompt 产物，而非千篇一律的通用描述：

| 编译目标 (`target`) | 典型下游 Agent | 编译输出重点 |
| :--- | :--- | :--- |
| **`ui_code`** | Cursor / Claude Code / Codex / v0 | 输出结构化 `DESIGN_TASTE.md`：明确 Design Tokens（Hex 色板与语义角色、字体栈与字阶比例、间距/圆角/阴影规范）、布局与信息密度原则、交互微动效手感、**高优先级 Anti-Patterns 禁令**、以及 2–3 条代表性参考网站的特征锚点 |
| **`video_gen`** | 可灵 / 即梦 / Runway / Sora / 剪辑脚本 | 输出视听风格规范：画面质感与调色词、布光与景别规律、镜头运动与剪辑节奏（平均镜头时长/转场风格）、字幕与排版约束、Negative Prompt 避雷词 |
| **`image_gen`** | Midjourney / Flux / 即梦生图 | 输出视觉构图、光影材质、色彩比例、摄影/平面风格锚点词 + Negative Prompt |
| **`general`** | ChatGPT / Claude 通用对话与审美评审 | 输出精炼的系统级审美偏好说明书（System Prompt 片段） |

**Prompt 质量红线（编译器 System Prompt 强制约束）**：
- 禁止出现缺乏操作性的空泛词（如“高端大气”“现代简约”“富有美感”），必须翻译为**可验证的视觉/工程指标**（比例、数值范围、对比度、材质名、镜头名、明确禁止项）；
- 每次编译自动保留版本快照（如 `v1`, `v2`），支持一键回滚与对比差异。

---

### 5.5 本地 MCP Server 与外部 Agent 集成

#### F10. 零配置导出 + 本地文件夹同步
- 在胶囊工作台点击**「同步至本地 MCP 目录」**（或启用自动同步），将所有胶囊、编译后的 Prompt 与参考摘要写入本机固定目录（默认 `~/.taste-agent/`，浏览器插件可通过 File System Access API 授权一次目录写入，或经极简本地桥接进程自动落盘）。
- 同时支持一键下载单个胶囊的 `SKILL.md` / `TASTE.md` 或直接复制到剪贴板，确保零环境依赖也能立刻用起来。

#### F11. 本地 MCP Server 工具集（`packages/mcp-server`）
通过标准 `stdio` 协议（零端口冲突、免公网部署）直接挂入 Cursor、Claude Code、Codex、Windsurf 等客户端，V1 暴露 **4 个核心工具**（预留第 5 个给 V1.5）：

| MCP Tool 名称 | 入参 | 返回内容 | 典型使用场景 |
| :--- | :--- | :--- | :--- |
| **`list_taste_capsules`** | 无 | 所有审美胶囊清单（`id`, `name`, `description`, `mediaTypes`, `assetCount`, `updatedAt`） | 让 Coding Agent 先看用户有哪些审美胶囊，根据当前任务选最合适的一个 |
| **`get_capsule_prompt`** | `capsule_id: string`, `target: 'ui_code' \| 'video_gen' \| 'image_gen' \| 'general'` | 该胶囊针对目标场景编译好的完整 Prompt、正向原则、Anti-Patterns 禁令与核心 Token | 在写页面、写分镜、生图前，直接注入完整的审美上下文 |
| **`search_capsule_references`** | `query: string`, `capsule_id?: string`, `limit?: number` | 按关键词/色系/氛围匹配出的 Top 3–5 条原始素材摘要、出处 URL 与本地参考图路径 | 当下游 Agent 需要具体参考某类 Hero 排版或转场风格时精准查库 |
| **`get_reference_detail`** | `asset_id: string` | 单条参考网站/视频的完整 `AestheticDNA`、真实 CSS 样式表、关键帧路径与用户批注 | 深度拆解某一条高价值参考案例 |
| *(V1.5 预留)* **`critique_output`** | `image_path: string`, `capsule_id: string` | 对照胶囊原则与 Anti-Patterns 的逐条验收打分与修改指令 | 下游 Agent 写完页面截图自检，自动打回重改直到去 AI 味 |

- 工作台内提供**「一键复制 MCP 配置」**卡片（自动生成适配 Cursor `mcp.json` 与 Claude Code `claude mcp add` 的现成命令）。

---

## 6. 核心用户旅程（User Flows）

### 流程 1：冷启动盘活吃灰收藏（目标 ≤ 10 分钟跑出第一个可用胶囊）
1. 安装 Chrome 插件，填入自己的模型 API Key（BYOK，推荐 Gemini 2.5 Flash 负责解析 + Claude/旗舰模型负责编译，也可单配一个 OpenRouter Key）；
2. 打开 Chrome 书签灵感文件夹或小红书/X/IG 收藏页，触发导入（首批建议先导入 15–30 条）；
3. 后台队列自动完成网站 CSS/截图解析与视频抽帧解码，自动折叠低质噪音；
4. 点击「智能归纳为审美胶囊」，确认生成 2–3 个胶囊（如 `极简产品官网`、`电影感短片`）；
5. 打开 `极简产品官网` 胶囊，快速删改 2 条原则、锁定 3 条反偏好禁令，一键编译 `ui_code` Prompt；
6. 点击「同步到本地 MCP」，复制配置粘贴进 Cursor，说一句：*“先调用我的 `极简产品官网` 审美胶囊，再帮我设计这个落地页”* —— 立刻验证输出差异。

### 流程 2：日常边刷边吸收（目标 ≤ 5 秒无痛收录）
1. 刷 IG / X / 小红书或逛好网站时遇到心动参考，按快捷键唤出插件；
2. 敲一句话批注（如“字体克制但留白太大胆，喜欢；按钮边框太重，不要”），选中对应胶囊保存；
3. 当胶囊新增积累满 3–5 条新素材时，工作台右上角轻提示“有 5 条新灵感未融入，是否增量重编译？”，用户按需一键更新 Prompt。

---

## 7. 技术架构与数据契约

### 7.1 极简 Monorepo 架构（零云端数据库）

```text
taste-agent/
├── apps/
│   └── extension/                 # Manifest V3 Chrome 插件（WXT + React + TypeScript + Tailwind）
│       ├── entrypoints/
│       │   ├── background.ts      # 书签队列调度、标签页静默抓取、异步模型任务队列
│       │   ├── sidepanel/         # 随手收录浮层 + 社媒收割进度控制台
│       │   ├── workbench/         # 全屏工作台（素材池、审美胶囊管理、Prompt 编辑器、MCP 设置）
│       │   └── content/
│       │       ├── website.ts     # 通用网页 DOM/CSS Design Token 抽取脚本
│       │       ├── instagram.ts   # IG Saved 伴随式采集适配器
│       │       ├── x.ts           # X Bookmarks 伴随式采集适配器
│       │       └── xiaohongshu.ts # 小红书网页版收藏采集适配器
│       └── storage/               # Dexie.js (IndexedDB) 本地持久化 + 本地目录导出桥接
├── packages/
│   ├── core/                      # 纯 TypeScript 核心引擎（平台无关，未来可无缝迁移至云端或桌面端）
│   │   ├── schemas/               # Zod 数据契约（AssetItem / AestheticDNA / TasteCapsule）
│   │   ├── analyzers/             # 网站解析 Prompt、视频解析 Prompt、噪声识别器
│   │   ├── cluster/               # 审美胶囊自动聚类逻辑
│   │   ├── compiler/              # 多目标 Prompt 编译器（ui_code / video_gen / image_gen / general）
│   │   └── providers/             # 统一模型适配层（Gemini / Anthropic / OpenAI / OpenRouter）
│   └── mcp-server/                # 极简本地 Node MCP Server（@modelcontextprotocol/sdk，stdio 模式）
└── docs/                          # PRD、Prompt 评测样例集
```

### 7.2 核心数据结构（TypeScript / JSON Schema）

#### 1) `AssetItem`（单条收藏素材）
```ts
export interface AssetItem {
  id: string;                              // UUID
  sourcePlatform: 'instagram' | 'x' | 'xiaohongshu' | 'chrome_bookmark' | 'web' | 'local';
  mediaType: 'website' | 'video' | 'image';
  canonicalUrl: string;                    // 去重主 URL
  title: string;
  author?: string;
  capturedAt: string;                      // ISO 8601
  localMedia: {
    coverBlobKey?: string;                 // IndexedDB / 本地缩略图键
    frameBlobKeys?: string[];              // 网站多视口截图或视频关键帧列表
  };
  rawWebTokens?: {                         // 仅 website 类型有值：真实 DOM 工程数据
    fonts: { heading: string[]; body: string[] };
    colors: { background: string[]; text: string[]; accent: string[] };
    radii: string[];
    shadows: string[];
    maxWidth?: string;
  };
  userNote?: {
    likes?: string;                        // 用户手写：喜欢什么
    dislikes?: string;                     // 用户手写：讨厌什么
  };
  status: 'pending' | 'analyzing' | 'ready' | 'noise' | 'needs_manual' | 'failed';
  dna?: AestheticDNA;
  capsuleIds: string[];                    // 关联的审美胶囊 ID（多对多）
}
```

#### 2) `AestheticDNA`（单条素材提炼出的结构化审美基因）
```ts
export interface AestheticDNA {
  domain: 'web_ui' | 'mobile_ui' | 'video_film' | 'motion_graphic' | 'editorial_graphic' | 'photography' | 'other';
  summary: string;                         // 一句话精准描述视觉/视听气质
  palette: Array<{ hex: string; role: 'bg' | 'surface' | 'text' | 'accent'; weight: number }>;
  visualTraits: {
    density: 'airy' | 'balanced' | 'dense';
    contrast: 'low' | 'medium' | 'high';
    typographyMood?: string;               // 字体与排版气质
    surfaceStyle?: string;                 // 扁平/纸感/玻璃/粗野等材质特征
    composition?: string;                  // 网格、留白、构图规律
  };
  videoTraits?: {                          // 仅 video 类型有值
    pacing: 'slow' | 'medium' | 'fast' | 'rhythmic';
    cameraMovement: string[];              // 如：固定机位、缓慢推镜、手持微晃
    colorGrading: string;                  // 调色倾向
    editingStyle: string;                  // 剪辑与转场特征
    subtitleStyle?: string;                // 字幕与包装克制程度
  };
  inferredAntiPatterns: string[];          // 反向推断：该美学绝对排斥的对立元素
  tags: string[];                          // 检索标签（5-10 个）
  aestheticScore: number;                  // 1-10，用于过滤低质噪音
}
```

#### 3) `TasteCapsule`（审美胶囊核心实体）
```ts
export interface TasteCapsule {
  id: string;                              // 如 "minimal-editorial-web"
  name: string;                            // 如 "克制杂志感网页"
  description: string;                     // 适用场景说明
  primaryMedia: 'website' | 'video' | 'mixed';
  assetIds: string[];
  constitution: {
    positioning: string;                   // 2-3 句核心美学定义
    principles: Array<{
      id: string;
      text: string;                        // 可执行正向原则
      pinned: boolean;                     // 用户锁定后重编译不可覆盖
    }>;
    antiPatterns: Array<{
      id: string;
      text: string;                        // 明确禁止项（去 AI 味核心）
      pinned: boolean;
    }>;
    tokenSummary: {
      palette: string[];
      typographyNotes?: string;
      pacingNotes?: string;
    };
  };
  compiledPrompts: Record<'ui_code' | 'video_gen' | 'image_gen' | 'general', {
    version: number;
    content: string;                       // 最终可直接注入下游 Agent 的 Markdown Prompt
    userEdited: boolean;
    updatedAt: string;
  }>;
  updatedAt: string;
}
```

### 7.3 本地同步目录结构（供 MCP 读取）
```text
~/.taste-agent/
├── index.json                 # 所有胶囊索引（list_taste_capsules 直接读此文件）
├── capsules/
│   ├── <capsule_id>.json      # 胶囊完整数据与各目标编译态 Prompt
│   └── <capsule_id>.md        # 人类可读版 TASTE.md
└── references/
    ├── <asset_id>.json        # 单条参考的 AestheticDNA 与真实 CSS Token
    └── media/<asset_id>_*.webp # 本地缩略图/关键帧（供下游多模态 Agent 视觉查阅）
```

---

## 8. 风控、隐私与成本控制

### 8.1 社媒平台风控边界（IG / X / 小红书）
1. **绝不触碰服务端爬取与账号托管**：所有页面读取 100% 发生在用户自己打开的浏览器标签页内，绝不读取、存储或上传用户 Cookie 与账号密码。
2. **强制拟人节流与显式触发**：收割动作必须由用户主动点击触发，不支持后台无人值守定时乱刷；默认每次上限 30 条、随机滚动间隔 1.5–3.5s，若检测到平台出现登录弹窗或验证码页面立刻自动暂停并提醒用户人工处理。
3. **适配器解耦设计**：IG / X / 小红书的前端 DOM 结构可能会变动，将三个平台的提取规则独立拆分为轻量 Adapter 文件（`content/*.ts`），坏掉某一个不影响整体，修起来只需十几分钟。

### 8.2 隐私与数据主权
- **100% Local-first**：所有收藏记录、截图、胶囊和用户填的 API Key 仅存储在本地浏览器（IndexedDB / Chrome Storage）与用户授权的本地目录中，不经过任何开发者自建服务器。
- **清晰的数据外发边界**：仅在用户主动触发“解析素材”或“编译胶囊”时，将压缩后的画面帧与结构化元数据直接从浏览器发往用户自己配置的模型 API 提供商（BYOK）。

### 8.3 模型成本控制策略
| 环节 | 推荐模型层级 | 压缩/省钱手段 | 预估成本 |
| :--- | :--- | :--- | :--- |
| **噪声预过滤 + 单条网站/视频 DNA 抽取** | 高性价比多模态模型（如 Gemini 2.5 Flash） | 截图短边缩放至 `768px` WebP；视频抽 `8–12` 帧拼图或 `480p` 短片段 | 解析 500 条收藏 ≈ **¥3–¥10** |
| **胶囊聚类 + 多目标 Prompt 编译** | 旗舰推理模型（如 Claude 旗舰 / GPT 旗舰 / Gemini Pro） | 只喂入结构化 `AestheticDNA` JSON（文本 Token 极小），不重复传原图 | 编译 10 个胶囊 ≈ **¥2–¥5** |
| **云基础设施 & 数据库** | 无（零服务端） | 本地 IndexedDB + 本地 MCP | **¥0 / 月** |

---

## 9. V1 一周研发排期与验收标准

按 **Solo Builder + Coding Agent（Cursor / Claude Code）** 每日投入 4–6 小时排期：

| 天数 | 核心交付任务 | 当日完成定义（DoD） |
| :--- | :--- | :--- |
| **Day 1** | 初始化 Monorepo（WXT 插件 + `packages/core` + `packages/mcp-server`）、写定全部 Zod 数据契约与 IndexedDB 存储层、配通 BYOK API Key 设置页 | 插件可在 Chrome 开发者模式正常加载，可手工存入并读取一条模拟 `AssetItem` |
| **Day 2** | 完成**通用网站采集器**（多视口截图 + 真实 CSS Token 抽取）与 **Chrome 书签批量吸收队列** | 勾选一个含 15 个设计网站的书签文件夹，能全自动排队完成截图与 CSS 提取且不卡死 |
| **Day 3** | 完成 **IG / X / 小红书** 3 个社媒伴随式慢速收割 Adapter + 随手单条采集与“一句话批注” | 能在 IG Saved、X Bookmarks、小红书收藏页真实收割 20 条网站/视频收藏并本地留图去重 |
| **Day 4** | 完成**网站/视频多模态解析管道**（含视频抽帧/降级截图方案与噪声自动折叠） | 对前两天导入的真实素材全部成功跑出结构化 `AestheticDNA`，非审美噪音被自动筛出 |
| **Day 5** | 完成**审美胶囊（Taste Capsules）全屏工作台**（AI 智能聚类建议、手动建胶囊与拖拽、原则与 Anti-Patterns 编辑/锁定）+ **多目标 Prompt 编译器** | 基于真实收藏生成 2–3 个场景隔离的胶囊，并成功编译出高信息密度的 `ui_code` 与 `video_gen` Prompt |
| **Day 6** | 完成**本地目录同步**与 **`packages/mcp-server`**（4 个核心 MCP Tool）+ 工作台「一键复制 Cursor / Claude Code 配置」 | 在 Cursor / Claude Code 中真实调用 `list_taste_capsules`、`get_capsule_prompt`、`search_capsule_references` 跑通 |
| **Day 7** | 端到端实战调优：用自己的审美胶囊真实生成 2 个网页 + 2 组视频分镜 Prompt，对比裸跑 AI 的效果，反复打磨编译器 System Prompt 与 UI 细节 | 肉眼可见去除“AI 味”；打包出可直接分享给 5–10 位种子用户测试的本地安装包 |

### V1 核心验收指标（成功标准）
1. **采集可用性**：Chrome 书签与 IG / X / 小红书任一收藏页，10 分钟内可无报错导入 ≥ 30 条存量素材，且断网后所有缩略图与关键帧仍可正常查看；
2. **胶囊隔离度**：同时导入“极简产品网站”与“高饱和创意视频”两类素材时，聚类与胶囊编译能清晰拆分为两个独立胶囊，Prompt 内容零串味；
3. **Prompt 实测效果（最核心指标）**：在 Cursor 中对比「裸写需求」与「挂载 Taste Agent MCP 胶囊后写同一需求」，后者产出的页面在色板克制度、排版留白、避雷项遵守度上出现肉眼可见的提升；
4. **开发与运行成本**：V1 跑通全程基础设施支出 = **¥0**，首批 200 条素材解析 + 胶囊编译总 API 支出 ≤ **¥20**。

---

## 10. 开放问题与后续演进（V1.5 / V2）

1. **V1.5 审美验收闭环（Taste Critic）**：在 MCP 新增 `critique_output(image_path, capsule_id)`，让下游 Coding/生图 Agent 每次产出后主动截图自检，对照胶囊里的 Anti-Patterns 自动打回修正。
2. **V1.5 传播增长抓手**：在工作台增加「一键生成《个人审美 DNA 报告》」长图导出，展示高频色板、代表网站/视频情绪拼贴与个人审美标签，适合在小红书、即刻、X 自发晒图获客。
3. **V2 主动发现 Agent（Curator）**：基于用户已沉淀的审美胶囊，每天从精选高纯度设计/视频信源中主动捞出 5–8 条高匹配新内容（夹带 1–2 条“旧藏唤醒”），用户 1 分钟划卡反馈，反哺胶囊持续进化。
4. **V2 多端与商业化**：当验证付费意愿后，再按需补充可选云同步、跨设备收藏 Bot（移动端分享链接直达收件箱）、以及团队共享品牌审美胶囊功能。
