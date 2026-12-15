#!/usr/bin/env node
/**
 * TasteBench (F12) — Local-first, unbiased 3-arm ablation benchmark for Taste Agent.
 *
 * Modes:
 *   1. Live benchmark (calls target LLM via fresh zero-history API requests):
 *      node scripts/benchmark/index.mjs \
 *        --provider openai --base-url https://... --model claude-opus-4-6 \
 *        --sync-dir ~/.taste-agent --capsule "作品先出场" --runs 1
 *
 *      (API key via env: TASTE_BENCH_API_KEY, optional judge key: TASTE_BENCH_JUDGE_API_KEY)
 *
 *   2. Standalone prompt file (auto-degrades to 2-arm baseline vs taste_text unless --images supplied):
 *      node scripts/benchmark/index.mjs --prompt ./TASTE.md --model ...
 *
 *   3. Zero-Token Audit / Smoke Test on existing HTML files (verifies Chrome DOM/pixel auditor,
 *      blind-review.html arena, and report.md generator with zero API calls):
 *      node scripts/benchmark/index.mjs --audit-manifest <manifest.json>
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { callModelWithRetry, ZERO_USAGE } from '../../packages/core/dist/index.js';
import { BENCHMARK_TASKS, buildArmPrompt, extractHtmlDocument } from './tasks.mjs';
import { loadBenchmarkCapsule, parseAuditExpectations } from './capsuleLoader.mjs';
import { ChromeAuditor } from './chromeAudit.mjs';
import { judgePairwise } from './vlmJudge.mjs';
import { generateBlindReviewArena } from './blindReview.mjs';
import { writeBenchmarkReport } from './report.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '../..');

function printHelp() {
  console.log(`TasteBench — Taste Agent 本地可复现审美评测基准 (F12)

用法:
  TASTE_BENCH_API_KEY=... node scripts/benchmark/index.mjs [选项]

模型配置（被测下游 Coding 模型，支持 gemini | anthropic | openai | openrouter）:
  --provider <type>         模型协议（默认读 TASTE_BENCH_PROVIDER 或 openai）
  --base-url <url>          接口根地址（默认读 TASTE_BENCH_BASE_URL）
  --model <id>              被测模型 ID（默认读 TASTE_BENCH_MODEL）
  --temperature <num>       采样温度（默认 0.4）
  --max-tokens <num>        最大输出 Token（默认 8192）

胶囊来源（二选一）:
  --sync-dir <path>         本地同步目录（默认 ~/.taste-agent，启用 3 组消融：含多模态参考图）
  --capsule <id-or-name>    指定胶囊 ID 或名称关键字
  --prompt <file.md>        直接指定编译好的 Prompt Markdown 文件（无图时自动降级为 2 组）
  --images <a.png,b.webp>   配合 --prompt 手动补充参考图路径（逗号分隔，最多 3 张）

任务与轮次:
  --tasks <ids>             指定任务 ID（逗号分隔，默认全部：t1_showcase,t2_editorial,t3_product_app）
  --runs <n>                每组每任务采样轮次（默认 1；正式统计建议 --runs 3）
  --arms <list>             显式限定实验组（baseline,taste_text,taste_multimodal）
  --out-dir <path>          输出目录（默认 .cache/benchmark/<timestamp>）

可选第三层：独立 VLM 视觉盲评裁判（位置互换消除顺序偏差）:
  --judge                   开启 VLM 盲评裁判
  --judge-provider <type>   裁判协议（默认同 --provider 或 TASTE_BENCH_JUDGE_PROVIDER）
  --judge-base-url <url>    裁判地址（默认同 --base-url 或 TASTE_BENCH_JUDGE_BASE_URL）
  --judge-model <id>        裁判模型 ID（建议独立视觉模型，默认 TASTE_BENCH_JUDGE_MODEL）

离线零 Token 校验模式:
  --audit-manifest <file>   直接用真实 Chrome 审计已有 HTML 清单，并生成 report.md 与 blind-review.html
  --smoke-demo              使用仓库自带 docs/assets/ab-demo/*.html 跑一次离线端到端自检
  --help                    显示帮助
`);
}

function parseArgs(argv) {
  const opts = {
    provider: process.env.TASTE_BENCH_PROVIDER || 'openai',
    baseUrl: process.env.TASTE_BENCH_BASE_URL || '',
    model: process.env.TASTE_BENCH_MODEL || '',
    temperature: 0.4,
    maxTokens: 8192,
    syncDir: process.env.TASTE_AGENT_DIR || '',
    capsule: '',
    prompt: '',
    images: [],
    tasks: [],
    runs: 1,
    arms: [],
    outDir: '',
    judge: false,
    judgeProvider: process.env.TASTE_BENCH_JUDGE_PROVIDER || '',
    judgeBaseUrl: process.env.TASTE_BENCH_JUDGE_BASE_URL || '',
    judgeModel: process.env.TASTE_BENCH_JUDGE_MODEL || '',
    auditManifest: '',
    smokeDemo: false,
    help: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = () => {
      if (i + 1 >= argv.length) throw new Error(`参数 ${arg} 缺少取值`);
      return argv[++i];
    };
    switch (arg) {
      case '--help':
      case '-h':
        opts.help = true;
        break;
      case '--provider':
        opts.provider = next();
        break;
      case '--base-url':
        opts.baseUrl = next();
        break;
      case '--model':
        opts.model = next();
        break;
      case '--temperature':
        opts.temperature = Number(next());
        break;
      case '--max-tokens':
        opts.maxTokens = Number(next());
        break;
      case '--sync-dir':
        opts.syncDir = next();
        break;
      case '--capsule':
        opts.capsule = next();
        break;
      case '--prompt':
        opts.prompt = next();
        break;
      case '--images':
        opts.images = next().split(',').map((s) => s.trim()).filter(Boolean);
        break;
      case '--tasks':
        opts.tasks = next().split(',').map((s) => s.trim()).filter(Boolean);
        break;
      case '--runs':
        opts.runs = Math.max(1, Math.min(10, Number(next()) || 1));
        break;
      case '--arms':
        opts.arms = next().split(',').map((s) => s.trim()).filter(Boolean);
        break;
      case '--out-dir':
        opts.outDir = next();
        break;
      case '--judge':
        opts.judge = true;
        break;
      case '--judge-provider':
        opts.judgeProvider = next();
        break;
      case '--judge-base-url':
        opts.judgeBaseUrl = next();
        break;
      case '--judge-model':
        opts.judgeModel = next();
        break;
      case '--audit-manifest':
        opts.auditManifest = next();
        break;
      case '--smoke-demo':
        opts.smokeDemo = true;
        break;
      default:
        throw new Error(`未知参数: ${arg}（使用 --help 查看用法）`);
    }
  }
  return opts;
}

function defaultBaseUrl(provider) {
  switch (provider) {
    case 'gemini':
      return 'https://generativelanguage.googleapis.com';
    case 'anthropic':
      return 'https://api.anthropic.com';
    case 'openrouter':
      return 'https://openrouter.ai/api/v1';
    case 'openai':
    default:
      return 'https://api.openai.com/v1';
  }
}

function makeRunId() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

async function runAuditOnlyMode({ manifest, outDir, runId }) {
  const auditor = new ChromeAuditor();
  console.log(`[TasteBench] 启动无头 Chrome（1440x900）进行离线硬指标审计...`);
  await auditor.start();
  const trials = [];

  try {
    const expectations = manifest.promptText
      ? parseAuditExpectations(manifest.promptText)
      : { forbidShadow: true, forbidGradient: true, forbidSongti: true, maxAccentRatio: 0.08, minShowcaseWhitespace: 0.55 };

    for (const item of manifest.entries) {
      const task = BENCHMARK_TASKS.find((t) => t.id === item.taskId) || {
        id: item.taskId,
        title: item.taskTitle || item.taskId,
        titleZh: item.taskTitleZh || item.taskTitle || item.taskId,
        archetype: item.archetype || 'showcase',
      };
      const runIndex = item.runIndex ?? 1;
      const cellDir = path.join(outDir, 'artifacts', task.id, item.arm, `run-${runIndex}`);
      await fs.mkdir(cellDir, { recursive: true });

      const htmlDst = path.join(cellDir, 'page.html');
      await fs.copyFile(path.resolve(item.htmlPath), htmlDst);
      const viewportPngPath = path.join(cellDir, 'viewport.png');
      const fullPngPath = path.join(cellDir, 'full.png');

      const audit = await auditor.auditPage({
        htmlPath: htmlDst,
        viewportPngPath,
        fullPngPath,
        archetype: task.archetype,
        expectations,
      });
      await fs.writeFile(path.join(cellDir, 'audit.json'), JSON.stringify(audit, null, 2), 'utf-8');

      console.log(
        `  [${task.id} · ${item.arm} #${runIndex}] score=${audit.score}/100 | ws=${(audit.pixels.canvasWhitespaceRatio * 100).toFixed(1)}% | accent=${(audit.pixels.highSatAccentRatio * 100).toFixed(2)}% | shadow=${audit.dom.shadowViolations} | grad=${audit.dom.gradientViolations}`
      );

      trials.push({
        taskId: task.id,
        taskTitle: task.title,
        taskTitleZh: task.titleZh,
        archetype: task.archetype,
        arm: item.arm,
        runIndex,
        status: 'ok',
        latencyMs: 0,
        usage: ZERO_USAGE,
        htmlPath: htmlDst,
        viewportPngPath,
        fullPngPath,
        audit,
      });
    }
  } finally {
    await auditor.stop();
  }

  const uniqueArms = [...new Set(trials.map((t) => t.arm))];
  const uniqueTasks = [...new Map(trials.map((t) => [t.taskId, { id: t.taskId, title: t.taskTitle, titleZh: t.taskTitleZh, archetype: t.archetype }])).values()];

  const meta = {
    runId,
    mode: 'audit_only',
    capsuleName: manifest.capsuleName || '离线清单审计',
    capsuleSource: 'audit_manifest',
    referenceImageCount: 0,
    model: manifest.model || 'existing-html',
    runs: Math.max(1, ...trials.map((t) => t.runIndex)),
    arms: uniqueArms,
    tasks: uniqueTasks,
    degradedNotice: '离线审计模式：未调用生成模型，直接对已有 HTML 运行 Chrome 硬指标与匿名盲评生成。',
  };

  const blindHtmlPath = await generateBlindReviewArena({ outDir, runId, meta, trials });
  const { reportPath, summaryPath } = await writeBenchmarkReport({ outDir, meta, trials });

  console.log(`\n[TasteBench] 离线审计完成！`);
  console.log(`  - 报告：${reportPath}`);
  console.log(`  - 盲选页：${blindHtmlPath}`);
  console.log(`  - 原始指标：${summaryPath}`);
}

async function runLiveBenchmark(opts, outDir, runId) {
  const apiKey = process.env.TASTE_BENCH_API_KEY || '';
  if (!apiKey.trim()) {
    throw new Error('缺少环境变量 TASTE_BENCH_API_KEY。示例：TASTE_BENCH_API_KEY=sk-... node scripts/benchmark/index.mjs ...');
  }
  if (!opts.model) {
    throw new Error('缺少被测模型参数 --model（或环境变量 TASTE_BENCH_MODEL）。');
  }

  const modelConfig = {
    provider: opts.provider,
    baseUrl: opts.baseUrl || defaultBaseUrl(opts.provider),
    apiKey,
    model: opts.model,
  };

  const capsule = await loadBenchmarkCapsule({
    syncDir: opts.syncDir || undefined,
    capsuleQuery: opts.capsule || undefined,
    promptFile: opts.prompt || undefined,
    imageFiles: opts.images,
  });

  // Resolve arms: auto-degrade from 3-arm to 2-arm when no reference images exist
  let arms = opts.arms.length ? opts.arms : ['baseline', 'taste_text', 'taste_multimodal'];
  let degradedNotice = null;
  if (arms.includes('taste_multimodal') && capsule.images.length === 0) {
    arms = arms.filter((a) => a !== 'taste_multimodal');
    degradedNotice =
      '未检测到本地胶囊参考图（尚未同步 ~/.taste-agent 或未传入 --images），已自动平滑降级为 2 组对照（baseline vs taste_text）。';
    console.log(`[TasteBench] 提示：${degradedNotice}`);
  }

  const tasks = opts.tasks.length
    ? BENCHMARK_TASKS.filter((t) => opts.tasks.includes(t.id))
    : BENCHMARK_TASKS;
  if (tasks.length === 0) {
    throw new Error(`未匹配到任务。可选任务 ID：${BENCHMARK_TASKS.map((t) => t.id).join(', ')}`);
  }

  // Optional VLM judge config
  let judgeConfig = null;
  if (opts.judge) {
    const jProvider = opts.judgeProvider || opts.provider;
    const jKey = process.env.TASTE_BENCH_JUDGE_API_KEY || apiKey;
    const jModel = opts.judgeModel || opts.model;
    judgeConfig = {
      provider: jProvider,
      baseUrl: opts.judgeBaseUrl || opts.baseUrl || defaultBaseUrl(jProvider),
      apiKey: jKey,
      model: jModel,
    };
  }

  // Save sanitized run config (NEVER persist API keys!)
  await fs.writeFile(
    path.join(outDir, 'config.json'),
    JSON.stringify(
      {
        runId,
        provider: modelConfig.provider,
        baseUrl: modelConfig.baseUrl,
        model: modelConfig.model,
        temperature: opts.temperature,
        maxTokens: opts.maxTokens,
        capsule: {
          source: capsule.source,
          id: capsule.id,
          name: capsule.name,
          referenceImageCount: capsule.images.length,
          anchorReferences: capsule.anchorReferences,
        },
        arms,
        tasks: tasks.map((t) => t.id),
        runs: opts.runs,
        judgeEnabled: Boolean(judgeConfig),
        judgeModel: judgeConfig?.model ?? null,
      },
      null,
      2
    ),
    'utf-8'
  );

  console.log(
    `[TasteBench] 启动评测：胶囊「${capsule.name}」| 模型 ${modelConfig.model} | ${tasks.length} 任务 × ${arms.length} 组 × ${opts.runs} 轮 = ${tasks.length * arms.length * opts.runs} 次独立生成`
  );

  const auditor = new ChromeAuditor();
  await auditor.start();
  const trials = [];

  try {
    for (const task of tasks) {
      for (let runIndex = 1; runIndex <= opts.runs; runIndex++) {
        for (const arm of arms) {
          const cellDir = path.join(outDir, 'artifacts', task.id, arm, `run-${runIndex}`);
          await fs.mkdir(cellDir, { recursive: true });
          const req = buildArmPrompt({ task, arm, capsule });

          console.log(`  ▶ 生成 [${task.id} · ${arm} · #${runIndex}] ...`);
          const t0 = Date.now();
          try {
            const res = await callModelWithRetry(
              modelConfig,
              {
                system: req.system,
                text: req.text,
                images: req.images,
                temperature: opts.temperature,
                maxOutputTokens: opts.maxTokens,
                timeoutMs: 180_000,
              },
              2
            );
            const latencyMs = Date.now() - t0;
            const html = extractHtmlDocument(res.text);
            const htmlPath = path.join(cellDir, 'page.html');
            const viewportPngPath = path.join(cellDir, 'viewport.png');
            const fullPngPath = path.join(cellDir, 'full.png');
            await fs.writeFile(htmlPath, html, 'utf-8');

            const audit = await auditor.auditPage({
              htmlPath,
              viewportPngPath,
              fullPngPath,
              archetype: task.archetype,
              expectations: capsule.auditExpectations,
            });
            await fs.writeFile(path.join(cellDir, 'audit.json'), JSON.stringify(audit, null, 2), 'utf-8');

            console.log(
              `    ✓ 完成 (${(latencyMs / 1000).toFixed(1)}s, tokens=${res.usage.inputTokens}/${res.usage.outputTokens}) | Chrome硬指标=${audit.score}/100 | 留白=${(audit.pixels.canvasWhitespaceRatio * 100).toFixed(1)}% | 投影=${audit.dom.shadowViolations} | 渐变=${audit.dom.gradientViolations}`
            );

            trials.push({
              taskId: task.id,
              taskTitle: task.title,
              taskTitleZh: task.titleZh,
              archetype: task.archetype,
              arm,
              runIndex,
              status: 'ok',
              latencyMs,
              usage: res.usage,
              htmlPath,
              viewportPngPath,
              fullPngPath,
              audit,
            });
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            console.error(`    ✗ 失败: ${msg}`);
            trials.push({
              taskId: task.id,
              taskTitle: task.title,
              taskTitleZh: task.titleZh,
              archetype: task.archetype,
              arm,
              runIndex,
              status: 'failed',
              error: msg,
              latencyMs: Date.now() - t0,
              usage: ZERO_USAGE,
            });
          }
        }
      }
    }
  } finally {
    await auditor.stop();
  }

  // Optional Layer 3: Position-swapped pairwise VLM blind judge
  const judgeResults = [];
  if (judgeConfig) {
    console.log(`\n[TasteBench] 启动独立 VLM 视觉盲评裁判（${judgeConfig.model}，位置互换防偏差）...`);
    for (const task of tasks) {
      for (let runIndex = 1; runIndex <= opts.runs; runIndex++) {
        for (let i = 0; i < arms.length; i++) {
          for (let j = i + 1; j < arms.length; j++) {
            const armA = arms[i];
            const armB = arms[j];
            const tA = trials.find((t) => t.taskId === task.id && t.runIndex === runIndex && t.arm === armA && t.viewportPngPath);
            const tB = trials.find((t) => t.taskId === task.id && t.runIndex === runIndex && t.arm === armB && t.viewportPngPath);
            if (!tA || !tB) continue;
            try {
              const jr = await judgePairwise({
                judgeConfig,
                task,
                armA,
                armB,
                pngPathA: tA.viewportPngPath,
                pngPathB: tB.viewportPngPath,
              });
              judgeResults.push({ ...jr, runIndex });
              console.log(`  ⚖ [${task.id} #${runIndex}] ${armA} vs ${armB} -> ${jr.verdict} (consistent=${jr.consistent})`);
            } catch (err) {
              console.error(`  ✗ 裁判调用失败 [${task.id} ${armA} vs ${armB}]:`, err instanceof Error ? err.message : err);
            }
          }
        }
      }
    }
  }

  const meta = {
    runId,
    mode: 'live_ablation',
    capsuleName: capsule.name,
    capsuleSource: capsule.source,
    referenceImageCount: capsule.images.length,
    model: modelConfig.model,
    runs: opts.runs,
    arms,
    tasks: tasks.map((t) => ({ id: t.id, title: t.title, titleZh: t.titleZh, archetype: t.archetype })),
    degradedNotice,
  };

  const blindHtmlPath = await generateBlindReviewArena({ outDir, runId, meta, trials, judgeResults });
  const { reportPath, summaryPath } = await writeBenchmarkReport({ outDir, meta, trials, judgeResults });

  console.log(`\n[TasteBench] 全部评测完成！`);
  console.log(`  - 评测报告：${reportPath}`);
  console.log(`  - 人工匿名盲选页：${blindHtmlPath}`);
  console.log(`  - 结构化指标：${summaryPath}`);
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    printHelp();
    return;
  }

  const runId = makeRunId();
  const outDir = path.resolve(opts.outDir || path.join(repoRoot, '.cache/benchmark', runId));
  await fs.mkdir(outDir, { recursive: true });

  if (opts.smokeDemo) {
    const manifest = {
      capsuleName: '作品先出场（离线自检样本）',
      model: 'demo-static-html',
      promptText: 'box-shadow: none; no gradients; Songti SC forbidden; #FFFFFF #F6F5F2 canvas; ≤ 5% accent; >= 60% whitespace',
      entries: [
        {
          taskId: 't1_showcase',
          arm: 'baseline',
          runIndex: 1,
          htmlPath: path.join(repoRoot, 'docs/assets/ab-demo/ab-baseline.html'),
        },
        {
          taskId: 't1_showcase',
          arm: 'taste_text',
          runIndex: 1,
          htmlPath: path.join(repoRoot, 'docs/assets/ab-demo/ab-taste-agent.html'),
        },
      ],
    };
    await runAuditOnlyMode({ manifest, outDir, runId });
    return;
  }

  if (opts.auditManifest) {
    const raw = await fs.readFile(path.resolve(opts.auditManifest), 'utf-8');
    const manifest = JSON.parse(raw);
    await runAuditOnlyMode({ manifest, outDir, runId });
    return;
  }

  await runLiveBenchmark(opts, outDir, runId);
}

main().catch((err) => {
  console.error(`\n[TasteBench Error] ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
