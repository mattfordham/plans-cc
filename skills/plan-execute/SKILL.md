---
name: plan-execute
disable-model-invocation: false
argument-hint: "<id|description> [--base <branch>] [steps N-M] [branch|worktree] [keep] [discuss]"
allowed-tools:
  - Read
  - Write
  - Edit
  - Bash
  - Glob
  - Grep
  - AskUserQuestion
  - Task
  - Skill
  - WebFetch
  - WebSearch
  - mcp__trello__get_card
  - mcp__playwright__browser_navigate
  - mcp__playwright__browser_resize
  - mcp__playwright__browser_take_screenshot
  - mcp__playwright__browser_evaluate
  - mcp__playwright__browser_snapshot
  - mcp__playwright__browser_wait_for
  - mcp__playwright__browser_close
  - mcp__playwright__browser_click
  - mcp__playwright__browser_type
  - mcp__playwright__browser_console_messages
description: Start or continue working on a task (auto-captures/elaborates if needed)
---

# plan-execute

Execute a task — start it if pending/elaborated, or resume if already in-progress. If given a description instead of an ID, auto-captures and auto-elaborates first. If a task exists but hasn't been elaborated, auto-elaborates inline. The AI actively implements the steps, writing code and making changes. When the project has an existing test suite, follow TDD (Test-Driven Development) practices.

## Execution Contract (read first — non-negotiable)

These rules bind every invocation. They are not subject to your judgment about the task.

1. **Follow the pipeline as written.** Never skip a step because the task seems trivial, small, or obvious — your sense of proportion is not an input. If `auto_capture` is set, you MUST run capture + elaborate (Step 3) before any implementation, even for a one-line change.
2. **All implementation goes through the plan-executor sub-agent** (Step 10/11). Never write code, edit files, or make changes directly from this skill. No exceptions for "quick" edits.
3. **`yolo` = run the full autonomous pipeline without the user.** It is NOT permission to take shortcuts. `yolo` implies `worktree_mode` + `branch_mode`: you MUST create the worktree (Step 7e). Doing *less* defeats the entire point.
4. **`yolo discuss` is intentionally NOT fully unattended.** When `discuss_mode` is set alongside `yolo`, the upfront clarifying gate (Step 3) runs FIRST as an open-ended, turn-by-turn conversation and pauses for the user until they say "go" (or "done" / "proceed"). Only after the gate exits does the autonomous pipeline run unattended. This is the one sanctioned pause before autonomy begins — it does not grant any other shortcuts.
5. **Finishing a worktree/`yolo` run sets status to `review`, not `completed`.** Leave the task file in `.plans/pending/`. Only `/plan-complete` sets `completed` and moves the file to `.plans/completed/`.
6. When in doubt, trust this skill over your own instinct about what "should" be necessary.

**Status → folder convention** (this skill never produces `completed`):

| Status | File location |
|---|---|
| pending, elaborated, in-progress, **review**, in-review | `.plans/pending/` |
| completed | `.plans/completed/` (set only by `/plan-complete`) |

> **RULE: Targeted tests only.** When running tests, ALWAYS scope to the specific files changed — never run the full test suite. Example: `rspec spec/models/user_spec.rb`, not `rspec`. `npm test -- user.test.js`, not `npm test`. The full suite is the user's responsibility.

## Arguments

- `$ARGUMENTS`: One or more task IDs, OR a task description, optionally followed by a branch keyword and/or step filter

**Parsing rules:**
- **`--base` flag extraction** (before everything else) — if `$ARGUMENTS` contains the literal token `--base` followed by a branch name, or the single token `--base=<branch>`, store the name as `capture_base` and strip the flag and its value before any other parsing (so `feature/x` is never mistaken for a description word or a keyword). Case-sensitive, no synonyms, no bare `base` keyword.
  - Valid **only with an auto-capture description** — it is handed to plan-capture, which writes `**Base:**` into the new task's header (see plan-capture step 2). If the remaining arguments turn out to be task IDs, error: `--base only applies when capturing a new task. To set the base of an existing task, edit its **Base:** header line or use /plan-discuss NNN.` and stop — never rewrite the base of an existing task, which may already be branched from somewhere else.
  - The flag is the ONLY argument-level way to set a base. Never infer one from the description, the current checkout, or other tasks.
- **No-worktree keyword detection** (before everything below, because it contains the word `worktree`) — set `no_worktree = true` if `$ARGUMENTS` contains `no-worktree` or `no worktree` (case-insensitive), and strip it. It only matters when the `execution` config key makes worktrees the default (see **Execution defaults** below); otherwise it is a no-op. Combining it with `worktree`, `yolo` or `keep` is a contradiction: error `no-worktree conflicts with worktree/yolo/keep — pick one.` and stop.
- **Worktree keyword detection** (first) — set `worktree_mode = true` if `$ARGUMENTS` contains any of (case-insensitive): `worktree`, `use worktree`, `with worktree`
  - Strip worktree keywords from `$ARGUMENTS` before further parsing
  - `worktree_mode = true` implies `branch_mode = true` (worktrees always use branches)
- **YOLO keyword detection** (second) — set `yolo_mode = true` if `$ARGUMENTS` contains any of (case-insensitive): `yolo`, `yolo mode`, `autonomous`
  - Strip YOLO keywords from `$ARGUMENTS` before further parsing
  - `yolo_mode = true` implies `worktree_mode = true` AND `branch_mode = true` (autonomous execution always runs in an isolated worktree on its own branch)
- **Keep keyword detection** (after worktree/yolo detection, since keep governs worktree lifecycle) — set `keep_mode = true` if `$ARGUMENTS` contains any of (case-insensitive): `keep`, `keep worktree`, `keep wt`
  - Strip keep keywords from `$ARGUMENTS` before further parsing
  - `keep_mode = true` implies `worktree_mode = true` AND `branch_mode = true` (a kept worktree is still a worktree on its own branch — there is NO standalone-`keep` error path; it cascades exactly like `yolo`/`worktree`)
  - `keep` composes freely with `worktree` and `yolo` (e.g. `worktree keep`, `yolo keep`); it preserves the execution worktree past execution finish so `/plan-review` can review inside it, unlocking parallel review
- **Branch keyword detection** (third) — set `branch_mode = true` if `$ARGUMENTS` contains any of (case-insensitive): `branch`, `get branch`, `use branch`, `yes branch`
  - Strip branch keywords from `$ARGUMENTS` before further parsing
- **Discuss keyword detection** (after worktree/yolo/branch/step-filter detection) — set `discuss_mode = true` if any remaining token in `$ARGUMENTS` is (case-insensitive) `discuss`. This is a per-token flag, not an end-anchored phrase: strip the matched `discuss` token from `$ARGUMENTS` before further parsing. `discuss` composes freely with `worktree` / `branch` / `yolo` (e.g. `yolo discuss`).
- **Step filter detection** (fourth) — check for step selection directives. Set `step_filter` if found, and strip from `$ARGUMENTS` before further parsing.

  **Explicit step references** (matched against argument string, case-insensitive):
  - `step N` or `steps N` → single step N (e.g., `step 3`)
  - `steps N-M` → step range N through M inclusive (e.g., `steps 3-5`)
  - `steps N,M,P` → specific steps N, M, P (e.g., `steps 1,3,5`)
  - `steps N-M,P` → mixed range and individual (e.g., `steps 1-3,5`)
  - Store as `step_filter = { type: "explicit", steps: [list of step numbers] }`

  **Natural language step references** (matched against remaining argument string after worktree/branch stripping, case-insensitive):
  - Detect phrases that describe a subset of steps rather than a task description. Look for patterns like:
    - Ordinal/positional: `first N steps`, `last N steps`, `next N steps`, `first batch`, `last batch`, `next batch`
    - Descriptive/topical: `the diagnostic steps`, `the setup steps`, `the testing steps`, `the refactoring steps`, `the UI steps`
    - Relative: `up to step N`, `from step N`, `starting at step N`, `everything after step N`
  - These phrases require the task to already exist (they reference its How steps), so they **cannot** coexist with auto-capture descriptions
  - Store as `step_filter = { type: "natural", query: "[the matched phrase]" }`
  - The query is resolved later in step 10 after reading the task's How steps

  **Disambiguation:** If the argument contains both a task ID and additional non-numeric text, check whether the text matches a step filter pattern before assuming it's a task description. For example, `1 first 3 steps` → task ID 001 with step filter, NOT a description. The presence of a leading numeric token followed by step-filter language should be parsed as ID + filter.

- **Execution defaults** (after all keyword detection; see the **Execution defaults** contract in CLAUDE.md) — run `node ~/.claude/plans-cc/plans-git.js execution-config`. It prints `worktree: off|default|required` and `keep: true|false`. **`worktree: off` and `keep: false` (the key is absent, or the helper is missing) ⇒ change nothing — today's behavior exactly.** Otherwise:
  - `worktree: default` — unless `no_worktree` is set, set `worktree_mode = true` and `branch_mode = true`.
  - `worktree: required` — set `worktree_mode = true` and `branch_mode = true`. If `no_worktree` is set, error `This project requires worktree execution (execution.worktree = "required" in .plans/config.json); no-worktree is not allowed.` and stop.
  - `worktree: pinned` — set `pinned_mode = true`, `worktree_mode = true`, `branch_mode = true` and `keep_mode = true`: the task runs in the project's ONE long-lived pinned worktree (see the **Pinned worktree** contract in CLAUDE.md), whose path is the `pinned_workdir:` line of the same output. `no_worktree` is an error, exactly as for `required` (with `"pinned"` in the message). `pinned` is single-repo only: if `multi_repo_mode` turns out true in step 7c, stop with `execution.worktree "pinned" is not supported for multi-repo projects.`
  - `keep: true` — if `worktree_mode` is true (by keyword or default), set `keep_mode = true`.
  - `review: pinned` (only alongside `worktree: default`/`required`; see the **Pinned worktree** contract in CLAUDE.md) — the task executes in its own per-task worktree exactly as `default`/`required` say, so tasks of this root can execute in parallel; review happens later in the pinned worktree (`pinned_workdir:`), which `/plan-review` claims. Set `review_pinned = true`, and force `keep_mode = false` even when the `keep` keyword was given (print `keep ignored: this project reviews in its pinned worktree (execution.review = "pinned").`): the finish teardown must remove the execution worktree so its branch can be checked out in the pinned one. Execution never claims or touches the pinned worktree.
  - The output may also contain a `Warning:` line (e.g. `"pinned"` without a usable `path`, which then reads as `off`) — relay it.
  - When anything was applied, print one line: `Execution defaults: worktree[ + keep] (from .plans/config.json)` — or `Execution defaults: pinned worktree [pinned_workdir] (from .plans/config.json)`, or for `review: pinned` `Execution defaults: worktree; review in pinned worktree [pinned_workdir] (from .plans/config.json)`.
- **Determine argument type** — after removing worktree/branch/step-filter tokens, examine what remains:
  - If ALL remaining tokens are numeric → task IDs. Zero-pad each to 3 digits. Deduplicate.
  - If ANY remaining token is non-numeric → the entire remaining string (including any numbers) is a **task description** for auto-capture. Set `auto_capture = true`.
  - If nothing remains → no IDs and no description (will prompt for task selection)
- IDs and branch/worktree keywords coexist freely.
- A description and branch/worktree keywords coexist freely.
- Step filters coexist with IDs and branch/worktree keywords, but NOT with auto-capture descriptions.
- If `step_filter` is set and `auto_capture` would also be true, this is ambiguous — treat the entire string as a description (auto-capture wins). Step filters only make sense for existing tasks.

**Examples:**
- `/plan-execute 1` → execute task 1
- `/plan-execute 1 3 5` → execute tasks 1, 3, 5 sequentially
- `/plan-execute 1 branch` → execute task 1, auto-create git branch
- `/plan-execute 1 3 5 branch` → execute tasks 1, 3, 5, each gets its own branch
- `/plan-execute 1 worktree` → execute task 1, create branch + worktree, execute in isolation
- `/plan-execute Fix login timeout bug` → auto-capture, auto-elaborate, then execute
- `/plan-execute Fix login bug branch` → auto-capture, auto-elaborate, then execute with git branch
- `/plan-execute Fix login bug use worktree` → auto-capture, auto-elaborate, execute in worktree
- `/plan-execute 1 steps 3-5` → execute only steps 3, 4, 5 of task 1
- `/plan-execute 1 step 3` → execute only step 3 of task 1
- `/plan-execute 1 steps 1,3,5` → execute steps 1, 3, and 5 of task 1
- `/plan-execute 1 first 3 steps` → execute the first 3 steps of task 1
- `/plan-execute 1 the diagnostic steps` → execute steps whose descriptions relate to diagnostics
- `/plan-execute 1 next batch` → execute the next segment of uncompleted steps
- `/plan-execute 1 last 2 steps` → execute the last 2 steps of task 1
- `/plan-execute 1 yolo` → run task 1 in yolo mode (autonomous, worktree, low-confidence assumptions tracked)
- `/plan-execute 1 worktree keep` → execute task 1 in a worktree, then PRESERVE the worktree (and its `**Worktree:**` field) at finish so it can be reviewed in place for parallel review
- `/plan-execute 1 yolo keep` → run task 1 autonomously in a worktree and keep the worktree afterward for parallel review (teardown deferred to `/plan-complete`)
- `/plan-execute https://trello.com/c/abc123 yolo` → ingest Trello card and run autonomously
- `/plan-execute "Some task" yolo` → autonomous execution on user-authored description
- `/plan-execute Fix bug discuss` → auto-capture, hold an upfront clarifying conversation, then auto-elaborate and execute
- `/plan-execute Fix bug yolo discuss` → auto-capture, run the clarifying gate first (pauses for the user), then the full autonomous yolo run
- `/plan-execute Fix bug branch discuss` → auto-capture, clarifying gate, then execute on a git branch
- `/plan-execute Fix badge count --base feature/notification-badges yolo` → auto-capture with `**Base:** feature/notification-badges`, then run autonomously on a worktree branched from that base
- `/plan-execute 5 --base feature/x` → error: `--base` only applies to a new capture
- `/plan-execute 4` with `"execution": {"worktree": "default", "keep": true}` → runs as `/plan-execute 4 worktree keep`
- `/plan-execute 4 no-worktree` with `"execution": {"worktree": "default"}` → today's behavior (asks about a branch, runs in the current checkout); with `"required"` → error

## Steps

1. **Verify initialization**
   - Resolve the project root per the **Project-root discovery** contract in `CLAUDE.md`: ascend from cwd to the nearest ancestor containing `.plans/config.json`, then `cd` there. Do NOT skip this.
   - If no root is found, error: "Not initialized. Run `/plan-init` first."

1.5. **Apply per-project skill notes** (see **Per-project skill notes** in `CLAUDE.md`)
   - Optional-read with a silent default, exactly like `models` / `plan_comments`: read `.plans/SKILL_NOTES.md` if it exists. **If the file is missing or empty, do nothing and print nothing — this is today's behavior, byte-identical.**
   - When present, apply the `## all` section plus this skill's own `## plan-execute` section (ignore every other `## <skill-name>` section — the `## plan-executor` and `## all` sections are forwarded to the sub-agent separately in Step 11c, not applied here). Treat each note as an instruction that adjusts how the steps below run.
   - **Priority order: the task file's own instructions > SKILL_NOTES > this skill's defaults.** A note may add steps or change a default; it can **never** turn off a hard-failure / safety rule (e.g. the build-route abort, or des-build's Figma/design-system preflight abort — a note cannot make an unguarded build acceptable).
   - Print exactly one line naming how many notes were applied: `Skill notes: applied <n> note(s) from .plans/SKILL_NOTES.md` (count the applicable bullets across `## all` + `## plan-execute`). Print nothing when the file is absent or empty.

2. **Parse and resolve arguments**
   - Extract the `--base <branch>` / `--base=<branch>` flag first (see Arguments section) → store as `capture_base` (or null), and strip it from `$ARGUMENTS`. Validate with `git check-ref-format --branch <name>`; invalid or missing value → error `--base needs a valid branch name (got: "<value>").` and stop.
   - Check for worktree keywords/phrases (see Arguments section) → store as `worktree_mode` flag (true/false). If true, also set `branch_mode = true`.
   - Strip worktree keywords from `$ARGUMENTS`
   - Check for YOLO keywords/phrases (see Arguments section) → store as `yolo_mode` flag (true/false). If true, also set `worktree_mode = true` AND `branch_mode = true`.
   - Strip YOLO keywords from `$ARGUMENTS`
   - **`yolo` does NOT grant discretion to skip steps.** You do not get to judge a task "too trivial" for capture/elaborate or for the worktree. See Execution Contract #1 and #3.
   - Check for keep keywords/phrases (see Arguments section) → store as `keep_mode` flag (true/false). If true, also set `worktree_mode = true` AND `branch_mode = true` (keep cascades like yolo — no standalone-keep error path).
   - Strip keep keywords from `$ARGUMENTS`. `keep` composes with `worktree` / `yolo` (e.g. `worktree keep`, `yolo keep`).
   - Check for branch keywords/phrases (see Arguments section) → store as `branch_mode` flag (true/false)
   - Strip branch keywords from `$ARGUMENTS`
   - (`no-worktree` was detected and stripped before the worktree keywords — see Arguments section.)
   - Check for step filter (see Arguments section) → store as `step_filter` (or null if none found)
     - Check explicit patterns first: `steps? N`, `steps N-M`, `steps N,M,P`, `steps N-M,P`
     - Then check natural language patterns: `first/last/next N steps`, `first/last/next batch`, `the [topic] steps`, `up to step N`, `from step N`, `starting at step N`, `everything after step N`
     - Strip matched step filter text from `$ARGUMENTS`
   - Check for the `discuss` keyword (see Arguments section) → store as `discuss_mode` flag (true/false). It is a per-token, case-insensitive flag — set `discuss_mode = true` if any remaining token is `discuss`, then strip that token from `$ARGUMENTS`. `discuss` composes with `worktree` / `branch` / `yolo`.
   - Apply the **Execution defaults** (see Arguments section): `node ~/.claude/plans-cc/plans-git.js execution-config`; absent key ⇒ nothing changes. Record `execution_worktree` (`off` / `default` / `required`) for steps 6 and 7c.
   - Examine remaining tokens:
     - If ALL remaining tokens are numeric → task IDs. Zero-pad each to 3 digits, deduplicate → store as `task_ids` list. Set `auto_capture = false`.
     - If ANY remaining token is non-numeric AND `step_filter` is NOT set → the entire remaining string is a task description. Set `auto_capture = true`. Store as `capture_description`.
     - If ANY remaining token is non-numeric AND `step_filter` IS set → ambiguous. Discard `step_filter`, treat entire original remaining string as a description. Set `auto_capture = true`. (Step filters only work with existing task IDs.)
     - If nothing remains → `task_ids` is empty, `auto_capture = false`
   - If `capture_base` is set and `auto_capture` is false → error `--base only applies when capturing a new task. To set the base of an existing task, edit its **Base:** header line or use /plan-discuss NNN.` and stop before touching any task.

2.5. **Normalize external content** (only if `auto_capture` is true AND `task_ids` is empty)

   When `capture_description` appears to be external content (a URL or pasted-text dump rather than a user-authored task description), fetch the source, extract a clean title + structured body, and rewrite `capture_description` before handing off to plan-capture. This step is skipped entirely when an existing task ID is being executed.

   Detection (apply in order; first match wins):

   - **Trello URL** — regex `https?://trello\.com/c/[a-zA-Z0-9]+`
     - Extract the card ID from the URL (the segment after `/c/`)
     - Call `mcp__trello__get_card` with that ID
     - Title = card's `name` field
     - Description = card's `desc` field, followed by checklist items (rendered as `- [ ]` / `- [x]` lines), followed by non-trivial comments. A "non-trivial comment" is one that is longer than ~20 characters and is not purely an acknowledgement (skip "+1", "thanks", emoji-only comments, and obviously bot-generated noise).
     - Set `source_kind = "trello"`
   - **GitHub issue URL** — regex `github\.com/[^/]+/[^/]+/issues/\d+`
     - Use `WebFetch` to retrieve the page
     - Extract the issue title and body from the returned content
     - Set `source_kind = "github-issue"`
   - **Linear URL** — regex `linear\.app/`
     - Use `WebFetch` to retrieve the page
     - Extract title and body from the returned content
     - Set `source_kind = "linear"`
   - **Pasted-text dump** — `capture_description` is more than 5 lines AND contains none of the recognized keywords (`branch`, `worktree`, `yolo`, `autonomous`, or any step-filter token). All URL detectors above must have already missed.
     - Title = the first non-empty line, truncated to roughly 100 characters at a word boundary
     - Description = the full original text
     - Set `source_kind = "pasted-text"`

   On any match, replace `capture_description` with:

   ```
   **Source:** [source_kind] [url-or-"pasted-text"]

   **Title:** [extracted title]

   [extracted description]
   ```

   `source_kind` is retained as a flag for downstream logging (state file entries, executor prompt context).

   **Failure handling:**
   - Trello fetch returns an error, empty card, or card with no usable description
   - WebFetch fails or returns content from which no title/body can be extracted
   - Any other extraction failure

   If `yolo_mode` is true: print `YOLO bailing to interactive: [reason]. Run /plan-capture manually.`, unset `yolo_mode` (and the implied `worktree_mode` / `branch_mode` flags it set), and STOP.

   If `yolo_mode` is false: print a warning like `Could not fetch external content ([reason]); passing raw description through.` and continue with the original unmodified `capture_description`.

   If none of the detectors match, this step is a no-op — `capture_description` flows through unchanged.

3. **Auto-capture and auto-elaborate** (only if `auto_capture` is true)

   Print: `--- Auto-capturing task: [capture_description] ---`

   Read `skills/plan-capture/SKILL.md` and follow its steps 1–8 (capture only, no auto-proceed chaining) using `capture_description` as the task description:
   - Verify initialization, generate ID, slugify, infer type, write task file, update config, update PROGRESS.md
   - Pass `capture_base` through: when set, the task file gets `**Base:** [capture_base]` under `**Status:**` (plan-capture step 6). When null, no `**Base:**` is written.
   - Store the newly created task ID

   Show brief confirmation:
   ```
   Captured task #NNN: [Title]
   Type: [type] | Status: pending
   ```

   **Clarifying discussion gate** (only if `discuss_mode` is true)

   This runs BETWEEN auto-capture and auto-elaborate. It is the front-loaded,
   options-first conversation. It runs INLINE in this session (NOT a spawned
   sub-agent — a sub-agent cannot hold a live turn-by-turn with the user) and is
   **EPHEMERAL**: it writes NOTHING to the task file. The agreed direction is
   carried in-context only, into the auto-elaborate step below.

   > **Canonical clarifying-gate spec** (embedded verbatim; the identical block
   > also lives in `plan-capture`'s chain — keep the two copies in sync):
   >
   > 1. **Scope guard** — the gate runs ONLY after a fresh auto-capture (v1). It is
   >    never offered for an existing task id; those are discussed with the standalone
   >    `/plan-discuss <id>`. (In this skill the guard is `auto_capture == true`; an
   >    existing task id never reaches the gate.)
   > 2. **Open with a compact pending-idea header** — there is no Why/How/Verification
   >    to quote yet (the task is freshly captured), so show only Title + What:
   >    ```
   >    Let's talk through #NNN before we plan it: [Title]
   >
   >    What: [the What / original description]
   >
   >    Here's what I think you're solving for — does that match? I'll float a couple
   >    of rough directions; push back on any of them. Say "go" (or "done" / "proceed")
   >    when you're ready and I'll fold what we settled into the plan.
   >    ```
   > 3. **Converse open-endedly** — reuse `plan-discuss` **step 6** (turn-by-turn;
   >    lead with options, not agreement; use `AskUserQuestion` for multiple-choice
   >    trade-offs and yes/no decisions; state a recommendation when you have one;
   >    don't just agree — surface trade-offs, missing cases, and alternative
   >    directions). Stay grounded in the raw idea. **Do NOT edit the task file.**
   > 4. **Detect exit signals** — reuse `plan-discuss` **step 8**, extended with the
   >    front-load exit words: "go", "proceed", "done", "that's enough", "let's plan
   >    it", "wrap up". On any exit signal, stop conversing and proceed.
   > 5. **Carry the agreed direction forward in-context** — summarize, for your own
   >    use only (do not write it anywhere), the direction the conversation settled on:
   >    scope decisions, chosen approach, rejected alternatives, constraints. This
   >    summary becomes starting context for the elaborate step.

   Print: `--- Discussing task #NNN before planning ---`, then run the gate per the
   spec above. When the user exits (says "go" / "done" / "proceed"), continue to
   auto-elaborate below. **For `yolo discuss`:** the gate is the one sanctioned pause
   — it runs open-ended until the user exits, and ONLY then does yolo's autonomy
   proceed unchanged (worktree creation at step 7e, deferred observations, ending in
   `review` at Step 11.5). See Execution Contract #4.

   Then immediately auto-elaborate:

   Print: `--- Auto-elaborating task #NNN ---`

   If `discuss_mode` was true, feed the agreed direction from the gate above into
   elaboration as starting context — so the generated Why/How reflect what the
   conversation settled, not a cold read of the raw description.

   Read `skills/plan-elaborate/SKILL.md` and follow its steps 1–15 for the new task ID, with `skip_mode = true`:
   - Research sub-agent spawns normally
   - All prompts are auto-accepted (skip mode behavior)

   Show abbreviated confirmation:
   ```
   Elaborated #NNN: [Title] (N steps)
   ```

   Set `task_ids` to the single newly created ID. Continue to step 4.

   **If capture fails:** Print error and STOP.
   **If elaboration fails:** Print warning: `Auto-elaboration failed: [reason]. Task was captured but not elaborated.` Then continue — the elaboration gate in step 5a will handle the un-elaborated task.

4. **Handle missing IDs** (only if `task_ids` is empty and `auto_capture` is false)
   - First, look for in-progress tasks
   - If exactly one in-progress task: auto-select it (populate `task_ids` with that single ID)
   - If multiple in-progress tasks: list them and ask which to continue
   - If no in-progress tasks: list elaborated tasks (preferred) then pending tasks:
     ```
     Ready to execute (elaborated):
     #001 - Fix login timeout bug

     Also available (not yet elaborated):
     #002 - Add dark mode

     Which task ID to execute?
     ```
   - Parse the user's response for numeric IDs the same way
   - If no tasks at all: "No tasks available. Run `/plan-capture` to add one."

5. **Begin multi-task execution**

   Wrap steps 6–15 in a per-task loop over `task_ids`:

   - Show progress header for each task:
     ```
     --- Executing task [X] of [N]: #NNN ---
     ```
   - On non-fatal error per task (not found, already completed): log warning `Skipping #NNN: [reason]`, continue to next task
   - Track results in two lists: `executed_tasks` (succeeded), `skipped_tasks` (failed/skipped with reason)

   **For each task in `task_ids`, execute steps 6–15:**

6. **Load task and determine mode**
   - Read the task file
   - Check Status field to determine mode:
     - `pending`: Start mode (needs elaboration first — see step 7a)
     - `elaborated`: Start mode (ideal)
     - `in-progress`: Resume mode
     - `review` or `in-review`: Resume mode — set status back to `in-progress`. **First, check for a live kept worktree** (mirror the `in-progress` worktree-resume logic below):
       - If the task has a `**Worktree:**` field:
         - If the path exists: **auto-detect and reuse it** — set execution working directory to that path, set `worktree_mode = true` and `branch_mode = true`, and print `Resuming task #NNN inside kept worktree at [path].` Do NOT present the current-dir/new-worktree question (the kept worktree is the answer). If the task also has a `**Repos:**` field, set `multi_repo_mode = true` and parse it to restore `relevant_repos`.
         - If the path does NOT exist: warn `Kept worktree path no longer exists. Falling back to current directory or a new worktree.`, remove the stale `**Worktree:**` line from the task file (and `**Repos:**` line if present), then fall through to the question below.
       - **`pinned_mode`:** whether or not there is a live `**Worktree:**` field, **claim the pinned worktree** for this task: `node ~/.claude/plans-cc/plans-git.js pinned-claim NNN-slug --branch [the task's **Branch:**] --target [target]` (`target` per the **Resolve target branch** contract). It is a no-op when the task already holds it; otherwise it switches the pinned worktree back to this task's branch (e.g. after `/plan-backlog` + `/plan-restore`). On `Error: …` relay it and STOP with `🔴 BLOCKED · Task #NNN — pinned worktree busy` (status unchanged). On `OK: …` set the `**Worktree:**` field to the printed workdir (add or replace) and the execution working directory to it. Never ask the current-dir/new-worktree question.
       - **`review_pinned`:** a live `**Worktree:**` field that is the `pinned_workdir:` means `/plan-review` already claimed the pinned worktree for this task — resume there (the reuse bullet above), so fixes made during review land where the user is testing. Without a live field, fall through to the next bullet (a fresh per-task worktree).
       - **If there is NO live `**Worktree:**` field and `worktree_mode` is already true** (set by a keyword or by the **Execution defaults** in step 2), do not ask — create a new worktree. With `execution_worktree = required` this is the only path: never resume in the current directory.
       - **If there is NO live `**Worktree:**` field** (the default — task reviewed in main), use `AskUserQuestion` to ask if user wants worktree or current directory:
         - Header: "Resume review"
         - Question: "Task #NNN is in review. Resume execution in current directory or create a new worktree?"
         - Options:
           1. "Current directory" (description: "Continue working in the current checkout")
           2. "New worktree" (description: "Create a fresh worktree for this task")
         - If "New worktree": set `worktree_mode = true`, `branch_mode = true`
     - `completed`: "Task #NNN is already completed."
     - Not found: "Task #NNN not found. Run `/plan-list` to see available tasks."
   - **Worktree resume check** (if status was `in-progress`):
     - **`pinned_mode`:** run the same `pinned-claim` as the review-resume bullet above (no-op when the task already holds the pinned worktree) and resume in its workdir; on `Error: …` STOP as there. The bullets below do not apply.
     - If task has `**Worktree:**` field:
       - If the path exists: set execution working directory to that path, set `worktree_mode = true`
       - If the path doesn't exist: warn "Worktree path no longer exists. Continuing in current directory.", remove `**Worktree:**` line from task file
     - **Multi-repo resume** (if task has both `**Worktree:**` and `**Repos:**` fields):
       - Set `multi_repo_mode = true`
       - Parse `**Repos:**` field to restore `relevant_repos` list
       - Existing path-exists check applies as-is

6b. **Check dependencies**
    - If the task file has a `**Blocked by:**` field, parse the referenced task IDs
    - For each blocker ID, check if the task exists in `.plans/completed/`
    - If ALL blockers are completed: proceed (dependencies satisfied)
    - If any blocker is NOT completed:
      - Error:
        ```
        Task #NNN is blocked by:
          #MMM - [title] (status: [status]) ✗

        Complete the blocking task first, or clear the dependency:
          /plan-execute MMM
          /plan-depends NNN clear
        ```
      - STOP execution for this task. If in multi-task loop, skip to next task.

7. **If starting (pending/elaborated status):**

   a. **Auto-elaborate if not elaborated**
      - If status is `pending`, **MUST use `AskUserQuestion` tool**:
        - Header: "Not elaborated"
        - Question: "Task #NNN hasn't been elaborated yet. Elaboration improves success rate significantly. What would you like to do?"
        - Options:
          1. "Elaborate now (recommended)" (description: "Auto-elaborate then continue to execution")
          2. "Execute anyway" (description: "Skip elaboration and start executing now")
      - If "Elaborate now":
        - Print: `--- Auto-elaborating task #NNN ---`
        - Read `skills/plan-elaborate/SKILL.md` and follow its steps 1–15 for this task ID, with `skip_mode = true`
        - Research sub-agent spawns normally; all prompts are auto-accepted
        - Show abbreviated confirmation: `Elaborated #NNN: [Title] (N steps)`
        - Re-read the task file (it has been updated by elaboration) and continue
        - **If elaboration fails:** Print warning and fall through to "Execute anyway" behavior
      - If "Execute anyway": continue, and append `**Warning:** Executed without elaboration` below the Status line in the task file

   b. **Check for other in-progress tasks**
      - Scan `.plans/pending/*.md` for Status: in-progress
      - If found, warn but don't block:
        ```
        Note: Task #MMM is also in progress. Consider completing it first.
        Proceeding with #NNN anyway.
        ```

   c. **Ask about git branch** (if in a git repo)
      - Check if current directory is a git repository: `git rev-parse --git-dir 2>/dev/null`
      - If not a git repo:
        - Scan for sub-repos: find immediate subdirectories with `.git` directories (`find . -maxdepth 2 -name .git -type d`). This scan (and every relative `.worktrees/` path below) is correct **because of the load-bearing discovery invariant from step 1: after the project-root discovery `cd`, cwd IS the project root.** A session started in a sub-repo (e.g. `ensemble/api/`) has already been re-anchored to the parent root here, so this finds the sibling sub-repos and worktrees land at the root — not nested inside the sub-repo.
        - If sub-repos found: set `multi_repo_mode = true`, store list of sub-repo directory names
        - If none found: skip this step silently (not a git project)
      - **If `multi_repo_mode` is true:**
        - Determine branch type and generate suggested branch name as below (same logic)
        - Follow the same branch question / auto-accept flow as below
        - Do NOT create branches yet — defer to after step 7d determines `relevant_repos`
        - After step 7d completes: for each sub-repo in `relevant_repos`, resolve `target` for THAT sub-repo per the **Resolve target branch** contract in CLAUDE.md (the task's `**Base:**` value if present and non-empty, else that sub-repo's default branch — the single `**Base:**` value applies to every repo, each resolving it against its own default), then apply the same pre-switch check before creating the branch:
          - Get sub-repo's current branch: `cd [sub-repo] && git rev-parse --abbrev-ref HEAD`
          - If it matches any in-progress task's `**Branch:**` field (excluding the task being started), run `cd [sub-repo] && git checkout [target]`; print the same notice (naming `[target]`)
          - If `target` does not exist locally in this sub-repo, create it from the sub-repo's default branch first per the create-if-missing rule in step 7c below (`git branch <target> <default-branch>`, one-line notice, NEVER pushed)
          - Then create the branch from target: `cd [sub-repo] && git checkout -b [branch-name] [target]`
          - When `**Base:**` is absent (target == default), these commands are byte-for-byte unchanged from today.
        - Branch metadata format: `**Branch:** [branch-name] (multi-repo: [comma-separated repo names])`
      - Determine branch type from task type:
        - `bug` → "fix"
        - `feature` → "feature"
        - `refactor` → "refactor"
        - `chore` → "chore"
      - Generate suggested branch name: `node ~/.claude/plans-cc/plans-git.js branch-name [type] NNN-slug` (NNN-slug is the task filename stem). It prints `[type]/NNN-[slug]` (e.g., `feature/001-add-dark-mode`), or `[branch_prefix]/[type]/NNN-[slug]` (e.g., `web/feature/100-add-dark-mode`) when the optional `branch_prefix` config key is set (see **Nested project roots** in CLAUDE.md). If the helper is missing, use `[type]/NNN-[slug]`.
      - **Resolve the target branch** (the branch to branch/switch FROM): read the task's `**Base:**` header field (if present) and set `target` per the **Resolve target branch** contract in CLAUDE.md — `target` is the `**Base:**` value when that field is present and non-empty, OTHERWISE the repo's default branch. `target` is used at every branch-creation and pre-switch site below.
        - **Create-if-missing rule (referenced by all four branch-creation/pre-switch sites):** If `target` does not exist locally in the repo being branched, create it from that repo's default branch first (`git branch <target> <default-branch>`), print a one-line notice `Base branch <target> not found in <repo> — created locally from <default-branch> (not pushed).`, and NEVER push it.
        - When `**Base:**` is absent, `target` IS the default branch and every command below is byte-for-byte unchanged from today.
        - **Plans-branch guard** (only when `**Base:**` is present and non-empty, and applies to both the single-repo path and the multi-repo per-repo resolution above). Run this before any checkout, branch creation, or create-if-missing. When `node ~/.claude/plans-cc/plans-git.js mode` prints `branch` and `node ~/.claude/plans-cc/plans-git.js is-plans-branch <target>` prints `yes`, STOP with `Error: <target> is the plans branch — the plans branch can never be a base or merge target. Fix the task's **Base:** header.` Leave the task status unchanged, create no branch or worktree, and end with `🔴 BLOCKED · Task #NNN — **Base:** is the plans branch`. The reason is the *plans branch is never a merge target, a `**Base:**`, or an execution branch* invariant in CLAUDE.md → **Plans storage mode**: branching code from the orphan plans branch, or checking it out in the code repo while it is already checked out at `.plans`, would corrupt both. In any other mode, or when the helper is missing, skip the guard; no plans branch exists, so a branch that happens to be named `plans` is ordinary code. When `**Base:**` is absent, nothing here runs.
      - **Pre-switch off other in-progress task branches** (single-repo path only):
        - **Skip this entirely when `worktree_mode` is true AND `execution_worktree` is `default`, `required` or `pinned`.** The worktree is branched explicitly from `target` (step 7e), so the main checkout's current branch is irrelevant — and with worktree execution configured, the main checkout is treated as shared and must never be switched. When the `execution` key is absent, this bullet is unchanged from today.
        - Get current branch: `git rev-parse --abbrev-ref HEAD`
        - Scan `.plans/pending/*.md` for files with `Status: in-progress` (excluding the task being started)
        - For each, extract the `**Branch:**` field value (if present)
        - If current branch matches any of those branch values:
          - `target` is already resolved above per the **Resolve target branch** contract (the `**Base:**` value if set and non-empty, else the default branch resolved via `git symbolic-ref refs/remotes/origin/HEAD 2>/dev/null | sed 's@^refs/remotes/origin/@@'`, falling back to `main` then `master`)
          - Run `git checkout [target]`
          - Print: `Current branch belongs to in-progress task #MMM. Switched to [target] before creating new branch.`
        - If current branch does not match any in-progress task branch, do nothing — branch from the current checkout as before
      - **Auto-accept shortcut:** If `branch_mode` is true OR `yolo_mode` is true (both set in step 2; yolo implies branch_mode but we list both for clarity), skip the question and immediately create the suggested branch — no `AskUserQuestion` needed.
      - **Otherwise, MUST use `AskUserQuestion` tool** to prompt user about branch creation:
        - Header: "Git branch"
        - Question: "Create a git branch for this task?"
        - Options:
          1. "Yes, use suggested" (description: the suggested branch name)
          2. "No branch" (description: "Continue without creating a branch")
          3. User can also select "Other" to provide a custom branch name
      - If user selects suggested or provides custom name, or auto-accepted via shortcut:
        - **If `worktree_mode` is true:** use worktree creation (step 7e) instead of `git checkout -b`
        - **Otherwise:** Create and checkout branch from target (create `target` first if missing, per the create-if-missing rule above): `git checkout -b [branch-name] [target]` — this falls back to today's behavior when target == the default branch.
        - Add branch metadata to task file: `**Branch:** [branch-name]` (below the Status line)
      - If user selects "No branch": continue without creating branch (also disables `worktree_mode`)

   d. **Determine relevant sub-repos** (only if `multi_repo_mode` is true)
      - Parse the task's How section and Impact Scope section (if present) for file paths
      - Match path prefixes to sub-repo directory names (e.g., a path like `repo-a/src/main.js` matches sub-repo `repo-a`)
      - If matches found: store as `relevant_repos`
      - If no matches found: use `AskUserQuestion` to ask the user:
        - Header: "Multi-repo project"
        - Question: "Which repositories are relevant to this task?"
        - Options: list each discovered sub-repo name + "All of them"
      - Store final list as `relevant_repos`

   e. **Create worktree** (only if `worktree_mode` is true and branch was created in step 7c)

      **Pinned path** (when `pinned_mode` is true — replaces the single-repo sub-steps below):
      1. Claim the pinned worktree: `node ~/.claude/plans-cc/plans-git.js pinned-claim NNN-slug --branch [branch-name] --target [target]`. The helper creates it on first use (detached at `target`, then the `worktree_setup` command once), links `.plans` and the `worktree_links` entries into its workdir, refuses when another task holds it, when it has uncommitted changes, or when it is on a branch that belongs to no task — and otherwise switches it to `[branch-name]` (created from `target`).
      2. Relay any `OK: worktree setup …`, `Warning: …` and `  | ` lines. On `Error: …` relay it, create nothing else, leave the task's status unchanged, remove the `**Branch:**` line step 7c added, and STOP with `🔴 BLOCKED · Task #NNN — pinned worktree busy`.
      3. On `OK: pinned worktree … (workdir: [path])`: add `**Worktree:** [path]` below the Branch line and set the execution working directory to `[path]`. Execution finish never removes it (`keep_mode` is true); `/plan-complete` releases it back to `target`.

      **Single-repo path** (when `multi_repo_mode` is false and `pinned_mode` is false):
      1. Resolve the worktree layout: `node ~/.claude/plans-cc/plans-git.js worktree-layout NNN-slug` (NNN-slug is the task filename stem, e.g. `003-fix-login`). Take `[worktree-root]` from its `worktree:` line (the git worktree itself, used to create and remove it) and `[worktree-path]` from its `workdir:` line (where all work happens). When the project root is the git toplevel (the usual case) both are `[project-root]/.worktrees/NNN-slug`, exactly as before. When the project root is nested below the git toplevel (e.g. a monorepo's `packages/<x>/.plans`), the worktree is `<toplevel>/.worktrees/[branch_prefix-]NNN-slug` and `[worktree-path]` is the project root's directory inside it (see **Nested project roots** in CLAUDE.md). If the helper is missing, both are `[project-root]/.worktrees/NNN-slug`.
      2. Check not already in a worktree: `git rev-parse --is-inside-work-tree` and `git rev-parse --show-superproject-working-tree`
         - If already in a worktree: warn "Already inside a worktree. Falling back to normal branch mode.", set `worktree_mode = false`, create branch from target with `git checkout -b [branch-name] [target]` instead (create `target` first if missing, per the create-if-missing rule in step 7c; byte-for-byte unchanged when target == default), and skip remaining worktree steps
      3. Create worktree branched from target: `git worktree add [worktree-root] -b [branch-name] [target]`
         - `target` is resolved in step 7c per the **Resolve target branch** contract; create it first if missing, per the create-if-missing rule in step 7c. When target == the default branch, this is byte-for-byte unchanged from today.
      4. Ensure `.worktrees/` is in `.gitignore` at the git toplevel (the `toplevel:` line; the project root itself in the usual case):
         - Read `.gitignore` (create if doesn't exist)
         - If `.worktrees/` not present, append it
      5. Symlink shared .plans/: `ln -s [plans_target] [plans_link]`, from the layout's `plans_target:` and `plans_link:` lines — `ln -s [project-root]/.plans [worktree-path]/.plans` (the same thing when the helper is missing). For a nested root the link sits in the root's directory inside the worktree and points at the nested root's `.plans`, never the toplevel's.
         - Branch mode: unchanged. The symlink resolves to the `.plans` worktree on the plans branch, so status writes from the execution worktree land in `<root>/.plans`. Commits go through `plans-git.js commit` and land on the plans branch, never the task branch. The code repo's ignored, slashless `.plans` keeps the symlink out of this worktree's `git add -A` (see the *worktree `.plans` symlinks are unchanged* invariant in CLAUDE.md → **Plans storage mode**).
      5b. **Symlink the configured `worktree_links` directories** (see the `worktree_links` contract). Read `worktree_links` from `.plans/config.json`; if the key is absent, do nothing here — that is today's behavior exactly. For each entry that exists at the project root and is not already present in the worktree:
          ```bash
          ln -s [project-root]/[entry] [worktree-path]/[entry]
          ```
          Skip (and report in one line) any entry that does not exist at the project root — a stale config entry is a warning, never a failure. Report the links created so the user can see what the worktree actually has.
      5c. **Run the configured `worktree_setup` command** (see the `worktree_setup` contract in CLAUDE.md), after the links so the command can use them:
          ```bash
          node ~/.claude/plans-cc/plans-git.js worktree-setup NNN-slug --branch [branch-name]
          ```
          It prints `Skipped: no worktree_setup configured` when the key is absent — say nothing in that case (today's behavior). Otherwise relay its `OK: …` line, or its `Warning: …` line and `  | ` log-tail lines. A failed or timed-out setup is a **warning, never a stop**: continue execution, and mention the log path so the executor (and the user) can see what the worktree is missing. Never run the configured command yourself instead of the helper.
      6. Add metadata to task file: `**Worktree:** [absolute-worktree-path]` (below the Branch line) — this is `[worktree-path]`, so every skill that `cd`s into the recorded worktree lands in the project root's directory and resolves the same `.plans`
      7. Set execution working directory to `[worktree-path]` for all subsequent steps

      **Multi-repo path** (when `multi_repo_mode` is true):

      Creates a unified worktree directory that mirrors the parent layout:
      ```
      parent/
        .worktrees/
          NNN-slug/              ← execution root
            repo-a/ → repo-a/.worktrees/NNN-slug
            repo-b/ → repo-b/.worktrees/NNN-slug
            shared-config/ → ../../shared-config    (non-git dirs symlinked)
            .plans/ → ../../.plans
        repo-a/.worktrees/NNN-slug/   ← actual git worktree
        repo-b/.worktrees/NNN-slug/   ← actual git worktree
      ```

      Steps:
      1. Create parent-level worktree directory: `mkdir -p .worktrees/NNN-slug`
      2. For each repo in `relevant_repos`:
         - Resolve `target` for THIS repo per the **Resolve target branch** contract (the task's `**Base:**` value if set and non-empty, else this repo's own default); create it locally from this repo's default first if missing, per the create-if-missing rule in step 7c, and NEVER push it.
         - Create per-repo worktree branched from target: `cd [repo] && git worktree add .worktrees/NNN-slug -b [branch-name] [target]` — byte-for-byte unchanged from today when target == this repo's default.
         - Symlink into parent worktree dir: `ln -s [absolute-path-to-repo]/.worktrees/NNN-slug .worktrees/NNN-slug/[repo-name]`
      3. Symlink non-git subdirectories into worktree dir: for each immediate subdirectory that is NOT a git repo and NOT `.worktrees`, create `ln -s ../../[dir-name] .worktrees/NNN-slug/[dir-name]`
      4. Symlink `.plans/`: `ln -s ../../.plans .worktrees/NNN-slug/.plans`
         - Branch mode cannot apply here. A multi-repo parent is not a git repo, so its storage mode is always `none` (CLAUDE.md → **Plans storage mode**), and this symlink is unchanged.
      4b. **Symlink the configured `worktree_links` directories.** Step 3 already symlinks every non-git immediate subdirectory of the parent, so parent-level gitignored dirs are usually covered. `worktree_links` adds the entries that are NOT parent-level immediate subdirectories — most importantly a gitignored dir that lives *inside a sub-repo* (e.g. `ensemble_website/design-system`), which no rule above reaches. For each `worktree_links` entry, resolve it relative to the project root, and if it exists and is not already present in the corresponding place in the worktree tree, symlink it to the absolute source path. Absent key ⇒ do nothing.
      4c. **Run the configured `worktree_setup` command** — exactly as single-repo step 5c (`node ~/.claude/plans-cc/plans-git.js worktree-setup NNN-slug --branch [branch-name]`). For a multi-repo parent it runs in `.worktrees/NNN-slug/` (the execution root). Absent key ⇒ `Skipped: …`, say nothing.
      5. Ensure `.worktrees/` is in `.gitignore` for each relevant repo AND in the parent directory's `.gitignore`:
         - For each repo: read `[repo]/.gitignore`, append `.worktrees/` if not present
         - For parent: read `.gitignore`, append `.worktrees/` if not present
      6. Add metadata to task file:
         - `**Worktree:** [absolute-path-to-.worktrees/NNN-slug]` (below the Branch line)
         - `**Repos:** [comma-separated list of relevant repo names]` (below the Worktree line)
      7. Set execution working directory to `.worktrees/NNN-slug/` for all subsequent steps

   f. **Update task status**
      - Change Status from `pending` or `elaborated` to `in-progress`
      - Write updated task file

   g. **Update PROGRESS.md**
      - Add task to "Active Work" section:
        ```
        ## Active Work
        - **#NNN** - [Title] (started [YYYY-MM-DD])
        ```
      - Update Stats section counts

   h. **Commit .plans/ changes**
      - Commit via the shared helper (it resolves the project root and skips silently when not in a git repo, when `.plans` is gitignored, when `git_commits` is not `true`, or when nothing changed):
        ```bash
        node ~/.claude/plans-cc/plans-git.js commit "plan: start #NNN - [title]"
        ```
      - If `~/.claude/plans-cc/plans-git.js` does not exist: print `Warning: plans-git helper missing — run npx plans-cc to reinstall` and continue.
      - Surface any `Warning:` lines it prints, but never fail the skill.

8. **Detect test suite**
   Check for an existing test suite by looking for:

   **Ruby/RSpec:**
   - `spec/` directory with `*_spec.rb` files
   - `Gemfile` containing `rspec`

   **JavaScript/TypeScript:**
   - `package.json` containing `jest`, `mocha`, `vitest`, or test scripts
   - `__tests__/` directory or `*.test.js`, `*.spec.ts` files

   **Python:**
   - `pytest.ini`, `pyproject.toml` with pytest config, or `tests/` directory
   - `*_test.py` or `test_*.py` files

   **Go:**
   - `*_test.go` files

   **Other:**
   - Any `test/`, `tests/`, or `spec/` directory with test files

   Note: If a test suite is detected, set `has_tests = true` for use in execution steps.

9. **Load context and present current state**
   - Read `.plans/CONTEXT.md` for project context
   - Note what's in the Changes section (work done so far)
   - Read `.plans/config.json` for the `plan_comments` setting. Set `plan_comments_off = true` ONLY when the key is present and explicitly `false`; a missing key or `true` means `plan_comments_off = false` (backwards compatible — existing projects without the key keep today's behavior). Read this once per run; it gates the `## Code Comment Policy` block in every code-writing prompt below (steps 11–14).
   - In the same read, remember `executor_model` from `models.executor` (see **Model selection** in `CLAUDE.md`). Set it to that value ONLY when the `models` key is present AND defines an `executor` entry; a missing `models` key or a missing `executor` entry means `executor_model = "opus"` (backwards compatible — existing projects without the key keep today's behavior). Read this once per run; **every** `plan-executor` spawn below (Step 11's build-route review-page spawn, 11b's segment spawn and observation-fix spawn in item 6, 11.5a's fix spawn, 13, 14) uses this remembered value and never restates the default.
   - In the same read, also remember `research_model` from `models.research` (see **Model selection** in `CLAUDE.md`). Set it to that value ONLY when the `models` key is present AND defines a `research` entry. **When `models.research` is absent, there is no default value — pass no `model:` parameter at all** to the read-only research spawn (step 11's "Research alternatives" escalation), exactly as today, so the sub-agent inherits the session model. Do NOT fall back to `"opus"` or any other literal here; that would change existing behavior. Read this once per run and never restate the default at the spawn site.

   **Read the build route (if any):** Look for a `**Build:**` field in the task header (alongside `**Type:**` / `**Status:**`). It has the form `<skill> · <unit1>, <unit2>, ...` (e.g. `**Build:** des-build · CaseStudyCarousel, ContentModule`). If present and the skill is `des-build`, set `build_route = { skill: "des-build", units: [<unit1>, ...] }`; otherwise `build_route = null`. This field is read **only** from the header — never inferred from the task body. (Routing is applied in Steps 10–11.)

   **Missing-route WARNING (flag-only — never auto-routes):** When `build_route` is null, check whether the task *looks* like it should have been routed: a `design-system/` directory exists at the project root AND the task body cites a Figma node URL or names a component/page section as the thing being built. If so, surface a warning in the presented state below and **continue** — do not add the field, do not infer a route, do not abort:
   ```
   ⚠️  No build route, but this looks like design-system work
      design-system/ exists and the task cites <N> Figma node URL(s).
      Without a **Build:** field this runs through the generic executor with
      none of des-build's input gates — it will build from inference, not Figma.
      To route it: add `**Build:** des-build · <Unit>` to the task header and rerun.
   ```
   **Why flag-only, and why it is not a contradiction of "never infer from the body":** the no-inference rule governs *routing* — what actually gets executed — and that rule is absolute and unchanged here. This check never changes execution; it only tells a human that a likely-misfiled task is about to take the unguarded path. Same discipline as `/plan-cleanup`'s HISTORY.md cap drift and des-build's global-CSS drift: **flag the drift, point at the fix, never apply it silently.** Auto-routing from body text would be the runaway-routing failure the contract forbids; staying silent is how task 015 shipped a design-system section built from inference. The warning is the only correct middle.

   Parse the How section for checkboxes and count:
   - Total checkboxes: count all `- [ ]` and `- [x]` lines in How section
   - Completed: count `- [x]` lines
   - Remaining: count `- [ ]` lines

   **Parse Issues section (if present):**
   - Look for `## Issues` section
   - Count unchecked issues: `- [ ]` lines
   - Count resolved issues: `- [x]` lines
   - Set `has_issues = true` if any unchecked issues exist
   - Set `issue_count` = number of unchecked issues

   ```
   [Starting/Continuing] task #NNN: [Title]
   Type: [type] | Branch: [branch-name or "none"]
   Base: [base-branch]                                ← only show if the task has a **Base:** header field (read from the header only, never inferred); omit the line entirely when absent
   Build route: [des-build → unit1, unit2]            ← only show if build_route is set
   [⚠️  No build route, but this looks like design-system work — see warning above]
                                                      ← only show if the missing-route WARNING fired
   Test Suite: [Detected: RSpec/Jest/pytest/etc.] or [None detected]

   ## Progress (X/Y steps complete)
   - [x] Completed step 1
   - [x] Completed step 2
   - [ ] **Next:** Remaining step 3  ← highlight next incomplete
   - [ ] Remaining step 4

   ## Issues (N unresolved)                    ← only show if issues exist
   - [ ] Login button doesn't respond on mobile Safari
   - [ ] Timeout shows raw stack trace

   ## Changes So Far
   [Changes section content, or "No changes recorded yet"]

   ## Verification
   [Verification criteria]
   ```

   Highlight the first unchecked item as the next step to work on.
   If issues exist, show them after Progress section.

10. **Prepare for segmented execution**

   **Reminder (Execution Contract #2): ALL implementation work goes through the plan-executor sub-agent — never edit directly. The ONE exception is the build-skill route below: when `build_route` is set, the named build units are handed to the build skill (which this orchestrator can invoke via the Skill tool — a sub-agent cannot), not to the plan-executor.**

   **Detect build-skill routing**

   Using `build_route` read in Step 9 (the parsed `**Build:**` header field — never inferred from task body):
   - If `build_route` is null → behavior is unchanged. Proceed to step-filter resolution and normal segmentation below.
   - If `build_route` is set (skill `des-build`, with one or more named units) → those units are built by invoking the des-build skill directly in Step 11 (the "Build-skill route" branch), NOT by the plan-executor sub-agent. The build units do not enter generic segmentation. Any How steps that are NOT part of building those units still segment and run through the normal plan-executor loop (see "Mixed tasks" in Step 11).

   **Resolve step filter** (if `step_filter` is set)

   Parse all How section checkboxes into a numbered list (step 1, step 2, etc. based on order in the file).

   - **If `step_filter.type == "explicit"`:** Use the step numbers directly. Validate they exist (1 ≤ N ≤ total steps). Error if any are out of range: `"Step N is out of range (task has M steps)."`
   - **If `step_filter.type == "natural"`:** Resolve the query against the step list:
     - `first N steps` → steps 1 through N
     - `last N steps` → steps (total-N+1) through total
     - `next N steps` → starting from first unchecked step, take N steps
     - `first batch` / `next batch` → the next segment of unchecked steps (use normal segmentation rules to determine segment boundaries, then select the first pending segment)
     - `last batch` → the final segment per normal segmentation rules
     - `the [topic] steps` → match step descriptions containing the topic keyword(s). E.g., `the diagnostic steps` matches steps with "diagnos" in their description; `the setup steps` matches "setup", "configure", "initialize", "scaffold", etc. Use fuzzy keyword matching — the topic words should appear in or relate to the step description. If no steps match, error: `"No steps matching '[topic]' found in task #NNN."`
     - `up to step N` → steps 1 through N
     - `from step N` / `starting at step N` → steps N through total
     - `everything after step N` → steps (N+1) through total

   After resolving, store as `filtered_steps` (a list of step numbers to execute). Only these steps will be included in segmentation — all other steps are skipped. Already-checked steps within the filter are also skipped (only unchecked steps are executed).

   If `step_filter` is null (not set), behavior is unchanged — all unchecked steps are included as before.

   Show filter summary when active:
   ```
   Step filter: executing steps [list] of [total]
   ```

   **Identify observation steps**

   An observation step is any step requiring the user to run, view, or manually verify something that can't be confirmed by automated means. Detection (in priority order):
   1. **Explicit marker:** Steps tagged with `👁` prefix (from elaboration tagging) — always treated as observation steps
   2. **Keyword heuristics** (fallback for untagged steps):
      - Logging/debug/console/print output the user needs to read
      - Running the app and observing behavior
      - Visual or behavioral verification (UI, browser, terminal)
      - Phrases like "verify that", "check that", "should see", "should show", "observe", "look for", "confirm visually" referring to manual observation
   - **NOT** steps about writing automated tests or assertions — those are normal implementation steps

   **Segmentation rules**

   - If `filtered_steps` is set, only include those steps (that are still unchecked) in segmentation. Otherwise, include all unchecked steps.
   - Group remaining steps into segments of 3-4 steps each
   - Example: 7 steps → segments of 4, 3
   - Example: 2 steps → single segment of 2
   - **Observation step rule:** An observation step MUST be the **last** step in its segment. This creates a natural pause point where the user can observe and provide feedback before execution continues.
     - If an observation step falls in the middle of what would be a segment, split the segment so the observation step is last in the first part
     - Multiple consecutive observation steps → each ends its own segment
     - An observation step that is first in remaining steps → include 1-2 preceding non-observation steps if available, or create a single-step segment
   - **Instrumentation dependency rule:** If a step adds instrumentation/logging/debugging AND a later step implements a fix or solution informed by that instrumentation, these steps MUST be in different segments with the instrumentation step ending its segment. This ensures a pause for observation between adding instrumentation and acting on its results — even if the instrumentation step wasn't explicitly tagged with `👁`.

11. **Execute segments**

   **a. Create or load state file** (runs FIRST — before the build-skill route AND before the plan-executor route)

   Both routes write to the state file, so it must exist before either one starts. Do this unconditionally, even for a task with no plan-executor segments at all.

   State file location: `.plans/state/NNN-state.md`

   If state file exists (resuming), load it to determine which segments are complete and, when `build_route` is set, which build units are already built (skip those units in the build route below).

   If starting fresh, create state file:
   ```markdown
   # Execution State: Task #NNN

   **Task:** [Title]
   **Branch:** [branch-name or "none"]
   **Started:** [ISO timestamp]

   ## Build Units
   - [unit 1]: pending
   - [unit 2]: pending

   ## Segments
   - Segment 1 (steps 1-4): pending
   - Segment 2 (steps 5-8): pending
   - Segment 3 (steps 9-10): pending

   ## Completed Steps
   _None yet_

   ## Key Decisions
   _None yet_

   ## Deviations
   _None yet_

   ## Observations
   _None yet_

   ## Test Status
   _Not yet run_
   ```
   - **`## Build Units`** — include it ONLY when `build_route` is set: one `- <unit name>: pending` line per unit, in the `**Build:**` field's listed order. Omit the section entirely otherwise (byte-identical to a task with no route).
   - **`## Segments`** — list the plan-executor segments from Step 10. When every How step is covered by build units, write `- none (every How step is covered by build units)`.

   **Build-skill route (run this BEFORE the plan-executor path below — only when `build_route` is set):**

   When `build_route` is set (from Steps 9–10), the named build units are built by invoking the build skill directly from this orchestrator (which holds the Skill tool — a plan-executor sub-agent does not), NOT by spawning plan-executor. For `build_route.skill == "des-build"`:

   - **ROUTE GUARD — a build route that cannot fire is a HARD FAILURE, never a fallback.** Before the first unit, confirm the **Skill tool is actually available in this session**. If it is not — or if any `Skill` invocation below returns tool-unavailable / tool-not-permitted — **ABORT the execution immediately.** Do NOT build the units yourself. Do NOT route them to `plan-executor`. Do NOT read `design-system/` and write the component from the main session. Leave the task's status unchanged, write nothing to `## Changes`, and emit:
     ```
     🔴 BLOCKED · Task #NNN — build route `<skill>` could not be invoked
     Reason: the Skill tool is not available to /plan-execute in this session.
     Units not built: <unit1>, <unit2>, ...
     The build skill enforces input gates (des-build aborts on unreachable Figma or
     unreadable design-system/). Building these units without it silently bypasses
     those gates and produces a plausible-but-unsourced component.
     Fix: ensure `Skill` is listed in plan-execute's allowed-tools and rerun.
     ```
     **Why this is an abort and not a degraded path:** the whole point of routing a unit to `des-build` is that des-build refuses to build from missing inputs. Falling back to generic execution reaches the same files with *none* of those gates, and — because the result still typechecks, lints, and renders — reports as a clean success. A silently-degraded build is strictly worse than no build. This mirrors des-build's own Step 1 preflight discipline: **never substitute a weaker source for a required one.**
   - **Never describe work as done by the build skill unless a `Skill` invocation actually ran.** The `## Changes` entry for a unit must reflect the real path taken; writing "Built X via /des-build" when the Skill tool never fired makes the task record falsely claim the input gates were honored. This is the same prohibition as des-build's "never cite a file you did not observably read."
   - **Iterate one des-build call per unit**, in listed order (des-build builds a single component/section at a time, and a later unit may need an earlier one to already exist). Skip any unit the state file's `## Build Units` already marks `built` (resume). For each unit:
     - Invoke the des-build skill via the **Skill tool**: `skill: "des-build"`, `args: "<unit name>"`.
     - **Do NOT append `verify` here (no page exists yet).** During the build-unit step the throwaway review page has not been created and no dev server is running in the worktree, so a `verify` at this point could only be des-build's *code-only* check — which is not a real verification and must never be reported as one. The real, measured verification happens later in the **visual-comparison stage** (Step 11.5a), once the review page exists and a dev server is up, by re-invoking des-build with the review-page URL (`verify <url>`). If a unit's How/Verification explicitly asks for a code-only checklist during build, that is fine — but it is a code-only check, not a verification, and the measured pass still runs at 11.5a.
     - The orchestrator's working directory is already the worktree when `worktree_mode` is true (set in Step 7e), so des-build writes into the worktree automatically — no path threading needed.
     - **Autonomous deferral (mirror of the observation-step rule below):** when `worktree_mode` is true OR `yolo_mode` is true, the invocation prompt MUST instruct des-build to NOT pause with AskUserQuestion for non-linear desktop↔mobile reflow — it records the chosen interpretation as a noted assumption and continues, deferring the choice to review. When both are false, des-build may pause and ask normally.
     - **Comment policy:** when `plan_comments_off` (from Step 9), the invocation prompt MUST instruct des-build to never write code comments referencing the plan, task number, task title, or step numbers — write only comments that explain the code itself.
     - **des-build's marker is NOT the task's terminal.** des-build prints its OWN end-of-action marker (`🟢 BUILT · <Component> → Next: …`, `🔵 VERIFIED · …`, or `🔵 CODE-ONLY CHECK · …`). That marker ends **des-build**, not this task — plan-execute still owns the commit, the status, the summary, and its own marker (Step 11.5). Never treat des-build returning, or its marker, as "task done." Keep going.
   - **After each unit completes:**
     - Mark the corresponding How-step checkbox(es) for that unit complete (`- [x]`).
     - Append to the task's `## Changes` section: the unit built, the files written, the tokens/global classes used, and any drift/styleguide flags des-build surfaced.
     - Mark the unit `built` in the state file `## Build Units`, record a line in the state file `## Key Decisions` (e.g. `- Built <unit> via des-build skill; surfaced N flags`), and any deferred reflow interpretation in the state file `## Observations` section as `- <unit>: ⏳ reflow interpretation deferred to review`.
   - **Review page (after ALL units are built).** The visual-comparison stage (Step 11.5a) measures a throwaway review page, and that page is normally created by a plan-executor segment (the `## Review Page` section of the 11c template). A pure build route runs no segment, so without this bullet the page never exists and 11.5a can only ever record `review page returned 404`.
     - **Review-page slug (the one definition — 11c's template and 11.5a use it too):** one page per task, at `/review/<slug>`, rendering every build unit. `<slug>` is the task filename stem minus its `NNN-` prefix (`007-hero-carousel.md` → `hero-carousel`), unless the project's existing review-page conventions dictate otherwise.
     - **Spawn the one-off ONLY when no plan-executor segment will run** — every remaining How step is covered by build units, or no remaining segment will include the `## Review Page` section. Then spawn a plan-executor sub-agent (`model: [executor_model]` from Step 9) whose prompt contains ONLY the `## Task Context` block and the `## Review Page` section of the 11c template, verbatim (plus `## Code Comment Policy` when `plan_comments_off`). Record the page path in `## Changes`.
     - **Skip it for a mixed task whose segments will run** — the 11c template includes the `## Review Page` section whenever `build_route` is set, so a segment creates the page. Spawning here too would create it twice. Skip it as well when the page already exists (resume).
   - **Mixed tasks:** any remaining unchecked How steps that are NOT part of building these units still run through the normal plan-executor segment loop below. Resolve the step filter / segmentation over those remaining steps as usual, then continue to Step 11.5 when the last segment completes. If every step is covered by build units, skip the plan-executor loop entirely and **go straight to Step 11.5**.
   - **Skipping the plan-executor loop does NOT mean skipping finish handling, so you MUST continue to Step 11.5 (Finish handling).** It runs the visual comparison, commits, sets the status, and prints this task's summary and marker. A des-build-routed task lands in `review` (worktree) or stays `in-progress` (non-worktree), exactly like any other execution.

   **MANDATORY: Spawn plan-executor sub-agent for ALL implementation work (the build-skill route above is the sole exception).**

   **b. Execute each pending segment**

   For each segment that is not yet complete:

   1. Show status: `Executing segment N/M (steps X-Y)...`

   2. Spawn sub-agent using `Task` tool:
      ```
      subagent_type: "plan-executor"
      model: [executor_model]
      prompt: [segment execution prompt - see template below]
      ```

   3. Parse sub-agent response for:
      - Completed steps (with outcomes and files touched)
      - Key decisions made
      - Deviations from plan
      - Blockers (if any)
      - Test status
      - **Assumptions written during execution:** Read the task file's `## Assumptions > Discovered during execution` subsection. Diff against any bullets that were already present before this segment ran (track the prior bullet count in the state file's `## Key Decisions` section as `assumptions_seen_before_segment_N: M`). Any newly-appended bullets are this segment's contribution — log a short summary line to the state file's `## Key Decisions` section, e.g. `- Segment N appended 2 assumption bullets (1 low, 1 high); see task file ## Assumptions for details.`

   4. Update state file:
      - Mark segment as complete
      - Add completed steps to "Completed Steps" section
      - Add any decisions to "Key Decisions"
      - Add any deviations to "Deviations"
      - Update test status

   5. Update task file:
      - Check off completed steps (`- [ ]` → `- [x]`)
      - Add to Changes section

   6. **If segment's last step was an observation step:**

      **Observation provenance (both paths below).** *A passing observation whose provenance you haven't verified is not evidence.* Immediately **before** and immediately **after** every runtime observation, assert:
      ```bash
      git rev-parse --abbrev-ref HEAD   # must equal the task branch
      git rev-parse HEAD                # record; must be unchanged after
      ```
      If either differs before vs. after, the working tree drifted mid-observation — the observation is **VOID**: discard the result, report the drift, and never promote it to a conclusion.

      **If `worktree_mode` is true OR `yolo_mode` is true — defer observation to review:**
      (yolo_mode implies worktree_mode transitively, but we list both explicitly so the deferral guarantee is self-documenting.)
      - Do NOT pause with AskUserQuestion
      - Capture the current branch and SHA for provenance: `git rev-parse --abbrev-ref HEAD` and `git rev-parse HEAD`. Record them alongside the deferred entry so review can later verify the observation is replayed against the same code.
      - Check if later steps depend on this observation (instrumentation dependency rule applied during segmentation, or step language like "based on what you saw", "if the output shows"):
        - If dependent: Record in state file Observations section: `- Step N: ⏳ Deferred to review (branch: [branch] @ [sha]) (⚠ later steps depend on this — agent proceeded with plan assumptions)`
        - If not dependent: Record in state file Observations section: `- Step N: ⏳ Deferred to review (branch: [branch] @ [sha])`
      - Continue to next segment

      **If `worktree_mode` is false AND `yolo_mode` is false — MUST pause for user feedback:**

      - **Assert provenance before presenting:** record branch and SHA (`git rev-parse --abbrev-ref HEAD`, `git rev-parse HEAD`) before showing the observation to the user.

      **MUST use `AskUserQuestion` tool:**
      - Header: `"Observation"`
      - Question: Quote the observation step description, tell the user the implementation/prerequisites are in place, and ask them to perform the observation and report what they see. Example: `"Step 'Add request logging and verify output' is ready. Please run the app and check the console output. What do you see?"`
      - Options:
        1. "Looks good" (description: "The observation matches expectations — continue to next segment")
        2. "Something's wrong" (description: "The observation doesn't match — describe what you see")
        3. "Skip" (description: "Continue without verifying this step")
      - **After the user responds, assert provenance again** (`git rev-parse --abbrev-ref HEAD`, `git rev-parse HEAD`). If HEAD moved between the before- and after-assertion, the observation is **VOID**: tell the user the working tree switched underneath the observation, discard their result, and re-run the observation from scratch rather than recording it.
      - **On "Looks good":**
        - Record in state file Observations section: `- Step N: ✓ User confirmed`
        - Continue to next segment
      - **On "Something's wrong":**
        - Ask user to describe what they observed (they can type in the "Other" text field, or describe in the follow-up)
        - Record in state file Observations section: `- Step N: ✗ [user's observation]`
        - Spawn plan-executor sub-agent with `model: [executor_model]` (from step 9) to fix the issue, including the user's observation in the prompt. When `plan_comments_off`, the fix prompt MUST include the `## Code Comment Policy` block (same text as the segment template in 11c).
        - After fix, **ask user to re-observe** using `AskUserQuestion` again with the same format
        - If user says "Something's wrong" again after 2 fix attempts, suggest manual investigation:
          ```
          Two fix attempts haven't resolved this. Consider investigating manually,
          or run `/plan-issue` to capture this for a focused debugging session.
          ```
          Then continue to next segment (don't block indefinitely)
      - **On "Skip":**
        - Record in state file Observations section: `- Step N: ⊘ Skipped`
        - Continue to next segment

   7. **If sub-agent reports a blocker:**
      - STOP execution of current task
      - Show the blocker to user
      - **If multiple tasks remain in batch**, **MUST use `AskUserQuestion` tool**:
        - Header: "Blocker"
        - Question: "Task #NNN is blocked. How would you like to proceed?"
        - Options:
          1. "Stop all" (description: "Stop the entire batch")
          2. "Skip this task, continue to #MMM" (description: "Add to skipped list and move to next task")
      - **If single task or "Stop all"**: stop entirely
      - **If "Skip this task"**: add to `skipped_tasks`, continue loop to next task
      - Do not continue to next segment within the same task

   8. **Escalation after repeated failures**
      Track consecutive deviations/failures per segment. After the 2nd deviation or failure in the same segment, STOP and:
      - Show what went wrong in both attempts
      - **MUST use `AskUserQuestion` tool**:
        - Header: "Rethink"
        - Question: "Two attempts at this segment have failed. How would you like to proceed?"
        - Options:
          1. "Research alternatives" (description: "Spawn Explore agent to find a better approach, then update How section")
          2. "I know what to do" (description: "I'll provide the correct approach")
          3. "Skip this segment" (description: "Mark as skipped and continue to next segment")
      - If "Research alternatives": spawn Explore agent focused on the failing steps, present findings, update How section with revised approach, then retry the segment. Use the `research_model` remembered in step 9: when `models.research` was present, pass `model: [research_model]`; when it was absent, pass **no `model:` parameter at all**.
      - If "I know what to do": accept user's approach, update How section, then retry the segment
      - If "Skip this segment": mark segment as skipped in state file, continue to next segment

   9. **After the last segment completes, you MUST continue to Step 11.5 (Finish handling).** Do not print a summary or a marker here. The visual comparison, commit, status, summary, and marker all live in 11.5, and that is the same step the build-skill route converges on.

   **c. Segment execution prompt template**

   ```markdown
   Execute steps for a plans-cc task segment.

   ## Task Context
   **ID:** #NNN
   **Title:** [Title]
   **Type:** [type]
   **Branch:** [branch-name]
   [If worktree_mode]: **Worktree:** [worktree-path] — ALL work must happen inside this directory. Prefix all bash commands with `cd [worktree-path] &&`.
   [If worktree_mode AND multi_repo_mode]: Worktree is a multi-repo project; sub-repos ([relevant_repos list]) are worktree copies, other directories are symlinked from the parent. All file paths work identically to the original layout.

   ## Project Context
   [Abbreviated CONTEXT.md content - tech stack, key patterns, testing info]

   [If .plans/SKILL_NOTES.md exists AND its `## plan-executor` or `## all` sections are non-empty, include the block below IMMEDIATELY AFTER the Project Context block. The plan-executor sub-agent does NOT see .plans/ or skill notes unless they are passed in this prompt, so this injection is the ONLY way it learns them. Omit the entire block — heading and all — when SKILL_NOTES.md is absent or both sections are empty (today's behavior, byte-identical):]
   ## Project Skill Notes
   [The verbatim contents of the `## plan-executor` and `## all` sections from .plans/SKILL_NOTES.md.]
   Honor these notes while executing your segment. **Priority order: this task's / segment's own instructions > these skill notes > your defaults.** A note may add steps or change a default; it can NEVER turn off a hard-failure or safety rule (e.g. never write screenshots/binaries into the repo, never run the full test suite).

   ## Code Comment Policy
   [If plan_comments_off, include this section:]
   NEVER write code comments that reference the plan, task number, task title, or
   step numbers (e.g. `// Task #012 Step 3`, `# Step 2: ...`, `/* per task #026 */`).
   This project does not keep plan files in the repo, so such references are
   meaningless to readers. Write only comments that explain the code itself.

   ## Previous Work (from earlier segments)
   [From state file: completed steps, key decisions, any relevant context]

   ## Your Segment
   Execute these steps in order:
   - [ ] Step X: [description]
   - [ ] Step Y: [description]
   - [ ] Step Z: [description]

   ## Test Suite
   [If detected]: Follow TDD (red-green-refactor) for each step
   [Test commands]: [e.g., "bundle exec rspec", "npm test"]

   ## CRITICAL RULE: Targeted Tests Only
   **DO NOT run the full test suite. Ever. For any reason.**
   Only run tests directly related to your changes:
   - Run the specific test file(s) for code you modify (e.g., `rspec spec/models/user_spec.rb`, `npm test -- user.test.js`, `pytest tests/test_user.py`)
   - If you create new test files, run only those files
   - If unsure which tests to run, run none — never default to the full suite
   - Full suite runs are slow and are the user's responsibility

   ## Impact Scope
   [If task has an Impact Scope section, include it here]
   Verify that your changes address all files listed in Impact Scope. If you modify a file
   not listed in Impact Scope, note it as a Deviation. If an Impact Scope file seems
   unnecessary after reading the code, note that as a Deviation too.

   ## Review Page (design-system / build-route tasks)
   [If build_route is set, OR the task names Figma frames and its How steps call for
   a throwaway review page, include this section:]
   As part of normal execution, create the throwaway review page that renders the
   built component(s) with inline sample data, at the path this project uses for it
   (commonly `src/app/(frontend)/review/<slug>/page.tsx` — take the exact directory
   from the project's existing conventions; do NOT invent a new layout). Use ONE page
   for the whole task, served at `/review/[slug]` — [slug: the task filename stem
   minus its `NNN-` prefix, unless the project's review-page conventions dictate
   otherwise]. If that page already exists, update it rather than adding another. The page
   imports the built component(s) and passes representative inline sample data so the
   component renders in isolation. This page is what the later visual-comparison stage
   navigates to and measures against Figma — without it there is nothing to measure.
   **Set the page's document title to name what is being reviewed** (e.g.
   `Review: <Component>` — in Next.js App Router, `export const metadata = { title:
   "Review: Contact" }` in the page) so the user can tell several review tabs apart
   when reviewing them side by side in the browser. Never leave it inheriting the
   site's default title.
   **Never write screenshots, images, or binary artifacts into the repo** (this is
   already the repo-hygiene rule) — the review page is source, not an image.

   ## Observation Steps
   [If the segment's final step is an observation step, include this section:]
   The final step in this segment ("[step description]") is an observation step
   that requires the user to manually verify something. Implement all prerequisites
   for the observation (add logging code, configure output, etc.) but do NOT mark
   the observation as verified — user verification happens outside this agent.

   **Observation provenance.** A passing observation whose provenance you haven't
   verified is not evidence. Assert the working tree hasn't drifted immediately
   before implementing prerequisites and immediately before reporting: run
   `git rev-parse --abbrev-ref HEAD` (must equal the task branch) and
   `git rev-parse HEAD` (record it; must be unchanged). If either differs, the tree
   switched underneath you — report the drift instead of a result.

   **Dev-server rule.** If you start a long-running server, record the SHA it was
   started at (`git rev-parse HEAD`). A branch switch invalidates it. Before drawing
   **any** conclusion from that server's behavior, re-check the SHA. If it changed,
   the server is serving stale code — restart it before trusting anything it says.

   ## Assumptions to Track

   As you work, watch for low-confidence decisions and write them into the task file's `## Assumptions > Discovered during execution` section. Append a bullet for each, tagged `- [high]` or `- [low]`:

   Low-confidence triggers (write `- [low]`):
   - You picked between 2+ plausible implementations
   - You guessed at an API/field/data shape that wasn't documented in the task
   - You made a UX call the task didn't specify
   - You made a scope call (full fix vs. workaround, refactor scope, etc.)
   - You used a library/pattern not already present in the project

   High-confidence note (write `- [high]`):
   - You made a clear pattern-match decision worth documenting (existing precedent in the codebase, single plausible path)

   Format: `- [high|low] [what you decided]. **Why:** [reasoning]`

   Write these BEFORE returning your structured response. The reviewer will see them at the top of `/plan-review NNN` output.
   ```

11.5. **Finish handling (route-agnostic — BOTH routes converge here)**

   **Reached from EITHER route.** The build-skill route arrives here after its last unit (and its review page). The plan-executor route arrives here after its last segment (Step 11b, item 9). A mixed task arrives once, after both. Do NOT skip this step because des-build returned, or because it printed its own `🟢 BUILT` / `🔵 VERIFIED` / `🔵 CODE-ONLY CHECK` marker. des-build builds a component. It does not commit the work, set the task status, or summarize the task. That is this step's job.

   **Finish preflight (verify ALL of these before printing the marker):**
   - [ ] Every in-scope How step is checked `- [x]` (build units are ticked per unit in Step 11; plan-executor steps in Step 11b item 5).
   - [ ] `## Changes` is not the `_To be filled during execution_` placeholder. It names what was built or changed and the files touched.
   - [ ] `## Assumptions > Discovered during execution` is filled, or holds an explicit `- none` bullet. It is never left as the placeholder.
   - [ ] The state file `.plans/state/NNN-state.md` is updated: build units, segments, decisions, observations. Step 11a always creates it, so this check is unconditional.
   - [ ] If `worktree_mode` OR `yolo_mode`: the worktree's changes are committed (11.5c). The branch has ≥1 commit beyond its base, OR the state file and `## Changes` explicitly record `no changes`.
   - [ ] Status is set per the rules below: `review` on the worktree/yolo path, left `in-progress` on the non-worktree path.
   - [ ] The summary block and the end-of-action marker are printed as the final lines.

   If any box is unchecked, complete it before finishing. A build-route task that reaches here with unmarked checkboxes, a placeholder `## Changes`, an uncommitted branch, or status still `in-progress` is the exact failure this step exists to prevent.

   **a. Visual-comparison stage** (runs AFTER the last How step — every build unit and every segment — and BEFORE the finish steps 11.5b/11.5c)

   **When this stage runs:** only when `build_route` is set (a des-build-routed task) OR the task otherwise names one or more Figma frames AND a throwaway review page was created (the build route's review-page bullet in Step 11, or the `## Review Page` section of the 11c template). If neither holds, this stage is a **no-op** — skip it silently and proceed to 11.5b/11.5c exactly as before (fully backwards compatible).

   This is the *real, measured* verification — the point at which the rendered page is compared to Figma. It replaces the false confidence of a build-time code-only `verify` (which is why Step 11's build-unit route no longer appends `verify`). The measured comparison is performed by **re-invoking des-build with the review-page URL** (`/des-build <unit> verify <url>`) via the **Skill tool** — des-build owns the Figma MCP tools and the measured-comparison procedure (Step 8a); the orchestrator owns only Playwright and the Skill tool, and never calls the Figma MCP directly (see the **Figma MCP access belongs to des-build** contract in `CLAUDE.md`).

   **ROUTE GUARD (same discipline as the build-skill route):** re-invoking des-build requires the Skill tool. If it is unavailable, do NOT measure the page yourself with a partial toolset and do NOT report the stage as passed — record `Visual comparison NOT run: Skill tool unavailable to re-invoke des-build` loudly in the output AND in `## Changes`, then proceed to finish.

   Steps:

   1. **Determine the dev-server port and command — first source wins.** The port is always per-task, `port = base + <task number>` (e.g. base `3000` + task `7` → `3007`), so concurrent worktrees never collide. Resolve `base` and the start command in this order:
      1. **`.plans/SKILL_NOTES.md`** — a dev-server note in the `## plan-execute` or `## all` section applied at Step 1.5 (e.g. `- Dev server: PORT=<4000 + task number> pnpm dev`). This is the recommended place to record the convention.
      2. **The project's `AGENTS.md` and/or `CLAUDE.md`** — many projects document `PORT=<base + task number> yarn dev`.
      3. **Default** — base `3000`, and the project's `dev` script run with the package manager its lockfile indicates (`yarn.lock` → `yarn dev`, `pnpm-lock.yaml` → `pnpm dev`, else `npm run dev`). Print one line saying the default was used, e.g. `Dev server: no port convention found — defaulting to PORT=3007 (base 3000 + task 7). Record the convention in .plans/SKILL_NOTES.md to override.`
      - If the project has no `dev` script and no documented start command, record `Visual comparison NOT run: no dev-server start command found` in the output AND in `## Changes`, and proceed to finish.
      - A note giving a **fixed** port (e.g. "runs on port 4000") is read as the base, not the literal port. The `+ task number` offset still applies.
   2. **Start the dev server** in the worktree on that port, in the background, and record the SHA it was started at (`git rev-parse HEAD`) per the Dev-server rule. `browser_wait_for` / poll until `/review/<slug>` returns **200**. `<slug>` is the review-page slug defined in Step 11's build route: the task filename stem minus its `NNN-` prefix, unless the project's conventions dictate otherwise.
      - **If the dev server won't start or `/review/<slug>` does not return 200, that is a FAILED stage.** Record `Visual comparison NOT run: dev server did not start` or `... review page returned <code>, not 200` loudly in the output AND in `## Changes`. **Do NOT fall back to a code-only comparison.** Stop the server (if it started) and proceed to finish.
   3. **For each named Figma frame** the task references (desktop, mobile, and variant states such as grid/list or open/closed):
      - Re-invoke des-build via the Skill tool: `skill: "des-build"`, `args: "<unit> verify http://localhost:<port>/review/<slug>"`. des-build performs the measured comparison (Step 8a): it takes the Figma screenshot + `get_design_context`, resizes the Playwright viewport to the frame width, sets up the variant state, and measures the page with `getComputedStyle` / `getBoundingClientRect`. **It checks the `html` font-size against the design system first.** It judges the two screenshots for *structure* and does **not** compute an automatic pixel-diff score.
      - The orchestrator's cwd is already the worktree (Step 7e), so des-build measures the correct checkout.
   4. **Fix, then re-measure, at most 2×.** Turn each real difference into a specific fix (property, Figma value, rendered value, file) and either spawn a `plan-executor` sub-agent (`model: [executor_model]` from Step 9) to apply it or re-invoke des-build with the URL. Then re-measure. Stop after the 2nd fix round regardless.
   5. **Record a comparison table in the task's `## Changes` section** — one row per checked element, columns: `element · property · Figma · rendered · status`, where status is `fixed`, `still differs`, or `accepted-as-assumption`. **Both fixed and still-differing rows appear.** Example:
      ```
      ### Visual comparison (Figma vs rendered)
      | Element | Property | Figma | Rendered | Status |
      |---|---|---|---|---|
      | Heading | font-size | 32px | 32px | fixed |
      | Filter bar | columns | 12 | 8 | still differs |
      | Search field | width | content | 320px | accepted-as-assumption |
      ```
   6. **Stop the dev server** unless the worktree is kept (`keep_mode` true) — a kept worktree stays reviewable, so leaving the server documented for `/plan-review` is fine, but by default stop it after measuring.

   **Guard rules (write and honor all of these):**
   - **If the Figma MCP OR the Playwright MCP is unavailable, write `Visual comparison NOT run: <reason>` LOUDLY in the output AND in `## Changes` — never skip quietly, and never report the stage as passed.** (des-build enforces the Figma half at its Step 1 preflight; the Playwright half is enforced here and in des-build Step 8a.)
   - **If the dev server won't start or the review page ≠ 200, report a FAILED stage — no code-only fallback.** A code comparison presented as a page comparison is exactly the silent degradation this stage exists to prevent.
   - **Differences under 1px attributable to sub-pixel rounding do NOT count.**
   - **When unattended (`worktree_mode` OR `yolo_mode` — which this stage always is, since it runs before the worktree finish), do NOT stop to ask.** Fix what is clearly wrong and list every remaining difference in the comparison table so it surfaces at review.
   - **Never save screenshots, images, or binary artifacts into the repo** — screenshots are for comparing only. The plan-executor already enforces this; the orchestrator must too. Only the comparison *table* (text) is written, and only into the task file's `## Changes`.

   **Observation provenance:** this stage takes a runtime observation (the measured page). Assert `git rev-parse --abbrev-ref HEAD` and `git rev-parse HEAD` immediately before and after; if HEAD moved, the measurement is **VOID** — discard it and re-run rather than recording a stale result.

   **b. Non-worktree finish**

   - **If `worktree_mode` is true OR `yolo_mode` is true:** go to 11.5c (worktree finish) and skip the rest of this sub-step. (yolo implies worktree transitively; listed explicitly so the review-status path is self-documenting.)
   - **Otherwise:** show completion summary.

     Before printing, read the task file's `## Verification` section. If it contains real content (not just the `_To be filled during elaboration_` placeholder), render each non-empty line as a `-` bullet under `**How to verify:**`. Cap at 4 bullets — if Verification is longer, pick the most concrete user-observable checks (prefer behavioral/UI checks the user can run now over abstract criteria). If Verification is empty/placeholder, use the single fallback bullet: `- Manually exercise the changes in this checkout`.

     Print EXACTLY this format:
     ```
     All segments complete for task #NNN

     Segments: N executed | Deviations: [count] (see state file)

     **How to verify:**
     [bullets from Verification section, or fallback]

     **Next:** /plan-complete NNN
     ```
     End-of-action marker (final line): `🟢 EXECUTED · Task #NNN → Next: /plan-complete NNN`
     (If execution paused mid-task awaiting user input rather than finishing, emit `⏸️ PAUSED · Task #NNN → Next: /plan-execute NNN to resume` instead.)
   - Keep state file for reference (don't delete)

   **c. Worktree finish** (only if `worktree_mode` is true OR `yolo_mode` is true — runs after 11.5a, whichever route ran)

   **Single-repo path** (when `multi_repo_mode` is false):

   1. Commit any uncommitted changes in worktree:
      ```bash
      cd [worktree-path] && git add -A && git status --porcelain
      ```
      If there are uncommitted changes:
      ```bash
      cd [worktree-path] && git commit -m "plan: complete work on task #NNN - [title]"
      ```
      If there are none, and the branch has no commits beyond its base, record `no changes` in the state file and in `## Changes` (the finish preflight accepts that instead of a commit).

      **Stale `index.lock` recovery (applies to every worktree commit in this step).** An interrupted earlier run can leave a stale lock behind. If `git commit` fails because `index.lock` exists:
      1. Check that no git process is running for this repo (e.g. `pgrep -x git`, or `pgrep -fl git` and confirm none targets this checkout). If one might be active, do NOT touch the lock — wait and retry, or report it.
      2. Locate the lock through the repo's git dir, never by assuming `.git/index.lock`. Inside a worktree it lives under `.git/worktrees/<name>/`:
         ```bash
         rm -f "$(git -C [worktree-path] rev-parse --git-dir)/index.lock"
         ```
      3. Retry the commit ONCE. If it fails again, stop and report it. Never loop.
   2. Set task status to `review` (NOT `completed`, NOT `in-progress`). The task file STAYS in `.plans/pending/` — do NOT move it to `.plans/completed/`. Only `/plan-complete` sets `completed` and moves the file. (See Execution Contract.)

   **Teardown gate (depends on `keep_mode`):**

   - **If `keep_mode` is FALSE (default — behavior unchanged):**
     3. Return to project root: `cd [project-root]`
     4. Remove worktree with the canonical teardown sequence, where `[worktree-root]` is from step 7e (`node ~/.claude/plans-cc/plans-git.js worktree-path NNN-slug`; `.worktrees/NNN-slug` when the project root is the git toplevel):
        ```bash
        git worktree remove [worktree-root] || git worktree remove --force [worktree-root]
        test ! -e [worktree-root] || echo "WARNING: [worktree-root] still exists — a process may hold it open"
        git worktree prune
        ```
     5. Remove `**Worktree:**` line from task file (branch metadata stays)
   - **If `keep_mode` is TRUE — PRESERVE the worktree:**
     3. **Skip `git worktree remove`** — the worktree stays on disk.
     4. **Keep the `**Worktree:**` line** on the task file (it is the live signal `/plan-review` and other lifecycle skills read to review inside the worktree, enabling parallel review). Branch metadata also stays.
     5. Teardown of this kept worktree is deferred to `/plan-complete` (after merge).

   **Invariant after this step:** The task's commits live on branch `[branch-name]` in the main repository's `.git` — `git worktree add` only created a separate checkout, so the branch and its commits persist regardless of whether the worktree is removed. **When `keep_mode` is FALSE:** the worktree is gone and you are in the main project directory (`[project-root]`); subsequent commands (`/plan-review`, `/plan-complete`) operate on this branch from there — do NOT `cd` back into `.worktrees/NNN-slug` (it no longer exists) and do NOT assume the work needs to be "brought back" from anywhere. **When `keep_mode` is TRUE:** the worktree still exists and the task retains its `**Worktree:**` field; you remain in the worktree-aware state and downstream skills review *inside* that worktree rather than checking the branch out into main.
   6. Skip steps 12-14 (testing/feedback loop) — worktree workflow defers this to `/plan-review`. This skip applies equally when `yolo_mode` is true (which always implies `worktree_mode`).
   7. Show worktree completion summary.

      Before printing, read the task file's `## Verification` section. If it contains real content (not just the `_To be filled during elaboration_` placeholder), render each non-empty line as a `-` bullet under `**How to verify:**`. Cap at 4 bullets — if Verification is longer, pick the most concrete user-observable checks (prefer behavioral/UI checks the user can run now over abstract criteria). If Verification is empty/placeholder, use the single fallback bullet: `- Run /plan-review NNN and walk through the diff`.

      Print EXACTLY this format and STOP (the `Worktree:` line depends on `keep_mode` — see below):
      ```
      All segments complete for task #NNN (worktree mode)

      Branch: [branch-name] (ready for review)
      Worktree: cleaned up

      **How to verify:**
      [bullets from Verification section, or fallback]

      **Next:** /plan-review NNN
      ```
      **`Worktree:` line:** when `keep_mode` is FALSE, print `Worktree: cleaned up` as shown. When `keep_mode` is TRUE, print `Worktree: kept at [absolute-worktree-path] for parallel review` instead.
      **If `yolo_mode` is true,** insert one additional line BEFORE the `**How to verify:**` block (right after the `Worktree:` line):
      ```
      YOLO assumptions logged — see /plan-review NNN for low-confidence items.
      ```
      Then add the end-of-action marker as the final line:
      `🟢 EXECUTED · Task #NNN → Next: /plan-review NNN`
      **STOP after the marker line.** The branch lives in this repo; /plan-review NNN handles the rest from the main project directory — no manual merge/checkout needed.

   **Multi-repo path** (when `multi_repo_mode` is true):

   1. For each repo in `relevant_repos`:
      - Check for changes: `cd .worktrees/NNN-slug/[repo-name] && git status --porcelain`
      - If changes exist: `git add -A && git commit -m "plan: complete work on task #NNN - [title]"`
        - If the commit fails on `index.lock`, apply the **Stale `index.lock` recovery** from the single-repo path above to this repo, locating the lock with `git -C .worktrees/NNN-slug/[repo-name] rev-parse --git-dir`. Never remove it while a git process may be active.
      - Track which repos had changes in `repos_with_changes` list
   2. Return to parent directory

   **Teardown gate (depends on `keep_mode`):**

   - **If `keep_mode` is FALSE (default — behavior unchanged):**
     3. For each repo in `relevant_repos`, remove the per-repo worktree with the canonical teardown sequence. Address the repo with `git -C` rather than `cd`, so no command depends on a directory change persisting from the previous one:
        ```bash
        git -C [repo-name] worktree remove .worktrees/NNN-slug || git -C [repo-name] worktree remove --force .worktrees/NNN-slug
        test ! -e [repo-name]/.worktrees/NNN-slug || echo "WARNING: [repo-name]/.worktrees/NNN-slug still exists — a process may hold it open"
        git -C [repo-name] worktree prune
        ```
        - If repo had NO changes committed: clean up empty branch: `git branch -d [branch-name]`
     4. Remove the symlinked parent tree. Every per-repo worktree is gone, so `.worktrees/NNN-slug` now contains nothing but symlinks: the per-repo ones and `.plans` (dangling or not), plus any **live** `worktree_links` symlinks pointing at real directories under the project root.

        `rm -rf` never follows a symlink to a directory — it unlinks the link itself — so the targets are safe. But because live links are now present, do NOT weaken this to anything that dereferences (never add a trailing slash, never `rm -rf .worktrees/NNN-slug/*/`, never `find -L ... -delete`): a trailing slash on a symlink dereferences it and would delete the real `design-system/` at the project root.

        Strip the symlinks explicitly first, so the recursive delete only ever sees an empty directory:
        ```bash
        find .worktrees/NNN-slug -maxdepth 1 -type l -delete
        rm -rf .worktrees/NNN-slug
        ```
        - If `.worktrees/` is now empty, remove it too: `rmdir .worktrees 2>/dev/null`
   - **If `keep_mode` is TRUE — PRESERVE the worktree tree:**
     3. **Skip the per-repo `git worktree remove`** for every repo in `relevant_repos` — each per-repo worktree stays on disk.
     4. **Skip `rm -rf .worktrees/NNN-slug`** (and the `rmdir .worktrees`) — preserve the whole symlinked parent `.worktrees/NNN-slug/` tree intact, including the per-repo symlinks and the `.plans` symlink.
     5. Teardown of this kept worktree tree is deferred to `/plan-complete` (after merge).

   **Invariant after this step:** For each repo in `relevant_repos`, the task's commits live on branch `[branch-name]` inside that repo's `.git` — they persist regardless of whether the worktree is removed. **When `keep_mode` is FALSE:** the `.worktrees/NNN-slug/` tree has been fully removed and you are back in the parent project directory; all subsequent commands run from the main project directory against those per-repo branches — do NOT assume work needs to be moved out of the (now-deleted) worktree. **When `keep_mode` is TRUE:** the `.worktrees/NNN-slug/` tree (and each per-repo worktree) still exists and the task retains its `**Worktree:**` and `**Repos:**` fields; downstream skills review *inside* that worktree tree rather than checking the branches out into main.

   5. Set task status to `review` (NOT `completed`, NOT `in-progress`). The task file STAYS in `.plans/pending/` — do NOT move it to `.plans/completed/`. Only `/plan-complete` sets `completed` and moves the file. (See Execution Contract.)
   6. **When `keep_mode` is FALSE:** remove the `**Worktree:**` line from the task file. **Keep the `**Repos:**` line** — it records which sub-repos this task touched and is now consumed by `/plan-review` (the review-concurrency guard plus per-repo checkout/rebase/diff) and `/plan-pause` (per-repo branch unwind). Branch metadata also stays. **When `keep_mode` is TRUE:** keep BOTH the `**Worktree:**` line (the live signal for in-worktree review) and the `**Repos:**` line; branch metadata also stays.
   7. Skip steps 12-14 (testing/feedback loop) — worktree workflow defers this to `/plan-review`. This skip applies equally when `yolo_mode` is true (which always implies `worktree_mode`).
   8. Show worktree completion summary.

      Before printing, read the task file's `## Verification` section. If it contains real content (not just the `_To be filled during elaboration_` placeholder), render each non-empty line as a `-` bullet under `**How to verify:**`. Cap at 4 bullets — if Verification is longer, pick the most concrete user-observable checks (prefer behavioral/UI checks the user can run now over abstract criteria). If Verification is empty/placeholder, use the single fallback bullet: `- Run /plan-review NNN and walk through the diff`.

      Print EXACTLY this format and STOP (the `Worktree:` line depends on `keep_mode` — see below):
      ```
      All segments complete for task #NNN (worktree mode)

      Branch: [branch-name] (ready for review)
      Repos with changes: [repos_with_changes list, or "none"]
      Worktree: cleaned up

      **How to verify:**
      [bullets from Verification section, or fallback]

      **Next:** /plan-review NNN
      ```
      **`Worktree:` line:** when `keep_mode` is FALSE, print `Worktree: cleaned up` as shown. When `keep_mode` is TRUE, print `Worktree: kept at [absolute-path-to-.worktrees/NNN-slug] for parallel review` instead.
      **If `yolo_mode` is true,** insert one additional line BEFORE the `**How to verify:**` block (right after the `Worktree:` line):
      ```
      YOLO assumptions logged — see /plan-review NNN for low-confidence items.
      ```
      Then add the end-of-action marker as the final line:
      `🟢 EXECUTED · Task #NNN → Next: /plan-review NNN`
      **STOP after the marker line.** The branch lives in each affected repo; /plan-review NNN handles the rest from the main project directory — no manual merge/checkout needed.

12. **Run ONLY targeted tests before pausing**
    **CRITICAL: Never run the full test suite. Only run specific test files for code you changed.**
    If a test suite exists, run **only** the tests directly related to your changes:
    - Run focused/scoped tests for the specific files you modified
      - RSpec: `rspec spec/models/user_spec.rb` (not `rspec` or `rspec spec/`)
      - Jest: `npm test -- user.test.js` (not `npm test`)
      - pytest: `pytest tests/test_user.py` (not `pytest`)
    - **NEVER run the full test suite** — that's slow and the user's responsibility
    - If tests fail, either fix them or note the failures in the status

13. **Resolve issues** (if `has_issues = true` and all How steps complete)

    After completing all How steps, if there are unresolved issues from manual testing, resolve them before finishing.

    **IMPORTANT: Use plan-executor agent for ALL issue fixes — never fix issues directly.**

    ```
    ## Resolving Issues

    All implementation steps complete. Now resolving X reported issue(s).
    ```

    **For each unchecked issue (`- [ ]`) in the Issues section:**

    Spawn a plan-executor sub-agent with `model: [executor_model]` (from step 9):
    ```markdown
    Fix an issue reported during testing.

    ## Task Context
    **ID:** #NNN
    **Title:** [Title]

    ## Project Context
    [Abbreviated CONTEXT.md content]

    ## Code Comment Policy
    [If plan_comments_off, include this section:]
    NEVER write code comments that reference the plan, task number, task title, or
    step numbers (e.g. `// Task #012 Step 3`, `# Step 2: ...`, `/* per task #026 */`).
    This project does not keep plan files in the repo, so such references are
    meaningless to readers. Write only comments that explain the code itself.

    ## Issue to Fix
    [Issue description from the Issues section]

    ## Instructions
    1. Investigate: Search codebase, understand the reported behavior, identify cause
    2. Fix: Implement the fix, follow TDD if test suite exists
    3. Report: Describe what was changed and why
    ```

    After sub-agent completes:
    - Mark issue resolved: `- [ ]` → `- [x]`
    - Update Changes section with what was modified
    - Write updated task file
    - Report: `Resolved: [issue description]. Remaining issues: N`

    After all issues resolved:
    ```
    All issues resolved. Task ready for completion.
    Run `/plan-complete NNN` to finalize.
    ```

14. **Enter testing/feedback mode** (when all How steps complete)

    After completing all How steps (and resolving any existing issues from step 13), enter an interactive feedback mode for user testing:

    ```
    All implementation steps complete for task #NNN.

    Please test the changes. Describe any issues you find and I'll
    investigate and fix them immediately.

    When everything works, run `/plan-complete NNN` to finalize.
    ```

    **When user describes a problem:**

    a. **Recognize issue language**
       Look for indicators that the user is reporting a problem:
       - Problem words: "doesn't", "won't", "can't", "broken", "bug", "issue", "problem", "fail", "error", "wrong", "not working"
       - Negative observations: "still shows", "should be", "expected", "instead of"
       - Test context clues: "when I try", "if I click", "on mobile", "in Safari"

    b. **Auto-capture to Issues section**
       - Extract a concise issue description from user message
       - Add to task file's Issues section: `- [ ] [description]`
       - If Issues section doesn't exist, create it after the How section
       - Confirm briefly: "Issue captured: [description]"

    c. **Investigate and resolve using plan-executor agent**
       **IMPORTANT: Use plan-executor agent for ALL fixes — never fix issues directly.**

       Spawn a plan-executor sub-agent with `model: [executor_model]` (same as step 13):
       ```markdown
       Fix an issue reported during testing.

       ## Task Context
       **ID:** #NNN
       **Title:** [Title]

       ## Project Context
       [Abbreviated CONTEXT.md content]

       ## Code Comment Policy
       [If plan_comments_off, include this section:]
       NEVER write code comments that reference the plan, task number, task title, or
       step numbers (e.g. `// Task #012 Step 3`, `# Step 2: ...`, `/* per task #026 */`).
       This project does not keep plan files in the repo, so such references are
       meaningless to readers. Write only comments that explain the code itself.

       ## Issue to Fix
       [Issue description]

       ## Instructions
       1. Investigate: Search codebase, understand the reported behavior, identify cause
       2. Fix: Implement the fix, follow TDD if test suite exists
       3. Report: Describe what was changed and why
       ```

       After sub-agent completes:
       - Mark resolved: `- [x] [description]`
       - Update Changes section
       - Write updated task file

    d. **Continue feedback loop**

       **In multi-task mode (more tasks remain in batch):**
       ```
       Fixed: [issue description]

       Any other issues, or ready to move to next task?
       ```
       - Recognize "next", "continue", "move on" as signals to proceed to next task
       - Recognize "stop" as signal to end the batch early (show summary)
       - On "next": add to `executed_tasks`, continue loop

       **In single-task mode (or final task in batch):**
       ```
       Fixed: [issue description]

       Any other issues, or ready to complete?
       ```

    **When user indicates ready:**
    - Positive signals: "looks good", "works now", "ready", "done testing", "all good", "perfect", "that's it"
    - **In multi-task mode (more tasks remain):** also recognize "next", "continue", "move on" → add to `executed_tasks`, continue loop
    - **If user says "stop" during batch:** end batch early, show summary (step 16)
    - **In single-task mode (or final task):** "Great! Run `/plan-complete NNN` to finalize."

15. **Commit .plans/ changes** (after execution completes or pauses)
    - Commit via the shared helper (it resolves the project root and skips silently when not in a git repo, when `.plans` is gitignored, when `git_commits` is not `true`, or when nothing changed):
      ```bash
      node ~/.claude/plans-cc/plans-git.js commit "plan: update tracking for #NNN - [title]"
      ```
    - If `~/.claude/plans-cc/plans-git.js` does not exist: print `Warning: plans-git helper missing — run npx plans-cc to reinstall` and continue.
    - Surface any `Warning:` lines it prints, but never fail the skill.

16. **Periodic status** (when pausing mid-execution)

    When pausing before all steps complete, show:
    ```
    Progress on #NNN: X/Y steps complete

    Completed this session:
    - [x] Step that was finished
    - [x] Another step finished

    Remaining:
    - [ ] Step still to do
    - [ ] Another step

    Issues: [N unresolved] or [All resolved] or [None]

    Related tests: [All passing] or [X failing - details]

    Continue with `/plan-execute NNN` or complete with `/plan-complete NNN`
    ```

    **In multi-task mode:** also note remaining tasks in the batch:
    ```
    Batch progress: [X] of [N] tasks complete
    Remaining tasks in batch: #MMM, #PPP

    Continue with `/plan-execute MMM PPP` to resume remaining tasks.
    ```

17. **Display multi-task summary**

    Only shown when multiple tasks were processed. If only one task was processed, skip this step entirely.

    ```
    Execution Summary

    Executed (N of M):
    - #001 - Fix login timeout (5/5 steps)
    - #003 - Add dark mode (4/4 steps)

    [If any skipped:]
    Skipped (N):
    - #002 - Already completed
    - #999 - Not found

    Next: /plan-complete 1 3
    ```

    End-of-action marker (final line): `🟢 EXECUTED · N tasks → Next: /plan-complete <ids>`

## Edge Cases

- **Description instead of ID**: Auto-capture the task, auto-elaborate in skip mode, then execute
- **Description with branch keyword**: Auto-capture, auto-elaborate, then execute with git branch (e.g., `/plan-execute Fix login bug branch`)
- **No ID + one in-progress task**: Auto-select it
- **No ID + multiple in-progress**: List them and ask which to continue
- **No ID + no in-progress**: List elaborated/pending tasks and ask which to start
- **No tasks at all**: "No tasks available. Run `/plan-capture` to add one."
- **Task already completed**: "Task #NNN is already completed."
- **Task not found**: "Task #NNN not found. Run `/plan-list` to see available tasks."
- **Task not elaborated (pending)**: Offer to auto-elaborate inline instead of stopping
- **Auto-capture failure**: Print error and stop entirely
- **`--base` with an existing task ID**: Error and stop — the flag only sets `**Base:**` on a fresh auto-capture. Changing an existing task's base (which may already have a branch cut from somewhere else) is a deliberate edit to its header or a `/plan-discuss` decision, never a side effect of an execute invocation.
- **Auto-elaborate failure**: Print warning, continue — elaboration gate in step 7a handles it
- **Description that looks like numbers**: If ALL tokens are numeric, they're IDs. "42" is ID 042. "Fix bug 42" is a description.
- **Changes section already has content**: Build on it, don't overwrite
- **Test suite detected but task is pure refactor**: Still use TDD — run existing tests before and after each change to ensure no regressions
- **Test already exists for the functionality**: Skip RED phase, go straight to GREEN
- **Flaky or slow tests**: Run focused tests during development (`rspec spec/file_spec.rb:42`)
- **No test suite but task mentions testing**: Suggest setting up a test framework appropriate to the project
- **Multiple IDs with some invalid**: Skip invalid tasks with warning, continue executing valid ones
- **All IDs invalid**: Show error listing each invalid ID and reason
- **Duplicate IDs**: Deduplicate silently (e.g., "1 1 3" becomes IDs `001`, `003`)
- **Build-skill route is not self-terminating**: When a task has a `**Build:**` header and `/plan-execute` routes to des-build, des-build prints its OWN marker (`🟢 BUILT · …`, `🔵 VERIFIED · …`, or `🔵 CODE-ONLY CHECK · …`). That marker ends **des-build**, NOT the plan-execute task. plan-execute still owns the commit, the status (`review` on the worktree path), the summary, and its own `🟢 EXECUTED` marker (Step 11.5). Never adopt des-build's marker as the task's terminal. Always continue to Step 11.5.
- **Stale `index.lock` on worktree commit**: If a worktree commit in Step 11.5c fails on `index.lock` and no git process is running for that repo, remove the stale lock found via `"$(git -C <dir> rev-parse --git-dir)/index.lock"` (inside a worktree that is under `.git/worktrees/<name>/`, not `.git/index.lock`) and retry the commit ONCE. Never remove it while a git process may be active. See 11.5c.
- **Worktree mode**: Creates branch + worktree, executes in isolation, sets status to `review` on completion
- **Worktree mode with multiple tasks**: Each task gets its own worktree; worktrees are cleaned up individually after each task completes
- **Already in a worktree**: Warns and falls back to normal branch mode
- **Worktree resume with stale path**: Removes stale `**Worktree:**` metadata, continues in current directory
- **Review status resume**: Asks user whether to use current directory or new worktree
- **Branch mode with multiple tasks**: Each task gets its own branch created from current HEAD
- **Blocker in multi-task**: Ask user whether to stop all or skip and continue to next task
- **Mixed statuses in multi-task**: Each task follows its own path independently
- **User says "stop" during testing/feedback in multi-task**: End batch early, show summary
- **Resuming segmented execution**: Load state file, skip completed segments, continue from where left off
- **Sub-agent reports blocker**: Stop, show user, ask for guidance before continuing
- **User message is ambiguous (question vs issue)**: If unclear whether user is reporting an issue or asking a question, treat as question and respond normally. Only auto-capture clear problem reports.
- **User reports multiple issues at once**: Capture each as a separate issue item, then investigate and resolve them one by one
- **Issue is unrelated to current task**: Still capture it but note it may need a separate task. Suggest `/plan-capture` for unrelated issues.
- **User provides fix suggestion with issue**: Capture the issue, consider the suggestion during investigation, implement the best solution
- **Observation step is first in remaining steps**: Include 1-2 preceding non-observation steps in the segment if available, or create a single-step segment
- **Multiple consecutive observation steps**: Each observation step ends its own segment — this may create several small segments, which is correct
- **User repeatedly says "Something's wrong"**: After 2 failed fix attempts, suggest manual investigation or `/plan-issue` and continue to the next segment
- **"Skip" for CI/non-interactive contexts**: The Skip option allows users in non-interactive or CI environments to bypass observation steps without blocking execution
- **Temptation to run full suite "just to be safe"**: Don't. Run only targeted tests for files you changed. If you're unsure which test files are relevant, run none rather than the full suite.
- **Step filter with all steps already complete**: "All filtered steps are already complete. Nothing to execute."
- **Step filter out of range**: "Step N is out of range (task has M steps)."
- **Step filter with no matching topic**: "No steps matching '[topic]' found in task #NNN."
- **Step filter with auto-capture description**: Ambiguous — discard filter, treat as description (auto-capture wins)
- **Step filter with multiple task IDs**: The same filter applies to each task independently (e.g., `/plan-execute 1 3 steps 2-4` runs steps 2-4 of task 1, then steps 2-4 of task 3)
- **Step filter "next batch" with no unchecked steps**: "All steps are already complete. Nothing to execute."
- **Step filter on pending (un-elaborated) task**: Filter is applied after auto-elaboration completes — the How steps must exist first
- **Step filter skips steps with dependencies**: Steps are executed as requested — the user is responsible for ensuring earlier steps are complete or unnecessary. Show a note: "Note: Skipping steps [list] — ensure their work is already done."
- **Multi-repo detected**: Parent directory is not a git repo but contains sub-repos — creates per-repo worktrees with a unified parent directory that mirrors the original layout
- **No matching sub-repos in task**: If task file paths don't match any sub-repo names, asks user which repos are relevant via `AskUserQuestion`
- **Some repos have no changes after execution**: Only commits where changes exist; deletes empty branches in repos with no changes
- **Single relevant repo in multi-repo mode**: Still uses parent-level worktree directory for consistency (unified layout is maintained)
- **Mixed git/non-git subdirs**: Non-git directories are symlinked as-is into the worktree directory; only git repos get actual worktrees
- **Trello fetch fails (auth, private board, deleted card)**: Print `YOLO bailing to interactive: Trello fetch failed ([error]). Run /plan-capture manually.`, unset `yolo_mode` (and the implied `worktree_mode` / `branch_mode` it set), and stop. If `yolo_mode` was not set, just print a warning and pass the raw `$ARGUMENTS` through to plan-capture as-is.
- **Empty Trello description**: Print `YOLO bailing to interactive: Trello card has no description. Run /plan-capture manually.`, unset yolo flags, and stop (same shape as the fetch-failure bail). If `yolo_mode` was not set, warn and pass raw description through.
- **Research sub-agent reports zero relevant files in yolo mode**: Executing on a plan that can't find relevant code is a footgun. Bail out of autonomous mode: unset `yolo_mode`, fall back to interactive elaboration, and prompt the user for guidance on where the relevant code lives.
- **`yolo` keyword with no external content**: `/plan-execute "Fix bug" yolo` is valid. Skips step 2.5 external-content normalization (no URL/dump detected) and runs the autonomous flow on user-authored text. No bail.
- **`yolo` keyword with existing task ID**: `/plan-execute 5 yolo` is valid. Skips step 2.5 entirely (input is a task ID, not external content) and runs autonomous execution on the existing task. No bail.
- **`discuss` only fires with auto-capture**: The clarifying gate (step 3) runs ONLY when `auto_capture` is true — i.e. a fresh description was given (v1 scope). `discuss` with an existing task id (`/plan-execute 5 discuss`) does NOT trigger the gate; the flag is effectively a no-op. Point the user to the standalone `/plan-discuss 5` to discuss an existing task.
- **`yolo discuss`**: Valid and intentional. The clarifying gate runs FIRST (open-ended, turn-by-turn, until the user says "go"/"done"/"proceed"), THEN the full autonomous yolo pipeline proceeds unchanged (worktree created at step 7e, deferred observations, ending in `review` at Step 11.5). This is the one sanctioned pause before autonomy — `yolo discuss` is intentionally NOT fully unattended. See Execution Contract #4.
- **`discuss` composes with `branch` / `worktree`**: `/plan-execute Fix bug branch discuss` and `/plan-execute Fix bug worktree discuss` both run the gate after auto-capture, then carry the agreed direction into auto-elaborate, then execute with the requested branch/worktree mode. Keyword order does not matter.
