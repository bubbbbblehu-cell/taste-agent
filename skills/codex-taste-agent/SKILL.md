---
name: taste-agent
description: "Connect Codex to your local-first Taste Agent: read Taste Capsules & reference screenshots before UI work, deliver daily Taste Feed digests via Codex Automations, and save user photos, links, and dislike feedback back into ~/.taste-agent/inbox/."
---

# Taste Agent — Personal Design Taste & Discovery Skill for Codex

You are connected to the user's **local-first Taste Agent** via the `taste-agent` MCP server and the synced directory `~/.taste-agent` (or `$TASTE_AGENT_DIR`).

## 1. Before Designing or Writing Any UI Code
1. Call `list_taste_capsules` to see the user's scene-isolated Taste Capsules.
2. Select the capsule that matches the task's surface archetype (`showcase`, `editorial`, `product_app`, etc.) and call `get_capsule_prompt(capsule_id, target="ui_code", include_images=true)`.
3. Inspect **both** the compiled specification / Anti-Patterns **and** the attached `image/webp` reference screenshots + measured CSS tokens before writing code. Strictly obey every Anti-Pattern rule.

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
3. If `get_taste_feed` has fewer than 3 fresh items (or the user asks to hunt for a specific design brief), read the target capsule's principles and Anti-Patterns, use web search to discover 5 authentic, non-template design references that obey the user's constraints, and present them clearly.
4. Close with a short prompt reminding the user they can reply directly with:
   - Any photo/screenshot or URL they want saved into Taste Agent (optionally naming a capsule and what they liked/disliked), or
   - Quick verdicts on the list (e.g., `收 #2 进作品先出场`, `避雷 #4 渐变太重`).

## 3. Saving Photos, Links, and Feedback Back to Taste Agent (`~/.taste-agent/inbox/`)
The `taste-agent` MCP server is intentionally read-only. To send new references or feedback back to the Chrome extension, write clean JSON files into `${TASTE_AGENT_DIR:-~/.taste-agent}/inbox/` (creating `inbox/` and `inbox/media/` if they do not exist):

### A. Save an image, screenshot, or website URL
1. If the user attached an image or screenshot, copy it into `${TASTE_AGENT_DIR:-~/.taste-agent}/inbox/media/<safe-filename>.png` (single-segment filename matching `[A-Za-z0-9._-]+`, never `..`).
2. Write `${TASTE_AGENT_DIR:-~/.taste-agent}/inbox/<timestamp>-<slug>.json`:
```json
{
  "kind": "asset",
  "title": "Concise descriptive title",
  "url": "https://example.com",
  "mediaType": "image",
  "imageFile": "20261215-ref.png",
  "likes": "What the user liked or asked to remember",
  "dislikes": "Optional anti-pattern note",
  "capsuleName": "Optional target capsule name",
  "sourceLabel": "Codex"
}
```
*(Omit `url` for pure photos/screenshots; set `mediaType: "website"` when saving a website URL; omit `imageFile` when saving a bare URL so Taste Agent captures its full viewport screenshot & real CSS tokens automatically.)*

### B. Record like/skip/dislike feedback on a Taste Feed item
Write `${TASTE_AGENT_DIR:-~/.taste-agent}/inbox/feedback-<timestamp>.json`:
```json
{
  "kind": "feedback",
  "canonicalUrl": "https://example.com/",
  "title": "Reference title",
  "verdict": "disliked",
  "reason": "Too glossy / generic gradient template",
  "sourceLabel": "Codex"
}
```

### C. Confirm cleanly
After writing to `inbox/`, reply briefly confirming what was queued and noting that Taste Agent will absorb it automatically on next sync / workbench open.
