# plans-cc

Lightweight task management for Claude Code, implemented as a set of skills.

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Node](https://img.shields.io/badge/node-%3E%3D16.7.0-green.svg)](https://nodejs.org)
[![Built for Claude Code](https://img.shields.io/badge/built%20for-Claude%20Code-d97757.svg)](https://docs.anthropic.com/en/docs/claude-code)

**plans-cc turns Claude Code into a project manager that lives in your repo.** Capture, plan, execute, and ship work as plain markdown tasks in a `.plans/` directory — versioned alongside your code, readable without any special tooling, and driven by natural-language slash commands. From a one-line idea to an elaborated plan to an executed, reviewed, and merged change, the full lifecycle runs inside Claude Code with no external service to sign up for and nothing to host.

## Contents

**Get started**
- [Overview](#overview)
- [Installation](#installation)
- [Getting Started](#getting-started): [initialize](#1-initialize-your-project) → [context](#2-set-up-project-context) → [capture](#3-capture-a-task) → [elaborate](#4-elaborate-the-task) → [execute](#5-execute-the-task) → [complete](#6-complete-the-task) · [shortcut](#shortcut-do-it-all-at-once)

**Use it**
- [Commands](#commands): [core workflow](#core-workflow) · [git integration](#git-integration) · [viewing & tracking](#viewing-and-tracking) · [task management](#task-management) · [idea exploration](#idea-exploration)
- [Task Lifecycle](#task-lifecycle) · [worktree lifecycle](#worktree-lifecycle)
- [Common Workflows](#common-workflows): [standard](#standard-one-task-at-a-time) · [fast track](#fast-track-capture-and-go) · [skip capture](#skip-capture-entirely) · [parallel tasks](#parallel-tasks-with-worktrees) · [parallel review](#parallel-review-with-kept-worktrees) · [explore first](#explore-before-committing) · [triage](#track-and-triage) · [report issues](#report-issues-during-testing)
- [Desktop app (macOS)](#desktop-app-macos)

**Reference**
- [File Structure](#file-structure)
- [Remote sessions (branch mode)](#remote-sessions-branch-mode)
- [Filtering](#filtering)
- [Development](#development)
- [License](#license)

## Overview

plans-cc provides a simple task management system through Claude Code skills. Users install via `npx plans-cc`, which copies skill files to `~/.claude/skills/`. Skills are declarative SKILL.md files that instruct Claude how to manage tasks; a small Node runtime (dashboard, project registry, and the `.plans/` commit/sync helper `plans-git.js`) is installed alongside them in `~/.claude/plans-cc/`.

Tasks are stored as markdown files in a `.plans/` directory within your project, making them easy to read, edit, and version control alongside your code.

## Installation

```bash
npx plans-cc
```

This copies 40 skills (36 `plan-*` task-management skills and 4 `des-*` design-system skills) to `~/.claude/skills/`, the `plan-executor` agent to `~/.claude/agents/`, and the runtime to `~/.claude/plans-cc/`. It is non-interactive. No dependencies are installed in your project.

plans-cc also ships a second binary, `plans-cc-dashboard`, a live-updating TUI for watching task status in real time. `npx plans-cc` deploys the dashboard runtime (including the `blessed` runtime dependency) to `~/.claude/plans-cc/` and drops a launcher at `~/.claude/bin/plans-cc-dashboard` so it keeps working after the `npx` cache is cleaned up. Add `~/.claude/bin` to your PATH to run it from any project:

```bash
export PATH="$HOME/.claude/bin:$PATH"
```

`blessed` (used by the dashboard) is the package's only runtime dependency.

**Requirements:** Node.js 16.7.0 or later, [Claude Code](https://docs.anthropic.com/en/docs/claude-code)

## Getting Started

### 1. Initialize your project

Open Claude Code in your project directory and run:

```
/plan-init
```

This creates a `.plans/` directory with tracking files and templates.

### 2. Set up project context

```
/plan-context
```

Claude scans your codebase and populates `.plans/CONTEXT.md` with your tech stack, project structure, testing setup, and key patterns. This context helps Claude make better decisions during elaboration and execution.

### 3. Capture a task

```
/plan-capture Fix the login timeout bug
```

This creates a task file at `.plans/pending/001-fix-login-timeout-bug.md` with a unique ID, inferred type (bug/feature/refactor/chore), and placeholder sections for elaboration.

### 4. Elaborate the task

```
/plan-elaborate 1
```

Claude researches your codebase, identifies affected files, and fills in the **Why**, **How** (with step-by-step checkboxes), and **Verification** sections. This is where the plan gets fleshed out — root cause analysis for bugs, architecture decisions for features, and concrete implementation steps.

### 5. Execute the task

```
/plan-execute 1
```

Claude works through the implementation steps, checking off each one as it goes. It spawns focused sub-agents for each segment of work, follows TDD practices when a test suite is detected, and pauses at observation steps for your manual verification.

### 6. Complete the task

```
/plan-complete 1
```

Claude checks for incomplete steps and unresolved issues, cleans up debug artifacts, merges the branch (if one was created), and archives the task to `.plans/completed/`.

### Shortcut: Do it all at once

You can skip the step-by-step approach entirely:

```
/plan-execute Fix the login timeout bug
```

This auto-captures, auto-elaborates, and starts executing — all in one command. Add `branch` or `use worktree` for git isolation:

```
/plan-execute Fix the login timeout bug branch
/plan-execute Fix the login timeout bug use worktree
```

## Commands

### Core Workflow

| Command | Description |
|---------|-------------|
| `/plan-init` | Bootstrap `.plans/` directory and set up project context |
| `/plan-capture [description]` | Quick-capture a task idea with minimal friction |
| `/plan-elaborate <id>` | Research the codebase and flesh out a task with implementation steps |
| `/plan-execute <id>` | Start or continue working on a task — Claude implements the steps |
| `/plan-complete <id>` | Mark a task done, clean up, merge branch, and archive |

### Git Integration

| Command | Description |
|---------|-------------|
| `/plan-execute <id> branch` | Execute with a dedicated git branch |
| `/plan-execute <id> use worktree` | Execute in an isolated git worktree |
| `/plan-execute <id> worktree keep` | Execute in a worktree and keep it for review (enables parallel review) |
| `/plan-execute <id> no-worktree` | Run in the current checkout when `execution.worktree` is `"default"` |
| `/plan-review <id>` | Checkout a task's branch and display a diff summary for manual testing |
| `/plan-spawn <ids...>` | Fan out N tasks in parallel, each in its own worktree (always autonomous) |

**Branch mode** creates a feature branch (e.g., `fix/001-login-timeout`) and works on it. When you complete the task, Claude offers to merge it back.

**Worktree mode** goes further — it creates an isolated copy of your repo in `.worktrees/`, executes there, then cleans up the worktree and sets the task to `review` status. This lets you keep working on your main checkout while Claude works in isolation, and you can run multiple tasks in parallel.

**Keep mode** (`keep`, or `keep worktree` / `keep wt`) tells worktree mode *not* to clean up the worktree at the end of execution. It implies worktree mode (it cascades like `yolo`) and composes freely with `worktree` and `yolo` — e.g. `/plan-execute 1 worktree keep` or `/plan-execute 1 yolo keep`. The task holds onto its live worktree, and `/plan-review` then reviews *inside* that worktree instead of checking the branch out into your main copy. Because a kept worktree is its own checkout, it never ties up the shared main directory — so you can have **multiple tasks in review at the same time, even in a single-repo project** (without `keep`, single-repo projects review one task at a time). The kept worktree is torn down later by `/plan-complete` (it merges from main, removes the worktree, and clears the task's worktree reference).

### Viewing and Tracking

| Command | Description |
|---------|-------------|
| `/plan-status` | Compact dashboard showing all tasks with progress indicators |
| `/plan-list [filter]` | Filterable task list (by status, type, or `all`) |
| `/plan-show <id>` | Detailed view of a single task — progress bar, steps, verification criteria |
| `/plan-explain <id>` | Conceptual view of a single task — the core idea in one line, three bullets of model, and why this shape and not the obvious alternative |
| `/plan-help` | Full command reference with examples |
| `plans-cc-dashboard` | Live-updating TUI dashboard that watches `.plans/` and renders task status in real time, mirroring `/plan-status` output. Run it from any project directory that contains a `.plans/` folder. |

Run the live dashboard from a project directory that has a `.plans/` folder:

```bash
plans-cc-dashboard            # installed usage (after `npx plans-cc` + PATH setup)
node bin/dashboard.js         # local dev from the plans-cc repo
```

![plans-cc dashboard](docs/images/dashboard.png)

`node bin/dev.js` wires up the `plans-cc-dashboard` launcher too, so dev-mode edits to `bin/dashboard.js` and the `lib/` helpers are live without reinstalling.

### Task Management

| Command | Description |
|---------|-------------|
| `/plan-reopen <id>` | Move a completed task back to pending (keeps completed steps) |
| `/plan-delete <id>` | Permanently remove a task |
| `/plan-combine <id> <id> [...]` | Merge related tasks into a single task |
| `/plan-issue [id] <description>` | Attach a bug report to a task found during manual testing |
| `/plan-audit <id>` | Verify all affected files are accounted for in the task plan |
| `/plan-import <file>` | Bulk-import tasks from a markdown document |
| `/plan-mine [text \| file]` | Extract tasks from a meeting transcript or notes prose after discussion |
| `/plan-retrospect [report \| across \| seed] [domain]` | Mine completed plan history for named, ranked, cross-project lessons |

### Idea Exploration

| Command | Description |
|---------|-------------|
| `/plan-brainstorm [topic]` | Open-ended discussion to explore an idea before committing to tasks |
| `/plan-ideas [id]` | List all captured ideas, or show details of a specific one |
| `/plan-pick <idea-id>` | Select the most valuable components from an idea and create tasks |
| `/plan-unpack <idea-id>` | Decompose an entire idea into a full set of actionable tasks |

## Task Lifecycle

Every task moves through a series of statuses:

```
capture → elaborate → execute → complete
   │          │          │         │
pending   elaborated  in-progress  completed
                                   (archived)
```

- **pending** — Captured but not yet researched. Has a description but no implementation plan.
- **elaborated** — Claude has researched the codebase and created step-by-step implementation checkboxes, verification criteria, and impact analysis.
- **in-progress** — Actively being worked on. Steps are checked off as they're completed.
- **completed** — All work is done. Task file is archived to `.plans/completed/`.

### Worktree Lifecycle

When using worktree mode, a `review` status is added between execution and completion:

```
capture → elaborate → execute (worktree) → review → complete
```

- **review** — Execution is finished, the worktree has been cleaned up, and the branch is ready for manual testing. Run `/plan-review` to checkout the branch and see what changed.

With the `keep` keyword (e.g. `/plan-execute 1 worktree keep`), the worktree is **not** cleaned up at the end of execution. The task keeps its worktree and is reviewed in place, which lets multiple tasks sit in `review`/`in-review` concurrently — including in single-repo projects. The worktree is removed later when you run `/plan-complete`.

## Common Workflows

### Standard: one task at a time

```
/plan-capture Fix the login timeout bug    # Capture
/plan-elaborate 1                          # Research and plan
/plan-execute 1                            # Implement
/plan-complete 1                           # Archive
```

### Fast track: capture and go

```
/plan-capture Fix login timeout and go                # Capture + elaborate + execute
/plan-capture Add dark mode and elaborate              # Capture + elaborate only
/plan-capture Fix crash then execute with branch       # Full pipeline with git branch
/plan-capture Fix crash then go with worktree          # Full pipeline with worktree
```

### Skip capture entirely

```
/plan-execute Fix the login timeout                    # Auto-capture + elaborate + execute
/plan-execute Fix crash branch                         # Same, with git branch
/plan-execute Fix crash use worktree                   # Same, with worktree isolation
```

### Parallel tasks with worktrees

```
/plan-execute 3 use worktree              # Task 3 runs in isolated worktree
# ... Claude works, finishes, cleans up worktree ...
/plan-execute 5 use worktree              # Task 5 runs in another worktree
# ... meanwhile, review task 3 ...
/plan-review 3                            # Checkout task 3's branch, see changes
# ... test manually ...
/plan-complete 3                          # Merge and archive
```

### Parallel review with kept worktrees

```
/plan-execute 3 worktree keep             # Task 3 runs in a worktree that is KEPT
/plan-execute 5 worktree keep             # Task 5 too — its own kept worktree
# ... both finish and land in `review`, each in its own checkout ...
/plan-review 3                            # Review task 3 inside its worktree
/plan-review 5                            # Review task 5 concurrently — no conflict,
                                          #   even in a single-repo project
/plan-complete 3                          # Merge, remove task 3's worktree, archive
# ... task 5's worktree survives until you complete it ...
```

### Explore before committing

```
/plan-brainstorm API redesign             # Discuss the idea freely
# ... back and forth with Claude ...
capture this                              # Save the discussion as an idea
/plan-ideas                               # See all captured ideas
/plan-pick 1                              # Cherry-pick the best parts into tasks
/plan-unpack 1                            # Or decompose the whole idea into tasks
```

### Track and triage

```
/plan-status                              # Dashboard with progress indicators
/plan-list bug                            # All bug tasks
/plan-list in-progress                    # What's currently active
/plan-list review                         # What's ready for review
/plan-show 3                              # Deep dive on a specific task
/plan-explain 3                           # How to think about a specific task
/plan-audit 3                             # Verify nothing was missed
```

### Report issues during testing

```
/plan-execute 1                           # Execute task
# ... Claude finishes, you test manually ...
/plan-issue 1 Login button unresponsive on mobile Safari
# ... Claude captures the issue and fixes it ...
/plan-complete 1                          # Complete (blocks if unresolved issues remain)
```

## File Structure

After running `/plan-init`, your project will have:

```
.plans/
  CONTEXT.md      # Project knowledge (tech stack, patterns, conventions)
  PROGRESS.md     # Current work status and stats
  HISTORY.md      # Completed work archive
  config.json     # Settings (git_commits, next_id, idea_next_id, plan_comments; optional keys below)
  pending/        # Active task files
    001-fix-auth-bug.md
    002-add-dark-mode.md
  completed/      # Archived task files
  ideas/          # Brainstorm session documents
```

Task files are plain markdown with metadata at the top and sections for What, Why, How (with checkboxes), Verification, Impact Scope, Changes, and Notes. You can read and edit them directly — they're designed to be human-readable.

`config.json` includes a `plan_comments` setting (asked during `/plan-init`): set it to `false` to forbid executors from writing plan/task-referencing code comments (e.g. `// Task #012 Step 3`) — useful for projects that don't keep `.plans/` in the repo. A missing key means such comments are allowed.

**Monorepos (nested project roots).** A `.plans/` can live below the git toplevel, e.g. one per package at `packages/<x>/.plans` plus a suite-wide one at the root; the nearest `.plans/` from your working directory wins. Execution worktrees for a nested root are created at `<toplevel>/.worktrees/<branch_prefix>-NNN-slug`, with the `.plans` symlink at the root's own path inside the worktree. Add an optional `"branch_prefix": "<x>"` to that root's `config.json` to namespace its suggested branches (`<x>/feature/100-slug`) and worktree names. Absent, branch names are unchanged.

**Worktrees by default.** If several sessions share one checkout (parallel agents, a monorepo with one agent per package), a single run without `worktree` checks out a branch underneath everyone else. Add `"execution": {"worktree": "default", "keep": true}` to `config.json` and every `/plan-execute` runs as `worktree keep` and every `/plan-review` as `worktree`; `no-worktree` opts one run out. No skill switches the main checkout's branch while this is set. Use `"worktree": "required"` to forbid running in the main checkout at all.

**One long-lived worktree.** If you work one task at a time and want a warm build, pin a single worktree instead: `"execution": {"worktree": "pinned", "path": ".worktrees/web"}` (relative to the repo top). Every task of that root is executed and reviewed there, `/plan-complete` hands it back to the default branch instead of deleting it, and a second task is refused while one holds it. Between tasks it is yours to hack in.

**Parallel execution, one review worktree.** To execute many tasks at once but review them in one warm, long-lived worktree, pin only the review: `"execution": {"worktree": "required", "review": "pinned", "path": ".worktrees/web"}`. Each `/plan-execute` runs in its own worktree, removed when the task reaches review. `/plan-review` checks the branch out in the pinned worktree. While another task is under review there, the next one waits in `review` until that task is completed or backlogged.

**Preparing new worktrees.** A fresh worktree has only tracked files: no `node_modules`, no build directory. Set `"worktree_setup"` to a shell command (or `{"command": …, "timeout_seconds": …}`) and plans-cc runs it in each new execution worktree, from the project root's directory inside it. The command gets `PLANS_ROOT`, `PLANS_TOPLEVEL` (the main checkout, handy for reusing caches), `PLANS_WORKTREE`, `PLANS_WORKDIR`, `PLANS_TASK` and `PLANS_BRANCH`; its output goes to a log, and a failure is reported but never stops the task. For example `"worktree_setup": "npm ci"`, or a script checked into your repo.

## Desktop app (macOS)

plans-cc has a companion native macOS app — a **read-only personal viewer** for your tasks across *every* project on your machine. Because tasks live in a separate `.plans/` folder in each repo, there's normally no way to see all your work at once without `cd`-ing into each project in turn. The desktop app solves that. It never writes to `.plans/` — it only reads the registry and your task files and shows them.

It has two surfaces at two altitudes:

- **Menu-bar glance** — a macOS menu-bar item that gives an at-a-glance, machine-wide summary without opening a window. Per registered project, it shows the project name and a compact breakdown of its task counts by status (e.g. 2 in-progress, 1 review, 5 pending) — "what's hot right now, everywhere."
- **Cross-project browser window** — a full window for reading and triaging. Open any task's full body (What / Why / How checklist / Verification), filter by status across *all* projects at once (global, not scoped to one repo), and sort by staleness so stale or forgotten work floats to the top. Drilling in from a project in the menu bar lands you on that project's tasks.

The app is built and installed separately from the `npx plans-cc` package — it's its own project with its own build.

> **[Plans Desktop →](https://github.com/mattfordham/plans-desktop)**

<img src="docs/images/desktop-menubar.png" width="280" alt="plans-cc desktop — menu-bar glance">

![plans-cc desktop — cross-project browser window](docs/images/desktop-browser.png)

## Remote sessions (branch mode)

By default `.plans/` lives only on your machine (gitignored) or is committed alongside your code. **Branch storage mode** (`/plan-init branch`, not to be confused with `/plan-execute … branch`) instead keeps plan state on an orphan `plans` branch, checked out as a git worktree at `.plans`, and pushes it after every plan change. Any clone can then pick it up.

A fresh clone, such as a [Claude Code on the web](https://claude.ai/code) session, has no `.plans` and no plans-cc install. A `SessionStart` hook in the project's committed `.claude/settings.json` sets both up when a session starts:

```json
{
  "hooks": {
    "SessionStart": [
      {
        "matcher": "startup|resume",
        "hooks": [
          {
            "type": "command",
            "command": "npx -y github:mattfordham/plans-cc >/dev/null 2>&1; node ~/.claude/plans-cc/plans-git.js bootstrap >&2 || true",
            "timeout": 120
          }
        ]
      }
    ]
  }
}
```

- `npx -y github:mattfordham/plans-cc` installs the skills, agent, and runtime non-interactively, straight from GitHub (plans-cc is not published to npm). `plans-git.js bootstrap` then attaches `origin/plans` as the `.plans` worktree, or syncs it if it is already attached. It is idempotent, so running it on every `resume` is safe.
- **Keep stdout silent.** Claude Code adds a SessionStart hook's stdout to Claude's context. `bootstrap` writes only to stderr, and the command above discards the installer's output. Its last line is `OK: …`, `Skipped: <reason>`, or `Error: …`.
- **It never blocks a session.** The hook needs network access, and it always exits 0:
  - Before `.plans` is attached, an unreachable remote, a missing plans branch, or no remote at all gives a `Skipped:` line.
  - Once `.plans` is attached, an offline sync prints a `Warning:` and then ends in `Skipped: <remote> unreachable` — it keeps your local plan state and never falsely reports `OK: … synced`.
  - `|| true` covers anything else.
- If a plain local `.plans/` already exists, `bootstrap` refuses (`Error: local .plans/ exists, run /plan-init branch to convert`) and changes nothing.
- To run it only in remote sessions, start the command with `[ "$CLAUDE_CODE_REMOTE" = true ] || exit 0;`. That variable is `true` in claude.ai/code sessions.
- Other `matcher` values are `clear`, `compact`, and `fork`.
- `/plan-cleanup` health-checks the `.plans` worktree (attached, on the plans branch, no stuck sync, upstream set, ignored by the code repo) and never deletes it. Never run `git clean -ffdx` in a branch-mode checkout: `.plans` is ignored, so it deletes the worktree and any uncommitted plan edits. (A single `-f` skips it as a nested repository. Don't rely on that.)

## Filtering

`/plan-list` accepts filters to narrow results:

**By status:**
- `pending` — not yet elaborated
- `elaborated` — planned but not started
- `in-progress` — actively being worked on
- `review` — execution complete, awaiting manual review
- `completed` — archived

**By type:**
- `bug`, `feature`, `refactor`, `chore`

**Special:**
- `all` — includes completed tasks (excluded by default)

## Development

### Project Structure

```
plans-cc/
  package.json          # npm package config (`npm test` runs node:test)
  bin/
    install.js          # Installer (copies skills, agent, and runtime to ~/.claude/)
    dev.js              # Development helper (symlinks instead of copies)
    dashboard.js        # Dashboard
    plan-touch.js       # Project-registry touch
    plans-git.js        # .plans/ commit/sync helper, branch-mode setup and bootstrap
  lib/                  # Runtime modules used by bin/
  test/                 # node:test unit and integration tests
  skills/
    plan-*/SKILL.md     # Task-management skills (36)
    des-*/SKILL.md      # Design-system skills (4)
  agents/
    plan-executor.md    # Sub-agent for task execution
```

### Development Setup

Clone the repo and use the dev script to symlink skills for live editing:

```bash
git clone https://github.com/mattfordham/plans-cc.git
cd plans-cc
node bin/dev.js
```

This creates symlinks from `~/.claude/skills/plan-*` to your local `skills/` directory. Edits to skill files are immediately available in Claude Code without reinstalling.

### How Skills Work

Skills are pure markdown files with YAML frontmatter. They contain no executable code (the Node runtime under `bin/` and `lib/` is separate, and skills call it by path). They're instructions that Claude follows when a user invokes the command. Each skill defines:

- **Frontmatter** — name, description, allowed tools, argument hints
- **Steps** — detailed instructions Claude follows in order
- **Edge cases** — how to handle errors and unusual situations

```markdown
---
name: plan-example
disable-model-invocation: true
argument-hint: "<id>"
allowed-tools:
  - Read
  - Write
  - Edit
  - Bash
description: Short description for skill picker
---

# plan-example

Instructions for Claude on how to execute this skill.
```

### Testing

The Node runtime has automated tests:

```bash
npm test
```

This runs `node:test` over `test/*.test.js`. That covers the unit tests for `lib/` and `test/branch-mode.integration.test.js`, which drives real git in temp repos (a bare origin plus clones) through branch-mode capture, execution worktrees, code checkouts, `bootstrap`, and the plans-branch `**Base:**` guard. Two-clone ID collisions are covered in `test/plans-git.test.js`.

Skills are declarative, not executable code. Test them manually:

1. Run `node bin/dev.js` to symlink skills
2. In a test directory, run `/plan-init`
3. Walk through the full lifecycle:
   - `/plan-capture Test task`
   - `/plan-elaborate 1`
   - `/plan-execute 1`
   - `/plan-complete 1`
4. Verify files in `.plans/` are created and updated correctly

### Publishing

```bash
npm publish
```

Users install with `npx plans-cc` which runs `bin/install.js`.

## License

MIT
