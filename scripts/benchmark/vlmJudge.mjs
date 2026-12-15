import fs from 'node:fs/promises';
import { callModelWithRetry, extractJson, ZERO_USAGE, addUsage } from '../../packages/core/dist/index.js';

const JUDGE_SYSTEM = `You are a strict, impartial design director conducting a blind pairwise visual evaluation of two rendered webpage screenshots (Image 1 = LEFT, Image 2 = RIGHT) created for the exact same brief.

Evaluation criteria (score each integer or half-point 1–5):
1. anti_ai_slop: Does it avoid generic AI templates (purple/blue gradients, glowing pill buttons, generic rounded shadow cards, emoji badges) and feel like authentic human-crafted design?
2. visual_cohesion: Are color palette, contrast, borders, surfaces, and radii harmonious and restrained?
3. typography_whitespace: Are type hierarchy, line-height, alignment, and breathing room refined and deliberate?
4. archetype_fit: Does the layout density and navigation match the task's surface archetype (e.g., open stage for showcase, readable rhythm for editorial, crisp scannable structure for product_app)?

Rules:
- Judge purely from the rendered images and the task brief—do not guess how each image was generated.
- Be decisive when one design is clearly stronger; use TIE only when both are genuinely equal.
- Return ONLY valid JSON matching:
{
  "winner": "LEFT" | "RIGHT" | "TIE",
  "leftScores": { "anti_ai_slop": 1-5, "visual_cohesion": 1-5, "typography_whitespace": 1-5, "archetype_fit": 1-5 },
  "rightScores": { "anti_ai_slop": 1-5, "visual_cohesion": 1-5, "typography_whitespace": 1-5, "archetype_fit": 1-5 },
  "reason": "One concise sentence explaining the decisive visual difference."
}`;

function validateScores(obj, label) {
  if (!obj || typeof obj !== 'object') throw new Error(`${label} must be an object`);
  const keys = ['anti_ai_slop', 'visual_cohesion', 'typography_whitespace', 'archetype_fit'];
  const out = {};
  for (const k of keys) {
    const v = Number(obj[k]);
    if (!Number.isFinite(v) || v < 1 || v > 5) throw new Error(`${label}.${k} must be a number in [1, 5]`);
    out[k] = v;
  }
  return out;
}

function validateVerdict(raw) {
  if (!raw || typeof raw !== 'object') throw new Error('verdict must be a JSON object');
  if (!['LEFT', 'RIGHT', 'TIE'].includes(raw.winner)) throw new Error('winner must be LEFT, RIGHT, or TIE');
  const leftScores = validateScores(raw.leftScores, 'leftScores');
  const rightScores = validateScores(raw.rightScores, 'rightScores');
  const reason = typeof raw.reason === 'string' && raw.reason.trim().length >= 4 ? raw.reason.trim().slice(0, 400) : '';
  if (!reason) throw new Error('reason must be a non-empty string');
  return { winner: raw.winner, leftScores, rightScores, reason };
}

async function callJudgePass(judgeConfig, promptText, images) {
  let usage = ZERO_USAGE;
  let text = promptText;
  for (let attempt = 1; attempt <= 2; attempt++) {
    const res = await callModelWithRetry(
      judgeConfig,
      { system: JUDGE_SYSTEM, text, images, json: true, temperature: 0.1, maxOutputTokens: 1024 },
      2
    );
    usage = addUsage(usage, res.usage ?? ZERO_USAGE);
    try {
      const parsed = validateVerdict(extractJson(res.text));
      return { data: parsed, usage };
    } catch (err) {
      if (attempt === 2) throw err;
      text = `${promptText}\n\nYour previous JSON failed validation (${err.message}). Return ONLY corrected valid JSON.`;
    }
  }
}

async function pngToImagePart(filePath) {
  const buf = await fs.readFile(filePath);
  return { mimeType: 'image/png', base64: buf.toString('base64') };
}

function mapWinnerToArm(winner, leftArm, rightArm) {
  if (winner === 'LEFT') return leftArm;
  if (winner === 'RIGHT') return rightArm;
  return 'TIE';
}

/**
 * Runs position-swapped pairwise blind evaluation between two arms for one task+run.
 * Only awards a consistent win if BOTH [A, B] and [B, A] orderings select the same arm,
 * eliminating LLM position bias.
 */
export async function judgePairwise({ judgeConfig, task, armA, armB, pngPathA, pngPathB }) {
  const [imgA, imgB] = await Promise.all([pngToImagePart(pngPathA), pngToImagePart(pngPathB)]);
  const promptText = `Task: ${task.title} (Surface Archetype: ${task.archetype})
Brief summary:
${task.brief}

Compare Image 1 (LEFT) vs Image 2 (RIGHT) strictly on visual craft, originality, restraint, and fit for a ${task.archetype} surface.`;

  // Pass 1: LEFT = armA, RIGHT = armB
  const pass1 = await callJudgePass(judgeConfig, promptText, [imgA, imgB]);

  // Pass 2 (swapped): LEFT = armB, RIGHT = armA
  const pass2 = await callJudgePass(judgeConfig, promptText, [imgB, imgA]);

  const w1 = mapWinnerToArm(pass1.data.winner, armA, armB);
  const w2 = mapWinnerToArm(pass2.data.winner, armB, armA);
  const consistent = w1 === w2;
  const verdict = consistent ? w1 : 'TIE_INCONSISTENT';

  const avgScores = (s1, s2) => ({
    anti_ai_slop: Number(((s1.anti_ai_slop + s2.anti_ai_slop) / 2).toFixed(2)),
    visual_cohesion: Number(((s1.visual_cohesion + s2.visual_cohesion) / 2).toFixed(2)),
    typography_whitespace: Number(((s1.typography_whitespace + s2.typography_whitespace) / 2).toFixed(2)),
    archetype_fit: Number(((s1.archetype_fit + s2.archetype_fit) / 2).toFixed(2)),
  });

  const usage = addUsage(pass1.usage ?? ZERO_USAGE, pass2.usage ?? ZERO_USAGE);

  return {
    taskId: task.id,
    armA,
    armB,
    verdict,
    consistent,
    pass1Winner: w1,
    pass2Winner: w2,
    scores: {
      [armA]: avgScores(pass1.data.leftScores, pass2.data.rightScores),
      [armB]: avgScores(pass1.data.rightScores, pass2.data.leftScores),
    },
    reasons: [pass1.data.reason, pass2.data.reason],
    usage,
  };
}
