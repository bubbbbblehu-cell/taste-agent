# AGENTS.md — Taste Agent 仓库协作准则

本文件供 Cursor、Claude Code、Codex 等 Coding Agent 在开发本仓库时遵守。

## 1. 产品核心边界（不可违背的铁律）

1. **V1 保持 100% Local-first**：禁止引入云端数据库（如 Supabase/Firebase）、禁止添加用户登录注册系统、禁止建设服务端爬虫。所有数据存放在浏览器 IndexedDB 及用户授权的本地目录（默认 `~/.taste-agent/`）。
2. **社媒采集必须伴随式与低频**：Instagram、X、小红书的 Content Script 仅允许在用户显式点击后于当前已登录标签页内运行，必须带随机滚动间隔（`1500ms–3500ms`）、单次数量上限、随时可暂停及验证码检测自动停止逻辑。严禁读取、持久化或外传用户的 Cookie 或登录凭证。`chrome.debugger` 只允许附加到插件自己创建的采集标签页，只用于截图与固定视口，严禁附加到用户的标签页，严禁调用 `Network.*` / `Storage.*` 等可读取 Cookie 或请求内容的 CDP 域。
3. **审美胶囊（Taste Capsules）是一等公民**：绝不能把所有素材混成一个全局画像。素材与胶囊为多对多关系，每个胶囊独立维护 `principles`、`antiPatterns`（支持 `pinned` 锁定不被重编译覆盖）以及按 `target`（`ui_code` / `video_gen` / `image_gen` / `general`）编译的 Prompt。
4. **严格控费**：
   - 送往多模态模型的截图/视频帧必须先压缩至短边 `≤ 768px` 的 WebP；
   - 第一层单条解析默认走高性价比 Flash 级模型，第二层胶囊编译只传结构化 `AestheticDNA` JSON，不重复传原图。
5. **Prompt 编译器质量底线**：编译输出的 Prompt 禁止充斥空洞形容词（如“高级感”“现代简约”），必须落成可验证的色值、字体比例、留白/节奏规则和明确的 **Anti-Patterns 禁令**。
6. **开发任何功能之前，必须先把功能点写入 `PRD.md`**：新增功能或调整功能范围时，先在 `PRD.md` 写明功能点并与用户确认产品取舍，再开始编码。

## 2. 架构与代码规范

- **Monorepo 结构**：
  - `packages/core`：严禁依赖 Chrome Extension API（`chrome.*`）或 Node 专属 API（`fs`），保持纯 TypeScript 平台无关，方便未来跨端复用。
  - `packages/mcp-server`：通过 `@modelcontextprotocol/sdk` 以 `stdio` 暴露工具，不直接执行模型推理。对 `TASTE_AGENT_DIR`（默认 `~/.taste-agent`）中的既有数据目录（`capsules/`、`references/`、`index.json`、`feed.json`、`media/`）严格只读，仅允许经 Zod Schema 校验的回流工具向 `TASTE_AGENT_DIR/inbox/`（及 `inbox/media/`）写入新文件。任何由工具入参拼出的文件路径都必须校验解析结果位于 `TASTE_AGENT_DIR` 内。
  - `apps/extension`：Manifest V3 Chrome 扩展，使用 WXT + React + Tailwind + Dexie.js；社媒采集脚本按 `entrypoints/content/instagram.ts`、`x.ts`、`xiaohongshu.ts` 解耦拆分；网站抽取器 `src/collectors/extractWebTokens.ts` 不常驻，由 Background 按需注入。Content Script 写不到插件的 IndexedDB，采集结果一律交给 Background 写库。
- **类型安全**：所有跨模块边界与大模型 JSON 输出均使用 `packages/core` 导出的 Zod Schema 校验。

## 3. 文档导航

- 产品需求全景：[`PRD.md`](./PRD.md)
- 技术架构设计：[`docs/ARCHITECTURE.md`](./docs/ARCHITECTURE.md)
- 模型选型与控费：[`docs/MODEL_AND_COST_GUIDE.md`](./docs/MODEL_AND_COST_GUIDE.md)
- 7 天研发计划：[`docs/DEVELOPMENT_PLAN.md`](./docs/DEVELOPMENT_PLAN.md)
