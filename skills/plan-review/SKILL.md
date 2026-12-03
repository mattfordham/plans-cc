---
name: plan-review
disable-model-invocation: true
argument-hint: "<id> [worktree]"
allowed-tools:
  - Read
  - Write
  - Edit
  - Bash
  - Glob
  - Grep
  - Agent
  - AskUserQuestion
description: Review a task's changes — checkout branch, walk through deferred observations, and show diff summary
---

# plan-review

Review a task that has completed execution (typically via worktree workflow). **Where it runs depends on whether the execution worktree was kept.** For most tasks the execution worktree was already removed by `/plan-execute` and the task's commits live on a branch in this repository (worktrees share `.git` with the main repo, so the branch survives worktree removal); in that case this skill checks out that branch in the **main project directory** and displays a summary of changes. For a task executed with the `keep` keyword, the worktree survives and the task carries a live `**Worktree:**` field — in that case `/plan-review` `cd`s **into that worktree** and reviews in place (the branch is already checked out there), which is what lets multiple single-repo tasks be reviewed concurrently. Either way the user gets a summary of changes to inspect and test manually.

**Optional `worktree` keyword (opt-in, at-review-time worktree isolation).** Passing the `worktree` keyword (`/plan-review NNN worktree`) requests that the review run inside its own worktree even when the task was *not* executed with `keep`. Its behavior:

- **The project can turn the flag on for every review** via the optional `execution` config key (`"worktree": "default"` or `"required"` — see step 2 and the **Execution defaults** contract in `CLAUDE.md`); `no-worktree` opts a single review out under `"default"`.
- **With no flag (the default): behavior is byte-for-byte as it is today.** A kept worktree is still reviewed in place via its live `**Worktree:**` field; a plain task is still checked out in the main project directory. Nothing changes unless the keyword is present.
- **Flag passed, task already has a live `**Worktree:**` field: silent no-op.** The existing field already drives in-worktree review (step 3.5), so there is nothing to create — the flag simply has no additional effect.
- **Flag passed, task has NO live worktree: a worktree is CREATED** (new step 3.4) so the task can be reviewed in isolation, concurrently with other in-progress or in-review work — without re-running execution and without occupying the shared main checkout. This is a second, at-review-time path to the same concurrent-review state that executing with `keep` produces.

## Arguments

- `$ARGUMENTS`: Task ID (e.g., "1", "01", or "001"), optionally followed by the `worktree` or `no-worktree` keyword.

- **No-worktree keyword detection** (first, because it contains the word `worktree`). Set `no_worktree = true` if `$ARGUMENTS` contains `no-worktree` or `no worktree` (case-insensitive), and strip it. It only matters under the **Execution defaults** below. Combined with `worktree`, error `no-worktree conflicts with worktree — pick one.` and stop.
- **Worktree keyword detection.** Set `review_worktree_flag = true` if `$ARGUMENTS` contains any of (case-insensitive): `worktree`, `use worktree`, `with worktree` — reusing plan-execute's exact keyword vocabulary for consistency (see plan-execute Arguments "Worktree keyword detection"). **Strip the matched keyword from `$ARGUMENTS` before the ID parse**, so the remaining tokens are just the (optional) task ID. Default `review_worktree_flag = false` when no keyword is present. The ID parse (and the no-ID auto-select case) in step 2 runs on the stripped `$ARGUMENTS`, so `/plan-review worktree` (no ID) still auto-selects, and `/plan-review 5 worktree` resolves to task 5.

## Steps

1. **Verify initialization**
   - Resolve the project root per the **Project-root discovery** contract in `CLAUDE.md`: ascend from cwd to the nearest ancestor containing `.plans/config.json`, then `cd` there. Do NOT skip this.
   - If no root is found, error: "Not initialized. Run `/plan-init` first."

1.5. **Apply per-project skill notes** (see **Per-project skill notes** in `CLAUDE.md`)
   - Optional-read with a silent default, exactly like `models` / `plan_comments`: read `.plans/SKILL_NOTES.md` if it exists. **If the file is missing or empty, do nothing and print nothing — this is today's behavior, byte-identical.**
   - When present, apply the `## all` section plus this skill's own `## plan-review` section (ignore every other `## <skill-name>` section). Treat each note as an instruction that adjusts how the steps below run.
   - **Priority order: the task file's own instructions > SKILL_NOTES > this skill's defaults.** A note may add steps or change a default; it can **never** turn off a hard-failure / safety rule (e.g. the `.plans`-protection checkout guard, or the review-concurrency guard).
   - Print exactly one line naming how many notes were applied: `Skill notes: applied <n> note(s) from .plans/SKILL_NOTES.md` (count the applicable bullets across `## all` + `## plan-review`). Print nothing when the file is absent or empty.

2. **Parse and resolve task ID**
   - **First, detect and strip the worktree keyword** (see the Arguments section): set `review_worktree_flag = true` if `$ARGUMENTS` contains any of (case-insensitive) `worktree`, `use worktree`, `with worktree`, then **remove the matched keyword from `$ARGUMENTS`**. Default `false`. Do this BEFORE the ID parse below so the ID resolution (and the no-ID auto-select case) operates on the stripped argument string. (Detect and strip `no-worktree` before this — see the Arguments section.)
   - **Apply the Execution defaults** (see the **Execution defaults** contract in `CLAUDE.md`): run `node ~/.claude/plans-cc/plans-git.js execution-config`. **`worktree: off` (the key is absent, or the helper is missing) ⇒ change nothing — today's behavior exactly.** Otherwise:
     - `worktree: default` — unless `no_worktree` is set, set `review_worktree_flag = true`.
     - `worktree: required` — set `review_worktree_flag = true`. If `no_worktree` is set, error `This project requires worktree execution (execution.worktree = "required" in .plans/config.json); reviewing in the main checkout is not allowed.` and stop.
     - `worktree: pinned` — the project reviews in its ONE pinned worktree (see the **Pinned worktree** contract in `CLAUDE.md`). `no_worktree` and the `worktree` keyword are both errors here (`This project reviews in its pinned worktree (execution.worktree = "pinned").`). If the task's live `**Worktree:**` field already names the pinned workdir (the `pinned_workdir:` line), review there in place as for any kept worktree. Otherwise claim it: `node ~/.claude/plans-cc/plans-git.js pinned-claim NNN-slug --branch [the task's **Branch:**] --target [target]` (`target` per the **Resolve target branch** contract). On `Error: …` relay it and STOP with `🔴 BLOCKED · Task #NNN — pinned worktree busy`. On `OK: …` set the task's `**Worktree:**` field to the printed workdir, then continue exactly as for a kept worktree (step 3.5 reviews in place; step 3.4 never runs). Do NOT set `review_worktree_flag`.
     - `review: pinned` (printed alongside `worktree: default`/`required`) — tasks execute in parallel in their own worktrees but are reviewed one at a time in the pinned worktree (see the **Pinned worktree** contract in `CLAUDE.md`). It takes precedence over the `worktree: default`/`required` bullets above for review. `no_worktree` and the `worktree` keyword are errors here (`This project reviews in its pinned worktree (execution.review = "pinned").`). Then:
       1. If the task's live `**Worktree:**` field already names the pinned workdir (`pinned_workdir:`), review there in place, as for any kept worktree.
       2. If it names a different worktree that still exists (e.g. one kept by an older run): commit any uncommitted changes there (`git -C [path] add -A && git -C [path] commit -m "wip: #NNN before review"`), then remove it with the canonical **Worktree hygiene** sequence on `git -C [path] rev-parse --show-toplevel`, and remove the `**Worktree:**` line. A path that no longer exists: just remove the line.
       3. Claim the pinned worktree: `node ~/.claude/plans-cc/plans-git.js pinned-claim NNN-slug --branch [the task's **Branch:**] --target [target]` (`target` per the **Resolve target branch** contract). On `Error: …` relay it, leave the status unchanged (`review` — the task stays queued for review), and STOP with `🔴 BLOCKED · Task #NNN — pinned worktree busy (queued for review)`. If the error names another holding task, add one line: `Finish or shelve #MMM first (/plan-complete MMM or /plan-backlog MMM), then re-run /plan-review NNN.`
       4. On `OK: …` set the task's `**Worktree:**` field to the printed workdir, then continue exactly as for a kept worktree (step 3.5 reviews in place; step 3.4 never runs). Do NOT set `review_worktree_flag`.
     - When this set the flag, print one line: `Execution defaults: reviewing in a worktree (from .plans/config.json)` (for `pinned` or `review: pinned`: `Execution defaults: reviewing in the pinned worktree [pinned_workdir]`).
     - The flag behaves exactly as if `worktree` had been typed: a kept worktree is still reviewed in place (step 3.5), and a task without one gets a review worktree (step 3.4) instead of a checkout in the main project directory. `keep` does not apply to review.
   - Accept flexible ID formats: "1", "01", "001"
   - Zero-pad to 3 digits for file lookup
   - Find task file in `.plans/pending/NNN-*.md`

   **If no `$ARGUMENTS`:**
   - Scan `.plans/pending/*.md` for tasks with `**Status:** review` or `**Status:** in-review`
   - If exactly one eligible task: auto-select it
   - If multiple eligible tasks: list them (tag each with its status — `review` = ready for review, `in-review` = resume) and ask which to review
   - If none found: check for in-progress tasks with `**Branch:**` field and list those
   - If nothing found at all: "No tasks ready for review. Run `/plan-execute <id>` to execute a task first."

3. **Validate task state**
   - Read the task file
   - Check Status field:
     - `review`: proceed — will transition to `in-review` in step 6.5 (entering review)
     - `in-review`: proceed (resuming review — status stays as-is)
     - `in-progress`: proceed (user may want to review mid-execution — do NOT change status)
     - `pending` or `elaborated`: "Task #NNN hasn't been started yet. Run `/plan-execute NNN` first."
     - `completed`: "Task #NNN is already completed."
     - Not found: "Task #NNN not found. Run `/plan-list` to see available tasks."
   - Remember the original status (`review`, `in-review`, or `in-progress`) — step 6.5 uses it.
   - Check for `**Branch:**` field:
     - If no branch: "Task #NNN has no branch. Nothing to review — the changes are in the current checkout."

3.4. **Create a review worktree if requested but absent** (only when `review_worktree_flag` is true)
   - This step runs ONLY when `review_worktree_flag` is true (the `worktree` keyword was passed — step 2) AND the task has no live `**Worktree:**` field. When `review_worktree_flag` is false, **skip this entire step** — behavior is byte-for-byte as today.
   - **Decide whether a worktree already exists (read the task's `**Worktree:**` field):**
     - **Field present AND its path exists on disk → silent no-op.** The task already has a live worktree; step 3.5 will `cd` into it and review in place. Do nothing here and fall through to step 3.5.
     - **Field present BUT the path no longer exists on disk (stale) → treat as absent.** Remove the stale `**Worktree:**` line from the task file, then create a fresh worktree below (the branch still lives in the repo's `.git`).
     - **No `**Worktree:**` field → create a worktree below.**
   - **Guard — a review worktree presupposes committed work to review; do NOT create a branch at review time:**
     - The task must have a `**Branch:**` field. If it has none, error consistently with step 3's branch-less message: "Task #NNN has no branch. Nothing to review — the changes are in the current checkout." Stop.
     - That branch must exist. Check `git branch --list [branch-name]`; if it returns nothing, error consistently with step 5's message: "Branch '[branch-name]' not found. It may have been deleted." Stop. (A missing branch means there is no committed work to review — never create it here.)
   - **Create the worktree by reference to plan-execute step 7e — do NOT duplicate its ~50 lines.** Determine single- vs multi-repo exactly as step 5 does: if the task carries a `**Repos:**` field OR its `**Branch:**` line has a `(multi-repo: A, B, ...)` parenthetical, take the multi-repo path; otherwise the single-repo path. Use `NNN-slug` = the task filename stem (e.g. `051-add-worktree-flag-to-plan-review`).
     - **Single-repo path:** follow **plan-execute step 7e single-repo** (`skills/plan-execute/SKILL.md`, the "Single-repo path" sub-steps 1–7, lines ~472–495) in full, with the ONE divergence called out below. That covers: the project-root / not-already-in-a-worktree checks, ensuring `.worktrees/` is in `.gitignore`, symlinking `.plans` into the worktree (per the *worktree `.plans` symlinks are unchanged* invariant in CLAUDE.md → **Plans storage mode**), symlinking the configured `worktree_links` entries (per the `worktree_links` contract in CLAUDE.md — **absent key ⇒ do nothing**; a missing entry is a one-line warning, never a failure), and running the configured `worktree_setup` command (step 5c, per the `worktree_setup` contract — **absent key ⇒ nothing runs**; a failure is a warning, never a stop).
     - **Multi-repo path** (task carries `**Repos:**` or a `(multi-repo: ...)` parenthetical): follow **plan-execute step 7e multi-repo** (`skills/plan-execute/SKILL.md`, the "Multi-repo path" sub-steps 1–7, lines ~496–529) in full — the parent-level `.worktrees/NNN-slug` directory, the per-repo worktree, the non-git-subdirectory symlinks, the `.plans` symlink, the `worktree_links` symlinks, the `worktree_setup` command, and the per-repo + parent `.gitignore` entries — with the same ONE divergence below, applied per repo.
   - **THE ONE DELIBERATE DIVERGENCE FROM plan-execute step 7e — read carefully:** execute *creates a fresh branch* with `git worktree add .worktrees/NNN-slug -b [branch-name] [target]`. Here the branch **already exists and holds the work being reviewed**, so check it out with **NO `-b` and NO `[target]`**:
     - **Single-repo:** `git worktree add [worktree-root] [branch-name]` — `[worktree-root]` is execute 7e's (the `worktree:` line of `plans-git.js worktree-layout NNN-slug`; `.worktrees/NNN-slug` when the project root is the git toplevel)
     - **Multi-repo (per repo):** `cd [repo] && git worktree add .worktrees/NNN-slug [branch-name]`

     Everything else in execute step 7e is followed verbatim — this checkout-existing-branch form is the only change, and the base-resolution / create-if-missing / `-b` machinery from execute 7e does NOT apply here.
   - **Run the `.plans`-protection safety guard BEFORE the worktree checkout** — the same guard step 5 runs before its `git checkout`: check `git ls-tree -r --name-only [branch-name] | grep -E '^\.plans($|/)'`; if it returns a match, **do not create the worktree** — stop and warn with step 5's committed-`.plans` message. A `git worktree add` of a branch that tracks a committed `.plans` entry would lay that entry down in the worktree exactly as a `git checkout` would, so the guard is mandatory here too. (Multi-repo: run the guard per repo before that repo's `git worktree add`, naming the repo in the warning.)
   - **Write the `**Worktree:**` field back to the task file — directly below the `**Branch:**` line — byte-identical to plan-execute step 7e's own `**Worktree:**` write, so every downstream step treats this exactly like a kept worktree:**
     - **Single-repo:** add the single line `**Worktree:** [absolute-worktree-path]` immediately below the `**Branch:**` line — byte-identical to plan-execute step 7e single-repo sub-step 6 (`**Worktree:** [absolute-worktree-path]`).
     - **Multi-repo:** add `**Worktree:** [absolute-path-to-.worktrees/NNN-slug]` immediately below the `**Branch:**` line and `**Repos:** [comma-separated repo names]` on the next line below the Worktree line — byte-identical to plan-execute step 7e multi-repo sub-step 6 (`**Worktree:** [absolute-worktree-path]` / `**Repos:** [comma-separated repo names]`). (If `**Repos:**` was parsed from an existing `(multi-repo: ...)` parenthetical rather than an existing field, write it now.)
   - Writing the field is the entire payoff — it is precisely what moves this task OUT of `MAIN` contention and lets `/plan-complete` tear the worktree down with no special-casing: step 3.5 will now see a present `**Worktree:**` field whose path exists and `cd` into it (`review_in_worktree = true`), step 3.6 will no longer assign this task the shared `MAIN` sentinel so it reviews concurrently, and `/plan-complete` tears this worktree down exactly as it does a `keep`-created one — none of those steps can tell a review-created worktree from a keep-created one.

3.5. **Resolve the review working directory — kept worktree if present, else the main repo**
   - **First, read the task file's `**Worktree:**` field.** This is the load-bearing signal: a task that was executed with the `keep` keyword carries a live `**Worktree:**` field naming its own checkout, and a kept worktree is the *expected* place to review (not an error).
     - **If a `**Worktree:**` field is present AND that path exists on disk:** `cd` into the worktree, set `review_in_worktree = true`, and **skip the rest of this step's "trapped in a worktree" check** — being inside the worktree is exactly what we want. The branch is already checked out there; all subsequent git commands run from this worktree cwd. (Step 3.4 may have just created this worktree and written the field moments ago; if so, this branch fires naturally with no special-casing — step 3.4 produces a field indistinguishable from a kept worktree's, so no logic here changes.)
     - **If a `**Worktree:**` field is present but the path no longer exists** (manually deleted, etc.): treat it as absent — set `review_in_worktree = false`, fall through to the main-repo handling below, and proceed (the branch still lives in the main repo's `.git`).
     - **If there is no `**Worktree:**` field:** set `review_in_worktree = false` and continue to the main-repo handling below.
   - **Main-repo handling (only when `review_in_worktree` is false):**
     - Resolve the project root via the **Project-root discovery** contract in `CLAUDE.md` (ascend from cwd to the nearest ancestor containing `.plans/config.json`) and `cd` there before continuing. Do not assume the caller is already at the root — a session may be started from a sub-repo directory.
     - **This is deliberately separate from the `**Worktree:**` branch above (the "if a `**Worktree:**` field is present" cases): that branch decides the review checkout from the task's `**Worktree:**` field and `cd`s *into* the worktree, and discovery must never override it.** Discovery here only re-anchors the *no-worktree* review to the directory holding `.plans/`; it always resolves to the parent (never a worktree path), so it cannot disturb an intentional in-worktree review.
     - Run `git rev-parse --git-dir 2>/dev/null` from the project root. **If the project root is not itself a git repo** (multi-repo project — the parent holds git sub-repos), this guard does not apply: there is no single worktree to be trapped in; the per-repo step 5 handles each sub-repo. Skip the rest of this step.
     - Otherwise (single git repo at the root): run `git rev-parse --show-toplevel` and `git rev-parse --git-dir`. If `--git-dir` resolves to a path inside `.worktrees/` (e.g. `.git/worktrees/NNN-slug`), error out: "plan-review must run from the main project directory, not a worktree. cd to [project-root] and re-run `/plan-review NNN`."
     - This guards against the case where a previous `/plan-execute` left the shell context positioned inside `.worktrees/NNN-slug/` for a task that has **no** live `**Worktree:**` field (e.g. a non-`keep` task whose worktree was supposed to be removed). The branch lives in the main repo's `.git`; all subsequent steps must run from there. (When `review_in_worktree` is true this error must NOT fire — the worktree is intentional.)

3.6. **Enforce review concurrency by repo set** (only when the original status from step 3 was `review` — i.e. this task is about to *enter* review)
   - **A non-default `**Base:**` does not change which shared checkout a task occupies (it only changes the branch target), so this guard is unaffected by the base and its logic is unchanged.**
   - **The key is worktree-liveness, not single- vs multi-repo.** A task occupies the shared `MAIN` checkout **if and only if it has NO live `**Worktree:**` field** (i.e. `review_in_worktree` is false for it — it must check its branch out into the shared main working directory). A task **with** a live kept worktree reviews entirely inside its own checkout, so it is **never** assigned `MAIN` and never contends for the shared directory. This is what lets two single-repo *kept-worktree* tasks be `in-review` concurrently — the case that previously serialized. (Step 3.4 creating a worktree for the incoming task is precisely what moves it out of the shared `MAIN` checkout — a task with a live `**Worktree:**` field is never assigned `MAIN` — so it reviews concurrently with no logic change here.) (Multi-repo disjoint-repo-set concurrency, commit 7d6723e, still holds — it falls out of the same per-repo intersection logic below.)
   - **Repo set of a task** (compute for the incoming task and for each existing in-review task):
     - **If the task has a live `**Worktree:**` field** (its path exists on disk → it reviews in its own worktree, never in main): its repo set is its actual repos and **never includes the `MAIN` sentinel**:
       - `**Repos:**` field present → repo set = the comma-separated names there.
       - else (single-repo kept worktree, no repo metadata) → repo set = the empty set (it touches its own single repo but does *not* occupy the shared main checkout, so it cannot conflict with anything over `MAIN`). Two such single-repo kept-worktree tasks are always disjoint with respect to the shared checkout.
     - **Otherwise (no live worktree → it must check out into the shared main directory):**
       - `**Repos:**` field present → repo set = the comma-separated names there, **plus the `MAIN` sentinel** (it occupies the shared parent main checkout while operating on those repos — a no-worktree multi-repo review still uses the shared main directory).
       - else the `**Branch:**` line contains a `(multi-repo: A, B, ...)` parenthetical → repo set = the comma-separated names inside it, **plus `MAIN`** (covers legacy tasks executed before `**Repos:**` was persisted into review). Parse: take the substring between `multi-repo:` and the closing `)`, split on commas, trim each; tolerate a single name and arbitrary whitespace.
       - else (no repo metadata) → the task is **single-repo with no kept worktree**; treat its repo set as the sentinel `MAIN` (it occupies the single shared main-checkout). `MAIN` conflicts with any other task that also occupies `MAIN`.
   - Scan `.plans/pending/*.md` for every **other** task (different ID) with `**Status:** in-review`. If none, proceed.
   - Let `incoming` = this task's repo set. For each in-review occupant `O` (repo set `occ`):
     - If **both** `incoming` and `occ` contain the `MAIN` sentinel → **conflict** (both need the shared main checkout) — stop with the shared-checkout error below.
     - else if `incoming ∩ occ` is non-empty (intersecting *named* repos) → **conflict** on the overlapping repos — stop with the overlap error below.
     - else disjoint → no conflict with `O`; keep scanning. (Two kept-worktree tasks with no shared named repo, or one kept-worktree task vs a main-occupant on a different repo, are disjoint and may review concurrently.)
   - No conflicting occupant → **proceed** (concurrent review is allowed). On the first conflict, **stop now — before any checkout or status mutation** — and error:
     - Shared-checkout conflict: `Task #MMM ([title]) is already in review and occupies the shared main working directory. Concurrent single-repo review requires a worktree so this task doesn't need the shared checkout — re-run as /plan-review NNN worktree to create one now, or execute with the keep keyword next time (/plan-execute NNN worktree keep). Otherwise pause the occupant with /plan-pause MMM (returns it to the review queue) or finish it with /plan-complete MMM, then re-run /plan-review NNN.`
     - Repo-overlap conflict (name the intersection): `Task #MMM ([title]) is already in review and touches the same repo(s): [intersection]. Concurrent review needs disjoint repo sets. Pause it with /plan-pause MMM or finish it with /plan-complete MMM, then re-run /plan-review NNN.`
   - This guard does not apply when the original status was `in-review` (resuming the same task) or `in-progress` (reviewing mid-execution) — neither creates a new `in-review` occupant.

4. **Check for uncommitted changes**
   - **Multi-repo** (`multi_repo_review` is true — determined in step 5; for ordering, compute the repo set here per step 3.6 if not yet known): run `git status --porcelain` in **each** repo in `review_repos` (`cd [repo] && git status --porcelain`) and treat the combined output as "the current checkout" below. A "Stash changes" choice stashes per repo (`cd [repo] && git stash`); "Commit changes" commits per repo (`cd [repo] && git add -A && git commit -m "wip: save changes before review"`).
   - **Single-repo:** run `git status --porcelain` to check for uncommitted changes in the current checkout
   - If uncommitted changes exist:

     **REQUIRED: You MUST call the `AskUserQuestion` tool here — do NOT auto-select an option, do NOT stash or commit automatically, do NOT skip this prompt.** The user must choose how to handle their uncommitted work.

     Call `AskUserQuestion` with:
     - Header: "Uncommitted changes"
     - Question: "You have uncommitted changes in the current checkout. What would you like to do before switching branches?"
     - Options:
       1. "Stash changes" (description: "Run `git stash` to save changes temporarily")
       2. "Commit changes" (description: "Commit current changes before switching")
       3. "Abort" (description: "Cancel the review — deal with changes first")
     - **After user responds via AskUserQuestion:**
       - If "Stash changes": run `git stash`
       - If "Commit changes": run `git add -A && git commit -m "wip: save changes before review"`
       - If "Abort": stop and exit
   - Branch mode: this root `git status`/`stash`/`add -A` behaves as in local mode, because it relies on the code repo ignoring `.plans` (the *`.plans` stays ignored, slashless, on code branches* invariant in CLAUDE.md → **Plans storage mode**). The `.plans` worktree never reads as uncommitted work here and is never stashed or swept into the wip commit.

5. **Checkout branch**
   - **If `review_in_worktree` is true (from step 3.5): SKIP the `git checkout [branch]`.** The kept worktree already has the task branch checked out — there is nothing to switch to. Run every git command in the rest of this step (and all later steps) **from the worktree cwd** rather than the main project directory. Still run the `.plans`-protection safety guard below (do not weaken it). Then proceed to step 6. The `multi_repo_review` / `review_repos` determination below still applies (a kept multi-repo worktree carries `**Repos:**`), but each repo's commands run from inside the worktree's per-repo subdirectory rather than the main parent root.
   - **Determine review repo mode (once):** compute this task's repo set per step 3.6's definition. If it is the `MAIN` sentinel (no `**Repos:**` field and no `(multi-repo: ...)` parenthetical), set `multi_repo_review = false`. Otherwise set `multi_repo_review = true` and `review_repos = [the repo names]`.
   - **If `multi_repo_review` is false:** run the checkout body below exactly as written, in the main project directory.
   - **If `multi_repo_review` is true:** run the checkout body below **once per repo** in `review_repos`, prefixing every git command with `cd [repo] && ` (from the parent project root). The `.plans`-protection safety guard runs per repo; it is normally a no-op for sub-repos (`.plans/` lives in the parent non-git dir, not inside any sub-repo) but keep it — if a sub-repo unexpectedly tracks `.plans`, stop with the existing warning naming that repo.

   Checkout body:
   - **All commands here run in the main project directory** (single-repo) **or in each repo's directory** (multi-repo, via the `cd [repo] &&` prefix), as determined above. The branch was created by `/plan-execute` inside this same repository — `git worktree add` shares the `.git` of the (sub-)repo, so removing the worktree does not remove the branch. There is no "bringing code back" step needed.
   - Get the branch name from the task file's `**Branch:**` field
   - Check if branch exists: `git branch --list [branch-name]`
   - If branch doesn't exist: "Branch '[branch-name]' not found. It may have been deleted."
   - **Safety guard — protect the live `.plans/` directory before checkout:** A checkout that lays down a tracked `.plans` entry can delete the real untracked `.plans/` working directory. A self-referential `.plans` symlink is especially dangerous (causes an ELOOP and silently destroys task files).
     - Check whether the target branch tracks anything named `.plans`: `git ls-tree -r --name-only [branch-name] | grep -E '^\.plans($|/)'`
     - If it returns nothing: proceed normally.
     - If it returns a match: **do not checkout.** Stop and warn the user: "Branch '[branch-name]' tracks a committed `.plans` entry. Checking it out would overwrite your local `.plans/` task directory. This usually means a stray `.plans` symlink was accidentally committed. Fix it by removing the tracked entry from that branch (`git rm --cached -r .plans` on the branch) and ensure `.gitignore` contains `.plans` (no trailing slash), then retry."
   - Checkout branch: `git checkout [branch-name]`

6. **Rebase onto latest main**
   - **If `review_in_worktree` is true (from step 3.5):** no logic change to the rebase procedure below — but every git command in this step runs **from the worktree cwd** (and, for multi-repo, from the worktree's per-repo subdirectory) rather than the main project directory.
   - **If `multi_repo_review` is true (from step 5):** run this entire rebase procedure **once per repo** in `review_repos`, prefixing every git command with `cd [repo] && ` — each repo resolves its **own** target branch (the target resolution below runs per repo, and a `**Base:**` value applies to every repo, resolved against that repo's own default). Scope the conflict-handling `AskUserQuestion` prompts and messages to the current repo (say "[repo]" in them). If the user picks "Resolve in place" or "Abort rebase" for **any** repo, **stop the whole review** — do not advance the remaining repos into a half-rebased state. Otherwise the single-repo procedure below is unchanged.
   - Determine the target branch per the **Resolve target branch** contract in `CLAUDE.md`: the task's `**Base:**` header value when present and non-empty; OTHERWISE the repo's default branch (`git symbolic-ref refs/remotes/origin/HEAD 2>/dev/null | sed 's@^refs/remotes/origin/@@'` → main → master). Call the resolved value `[target]`. **When the task has no `**Base:**` field (or its value equals the resolved default), `[target]` IS the default branch and every command below is byte-for-byte identical to the previous default-only behavior.**
   - Fetch latest: `git fetch origin [target]` (ignore errors if remote is unavailable — a locally-created base is never pushed, so this fetch may find nothing, which is fine)
   - Determine the rebase target — pick whichever is further ahead between local and remote:
     - If `origin/[target]` exists: check `git merge-base --is-ancestor origin/[target] [target]`
       - If exit code 0: local is equal or ahead — use `[target]` (local) as the rebase target
       - If exit code 1: remote is ahead — use `origin/[target]` as the rebase target
     - If `origin/[target]` doesn't exist (no remote, or a locally-created base that was never pushed): use `[target]` (local) unconditionally — do NOT run the merge-base comparison.
   - Check if rebase is needed: `git merge-base --is-ancestor [rebase-target] HEAD`
     - If exit code 0: branch is already up to date, skip rebase
     - If exit code 1: rebase is needed
   - Run rebase: `git rebase [rebase-target]`
   - **If rebase succeeds:** inform the user: "Rebased onto latest `[target]` — review reflects current state." (`[target]` is the default branch in the no-`**Base:**` case, so this message is unchanged then.)
   - **If rebase conflicts:**
     - **Do NOT abort yet.** Leave the rebase in progress so the user keeps the in-flight state if they want to resolve in place.
     - Capture the conflicting file list from `git diff --name-only --diff-filter=U`.
     - Tell the user the rebase is paused mid-flight and list the conflicting files.

     **REQUIRED: You MUST call the `AskUserQuestion` tool here to let the user choose how to proceed.**

     Call `AskUserQuestion` with:
     - Header: "Rebase conflict"
     - Question: "Rebase onto `[target]` hit conflicts in: [files]. The rebase is currently paused. How would you like to proceed?"
     - Options:
       1. "Resolve for me" (description: "I'll resolve the conflicts, stage the files, and continue the rebase, then proceed to the review summary")
       2. "Resolve in place" (description: "Leave the rebase paused — you'll resolve the conflicts and run `git rebase --continue` yourself")
       3. "Abort rebase" (description: "Run `git rebase --abort` and stop — branch left unchanged, re-run `/plan-review` after resolving")
       4. "Skip rebase" (description: "Abort the rebase and proceed to the review summary against the un-rebased branch (diff may be stale)")
     - **After user responds:**
       - If "Resolve for me":
         - For each file in `git diff --name-only --diff-filter=U`:
           - Read the file and resolve `<<<<<<<` / `=======` / `>>>>>>>` markers using judgment based on the task's intent (the task file's What/How sections describe what this branch is trying to achieve — favor the branch's changes for files central to the task, favor `[target]` for unrelated drift).
           - For ambiguous conflicts where intent is unclear, fall back to calling `AskUserQuestion` with the conflict hunk and let the user pick a side.
           - `git add <file>` once resolved.
         - Run `git rebase --continue`.
         - If further conflicts surface (multi-commit rebase): repeat the resolve loop.
         - If `git rebase --continue` fails for a non-conflict reason: report the error, leave the rebase paused, and stop.
         - On success: tell the user "Resolved conflicts and rebased onto `[target]`." and continue to step 6.5.
       - If "Resolve in place": print the conflicting files and the next-step hints (`git add <file>`, `git rebase --continue`, or `git rebase --abort`), then **stop** — do not proceed to the review summary. The user will re-run `/plan-review NNN` after resolving.
       - If "Abort rebase": run `git rebase --abort` and **stop** — do not proceed to the review summary.
       - If "Skip rebase": run `git rebase --abort`, warn that the diff is against the branch's original base and may not reflect current `[target]`, then continue to step 6.5.

6.5. **Mark task as in-review**
   - If the original status from step 3 was `review`:
     - Rewrite the `**Status:**` line in the task file from `review` to `in-review`
     - Update the "Last updated" date to today
   - If the original status was `in-review` or `in-progress`: skip this step (do not mutate status)
   - The status mutation is committed as part of step 8's `.plans/` commit — do not commit separately.

7. **Walk through deferred observations**

   - Read state file (`.plans/state/NNN-state.md`) if it exists
   - Check the Observations section for any `⏳ Deferred to review` entries
   - If no deferred observations found, skip to step 8

   For each deferred observation (in order):

   1. Find the corresponding step description in the task file's How section
   2. **Verify observation provenance.** Parse the recorded branch/SHA from the entry (`(branch: [branch] @ [sha])`, written by plan-execute when the observation was deferred) and compare `[sha]` against the current `HEAD` (`git rev-parse HEAD`).
      - If they differ, **warn loudly**: "⚠ The code under observation has MOVED since this observation was deferred (deferred at `[sha]`, now at `[current]`). Replaying it now may not reflect the same code — verify carefully or re-run against the recorded SHA."
      - If the entry has **no recorded SHA** (a legacy state file written before provenance tracking), note that provenance is unverifiable rather than crashing: "ℹ No recorded SHA for this deferred observation (legacy entry) — cannot confirm the code is unchanged since it was deferred."
   3. **MUST use `AskUserQuestion` tool:**
      - Header: `"Observation"`
      - Question: Quote the observation step description, tell the user the implementation is in place, and ask them to perform the observation and report what they see. **If the entry contains ⚠ (dependency flag)**, prominently note: "Later steps were built on plan assumptions without verifying this observation — please check carefully." **If the provenance check above flagged a SHA mismatch**, restate that warning here too.
      - Options:
        1. "Looks good" (description: "The observation matches expectations — continue")
        2. "Something's wrong" (description: "The observation doesn't match — describe what you see")
        3. "Skip" (description: "Continue without verifying this step")
      - **Preserving provenance when rewriting an entry:** replace only the `⏳ Deferred to review` marker, and **keep any `(branch: [branch] @ [sha])` parenthetical** — it records the code the observation was originally deferred against. Append `(replayed at [current-sha])` when the SHA mismatch above was flagged, so the state file shows both.
      - **On "Looks good":**
        - Update state file Observations section: replace `⏳ Deferred to review` with `✓ User confirmed`, keeping the provenance parenthetical
        - Continue to next observation
      - **On "Something's wrong":**
        - Ask user to describe what they observed (they can type in the "Other" text field, or describe in the follow-up)
        - Update state file Observations section: replace the `⏳ Deferred to review` marker with `✗ [user's observation]`, keeping the provenance parenthetical
        - Spawn plan-executor sub-agent to fix the issue, including the user's observation and the current branch context in the prompt. Read `.plans/config.json`: spawn with `model: [executor_model]`, where `executor_model` is `models.executor` ONLY when the `models` key is present AND defines an `executor` entry; a missing `models` key or `executor` entry ⇒ `"opus"` (backwards compatible — see **Model selection** in `CLAUDE.md`). Remember this value for any repeat fix spawn in this review rather than restating the default. In the same read, when `plan_comments` is explicitly `false`, the fix prompt MUST include the `## Code Comment Policy` block from plan-execute step 11c's template (never write code comments referencing the plan, task number, task title, or step numbers)
          - **Forward per-project skill notes to the sub-agent.** The plan-executor sub-agent does NOT see `.plans/` or skill notes unless they are passed in its prompt. If `.plans/SKILL_NOTES.md` exists and its `## plan-executor` or `## all` sections are non-empty, add this block to the fix prompt (a standalone block — this fix spawn passes no CONTEXT.md, so no anchor is required; omit the whole block when SKILL_NOTES.md is absent or both sections are empty, today's behavior byte-identical):
            ```markdown
            ## Project Skill Notes
            [The verbatim contents of the `## plan-executor` and `## all` sections from .plans/SKILL_NOTES.md.]
            Honor these notes while applying the fix. **Priority order: this task's own instructions > these skill notes > your defaults.** A note may add steps or change a default; it can NEVER turn off a hard-failure or safety rule (e.g. never write screenshots/binaries into the repo, never run the full test suite).
            ```
        - After fix, **ask user to re-observe** using `AskUserQuestion` again with the same format
        - If user says "Something's wrong" again after 2 fix attempts, suggest:
          ```
          Two fix attempts haven't resolved this. Consider investigating manually,
          or run `/plan-issue` to capture this for a focused debugging session.
          ```
          Then continue to next observation (don't block indefinitely)
      - **On "Skip":**
        - Update state file Observations section: replace `⏳ Deferred to review` with `⊘ Skipped`, keeping the provenance parenthetical
        - Continue to next observation

8. **Register project (best-effort telemetry)**
   - Run via Bash, best-effort and silent: `node ~/.claude/plans-cc/plan-touch.js "$PWD" 2>/dev/null || true`
   - This registers the project in the system-wide plans registry for the desktop dashboard.
   - Ignore any error and do NOT surface output to the user. Never let this break the skill.

9. **Commit .plans/ changes**
   - Commit via the shared helper (it resolves the project root and skips silently when not in a git repo, when `.plans` is gitignored, when `git_commits` is not `true`, or when nothing changed):
     ```bash
     node ~/.claude/plans-cc/plans-git.js commit "plan: review #NNN - [title]"
     ```
   - If `~/.claude/plans-cc/plans-git.js` does not exist: print `Warning: plans-git helper missing — run npx plans-cc to reinstall` and continue.
   - Surface any `Warning:` lines it prints, but never fail the skill.

10. **Display review summary**

   Determine the target branch per the **Resolve target branch** contract in `CLAUDE.md`: the task's `**Base:**` header value when present and non-empty; OTHERWISE the repo's default branch (`git symbolic-ref refs/remotes/origin/HEAD 2>/dev/null | sed 's@^refs/remotes/origin/@@'` → main → master). Call the resolved value `[target]`. **When the task has no `**Base:**` field (or its value equals the resolved default), `[target]` IS the default branch and the diff below is byte-for-byte identical to today.** Also note whether a non-empty `**Base:**` field was present — the header block in 9.b renders a `**Base:**` line only then.

   **9.a. Collect low-confidence assumptions (pre-render step)**

   Before assembling the summary output, scan the task file for a `## Assumptions` section and extract any low-confidence bullets so they can be rendered at the top of the summary.

   - Read the task file once. Locate the `## Assumptions` section heading.
     - If the section is absent (older tasks captured before the `## Assumptions` template was added won't have it): treat as empty, skip the block entirely, and continue rendering the rest of the summary. No warning, no "nothing to verify" message.
   - Within the `## Assumptions` section, scan both `### Initial (from elaboration)` and `### Discovered during execution` subsections.
   - Filter lines matching the regex `^- \[low\]` (tolerate the lines exactly as written by plan-elaborate / plan-executor — no leading whitespace expected, since these are top-level bullets under a `###` heading). For a quick runtime sanity check the rough shape is:
     ```bash
     grep -E '^- \[low\]' .plans/pending/NNN-*.md
     ```
   - Preserve each matched line's text verbatim (including any inline `**Why:**` or `**Verify during execution:**` clauses). Render the whole bullet — the trailing context is often the point of flagging the assumption.
   - High-confidence (`- [high]`) items are intentionally omitted from the default review summary to keep it uncluttered. A future flag (e.g., `/plan-review NNN --all-assumptions`) could surface them; not implemented today.
   - If zero `- [low]` matches are found: omit the `⚠ Low-confidence assumptions to verify:` block entirely. Do not render an empty heading or a "no items" placeholder.

   **9.a.2. Collect the visual-comparison table (pre-render step)**

   Mirroring 9.a, before assembling the summary output, scan the task file's `## Changes` section for a Figma-vs-rendered comparison table so it can be surfaced at the top of the summary next to the URL. This is written by `/plan-execute`'s visual-comparison stage (step 11.5a) for des-build-routed / Figma-frame tasks.

   - Read the task file once. Locate the `## Changes` section heading.
     - If the section is absent, empty, or still the `_To be filled during execution_` placeholder: treat as empty, skip the block entirely, and continue rendering the rest of the summary. No warning. **This is a no-op for every task without a comparison table — fully backwards compatible.**
   - Within `## Changes`, look for a `### Visual comparison (Figma vs rendered)` sub-heading followed by a markdown table (columns: `Element | Property | Figma | Rendered | Status`), OR a `Visual comparison NOT run: <reason>` line.
     - If a table is present: capture the sub-heading and the full table verbatim (header row, separator row, and every data row — both `fixed` and `still differs` rows are meaningful, so keep all).
     - If instead a `Visual comparison NOT run: <reason>` line is present: capture that line verbatim — a not-run stage is exactly what the reviewer must see, never hide it.
     - If neither is present: omit the block entirely (older tasks and non-visual tasks have no comparison to show).

   **9.b. Render the summary**

   If the low-confidence collection in 9.a produced one or more bullets, prepend a `⚠ Low-confidence assumptions to verify:` block to the summary, BEFORE the `**Branch:**` / `**Type:**` metadata, the diff stats, and the completed steps. The block goes at the very top so the reviewer sees it first.

   If the visual-comparison collection in 9.a.2 captured a table (or a `Visual comparison NOT run:` line), render it as a `## Visual comparison (Figma vs rendered)` block **at the top of the review, right next to the URL/branch line** (immediately after the `**Branch:**` / `**Type:**` metadata, before the `## Summary`). This surfaces the measured fidelity check first, where the reviewer is deciding whether to open the page. If 9.a.2 captured nothing, omit this block entirely (no heading, no placeholder) — a task without a comparison renders exactly as it does today.

   Before printing, read the task file's `## Verification` section. If it contains real content (not just the `_To be filled during elaboration_` placeholder), render each non-empty line as a `-` bullet under `**How to verify:**`. Cap at 4 bullets — if Verification is longer, pick the most concrete user-observable checks (prefer behavioral/UI checks the user can run now over abstract criteria). If Verification is empty/placeholder, use the single fallback bullet: `- Manually exercise the changes on this branch and confirm the verification criteria above hold`.

   The full `## Verification Criteria` block that earlier versions of this skill rendered between Completed Steps and the footer has been removed — the `**How to verify:**` block at the bottom is the actionable distillation, positioned for cold-return readers. The Verification content still lives in the task file for anyone who wants the full spec.

   ```
   ⚠ Low-confidence assumptions to verify:
   [matched - [low] lines, verbatim, one per line]

   # Review: Task #NNN — [Title]

   **Branch:** [branch-name]
   [If the task has a non-empty `**Base:**` field, render this line — otherwise omit it entirely (unchanged output when the field is absent):]
   **Base:** [base]
   **Type:** [type] | **Status:** [status]

   [If 9.a.2 captured a comparison table or a "Visual comparison NOT run:" line, render it here — this block is omitted entirely otherwise:]
   ## Visual comparison (Figma vs rendered)
   [The verbatim table captured in 9.a.2, OR the verbatim `Visual comparison NOT run: <reason>` line]

   ## Summary
   [First 2-3 sentences from the What section]

   ## Changes
   [Single-repo (`multi_repo_review` false): output of `git diff --stat [target]...[branch-name]`.
    Multi-repo (`multi_repo_review` true): for each repo in `review_repos`, render a `### [repo-name]` sub-heading followed by the output of `cd [repo] && git diff --stat [that-repo's-target]...[branch-name]`, where `[that-repo's-target]` is the `**Base:**` value (applies to every repo) or that repo's own default.
    Byte-for-byte unchanged when `[target]` equals the default (the no-`**Base:**` case).]

   ## Completed Steps
   - [x] Step 1 description
   - [x] Step 2 description
   - [x] Step 3 description

   ---
   You're now on branch `[branch-name]`.

   **How to verify:**
   [bullets from Verification section, or fallback]

   **Next:** /plan-complete NNN to merge and archive

   _Other options:_ `/plan-execute NNN` to continue working · `/plan-pause NNN` to switch back to main · `/plan-reopen NNN` if rework needed
   ```

   End-of-action marker (final line): `🟡 REVIEWED · Task #NNN → Next: /plan-complete NNN`

## Edge Cases

- **Another task already `in-review`**: Block before checkout (step 3.6) only on a genuine conflict. The shared-checkout sentinel `MAIN` is keyed on **worktree-liveness**: a task occupies `MAIN` *iff* it has no live `**Worktree:**` field (it must check out into the shared main directory). Two `MAIN` occupants conflict (the shared directory can hold only one branch). A task executed with `keep` reviews inside its own kept worktree — it never occupies `MAIN`, so two single-repo kept-worktree reviews run concurrently. Tasks (worktree or not) still conflict when their **named** repo sets intersect (the error names the overlapping repos). Multi-repo tasks with **disjoint** repo sets may review concurrently (commit 7d6723e behavior preserved). Tell the user to `/plan-pause` or `/plan-complete` the conflicting occupant first — or, for a single-repo `MAIN` conflict, re-execute with `keep` to get a worktree. Does not apply when resuming the same `in-review` task or reviewing an `in-progress` one.
- **Shared non-git dir touched by two concurrent reviews**: A symlinked non-git directory (e.g. `shared-config`) is never part of a task's repo set, so the step 3.6 guard does not arbitrate it. Review provides git-checkout isolation per sub-repo only; shared non-git files are not isolated (the same as during execution, where both worktrees symlink the same shared files). Intentional non-guarantee.
- **No ID + one review/in-review task**: Auto-select it
- **No ID + no review/in-review tasks**: Check for in-progress tasks with branches, list those
- **No ID + no eligible tasks**: Error suggesting `/plan-execute`
- **Uncommitted changes**: Must handle before branch switch (stash, commit, or abort)
- **Branch doesn't exist**: Error — branch may have been deleted or never created
- **Task has no branch**: Error — nothing to review in a branch-less workflow
- **`worktree` flag + task already has a live `**Worktree:**` field**: Silent no-op — the existing field drives in-worktree review (step 3.5); nothing to create.
- **`worktree` flag + task has no `**Branch:**` field**: Error — review presupposes committed work; never create a branch at review time (consistent with "Task has no branch").
- **`worktree` flag + the branch no longer exists**: Error — the branch may have been deleted; never create it here (consistent with "Branch doesn't exist").
- **`worktree` flag + a stale/missing recorded `**Worktree:**` path**: Treat as absent — strip the dead line and create a fresh worktree (step 3.4).
- **`worktree` flag on a multi-repo task**: Full parity via plan-execute step 7e multi-repo — per-repo worktrees plus a `**Repos:**` field, then reviewed concurrently by disjoint repo set.
- **Task is pending/elaborated**: Error — must execute first
- **Already on the task's branch**: Skip checkout, just display the summary
- **Merge conflicts during checkout**: Report the conflict and suggest resolving manually
- **Rebase conflicts**: Leave the rebase paused, list conflicting files, and prompt the user to choose: have Claude resolve, resolve themselves, abort, or skip — never auto-abort
- **Already up to date with main**: Skip rebase, proceed to observations/review summary
- **Local main ahead of origin**: Rebase onto local main (handles merged-but-not-pushed tasks)
- **Task has a `**Base:**` header**: The rebase target and the `git diff --stat` base become the resolved base branch per the **Resolve target branch** contract, and a `**Base:**` line appears in the summary header. A locally-created base is never pushed, so `origin/[target]` may not exist — the rebase then falls back to the local base unconditionally without a merge-base comparison. When `**Base:**` is absent or equals the default branch, behavior is byte-for-byte unchanged.
- **No state file**: Skip observation walkthrough — no deferred observations to process
- **No deferred observations in state file**: Skip observation walkthrough, proceed to review summary
- **Fix sub-agent changes during observation**: Commit fixes to the branch before continuing to next observation
- **Task file has no `## Assumptions` section**: Older tasks captured before assumption-tracking won't have the section. Step 9.a treats this as zero low-confidence items and omits the `⚠` block silently — never error or warn.
- **`## Assumptions` section present but no `- [low]` lines**: Omit the `⚠` block entirely; do not render an empty heading or "no items" message.
- **High-confidence (`- [high]`) assumptions**: Not surfaced by default. A future `--all-assumptions` flag could include them; for now, the default review summary stays uncluttered.
- **Task `## Changes` has no visual-comparison table**: Older tasks and non-visual (non-des-build) tasks have no `### Visual comparison (Figma vs rendered)` block. Step 9.a.2 treats this as nothing to render and omits the block silently — never error or warn. Backwards compatible.
- **`## Changes` has a `Visual comparison NOT run:` line instead of a table**: Surface that line verbatim at the top of the review — a not-run stage is precisely what the reviewer must see; never hide or downgrade it.
