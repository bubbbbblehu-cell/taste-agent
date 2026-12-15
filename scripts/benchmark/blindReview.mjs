import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

/**
 * Deterministic Fisher-Yates shuffle seeded per task+run so order is randomized
 * without leaking arm identity.
 */
function seededShuffle(items, seedStr) {
  const arr = [...items];
  const hash = crypto.createHash('sha256').update(seedStr).digest();
  for (let i = arr.length - 1; i > 0; i--) {
    const rand = hash.readUInt32BE((i * 4) % (hash.length - 4));
    const j = rand % (i + 1);
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

const LABELS = ['Candidate A', 'Candidate B', 'Candidate C', 'Candidate D'];

/**
 * Generates an anonymized local Blind Review Arena (`blind-review.html`) plus
 * anonymized copies of screenshots & interactive HTML pages in `blind/` so
 * filenames never leak which arm produced which page.
 */
export async function generateBlindReviewArena({ outDir, runId, meta, trials, judgeResults = [] }) {
  const blindDir = path.join(outDir, 'blind');
  await fs.mkdir(blindDir, { recursive: true });

  // Group trials by (taskId, runIndex)
  const groupsMap = new Map();
  for (const t of trials) {
    if (!t.viewportPngPath || !t.htmlPath) continue;
    const key = `${t.taskId}::run-${t.runIndex}`;
    if (!groupsMap.has(key)) {
      groupsMap.set(key, {
        key,
        taskId: t.taskId,
        taskTitle: t.taskTitle,
        taskTitleZh: t.taskTitleZh,
        archetype: t.archetype,
        runIndex: t.runIndex,
        items: [],
      });
    }
    groupsMap.get(key).items.push(t);
  }

  const blindGroups = [];
  const revealKey = {}; // maps `${groupKey}::${label}` -> { arm, score, tokens, latencyMs }

  for (const group of groupsMap.values()) {
    const shuffled = seededShuffle(group.items, `${runId}:${group.key}`);
    const candidates = [];

    for (let i = 0; i < shuffled.length; i++) {
      const trial = shuffled[i];
      const letter = String.fromCharCode(65 + i); // A, B, C...
      const label = LABELS[i] || `Candidate ${letter}`;
      const slug = `${group.taskId}-r${group.runIndex}-${letter}`;

      const vpDst = path.join(blindDir, `${slug}-vp.png`);
      const fullDst = path.join(blindDir, `${slug}-full.png`);
      const htmlDst = path.join(blindDir, `${slug}.html`);

      await fs.copyFile(trial.viewportPngPath, vpDst);
      if (trial.fullPngPath) await fs.copyFile(trial.fullPngPath, fullDst);
      await fs.copyFile(trial.htmlPath, htmlDst);

      candidates.push({
        id: letter,
        label,
        viewportSrc: `./blind/${slug}-vp.png`,
        fullSrc: trial.fullPngPath ? `./blind/${slug}-full.png` : `./blind/${slug}-vp.png`,
        liveHref: `./blind/${slug}.html`,
      });

      revealKey[`${group.key}::${letter}`] = {
        arm: trial.arm,
        auditScore: trial.audit?.score ?? null,
        whitespacePct:
          trial.audit?.pixels?.canvasWhitespaceRatio != null
            ? Number((trial.audit.pixels.canvasWhitespaceRatio * 100).toFixed(1))
            : null,
        shadowViolations: trial.audit?.dom?.shadowViolations ?? null,
        gradientViolations: trial.audit?.dom?.gradientViolations ?? null,
        tokens: (trial.usage?.inputTokens ?? 0) + (trial.usage?.outputTokens ?? 0),
        latencyMs: trial.latencyMs ?? 0,
      };
    }

    blindGroups.push({
      key: group.key,
      taskId: group.taskId,
      taskTitle: group.taskTitle,
      taskTitleZh: group.taskTitleZh,
      archetype: group.archetype,
      runIndex: group.runIndex,
      candidates,
    });
  }

  // Obfuscate revealKey in base64 so casual page inspection doesn't spoil the blind vote
  const encodedReveal = Buffer.from(JSON.stringify(revealKey), 'utf-8').toString('base64');
  const encodedGroups = JSON.stringify(blindGroups);
  const encodedMeta = JSON.stringify({
    runId,
    capsuleName: meta.capsuleName,
    model: meta.model,
    arms: meta.arms,
    judgeCount: judgeResults.length,
  });

  const html = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>TasteBench — 匿名盲评工作台</title>
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  :root {
    --bg: #F6F5F2;
    --surface: #FFFFFF;
    --border: #E5E5E5;
    --border-strong: #1A1A1A;
    --ink: #1A1A1A;
    --muted: #767676;
    --accent: #E62516;
  }
  body {
    font-family: ui-sans-serif, system-ui, "PingFang SC", "Microsoft YaHei", sans-serif;
    background: var(--bg);
    color: var(--ink);
    line-height: 1.5;
    padding-bottom: 80px;
  }
  header {
    position: sticky; top: 0; z-index: 20;
    background: rgba(246, 245, 242, 0.94);
    backdrop-filter: blur(8px);
    border-bottom: 1px solid var(--border);
    padding: 14px 32px;
    display: flex; align-items: center; justify-content: space-between; gap: 16px;
  }
  .brand { font-size: 15px; font-weight: 700; letter-spacing: -0.01em; }
  .brand span { color: var(--muted); font-weight: 400; margin-left: 8px; font-size: 12px; }
  .actions { display: flex; gap: 10px; align-items: center; }
  button {
    font: inherit; font-size: 13px; cursor: pointer;
    border: 1px solid var(--border); background: var(--surface); color: var(--ink);
    padding: 7px 14px; border-radius: 3px; transition: border-color 150ms, background 150ms;
  }
  button:hover { border-color: var(--border-strong); }
  button.primary { background: var(--ink); color: #FFF; border-color: var(--ink); }
  button.primary:hover { background: #333; }
  button.danger { border-color: var(--accent); color: var(--accent); }
  button:disabled { opacity: 0.45; cursor: not-allowed; }

  main { max-width: 1440px; margin: 0 auto; padding: 28px 32px; }
  .intro {
    background: var(--surface); border: 1px solid var(--border);
    padding: 18px 22px; margin-bottom: 24px;
    display: flex; justify-content: space-between; align-items: center; gap: 16px; flex-wrap: wrap;
  }
  .intro p { font-size: 13px; color: var(--muted); max-width: 780px; }
  .progress { font-size: 13px; font-weight: 600; }

  .tabs { display: flex; gap: 8px; flex-wrap: wrap; margin-bottom: 20px; }
  .tab {
    padding: 7px 14px; font-size: 13px; border: 1px solid var(--border);
    background: var(--surface); border-radius: 3px; cursor: pointer;
  }
  .tab.active { border-color: var(--ink); background: var(--ink); color: #FFF; }
  .tab.done::after { content: " ✓"; color: var(--accent); font-weight: 700; }
  .tab.active.done::after { color: #FF8A80; }

  .group-head {
    display: flex; justify-content: space-between; align-items: baseline;
    margin-bottom: 16px; gap: 16px; flex-wrap: wrap;
  }
  .group-head h2 { font-size: 20px; font-weight: 700; letter-spacing: -0.015em; }
  .badge {
    display: inline-block; font-size: 11px; text-transform: uppercase; letter-spacing: 0.05em;
    padding: 2px 8px; border: 1px solid var(--border); background: var(--surface); color: var(--muted);
    margin-left: 8px; vertical-align: middle;
  }

  .grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(400px, 1fr));
    gap: 20px;
  }
  .card {
    background: var(--surface); border: 1px solid var(--border);
    display: flex; flex-direction: column;
  }
  .card.picked-1 { border-color: var(--accent); }
  .card-top {
    padding: 12px 16px; border-bottom: 1px solid var(--border);
    display: flex; justify-content: space-between; align-items: center; gap: 8px;
  }
  .cand-name { font-size: 14px; font-weight: 700; }
  .card-links { display: flex; gap: 10px; align-items: center; font-size: 12px; }
  .card-links a { color: var(--ink); text-decoration: underline; }
  .shot-wrap {
    background: #EAE8E3; position: relative; overflow: hidden;
    border-bottom: 1px solid var(--border); cursor: zoom-in;
  }
  .shot-wrap img { width: 100%; display: block; object-fit: cover; max-height: 520px; object-position: top; }
  .shot-wrap.full img { max-height: none; }
  .card-foot { padding: 14px 16px; display: flex; flex-direction: column; gap: 10px; }
  .rank-row { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
  .rank-btn { padding: 5px 12px; font-size: 12px; }
  .rank-btn.selected { background: var(--ink); color: #FFF; border-color: var(--ink); }
  .rank-btn.selected.r1 { background: var(--accent); border-color: var(--accent); }

  .reveal-box {
    margin-top: 6px; padding: 10px 12px; background: var(--bg);
    border: 1px solid var(--border); font-size: 12px; display: none;
  }
  .revealed .reveal-box { display: block; }
  .arm-tag {
    display: inline-block; font-weight: 700; padding: 1px 6px;
    background: var(--ink); color: #FFF; margin-right: 6px; font-size: 11px;
  }
  .note-box {
    margin-top: 20px; background: var(--surface); border: 1px solid var(--border); padding: 14px 16px;
  }
  .note-box label { display: block; font-size: 12px; color: var(--muted); margin-bottom: 6px; }
  .note-box input {
    width: 100%; font: inherit; font-size: 13px; padding: 8px 10px;
    border: 1px solid var(--border); border-radius: 2px;
  }

  #summaryPanel {
    display: none; margin-top: 28px; background: var(--surface);
    border: 1px solid var(--border-strong); padding: 24px;
  }
  #summaryPanel.show { display: block; }
  table { width: 100%; border-collapse: collapse; margin-top: 14px; font-size: 13px; }
  th, td { border-bottom: 1px solid var(--border); padding: 10px 12px; text-align: left; }
  th { font-size: 11px; text-transform: uppercase; letter-spacing: 0.04em; color: var(--muted); }
  .lightbox {
    display: none; position: fixed; inset: 0; z-index: 100;
    background: rgba(20, 20, 20, 0.88); padding: 24px; overflow: auto;
    align-items: flex-start; justify-content: center;
  }
  .lightbox.open { display: flex; }
  .lightbox img { max-width: 1360px; width: 100%; background: #FFF; }
</style>
</head>
<body>
<header>
  <div class="brand">TasteBench · 匿名盲评竞技场 <span id="metaLine"></span></div>
  <div class="actions">
    <button id="toggleFullBtn">切换长图 / 首屏</button>
    <button id="revealBtn" class="primary">揭晓真实分组与胜率</button>
    <button id="exportJsonBtn" style="display:none">导出盲评 JSON</button>
    <button id="copyMdBtn" style="display:none">复制 Markdown 结论</button>
  </div>
</header>

<main>
  <div class="intro">
    <p>所有候选方案已按任务随机打乱并隐藏真实文件名。请只看画面质感与交互体验，为每个任务选出你的<strong>第 1 名（最佳）</strong>并可排序其余候选。全部选完后点击右上角「揭晓真实分组与胜率」。</p>
    <div class="progress" id="progressText">已完成 0 / 0 组</div>
  </div>

  <div class="tabs" id="tabs"></div>
  <div id="stage"></div>
  <section id="summaryPanel"></section>
</main>

<div class="lightbox" id="lightbox" onclick="this.classList.remove('open')">
  <img id="lightboxImg" alt="Preview" />
</div>

<script>
const META = ${encodedMeta};
const GROUPS = ${encodedGroups};
const REVEAL_B64 = ${JSON.stringify(encodedReveal)};

let activeIdx = 0;
let showFull = false;
let revealed = false;
const votes = {}; // groupKey -> { ranks: { [candId]: 1|2|3 }, note: string }

function getRevealMap() {
  return JSON.parse(atob(REVEAL_B64));
}

function init() {
  document.getElementById('metaLine').textContent =
    META.capsuleName + ' · 模型 ' + META.model + ' · Run ' + META.runId;
  for (const g of GROUPS) {
    votes[g.key] = { ranks: {}, note: '' };
  }
  document.getElementById('toggleFullBtn').onclick = () => {
    showFull = !showFull;
    render();
  };
  document.getElementById('revealBtn').onclick = () => {
    revealed = true;
    document.body.classList.add('revealed');
    document.getElementById('exportJsonBtn').style.display = 'inline-block';
    document.getElementById('copyMdBtn').style.display = 'inline-block';
    render();
    renderSummary();
    document.getElementById('summaryPanel').scrollIntoView({ behavior: 'smooth' });
  };
  document.getElementById('exportJsonBtn').onclick = exportJson;
  document.getElementById('copyMdBtn').onclick = copyMarkdown;
  render();
}

function setRank(groupKey, candId, rank) {
  const r = votes[groupKey].ranks;
  // Remove same rank from any other candidate in this group
  for (const k of Object.keys(r)) {
    if (r[k] === rank) delete r[k];
  }
  if (r[candId] === rank) delete r[candId];
  else r[candId] = rank;
  render();
  if (revealed) renderSummary();
}

function countVoted() {
  return GROUPS.filter((g) => Object.values(votes[g.key].ranks).includes(1)).length;
}

function render() {
  document.getElementById('progressText').textContent =
    '已选出第 1 名：' + countVoted() + ' / ' + GROUPS.length + ' 组';

  const tabsEl = document.getElementById('tabs');
  tabsEl.innerHTML = '';
  GROUPS.forEach((g, idx) => {
    const btn = document.createElement('button');
    const isDone = Object.values(votes[g.key].ranks).includes(1);
    btn.className = 'tab' + (idx === activeIdx ? ' active' : '') + (isDone ? ' done' : '');
    btn.textContent = g.taskTitleZh + (g.runIndex > 1 ? ' #' + g.runIndex : '');
    btn.onclick = () => { activeIdx = idx; render(); };
    tabsEl.appendChild(btn);
  });

  const g = GROUPS[activeIdx];
  if (!g) return;
  const revealMap = revealed ? getRevealMap() : null;
  const stage = document.getElementById('stage');

  const cardsHtml = g.candidates.map((c) => {
    const rank = votes[g.key].ranks[c.id];
    const imgSrc = showFull ? c.fullSrc : c.viewportSrc;
    const rev = revealMap ? revealMap[g.key + '::' + c.id] : null;
    const rankBtns = g.candidates.map((_, idx) => {
      const n = idx + 1;
      const sel = rank === n ? ' selected' + (n === 1 ? ' r1' : '') : '';
      return '<button class="rank-btn' + sel + '" data-cand="' + c.id + '" data-rank="' + n + '">第 ' + n + ' 名</button>';
    }).join('');
    const revHtml = rev
      ? '<span class="arm-tag">' + rev.arm + '</span>硬指标 <strong>' + (rev.auditScore ?? '-') + '/100</strong> · 留白 ' + (rev.whitespacePct ?? '-') + '% · 投影违规 ' + (rev.shadowViolations ?? '-') + ' · 渐变违规 ' + (rev.gradientViolations ?? '-')
      : '';
    return (
      '<article class="card' + (rank === 1 ? ' picked-1' : '') + '">' +
        '<div class="card-top">' +
          '<div class="cand-name">' + c.label + '</div>' +
          '<div class="card-links">' +
            '<a href="' + c.liveHref + '" target="_blank" rel="noopener">打开可交互原页 ↗</a>' +
          '</div>' +
        '</div>' +
        '<div class="shot-wrap' + (showFull ? ' full' : '') + '" data-zoom="' + imgSrc + '">' +
          '<img src="' + imgSrc + '" alt="' + c.label + '" />' +
        '</div>' +
        '<div class="card-foot">' +
          '<div class="rank-row">' + rankBtns + '</div>' +
          '<div class="reveal-box">' + revHtml + '</div>' +
        '</div>' +
      '</article>'
    );
  }).join('');

  stage.innerHTML =
    '<div class="group-head">' +
      '<h2>' + g.taskTitleZh + ' <span class="badge">' + g.archetype + '</span></h2>' +
      '<span style="font-size:12px;color:var(--muted)">点击图片可放大查看全尺寸细节</span>' +
    '</div>' +
    '<div class="grid">' + cardsHtml + '</div>' +
    '<div class="note-box">' +
      '<label>本组盲评批注（选填：为什么选这个为第 1 名？）</label>' +
      '<input id="noteInput" type="text" placeholder="例如：Candidate B 留白和克制度明显好得多，没有廉价渐变..." value="' + (votes[g.key].note || '').replace(/"/g, '&quot;') + '" />' +
    '</div>';

  stage.querySelectorAll('.rank-btn').forEach((btn) => {
    btn.onclick = () => setRank(g.key, btn.dataset.cand, Number(btn.dataset.rank));
  });
  stage.querySelectorAll('.shot-wrap').forEach((wrap) => {
    wrap.onclick = () => {
      document.getElementById('lightboxImg').src = wrap.dataset.zoom;
      document.getElementById('lightbox').classList.add('open');
    };
  });
  document.getElementById('noteInput').oninput = (e) => {
    votes[g.key].note = e.target.value;
  };
}

function computeBlindStats() {
  const revealMap = getRevealMap();
  const stats = {};
  for (const arm of META.arms) stats[arm] = { wins: 0, rankedCount: 0, rankSum: 0, auditSum: 0, auditCount: 0 };
  const details = [];

  for (const g of GROUPS) {
    const row = { taskId: g.taskId, taskTitleZh: g.taskTitleZh, archetype: g.archetype, runIndex: g.runIndex, note: votes[g.key].note, placements: {} };
    for (const c of g.candidates) {
      const rev = revealMap[g.key + '::' + c.id];
      const rank = votes[g.key].ranks[c.id] || null;
      if (!stats[rev.arm]) stats[rev.arm] = { wins: 0, rankedCount: 0, rankSum: 0, auditSum: 0, auditCount: 0 };
      if (rev.auditScore != null) {
        stats[rev.arm].auditSum += rev.auditScore;
        stats[rev.arm].auditCount += 1;
      }
      if (rank) {
        stats[rev.arm].rankedCount += 1;
        stats[rev.arm].rankSum += rank;
        if (rank === 1) stats[rev.arm].wins += 1;
      }
      row.placements[rev.arm] = { candidate: c.label, rank, auditScore: rev.auditScore };
    }
    details.push(row);
  }
  return { stats, details, totalVoted: countVoted() };
}

function renderSummary() {
  const { stats, details, totalVoted } = computeBlindStats();
  const panel = document.getElementById('summaryPanel');
  panel.classList.add('show');

  const rows = Object.entries(stats).map(([arm, s]) => {
    const winRate = totalVoted ? ((s.wins / totalVoted) * 100).toFixed(1) + '%' : '-';
    const avgRank = s.rankedCount ? (s.rankSum / s.rankedCount).toFixed(2) : '-';
    const avgAudit = s.auditCount ? (s.auditSum / s.auditCount).toFixed(1) + ' / 100' : '-';
    return '<tr><td><strong>' + arm + '</strong></td><td>' + s.wins + ' / ' + totalVoted + ' (' + winRate + ')</td><td>' + avgRank + '</td><td>' + avgAudit + '</td></tr>';
  }).join('');

  const detailRows = details.map((d) => {
    const winner = Object.entries(d.placements).find(([, p]) => p.rank === 1)?.[0] || '未投票';
    return '<tr><td>' + d.taskTitleZh + ' (' + d.archetype + ')</td><td><strong>' + winner + '</strong></td><td>' + (d.note || '—') + '</td></tr>';
  }).join('');

  panel.innerHTML =
    '<h3 style="font-size:18px;margin-bottom:4px">盲评揭晓结果</h3>' +
    '<p style="font-size:12px;color:var(--muted)">共完成 ' + totalVoted + ' / ' + GROUPS.length + ' 组盲选投票（越低平均名次越好）</p>' +
    '<table><thead><tr><th>实验组 (Arm)</th><th>人工盲选第一名胜率</th><th>平均盲选名次</th><th>Chrome 硬指标均分</th></tr></thead><tbody>' + rows + '</tbody></table>' +
    '<h4 style="font-size:14px;margin-top:20px">逐任务盲选明细</h4>' +
    '<table><thead><tr><th>任务</th><th>人工盲选胜出组</th><th>盲评批注</th></tr></thead><tbody>' + detailRows + '</tbody></table>';
}

function exportJson() {
  const payload = { meta: META, exportedAt: new Date().toISOString(), ...computeBlindStats() };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'blind-review-' + META.runId + '.json';
  a.click();
}

function copyMarkdown() {
  const { stats, details, totalVoted } = computeBlindStats();
  const lines = [
    '### 人工匿名盲选结果（' + totalVoted + '/' + GROUPS.length + ' 组已投票）',
    '',
    '| 实验组 (Arm) | 人工盲选胜率 | 平均名次 | Chrome 硬指标均分 |',
    '| :--- | :--- | :--- | :--- |',
  ];
  for (const [arm, s] of Object.entries(stats)) {
    const winRate = totalVoted ? ((s.wins / totalVoted) * 100).toFixed(1) + '%' : '-';
    const avgRank = s.rankedCount ? (s.rankSum / s.rankedCount).toFixed(2) : '-';
    const avgAudit = s.auditCount ? (s.auditSum / s.auditCount).toFixed(1) + '/100' : '-';
    const bt = String.fromCharCode(96);
    lines.push('| ' + bt + arm + bt + ' | ' + s.wins + '/' + totalVoted + ' (' + winRate + ') | ' + avgRank + ' | ' + avgAudit + ' |');
  }
  lines.push('', '| 任务 | 盲选胜出组 | 评语 |', '| :--- | :--- | :--- |');
  for (const d of details) {
    const winner = Object.entries(d.placements).find(([, p]) => p.rank === 1)?.[0] || '未投票';
    const bt = String.fromCharCode(96);
    lines.push('| ' + d.taskTitleZh + ' (' + bt + d.archetype + bt + ') | ' + bt + winner + bt + ' | ' + (d.note || '—') + ' |');
  }
  navigator.clipboard?.writeText(lines.join('\n'));
  alert('已复制盲评 Markdown 结论，可直接粘贴进 report.md！');
}

init();
</script>
</body>
</html>`;

  const blindHtmlPath = path.join(outDir, 'blind-review.html');
  await fs.writeFile(blindHtmlPath, html, 'utf-8');
  return blindHtmlPath;
}
