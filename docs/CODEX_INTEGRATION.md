# Taste Agent × Codex 原生集成指南（F15）

> 不用再额外建聊天机器人：把 **写代码读取审美胶囊**、**每日定时推送高匹配参考**、**随时发图/给反馈回流 Taste Agent** 全部统一在 **Codex（桌面 + 移动端会话同步）** 里，全程 100% Local-first。

---

## 第一步：同步本地目录 & 挂载 MCP（2 分钟）

1. 在仓库根目录构建核心库与 MCP Server：
   ```bash
   pnpm --filter @taste-agent/core build
   pnpm --filter @taste-agent/mcp-server build
   ```
2. 打开 Chrome 里的 Taste Agent 工作台 → **「设置 → 本地同步与 MCP」**：
   - 点击 **「选择目录并同步」**，选择本机的 `~/.taste-agent/`，并勾选 **「工作台打开时自动同步变更」**；
   - 填入 `MCP 入口` 绝对路径（例如 `/Users/你的用户名/.../taste-agent/packages/mcp-server/dist/index.js`）；
   - 点击 **「复制 Codex config.toml」** 粘贴到 `~/.codex/config.toml`（或直接点击 **「复制 Codex CLI 命令」** 在终端执行 `codex mcp add ...`）。

接入后，Codex 会立刻获得 **5 个只读多模态工具**：
- `list_taste_capsules`：查看所有按场景隔离的审美胶囊
- `get_capsule_prompt`：获取编译好的 `DESIGN_TASTE.md` + Top 3 标杆参考图（内联 `image/webp`）+ 实测 CSS Token
- `search_capsule_references` & `get_reference_detail`：按原型/关键词查具体参考与原图
- `get_taste_feed`：直接读取 `Taste Feed` 最新搜集的高匹配候选与内联预览图

---

## 第二步：安装 Codex 专属 Skill（10 秒）

把本仓库内置的 Skill 复制到你的 Codex Skills 目录（或在扩展「设置」里点「下载 Codex SKILL.md」放到同一位置）：

```bash
mkdir -p ~/.codex/skills/taste-agent
cp skills/codex-taste-agent/SKILL.md ~/.codex/skills/taste-agent/SKILL.md
```

安装后，Codex 就自动学会两件事：
1. **写 UI 前先看你的胶囊和标杆截图**；
2. **随时接收你发来的图片/截屏/链接或喜欢/避雷评价**，自动写进 `~/.taste-agent/inbox/` —— 你下次打开 Taste Agent 工作台（或点同步）时，扩展会自动把它们全部吸进作品库并更新 `Taste Feed` 的避雷记忆！

---

## 第三步：在 Codex App 配一个「每日定时推送」（Automation）

在 Codex App 里新建一个 **Automation**（比如每天 `09:00` 运行），工作目录指向本仓库或 `~`，提示词直接粘贴下面这段：

```text
使用 $taste-agent 技能为我生成今日审美参考日报：
1. 先调用 list_taste_capsules 和 get_taste_feed(status="pending", limit=8, include_images=true) 查看我 Taste Feed 的最新精选；
2. 如果待看条目不足 3 条，请读取我最近更新的审美胶囊原则与 Anti-Patterns，用联网搜索再补充 3–5 个真实高质感、反模板化的网站参考；
3. 整理成简洁的 5 条图文日报（标题、链接、匹配分、1 句具体命中原则的理由），发到本次报告中；
4. 结尾提醒我可以直接回复：发图/发链接入库（例如“把这张图存进作品先出场，喜欢它的留白”），或对编号快速反馈（例如“收 #2，避雷 #4 太花哨”）。
```

---

## 日常怎么用最丝滑？

- **早上看日报**：打开 Codex App（电脑或手机端会话）直接看今日精选，顺手回一句 `收 #1 和 #3，避雷 #4 太像模板` → Codex 写入 `~/.taste-agent/inbox/` → 扩展自动吸收；
- **随时丢图片/截屏进来**：在 Codex 里把你刚截的图贴进去，说一句 *“帮我拆解一下这张图的排版，然后收进 Taste Agent 的「作品先出场」胶囊”* → 立刻得到拆解 + 图片和批注自动排入 `~/.taste-agent/inbox/`；
- **写页面时直接用**：在 Codex 里说 *“先调我的「作品先出场」审美胶囊，再帮我设计这个落地页”* → Codex 读规范 + 看 Top 3 标杆图直接出活。
