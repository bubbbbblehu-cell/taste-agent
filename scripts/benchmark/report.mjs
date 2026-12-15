import fs from 'node:fs/promises';
import path from 'node:path';

const avg = (nums) => (nums.length ? nums.reduce((a, b) => a + b, 0) / nums.length : 0);
const pct = (ratio) => `${(ratio * 100).toFixed(1)}%`;

/**
 * Generates `summary.json` and human-readable `report.md` from all trial audits
 * and optional position-swapped VLM judge results.
 */
export async function writeBenchmarkReport({ outDir, meta, trials, judgeResults = [] }) {
  const arms = meta.arms;
  const tasks = meta.tasks;

  // Aggregate metrics per arm
  const byArm = {};
  for (const arm of arms) {
    const armTrials = trials.filter((t) => t.arm === arm && t.audit);
    byArm[arm] = {
      count: armTrials.length,
      avgScore: Number(avg(armTrials.map((t) => t.audit.score)).toFixed(1)),
      avgWhitespace: Number(avg(armTrials.map((t) => t.audit.pixels?.canvasWhitespaceRatio ?? 0)).toFixed(4)),
      avgAccentRatio: Number(avg(armTrials.map((t) => t.audit.pixels?.highSatAccentRatio ?? 0)).toFixed(4)),
      zeroShadowRate: Number(avg(armTrials.map((t) => (t.audit.dom?.shadowViolations === 0 ? 1 : 0))).toFixed(3)),
      zeroGradientRate: Number(avg(armTrials.map((t) => (t.audit.dom?.gradientViolations === 0 ? 1 : 0))).toFixed(3)),
      zeroSongtiRate: Number(avg(armTrials.map((t) => (t.audit.dom?.songtiFallbackCount === 0 ? 1 : 0))).toFixed(3)),
      avgInputTokens: Math.round(avg(armTrials.map((t) => t.usage?.inputTokens ?? 0))),
      avgOutputTokens: Math.round(avg(armTrials.map((t) => t.usage?.outputTokens ?? 0))),
      avgLatencyMs: Math.round(avg(armTrials.map((t) => t.latencyMs ?? 0))),
    };
  }

  // Aggregate pairwise VLM judge wins (only consistent position-swapped wins count!)
  const judgeByArm = {};
  for (const arm of arms) {
    judgeByArm[arm] = { consistentWins: 0, comparisons: 0, inconsistentTies: 0, ties: 0, avgRubric: null };
  }
  const rubricBuckets = Object.fromEntries(arms.map((a) => [a, []]));
  for (const jr of judgeResults) {
    for (const a of [jr.armA, jr.armB]) {
      if (!judgeByArm[a]) continue;
      judgeByArm[a].comparisons += 1;
      if (jr.verdict === a) judgeByArm[a].consistentWins += 1;
      else if (jr.verdict === 'TIE_INCONSISTENT') judgeByArm[a].inconsistentTies += 1;
      else if (jr.verdict === 'TIE') judgeByArm[a].ties += 1;

      const s = jr.scores?.[a];
      if (s) {
        const mean4 = (s.anti_ai_slop + s.visual_cohesion + s.typography_whitespace + s.archetype_fit) / 4;
        rubricBuckets[a].push(mean4);
      }
    }
  }
  for (const arm of arms) {
    if (rubricBuckets[arm].length) {
      judgeByArm[arm].avgRubric = Number(avg(rubricBuckets[arm]).toFixed(2));
    }
  }

  const summary = {
    meta,
    byArm,
    judgeByArm,
    trials: trials.map((t) => ({
      taskId: t.taskId,
      archetype: t.archetype,
      arm: t.arm,
      runIndex: t.runIndex,
      status: t.status,
      error: t.error ?? null,
      latencyMs: t.latencyMs ?? 0,
      usage: t.usage ?? { inputTokens: 0, outputTokens: 0 },
      score: t.audit?.score ?? null,
      dom: t.audit?.dom ?? null,
      pixels: t.audit?.pixels ?? null,
      checks: t.audit?.checks ?? [],
      relativeViewportPng: t.viewportPngPath ? path.relative(outDir, t.viewportPngPath) : null,
      relativeHtml: t.htmlPath ? path.relative(outDir, t.htmlPath) : null,
    })),
    judgeResults,
  };

  const summaryPath = path.join(outDir, 'summary.json');
  await fs.writeFile(summaryPath, JSON.stringify(summary, null, 2), 'utf-8');

  // Build Markdown report
  const md = [];
  md.push(`# TasteBench 评测报告（${meta.runId}）`);
  md.push('');
  md.push(`- **评测模式**：\`${meta.mode}\``);
  md.push(`- **审美胶囊**：${meta.capsuleName}（来源：\`${meta.capsuleSource}\`，参考图数量：${meta.referenceImageCount}）`);
  md.push(`- **被测模型**：\`${meta.model}\`（每组每任务采样 \`${meta.runs}\` 轮，完全独立无历史上下文）`);
  md.push(`- **实验组（Arms）**：${arms.map((a) => `\`${a}\``).join(' vs ')}`);
  if (meta.degradedNotice) md.push(`- **降级提示**：${meta.degradedNotice}`);
  md.push(`- **人工匿名盲选页**：[blind-review.html](./blind-review.html)（打开可直接盲选打分并揭晓胜率）`);
  md.push('');

  md.push('## 一、总榜：Chrome 真实 DOM & 像素硬指标汇总');
  md.push('');
  md.push('| 实验组 (Arm) | 样本数 | 硬指标均分 (/100) | 零投影合规率 | 无渐变合规率 | 无宋体误回退 | 首屏留白均值 | 高饱和强调色均值 | 平均 Token (入/出) | 平均耗时 |');
  md.push('| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |');
  for (const arm of arms) {
    const s = byArm[arm];
    md.push(
      `| \`${arm}\` | ${s.count} | **${s.avgScore}** | ${pct(s.zeroShadowRate)} | ${pct(s.zeroGradientRate)} | ${pct(s.zeroSongtiRate)} | ${pct(s.avgWhitespace)} | ${pct(s.avgAccentRatio)} | ${s.avgInputTokens} / ${s.avgOutputTokens} | ${(s.avgLatencyMs / 1000).toFixed(1)}s |`
    );
  }
  md.push('');

  if (judgeResults.length > 0) {
    md.push('## 二、独立 VLM 视觉盲评裁判（位置互换消除顺序偏差）');
    md.push('');
    md.push('| 实验组 (Arm) | 位置一致胜场 / 总对决 | 一致胜率 | 裁判四维均分 (/5.0) | 顺序不一致平局 |');
    md.push('| :--- | :---: | :---: | :---: | :---: |');
    for (const arm of arms) {
      const j = judgeByArm[arm];
      const wr = j.comparisons ? pct(j.consistentWins / j.comparisons) : '—';
      md.push(
        `| \`${arm}\` | ${j.consistentWins} / ${j.comparisons} | **${wr}** | ${j.avgRubric ?? '—'} | ${j.inconsistentTies} |`
      );
    }
    md.push('');
    md.push('### 成对盲评明细');
    md.push('');
    md.push('| 任务 | 对决双方 | 裁定结果 | 位置一致性 | 裁判评语摘要 |');
    md.push('| :--- | :--- | :---: | :---: | :--- |');
    for (const jr of judgeResults) {
      md.push(
        `| \`${jr.taskId}\` | \`${jr.armA}\` vs \`${jr.armB}\` | **${jr.verdict}** | ${jr.consistent ? '✅ 一致' : '⚠️ 不一致(计平)'} | ${jr.reasons[0] || ''} |`
      );
    }
    md.push('');
  }

  md.push(`## ${judgeResults.length > 0 ? '三' : '二'}、分场景原型（Archetype）明细`);
  md.push('');
  for (const task of tasks) {
    md.push(`### ${task.titleZh}（\`${task.id}\` · 原型：\`${task.archetype}\`）`);
    md.push('');
    md.push('| 实验组 | 轮次 | 硬指标分 | 投影/渐变违规 | H1/正文比 & 行高 | 首屏留白 | 强调色占比 | 字体与宋体检测 | 截屏 / 原页 |');
    md.push('| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :--- | :--- |');
    const taskTrials = trials.filter((t) => t.taskId === task.id);
    for (const t of taskTrials) {
      if (!t.audit) {
        md.push(`| \`${t.arm}\` | #${t.runIndex} | FAILED | — | — | — | — | ${t.error || '生成失败'} | — |`);
        continue;
      }
      const d = t.audit.dom;
      const p = t.audit.pixels;
      const relPng = path.relative(outDir, t.viewportPngPath);
      const relHtml = path.relative(outDir, t.htmlPath);
      md.push(
        `| \`${t.arm}\` | #${t.runIndex} | **${t.audit.score}/100** | ${d.shadowViolations} / ${d.gradientViolations} | ${d.h1ToBodyRatio}x / ${d.h1LineHeightRatio} | ${pct(p.canvasWhitespaceRatio)} | ${pct(p.highSatAccentRatio)} (${p.distinctChromaticHues}色相) | ${d.fontFamilyCount}族 / 宋体风险:${d.songtiFallbackCount} | [首屏图](./${relPng}) · [HTML](./${relHtml}) |`
      );
    }
    md.push('');
  }

  md.push('## 下一步：完成人工盲选');
  md.push('');
  md.push('1. 在浏览器打开本目录下的 [`blind-review.html`](./blind-review.html)；');
  md.push('2. 不看标签，只凭肉眼质感为每组任务选出第 1 名并写一句批注；');
  md.push('3. 点击「揭晓真实分组与胜率」并复制 Markdown 结论贴回此处，即可形成完整的「客观硬指标 + 独立裁判 + 人工盲选」三层 Benchmark 证据链。');
  md.push('');

  const reportPath = path.join(outDir, 'report.md');
  await fs.writeFile(reportPath, md.join('\n'), 'utf-8');
  return { reportPath, summaryPath };
}
