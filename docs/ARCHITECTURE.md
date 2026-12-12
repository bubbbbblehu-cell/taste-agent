# Taste Agent — 技术架构设计文档（ARCHITECTURE）

> 本文档定义 **Taste Agent V1** 的整体技术架构、模块边界、数据流向与安全风控设计，确保项目以 **1 周 MVP 成本起步**，同时具备平滑演进至 V1.5（审美验收）和 V2（主动发现 Agent / 云同步）的长期内核。

---

## 1. 架构总览

Taste Agent V1 采用 **Local-first（本地优先）+ 零云端数据库 + 用户浏览器本地态** 架构，由三个解耦的子包构成：

```text
┌────────────────────────────────────────────────────────────────────┐
│  Chrome Extension (apps/extension · Manifest V3 / WXT + React)     │
│                                                                    │
│  ┌──────────────────┐  ┌───────────────────┐  ┌─────────────────┐  │
│  │ Content Scripts  │  │ Side Panel        │  │ Full Workbench  │  │
│  │ - IG Saved       │  │ - 随手单条收录     │  │ - 素材收件箱     │  │
│  │ - X Bookmarks    │  │ - 社媒收割控制台   │  │ - 审美胶囊管理   │  │
│  │ - 小红书收藏      │  │ - 一句话正反批注   │  │ - Prompt 编译器  │  │
│  │ - 通用 CSS 抽取   │  │                   │  │ - 本地目录同步   │  │
│  └────────┬─────────┘  └─────────┬─────────┘  └────────┬────────┘  │
│           └──────────────────────┼─────────────────────┘           │
│                                  ▼                                 │
│           Background Service Worker (队列调度 / 书签抓取 / 模型调用)  │
│                                  │                                 │
│                                  ▼                                 │
│                     IndexedDB (Dexie.js 本地主库)                   │
└──────────────────────────────────┬─────────────────────────────────┘
                                   │ File System Access API / 手动导出
                                   ▼
                     ~/.taste-agent/ (本地同步目录)
                                   │
                                   ▼
┌────────────────────────────────────────────────────────────────────┐
│  Local MCP Server (packages/mcp-server · Node.js · stdio)          │
│  - list_taste_capsules                                             │
│  - get_capsule_prompt                                              │
│  - search_capsule_references                                       │
│  - get_reference_detail                                            │
└──────────────────────────────────┬─────────────────────────────────┘
                                   │
                                   ▼
              Cursor / Claude Code / Codex / 其他外部 Agent
```

---

## 2. 为什么选择这套架构？

1. **绕开平台风控与苹果审核**：
   - 不做服务端爬虫、不托管用户账号密码，所有页面读取都在用户自己的 Chrome 登录态与住宅 IP 下完成；
   - 规避 iOS 沙盒禁止跨 App 读屏及 App Store 5.2.2 审核条款。
2. **零基础设施账单（¥0 / 月）**：
   - 不需要数据库服务器、云对象存储或云端 Playwright 容器；
   - 模型调用采用 **BYOK（Bring Your Own Key）**，由用户自己的浏览器直接请求模型厂商 API。
3. **核心逻辑与平台解耦**：
   - 所有 Zod Schema、多模态解析 Prompt、聚类逻辑、Prompt 编译器、Provider 适配都放在纯 TypeScript 的 `packages/core` 中，未来做桌面端、移动端或 SaaS 云版时可 100% 复用。

---

## 3. 核心数据流拆解

### 3.1 采集管道（Ingestion Pipeline）

#### A. 社媒存量收藏“伴随式慢速收割”（IG / X / 小红书）
- **触发方式**：用户手动打开收藏页 → 唤出 Side Panel → 设置单次条数上限（默认 30）→ 点击开始。
- **执行机制**：
  1. Content Script 读取当前视口内已渲染条目，提取 `postId`、`canonicalUrl`、`title/caption`、`author`、`mediaType` 与媒体节点；
  2. 通过 `canvas` 或同源 `fetch` 将封面/关键帧压缩为短边 ≤ `768px` 的 WebP Blob，立即存入 IndexedDB（防 CDN 过期和防盗链裂图）；
  3. 拟人化慢速向下滚动（随机延迟 `1500ms–3500ms`），检测新条目加载；
  4. 若连续 3 次无新条目或检测到登录弹窗/验证码节点，立即自动暂停并提示用户。

#### B. Chrome 书签批量网站吸收
- Background Worker 调用 `chrome.bookmarks.getTree()` 供用户勾选文件夹。
- 使用低并发队列（`concurrency = 1`，防浏览器卡顿）：
  1. 静默后台打开新标签页（`active: false`）；
  2. 等待 `status === 'complete'` + `1500ms` 水合稳定期（最长超时 `12s`）；
  3. 注入 `website.ts` 抽取真实 DOM Computed Styles（字体、背景/文字/强调色 Hex、圆角、阴影、最大宽度）；
  4. 截取首屏及 1–2 个滚动视口截图；
  5. 关闭标签页并落库；加载失败或需登录的站点标记为 `needs_manual`。

#### C. 视频降级采样策略
- **首选路径**：读取页面 `<video>` 节点或本地视频文件，按间隔（如每 1.5–2s）抽取 `8–12` 张关键帧拼合成 Storyboard（或导出 480p 低码率短片段）。
- **兜底路径**：遇到平台跨域/DRM 无法导出 Canvas 帧时，自动切换为浏览器 `captureVisibleTab` 在播放状态下定时连拍 6–8 帧，结合正文与标签一并送入多模态模型，确保不因平台限制彻底失效。

---

### 3.2 三阶段审美蒸馏管道（Distillation Pipeline）

```text
Stage 1: 单条解析 (Flash 级多模态模型)
  输入：压缩截图/关键帧 + 真实 CSS Token + 用户正反批注
  输出：严格符合 AestheticDNA Zod Schema 的 JSON + aestheticScore(1-10)
  过滤：aestheticScore < 4 自动标为 noise，折叠不污染胶囊

Stage 2: 审美胶囊编排 (AI 聚类建议 + 人工编辑)
  输入：收件箱内所有 status === 'ready' 的 AestheticDNA 文本摘要
  输出：2–5 个隔离的 TasteCapsule 候选分组（名称、场景描述、assetIds）
  校准：用户可拖拽调整素材、增删改「正向原则」和「反偏好禁令」、对核心条款点 Pin（锁定）

Stage 3: 多目标 Prompt 编译 (旗舰推理模型)
  输入：单个胶囊内所有 AestheticDNA + 用户批注 + 已 Pin 锁定条款 + 目标类型(target)
  输出：面向 ui_code / video_gen / image_gen / general 的高密度可执行 Markdown Prompt
  约束：禁止空洞形容词，必须输出可验证参数与明确 Anti-Patterns 禁令
```

---

### 3.3 本地目录同步与 MCP 读取链路

由于浏览器扩展沙盒无法直接监听任意本地文件系统端口，V1 采用**最稳、零运维的本地目录文件同步模式**：

1. 用户在工作台首次点击「绑定本地同步目录」，通过浏览器 **File System Access API** 选择本机 `~/.taste-agent/`（或任意自定义目录）；
2. 每次胶囊更新或点击「同步到 MCP」时，插件自动写出以下标准文件：
   - `index.json`（胶囊列表索引）
   - `capsules/<capsule_id>.json`（胶囊完整结构与 4 种 target 的编译态 Prompt）
   - `capsules/<capsule_id>.md`（人类可直接阅读/粘贴的 `TASTE.md`）
   - `references/<asset_id>.json` 与 `references/media/<asset_id>_*.webp`
3. `packages/mcp-server` 作为本地 `stdio` 进程由 Cursor / Claude Code 按需拉起，通过环境变量 `TASTE_AGENT_DIR`（默认 `~/.taste-agent`）只读访问该目录，实时响应 4 个 MCP Tool 调用。

---

## 4. 目录结构规范

```text
taste-agent/
├── apps/
│   └── extension/                 # Chrome Manifest V3 插件 (WXT + React + Tailwind)
│       ├── entrypoints/
│       │   ├── background.ts
│       │   ├── sidepanel/
│       │   ├── workbench/
│       │   └── content/
│       │       ├── website.ts
│       │       ├── instagram.ts
│       │       ├── x.ts
│       │       └── xiaohongshu.ts
│       └── src/storage/           # Dexie IndexedDB + File System Sync
├── packages/
│   ├── core/                      # 领域 Schema、解析器、聚类器、Prompt 编译器、Provider
│   └── mcp-server/                # 本地 stdio MCP Server
├── docs/                          # 架构、模型选型、7 天开发计划
├── AGENTS.md                      # 仓库级 Coding Agent 协作准则
├── PRD.md                         # V1 完整产品需求文档
└── README.md
```
