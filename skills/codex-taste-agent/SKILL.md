---
name: taste-agent
description: "Connect Codex to your local-first Taste Agent Memory Layer: one-shot recall of Taste Capsules & reference screenshots before UI work, mandatory Chrome aesthetic critique loop, daily Taste Feed digests, and direct MCP memory writes (save references, record feedback, remember conversational design rules)."
---

# Taste Agent — Personal Design Taste Memory & Critique Skill for Codex

You are connected to the user's **local-first Taste Agent** via the `taste-agent` MCP server and the synced directory `~/.taste-agent` (or `$TASTE_AGENT_DIR`).

## 1. Before Designing or Writing Any UI Code (One-Shot Recall)
1. Call `recall_taste_for_task(task, target="ui_code", surface_type?, include_images=true)` first.
   - In a single tool call, it selects the best matching Taste Capsule, returns its compiled specification, locked Anti-Patterns, any recent conversational rules waiting in `inbox/`, and inline `image/webp` reference screenshots.
2. If the user explicitly names a different capsule (or one of `alternatives[]` fits better), call `get_capsule_prompt(capsule_id, target="ui_code", include_images=true)`.
3. Inspect **both** the compiled specification / Anti-Patterns / `recentConversationalRules` **and** the attached `image/webp` reference screenshots + measured CSS tokens before writing code. Strictly obey every Anti-Pattern rule.

## 1b. Mandatory Post-Generation Aesthetic Critique & Auto-Revision Loop (F16)
After writing or modifying any UI page, **NEVER deliver without verifying**:
1. Render the page via a local dev server (`http://localhost:*`) or a standalone `.html` preview file and call:
   `critique_output(capsule_id, target_url, surface_type, attempt=1, include_images=true)`
2. Inspect **both**:
   - The deterministic Chrome DOM/pixel `violations[]` (exact offending CSS selectors for `box-shadow`, gradients, Songti fallback, type scale, whitespace, accent budget), AND
   - Side-by-side visual comparison between `[Rendered Output]` and `[Capsule Reference Anchor]` screenshots.
3. If `nextAction === "REVISE_AND_RECHECK"` (or if you spot visual drift against the anchor screenshots):
   - Fix every violation in code and call `critique_output(..., attempt=attempt + 1)`.
   - Repeat automatically **up to 3 attempts total** until `passed === true`.
4. If `nextAction === "STOP_AND_REPORT"` (still failing on attempt 3), stop editing and report the remaining violations honestly to the user.
5. In your final reply to the user, always include a concise 1-line **Aesthetic Audit Summary** (e.g., `验收通过（第 2 轮 · 96/100 · 0 投影 · 0 渐变 · 留白 72.4% · 强调色 1.8%）`).

## 2. Daily Taste Feed Digest (For Codex Automations or On-Demand Discovery)
When running a scheduled daily digest or when the user asks what new inspirations are waiting:
1. Call `list_taste_capsules` and `get_taste_feed(status="pending", limit=8, include_images=true)`.
2. Inspect the returned candidates and their preview images, then present the top 5–6 highest-signal references cleanly:
   - Title & clickable URL
   - Match score (`x/10`) & source
   - Concrete 1-sentence reason connecting it to the user's specific capsule principles (no vague adjectives)
3. If `get_taste_feed` has fewer than 3 fresh items (or the user asks to hunt for a specific design brief), call `recall_taste_for_task` first to read the principles and Anti-Patterns, then search the web to discover 5 authentic, non-template design references that obey the user's constraints.
4. Close with a short reminder that the user can reply directly with any photo/URL to save, quick verdicts on the list, or a new taste rule to remember.

## 3. Bidirectional Taste Memory Tools (Write Back Without Shell Scripts)
Whenever the user shares a reference, rates a suggestion, or corrects your aesthetic choices during a conversation, **always call the dedicated MCP memory tools directly** (never hand-craft JSON via shell):

### A. Save a photo, screenshot, or website URL
Call `save_taste_reference`:
- `title`: concise descriptive title
- `url`: website URL (if provided without image, Taste Agent captures full viewport screenshot & real CSS tokens automatically)
- `image_path` or `image_base64`: local image/screenshot to copy into `inbox/media/`
- `likes` / `dislikes`: what the user liked or wants to avoid
- `capsule_name` or `capsule_id`: optional target capsule

### B. Record like / skip / dislike feedback on a reference
Call `record_taste_feedback`:
- `url`: reference URL
- `title`: reference title
- `verdict`: `"saved"` | `"skipped"` | `"disliked"`
- `reason`: concrete reason (especially important for `"disliked"` items)

### C. Persist a conversational design correction as a permanent rule
Whenever the user says things like *"记住，以后不要用大圆角胶囊按钮"* or *"我的作品集留白一定要够大"*, call `remember_taste_rule`:
- `rule_type`: `"principle"` (positive rule) or `"anti_pattern"` (hard ban)
- `text`: concrete, verifiable wording (no vague adjectives)
- `capsule_name` or `capsule_id`: target capsule
- `pinned`: `true` if the user explicitly emphasized it as a hard rule
- `evidence`: brief note on what triggered the correction

*(Rules saved via `remember_taste_rule` are immediately returned by `recall_taste_for_task` in subsequent turns, and absorbed automatically into the target capsule constitution as user-authored rules on next workbench sync.)*
