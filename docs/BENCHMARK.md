# TasteBench（F12）— Taste Agent 本地可复现审美评测基准

> TasteBench 是 Taste Agent 内置的本地评测 CLI（[`scripts/benchmark/index.mjs`](../scripts/benchmark/index.mjs)），用于以**严格隔离、零实验者偏差、可复现**的方式验证审美胶囊对下游 Coding Agent 的真实增益。

---

## 一、评测设计：为什么它靠谱？

1. **严格隔离的三组消融对照（3-Arm Ablation）**
   所有实验组均通过**完全干净、无历史对话记忆的独立 API 请求**调用同一个被测下游模型，共享相同的系统指令和自然真实的业务需求（不刻意诱导 Baseline 写丑），唯一变量是注入的审美上下文：
   - `baseline`：仅业务需求；
   - `taste_text`：业务需求 + 胶囊编译出的纯文本 `DESIGN_TASTE.md`；
   - `taste_multimodal`：业务需求 + 完整多模态交接包（`DESIGN_TASTE.md` + Top 3 标杆作品的 `image/webp` 参考图 + 实测 CSS Token，与本地 MCP `get_capsule_prompt` 保持一致）。未提供本地同步目录或无参考图时自动平滑降级为前 2 组。
2. **跨场景原型任务矩阵（3 个默认任务）**
   同时检验**同原型上限**与**跨原型收敛能力**（`Adaptation by Surface`）：
   - `t1_showcase`（`showcase`）：Studio Kora 独立创意工作室作品集首页；
   - `t2_editorial`（`editorial`）：Monograph Issue 14 建筑与设计长文专刊页；
   - `t3_product_app`（`product_app`）：Folio 本地灵感归档工具工作台。
   默认每组每任务跑 `1` 轮快速验证，随时可用 `--runs 3` 扩展到正式多轮统计档。
3. **三层完整评测体系**
   - **第一层 · Chrome 真实 DOM 与像素硬指标审计（零模型成本，100% 确定性）**：在真实无头 Chrome（`1440 × 900`）渲染每个生成页面，实测：渲染完整性（JS 报错/断图/横向溢出）、`box-shadow` 违规数、渐变违规数、字体家族数与中文字体误回退宋体（`Songti SC`/`SimSun`）检测、`H1/正文` 字阶与行高按原型合规性、首屏画布留白像素占比、高饱和强调色像素面积占比与色相数、圆角统一性，以及每次生成的真实 Token 与耗时。
   - **第二层 · 本地匿名盲选投票页（`blind-review.html`）**：自动把同一任务下各组输出随机打乱并匿名编号（`Candidate A / B / C`），并生成匿名化 HTML 副本（连文件名都不会泄密）。人工盲选排名后点击揭晓，自动计算**真实盲选人工胜率**并支持导出 JSON / Markdown 结论。
   - **第三层 · 可选独立 VLM 视觉盲评裁判（`--judge`）**：采用**位置互换（Position-Swapping）成对比较**（`[A, B]` 和 `[B, A]` 各评一次），只有正反顺序一致选出同一方才计胜，否则记为顺序不一致平局，从根源消除 LLM 裁判的先后位置偏差。

---

## 二、快速上手

> 首次运行前请确保已构建核心库：`pnpm --filter @taste-agent/core build`

### 1. 零 Token 离线自检（验证 Chrome 审计器与盲选页）

不消耗任何 API 额度，直接用仓库自带示例跑通真机 Chrome 审计、报告和盲选页：

```bash
pnpm bench -- --smoke-demo
```

产物保存在 `.cache/benchmark/<run-id>/`（含 `report.md`、`summary.json`、`blind-review.html`）。

### 2. 跑完整 3 组消融（推荐：接入已同步的 `~/.taste-agent/`）

先在 Chrome 插件工作台「设置 → 本地同步与 MCP」完成一次同步，然后运行：

```bash
TASTE_BENCH_API_KEY="你的API_KEY" \
pnpm bench -- \
  --provider openai \
  --base-url "https://你的接口地址/v1" \
  --model "你的被测模型ID" \
  --sync-dir "$HOME/.taste-agent" \
  --capsule "作品先出场" \
  --runs 1
```

> 支持 `--provider gemini | anthropic | openai | openrouter`（Neco 等 OpenAI 兼容中转站用 `--provider openai` 并传 `--base-url`；Gemini 原生接口用 `--provider gemini`）。API Key 仅通过环境变量读取，**绝不会写入任何报告或配置文件**。

### 3. 仅有单个 Prompt 文件（自动降级为 2 组对照）

如果还没同步 `~/.taste-agent/`，也可以直接传一份导出的 `TASTE.md`（若附带 `--images` 仍可开启 3 组）：

```bash
TASTE_BENCH_API_KEY="你的API_KEY" \
pnpm bench -- \
  --provider openai \
  --base-url "https://你的接口地址/v1" \
  --model "你的被测模型ID" \
  --prompt "/path/to/TASTE.md" \
  --runs 1
```

### 4. 开启第三层：独立 VLM 盲评裁判 + 多轮正式统计档

建议用一个**独立于被测模型**的视觉模型作为裁判，并拉到 `--runs 3`：

```bash
TASTE_BENCH_API_KEY="被测模型KEY" \
TASTE_BENCH_JUDGE_API_KEY="裁判模型KEY" \
pnpm bench -- \
  --provider openai \
  --base-url "https://你的接口地址/v1" \
  --model "claude-sonnet-4-6" \
  --sync-dir "$HOME/.taste-agent" \
  --capsule "作品先出场" \
  --runs 3 \
  --judge \
  --judge-provider gemini \
  --judge-model "gemini-2.5-pro"
```

---

## 三、输出目录结构

每次评测在 `.cache/benchmark/<YYYYMMDD-HHMMSS>/` 生成完全自包含的本地目录：

```text
.cache/benchmark/20261214-210000/
├── report.md             # 完整可读评测总榜、分原型明细与裁判胜率表
├── summary.json          # 全量结构化 DOM/像素指标、Token 消耗与耗时
├── config.json           # 脱敏评测配置（不含任何 API Key）
├── blind-review.html     # 本地匿名盲选投票页（浏览器直接打开即可盲评与揭晓）
├── blind/                # 匿名化重命名的截屏与可交互 HTML 副本
└── artifacts/
    └── <taskId>/<arm>/run-<n>/
        ├── page.html     # 生成的独立可交互源码
        ├── viewport.png  # 1440×900 首屏真实截屏
        ├── full.png      # 全页长图（最高 4000px）
        └── audit.json    # 该样本逐项得分与违规采样
```

---

## 四、常用参数速查

| 参数 | 说明 | 默认值 |
| :--- | :--- | :--- |
| `--provider` | 协议：`gemini \| anthropic \| openai \| openrouter` | `openai` |
| `--base-url` | 接口根地址（Gemini 填根域名，OpenAI 兼容填 `/v1`） | 按协议默认 |
| `--model` | 被测下游模型 ID | 读 `TASTE_BENCH_MODEL` |
| `--sync-dir` | Taste Agent 本地同步目录 | `~/.taste-agent` |
| `--capsule` | 胶囊 ID 或名称关键字 | 同步目录首个胶囊 |
| `--prompt` | 直接指定纯文本 `TASTE.md` 文件 | — |
| `--images` | 配合 `--prompt` 手动指定参考图（逗号分隔，最多 3 张） | — |
| `--tasks` | 限定任务子集（如 `t1_showcase,t3_product_app`） | 全部 3 个任务 |
| `--runs` | 每组每任务采样轮次（1–10） | `1` |
| `--judge` | 开启位置互换 VLM 视觉盲评裁判 | 关闭 |
| `--smoke-demo` | 离线零 Token 审计仓库自带示例 | — |
| `--audit-manifest` | 对自定义已有 HTML 清单做离线 Chrome 硬指标审计 | — |
