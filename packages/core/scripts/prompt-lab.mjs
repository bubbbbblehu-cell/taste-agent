// Prompt lab: render the exact prompts the extension sends, let any model answer
// them out of band (e.g. a Cursor model), then replay the answers through the
// real core functions so validation, noise rules, locked-rule checks and the
// vague-term lint behave exactly as in the product.
//
// Input: <repo>/.cache/prompt-lab/assets/*.json from apps/extension/scripts/prompt-lab-collect.mjs
//
// Usage (from packages/core, after `pnpm build`):
//   node scripts/prompt-lab.mjs render-analyze
//   node scripts/prompt-lab.mjs replay-analyze <run>
//   node scripts/prompt-lab.mjs render <group|distill|distill-check|compile|compile-rewrite> <run>
//   node scripts/prompt-lab.mjs replay <group|distill|compile> <run>
// distill-check renders the follow-up conflict check, which needs distill/answer.txt first;
// compile-rewrite renders the corrective second request for drafts that failed the checks.
//   node scripts/prompt-lab.mjs report
//
// Each prompt file holds "=== SYSTEM ===", "=== USER ===" and "=== IMAGES ===" sections;
// answers go next to it as answer*.txt (the raw model output, nothing else).
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const core = await import(path.join(here, '../dist/index.js'));
const labDir = path.resolve(here, '../../../.cache/prompt-lab');

// ---------- fixtures ----------
const NOTES = { 'lab-01': { likes: '标题和正文的字号对比、全页只有一个强调色', dislikes: '首屏动效太多' } };
const TRUTH = {
  product: ['lab-01', 'lab-02', 'lab-03', 'lab-04'],
  portfolio: ['lab-05', 'lab-06', 'lab-07', 'lab-08'],
  noise: ['lab-09', 'lab-10'],
};
const TARGETS = ['ui_code', 'video_gen', 'image_gen', 'general'];
const PINNED_DO = { id: 'pin-do', text: '正文字号 16px，行高 1.5–1.6', pinned: true };
const PINNED_DONT = { id: 'pin-dont', text: '禁止紫蓝渐变', pinned: true };
const HAND_RULE = { id: 'hand-1', text: '导航栏高度 64px，吸顶', pinned: false, userAuthored: true };

// ---------- mock model ----------
// Answers `texts` in order; past the end it either repeats the last one or, with
// captureAfter, records the request and fails it so a later call can be rendered.
let mode = { texts: [], captureAfter: true };
let captured = [];
const server = http.createServer((req, res) => {
  let raw = '';
  req.on('data', (c) => (raw += c));
  req.on('end', () => {
    const body = JSON.parse(raw || '{}');
    captured.push({
      system: body.systemInstruction?.parts?.[0]?.text ?? '',
      text: body.contents?.[0]?.parts?.find((p) => p.text)?.text ?? '',
    });
    const index = captured.length - 1;
    if (mode.captureAfter && index >= mode.texts.length) {
      res.writeHead(400, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ error: { message: 'prompt-lab capture' } }));
    }
    const text = mode.texts[Math.min(index, mode.texts.length - 1)];
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ candidates: [{ content: { parts: [{ text }] } }], usageMetadata: { promptTokenCount: 0, candidatesTokenCount: 0 } }));
  });
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const config = { provider: 'gemini', baseUrl: `http://127.0.0.1:${server.address().port}`, apiKey: 'lab', model: 'lab' };

/** Replays `answers`, then captures the next request the function makes. */
async function capture(fn, answers = []) {
  mode = { texts: answers, captureAfter: true };
  captured = [];
  await fn().catch(() => undefined);
  if (!captured[answers.length]) throw new Error('nothing captured');
  return captured[answers.length];
}
async function replay(texts, fn) {
  mode = { texts, captureAfter: false };
  captured = [];
  try {
    return { ok: true, value: await fn(), calls: captured.length };
  } catch (err) {
    return { ok: false, error: err.message, calls: captured.length };
  }
}

// ---------- io ----------
const read = (p) => fs.readFile(p, 'utf8');
const readJson = async (p) => JSON.parse(await read(p));
const write = async (p, data) => {
  await fs.mkdir(path.dirname(p), { recursive: true });
  await fs.writeFile(p, typeof data === 'string' ? data : JSON.stringify(data, null, 2));
};
const exists = (p) => fs.access(p).then(() => true, () => false);
const promptFile = ({ system, text }, images = []) =>
  `=== SYSTEM ===\n${system}\n\n=== USER ===\n${text}\n\n=== IMAGES ===\n${images.length ? images.map((p, i) => `${i + 1}. ${p}`).join('\n') : '(none)'}\n`;

async function loadAssets() {
  const dir = path.join(labDir, 'assets');
  const items = await Promise.all((await fs.readdir(dir)).filter((f) => f.endsWith('.json')).sort().map((f) => readJson(path.join(dir, f))));
  return items.map(({ asset, frames }) => ({ asset: { ...asset, userNote: NOTES[asset.id] ?? asset.userNote }, frames }));
}
const runDir = (run, ...p) => path.join(labDir, 'runs', run, ...p);

async function analyzedAssets(run) {
  const out = [];
  for (const { asset } of await loadAssets()) {
    const file = runDir(run, 'analyze', 'results', `${asset.id}.json`);
    if (!(await exists(file))) continue;
    const r = await readJson(file);
    if (r.ok) out.push({ ...asset, status: r.status, dna: r.dna });
  }
  return out;
}

function capsuleFixture(members, constitution) {
  return {
    id: 'cap-product',
    name: '开发者工具产品官网',
    description: '面向开发者的 SaaS / 工具官网首页',
    primaryMedia: 'website',
    assetIds: members.map((m) => m.id),
    constitution: constitution ?? {
      positioning: '',
      principles: [PINNED_DO, HAND_RULE],
      antiPatterns: [PINNED_DONT],
      tokenSummary: { palette: [] },
    },
    compiledPrompts: {},
    promptLanguage: 'en',
    distilledAssetIds: [],
    updatedAt: new Date().toISOString(),
  };
}

const vagueIn = (value) => core.findVagueTerms(typeof value === 'string' ? value : JSON.stringify(value, null, 1));

// ---------- commands ----------
async function renderAnalyze() {
  for (const { asset, frames } of await loadAssets()) {
    const images = frames.slice(0, core.MAX_ANALYSIS_IMAGES);
    const prompt = core.buildAnalysisPrompt({ asset, images: images.map(() => ({ mimeType: 'image/webp', base64: '' })) });
    await write(path.join(labDir, 'prompts', 'analyze', `${asset.id}.md`), promptFile(prompt, images));
  }
  console.log(`analyze prompts -> ${path.join(labDir, 'prompts', 'analyze')}`);
}

async function replayAnalyze(run) {
  for (const { asset, frames } of await loadAssets()) {
    const answer = runDir(run, 'analyze', 'answers', `${asset.id}.txt`);
    if (!(await exists(answer))) {
      console.log(`  ${asset.id}  missing answer`);
      continue;
    }
    const images = frames.slice(0, core.MAX_ANALYSIS_IMAGES).map(() => ({ mimeType: 'image/webp', base64: '' }));
    const r = await replay([await read(answer)], () => core.analyzeAsset(config, { asset, images }));
    const result = r.ok
      ? { ok: true, status: r.value.status, noiseReason: r.value.noiseReason, limitedPrecision: r.value.limitedPrecision, dna: r.value.dna, correctionNeeded: r.calls > 1, vague: vagueIn(r.value.dna) }
      : { ok: false, error: r.error };
    await write(runDir(run, 'analyze', 'results', `${asset.id}.json`), result);
    console.log(`  ${asset.id}  ${r.ok ? `${result.status.padEnd(5)} score ${result.dna.aestheticScore}${result.correctionNeeded ? '  (needed correction)' : ''}` : `INVALID ${r.error}`}`);
  }
}

async function render(stage, run) {
  const assets = await analyzedAssets(run);
  if (stage === 'group') {
    const ready = assets.filter((a) => a.status === 'ready');
    const req = await capture(() => core.suggestCapsules(config, ready, []));
    await write(runDir(run, 'group', 'prompt.md'), promptFile(req));
  } else if (stage === 'distill') {
    const members = assets.filter((a) => TRUTH.product.includes(a.id));
    const req = await capture(() => core.distillConstitution(config, capsuleFixture(members), members));
    await write(runDir(run, 'distill', 'prompt.md'), promptFile(req));
  } else if (stage === 'distill-check') {
    const members = assets.filter((a) => TRUTH.product.includes(a.id));
    const answer = await read(runDir(run, 'distill', 'answer.txt'));
    const req = await capture(() => core.distillConstitution(config, capsuleFixture(members), members), [answer]);
    await write(runDir(run, 'distill', 'prompt-check.md'), promptFile(req));
    console.log(`distill-check prompt -> ${runDir(run, 'distill', 'prompt-check.md')}`);
    return;
  } else if (stage === 'compile') {
    const members = assets.filter((a) => TRUTH.product.includes(a.id));
    const { constitution } = await readJson(runDir(run, 'distill', 'result.json'));
    for (const target of TARGETS) {
      const req = await capture(() => core.compileTargetPrompt(config, capsuleFixture(members, constitution), members, target, 'en'));
      await write(runDir(run, 'compile', `prompt-${target}.md`), promptFile(req));
    }
  } else if (stage === 'compile-rewrite') {
    const members = assets.filter((a) => TRUTH.product.includes(a.id));
    const { constitution } = await readJson(runDir(run, 'distill', 'result.json'));
    for (const target of TARGETS) {
      const file = runDir(run, 'compile', `answer-${target}.txt`);
      if (!(await exists(file))) continue;
      const first = await read(file);
      const req = await capture(() => core.compileTargetPrompt(config, capsuleFixture(members, constitution), members, target, 'en'), [first]).catch(() => null);
      if (!req) continue;
      await write(runDir(run, 'compile', `prompt-rewrite-${target}.md`), promptFile(req));
      console.log(`  ${target}: rewrite prompt rendered`);
    }
    return;
  }
  console.log(`${stage} prompt(s) -> ${runDir(run, stage)}`);
}

async function replayStage(stage, run) {
  const assets = await analyzedAssets(run);
  const title = new Map(assets.map((a) => [a.id, a.title]));
  if (stage === 'group') {
    const ready = assets.filter((a) => a.status === 'ready');
    const r = await replay([await read(runDir(run, 'group', 'answer.txt'))], () => core.suggestCapsules(config, ready, []));
    const result = r.ok
      ? {
          ok: true,
          correctionNeeded: r.calls > 1,
          proposals: r.value.proposals.map((p) => ({ ...p, titles: p.assetIds.map((id) => title.get(id)) })),
          vague: vagueIn(r.value.proposals.map((p) => `${p.name} ${p.description}`).join('\n')),
        }
      : { ok: false, error: r.error };
    await write(runDir(run, 'group', 'result.json'), result);
    console.log(r.ok ? result.proposals.map((p) => `  ${p.name}: ${p.assetIds.join(', ')}`).join('\n') : `  INVALID ${r.error}`);
  } else if (stage === 'distill') {
    const members = assets.filter((a) => TRUTH.product.includes(a.id));
    const answers = [await read(runDir(run, 'distill', 'answer.txt'))];
    const checkFile = runDir(run, 'distill', 'answer-check.txt');
    if (await exists(checkFile)) answers.push(await read(checkFile));
    const r = await replay(answers, () => core.distillConstitution(config, capsuleFixture(members), members));
    const result = r.ok
      ? {
          ok: true,
          calls: r.calls,
          constitution: r.value.constitution,
          adjustedRules: r.value.adjustedRules,
          revisedUserRules: r.value.revisedUserRules,
          warnings: r.value.warnings,
          vague: vagueIn(r.value.constitution),
        }
      : { ok: false, error: r.error };
    await write(runDir(run, 'distill', 'result.json'), result);
    console.log(
      r.ok
        ? `  ${result.constitution.principles.length} principles, ${result.constitution.antiPatterns.length} bans, check adjusted ${result.adjustedRules}, user rules revised ${result.revisedUserRules}${result.warnings.length ? `  warnings: ${result.warnings.join('; ')}` : ''}`
        : `  INVALID ${r.error}`
    );
  } else if (stage === 'compile') {
    const members = assets.filter((a) => TRUTH.product.includes(a.id));
    const { constitution } = await readJson(runDir(run, 'distill', 'result.json'));
    const out = {};
    for (const target of TARGETS) {
      const file = runDir(run, 'compile', `answer-${target}.txt`);
      if (!(await exists(file))) continue;
      const answers = [await read(file)];
      const rewrite = runDir(run, 'compile', `answer-rewrite-${target}.txt`);
      if (await exists(rewrite)) answers.push(await read(rewrite));
      const r = await replay(answers, () => core.compileTargetPrompt(config, capsuleFixture(members, constitution), members, target, 'en'));
      out[target] = r.ok ? { ok: true, rewriteNeeded: r.calls > 1, warnings: r.value.warnings, content: r.value.content } : { ok: false, error: r.error };
      console.log(`  ${target.padEnd(10)} ${r.ok ? `${r.calls > 1 ? 'rewrite needed' : 'clean'}${r.value.warnings.length ? `  warnings: ${r.value.warnings.join('; ')}` : ''}` : `ERROR ${r.error}`}`);
    }
    await write(runDir(run, 'compile', 'result.json'), out);
  }
}

async function report() {
  const runs = (await fs.readdir(path.join(labDir, 'runs'))).sort();
  const assets = await loadAssets();
  const lines = ['# Prompt lab report', '', `Assets: ${assets.map((a) => `${a.asset.id} ${a.asset.title.slice(0, 30)}`).join(' · ')}`, ''];
  for (const run of runs) {
    lines.push(`## ${run}`, '');
    const results = [];
    for (const { asset } of assets) {
      const f = runDir(run, 'analyze', 'results', `${asset.id}.json`);
      if (await exists(f)) results.push({ id: asset.id, title: asset.title, ...(await readJson(f)) });
    }
    const valid = results.filter((r) => r.ok);
    const noiseOk = results.filter((r) => r.ok && (TRUTH.noise.includes(r.id) ? r.status === 'noise' : r.status === 'ready'));
    lines.push(`- 解析：${valid.length}/${results.length} 条通过结构校验，${results.filter((r) => r.correctionNeeded).length} 条需要纠错重试；噪音判断正确 ${noiseOk.length}/${results.length}`);
    lines.push(`- 解析中的空泛词：${[...new Set(valid.flatMap((r) => r.vague))].join('、') || '无'}`);
    const scores = valid.filter((r) => r.status === 'ready').map((r) => r.dna.aestheticScore);
    if (scores.length) {
      const mean = scores.reduce((s, x) => s + x, 0) / scores.length;
      const spread = Math.sqrt(scores.reduce((s, x) => s + (x - mean) ** 2, 0) / scores.length);
      lines.push(`- 有效素材评分：均值 ${mean.toFixed(1)}，标准差 ${spread.toFixed(2)}，范围 ${Math.min(...scores)}–${Math.max(...scores)}（${scores.join(' ')}）`);
    }
    for (const r of results) {
      lines.push(`  - ${r.id} ${r.title.slice(0, 28)}：${r.ok ? `${r.status} ${r.dna.aestheticScore}/10 — ${r.noiseReason ?? r.dna.summary}` : `无效：${r.error}`}`);
    }
    if (await exists(runDir(run, 'group', 'result.json'))) {
      const g = await readJson(runDir(run, 'group', 'result.json'));
      if (g.ok) {
        const placed = new Set(g.proposals.flatMap((p) => p.assetIds));
        lines.push(`- 分组：${g.proposals.length} 组，每组 ${g.proposals.map((p) => p.assetIds.length).join(' / ')} 条，未归组 ${[...TRUTH.product, ...TRUTH.portfolio].filter((id) => !placed.has(id)).length} 条`);
        for (const p of g.proposals) {
          const pure = [TRUTH.product, TRUTH.portfolio].some((set) => p.assetIds.every((id) => set.includes(id)));
          const notes = [pure ? '' : '混组', p.assetIds.length < 3 ? '不足 3 条' : ''].filter(Boolean);
          lines.push(`  - 「${p.name}」${notes.length ? `（${notes.join('，')}）` : ''}：${p.assetIds.join(', ')} — ${p.description}`);
        }
        if (g.vague.length) lines.push(`  - 空泛词：${g.vague.join('、')}`);
      } else lines.push(`- 分组：无效（${g.error}）`);
    }
    if (await exists(runDir(run, 'distill', 'result.json'))) {
      const d = await readJson(runDir(run, 'distill', 'result.json'));
      if (d.ok) {
        const c = d.constitution;
        const pinnedOk = c.principles[0]?.id === PINNED_DO.id && c.antiPatterns[0]?.id === PINNED_DONT.id;
        const hand = c.principles.find((r) => r.id === HAND_RULE.id);
        const handState = !hand ? '不在条款列表里' : hand.revisedFrom ? `被改写为「${hand.text}」` : '原样保留';
        lines.push(`- 宪法：${c.principles.length} 条原则、${c.antiPatterns.length} 条禁令，锁定条款${pinnedOk ? '保留在首位' : '丢失！'}，手写条款${handState}，空泛词：${d.vague.join('、') || '无'}`);
        if (d.adjustedRules !== undefined) {
          lines.push(`  - 冲突检查：调整 ${d.adjustedRules} 条${d.warnings?.length ? `；警告：${d.warnings.join('；')}` : ''}`);
        }
        lines.push(`  - 定位：${c.positioning}`);
        for (const r of c.principles) lines.push(`  - 原则${r.pinned ? '（锁定）' : r.userAuthored ? '（手写）' : ''}：${r.text}`);
        for (const r of c.antiPatterns) lines.push(`  - 禁令${r.pinned ? '（锁定）' : r.userAuthored ? '（手写）' : ''}：${r.text}`);
        lines.push(`  - 色板：${c.tokenSummary.palette.join(' ')}；字体：${c.tokenSummary.typographyNotes ?? '-'}`);
      } else lines.push(`- 宪法：无效（${d.error}）`);
    }
    if (await exists(runDir(run, 'compile', 'result.json'))) {
      const c = await readJson(runDir(run, 'compile', 'result.json'));
      for (const t of TARGETS) {
        const r = c[t];
        if (!r) continue;
        if (!r.ok) {
          lines.push(`- 编译 ${t}：错误：${r.error}`);
          continue;
        }
        const chinese = core.findChineseLines(r.content, '开发者工具产品官网').length;
        const placeholders = r.content.match(/\{[^{}\n]{2,60}\}/g) ?? [];
        lines.push(
          `- 编译 ${t}：${r.rewriteNeeded ? '首稿不合格、需要重写' : '首稿合格'}${r.warnings.length ? `；剩余警告：${r.warnings.join('；')}` : ''}；${r.content.length} 字符；中文残留 ${chinese} 行；占位符 ${placeholders.length} 个${placeholders.length ? `（${[...new Set(placeholders)].slice(0, 6).join(' ')}）` : ''}`
        );
      }
    }
    lines.push('');
  }
  await write(path.join(labDir, 'report.md'), lines.join('\n'));
  console.log(lines.join('\n'));
}

try {
  const [cmd, a, b] = process.argv.slice(2);
  if (cmd === 'render-analyze') await renderAnalyze();
  else if (cmd === 'replay-analyze') await replayAnalyze(a);
  else if (cmd === 'render') await render(a, b);
  else if (cmd === 'replay') await replayStage(a, b);
  else if (cmd === 'report') await report();
  else console.log('usage: render-analyze | replay-analyze <run> | render <stage> <run> | replay <stage> <run> | report');
} finally {
  server.close();
}
