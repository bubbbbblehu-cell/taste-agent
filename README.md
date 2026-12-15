# Taste Agent

本地优先（Local-first）的个人审美大脑：**将你在 Instagram、X、小红书与 Chrome 书签中积累的网站、视频与视觉吃灰收藏，吸收沉淀为按场景隔离的「审美胶囊（Taste Capsules）」，编译为高质量 Prompt，并通过本地 MCP 实时注入给外部 AI Agent。**

---

## 核心闭环（V1）

```text
IG / X / 小红书收藏 + Chrome 书签（网站 & 视频）
        │  Chrome 插件伴随式采集 + 真实 CSS / 关键帧本地化提取
        ▼
单条审美基因（Aesthetic DNA）
        │  AI 自动聚类建议 + 人工编排 & 批注 + 噪声过滤
        ▼
审美胶囊（Taste Capsules：正向原则 Do's + Anti-Patterns 禁令 + Pin 锁定）
        │  多目标 Prompt 编译器（ui_code / video_gen / image_gen / general）
        ▼
本地同步目录 (~/.taste-agent) ──▶ 本地 MCP Server ──▶ Cursor / Claude Code / 生图与视频 Agent
```

---

## 全部文档导航

| 文档 | 说明 |
| :--- | :--- |
| 📄 [`PRD.md`](./PRD.md) | V1 完整产品需求文档（痛点、审美胶囊机制、功能规格、数据契约与验收标准） |
| 🏗️ [`docs/ARCHITECTURE.md`](./docs/ARCHITECTURE.md) | Local-first 技术架构、社媒伴随式采集、视频降级策略、三阶段蒸馏与 MCP 链路 |
| 🤖 [`docs/MODEL_AND_COST_GUIDE.md`](./docs/MODEL_AND_COST_GUIDE.md) | Coding 阶段高低搭配模型推荐 + 运行期 BYOK 两层模型与控费铁律 |
| 🗓️ [`docs/DEVELOPMENT_PLAN.md`](./docs/DEVELOPMENT_PLAN.md) | Day 1–Day 7 细化到文件级的 V1 开发排期与每日验收标准（DoD） |
| 🎨 [`docs/AB_DEMO.md`](./docs/AB_DEMO.md) | A/B 效果对比演示（含真实 Chrome 渲染截屏、可交互 HTML 原型与方法论说明） |
| 📊 [`docs/BENCHMARK.md`](./docs/BENCHMARK.md) | TasteBench（F12）本地可复现评测基准指南（3 组消融、Chrome 硬指标审计、匿名盲选页与位置互换 VLM 裁判） |
| 🧩 [`docs/CODEX_INTEGRATION.md`](./docs/CODEX_INTEGRATION.md) | Codex 原生集成指南（多模态 MCP `get_taste_feed`、反向收件箱 `inbox/` 与每日定时 Automation Skill） |
| 🧭 [`AGENTS.md`](./AGENTS.md) | 仓库级 AI 协作准则（Cursor / Claude Code 拉取仓库后自动遵守的架构边界） |

---

## 项目目录结构（Day 1 骨架）

```text
taste-agent/
├── apps/
│   └── extension/          # Manifest V3 Chrome 插件（WXT + React + TypeScript）
├── packages/
│   ├── core/               # 平台无关核心库：Zod 数据契约、Prompt 编译器骨架
│   └── mcp-server/         # 本地 stdio MCP Server（读取 ~/.taste-agent）
├── docs/                   # 架构、模型与开发计划文档
├── AGENTS.md               # Coding Agent 协作规范
├── PRD.md                  # 完整 PRD
└── package.json            # pnpm workspace 根配置
```

---

## 快速开始

### 1. 安装依赖
```bash
pnpm install
```

### 2. 开发 Chrome 插件
```bash
pnpm --filter @taste-agent/extension dev
```

### 3. 在 Cursor / Claude Code 中挂载本地 MCP Server

在工作台的「设置 → 本地同步与 MCP」选择并授权 `~/.taste-agent/`，或选择自定义目录，再同步包含网站或图片的胶囊。用下列命令构建 MCP Server 后，将 `packages/mcp-server/dist/index.js` 的绝对路径填入设置，即可复制 Cursor 和 Claude Code 配置。选用自定义同步目录时也填写其绝对路径。

```bash
pnpm --filter @taste-agent/core build
pnpm --filter @taste-agent/mcp-server build
```

Cursor `mcp.json` 配置示例：
```json
{
  "mcpServers": {
    "taste-agent": {
      "command": "node",
      "args": ["/absolute/path/to/taste-agent/packages/mcp-server/dist/index.js"],
      "env": {
        "TASTE_AGENT_DIR": "/Users/<your-name>/.taste-agent"
      }
    }
  }
}
```
