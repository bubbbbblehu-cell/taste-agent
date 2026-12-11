# Taste Agent

本地优先（Local-first）的个人审美大脑：**将你在 Instagram、X、小红书与 Chrome 书签中积累的网站、视频与视觉吃灰收藏，吸收沉淀为按场景隔离的「审美胶囊（Taste Capsules）」，编译为高质量 Prompt，并通过 MCP 实时注入给外部 AI Agent。**

## 文档

- 📄 完整产品需求文档：[`PRD.md`](./PRD.md)

## 核心闭环（V1）

```text
IG / X / 小红书收藏 + Chrome 书签（网站 & 视频）
        │  Chrome 插件伴随式采集 + 真实 CSS/关键帧提取
        ▼
单条审美基因（Aesthetic DNA）
        │  AI 自动聚类建议 + 人工编排 & 批注
        ▼
审美胶囊（Taste Capsules：正向原则 + Anti-Patterns 禁令）
        │  多目标 Prompt 编译器（ui_code / video_gen / image_gen / general）
        ▼
本地 MCP Server ──▶ Cursor / Claude Code / 生图与视频 Agent
```
