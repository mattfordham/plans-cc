#!/usr/bin/env node

// Best-effort CLI over lib/plans-git.js — the one place skills commit and sync
// .plans/. Usage (run from anywhere inside a project):
//
//   node plans-git.js commit [--sync-push] "<msg>"   commit pending .plans/ changes
//   node plans-git.js sync                           pull the plans branch (branch mode),
//                                                    renumber collisions, rebuild counters
//   node plans-git.js renumber                       renumber colliding local ids (branch mode)
//   node plans-git.js mode                           print none|local|inline|branch
//   node plans-git.js is-plans-branch <name>         print yes|no — is <name> the plans
//                                                    branch? (it must never be a **Base:**)
//   node plans-git.js branch-name <type> <NNN-slug>  print the suggested task branch:
//                                                    <type>/<NNN-slug>, prefixed with
//                                                    `<branch_prefix>/` when configured
//   node plans-git.js worktree-path <NNN-slug>       print the execution worktree path
//   node plans-git.js worktree-layout [<NNN-slug>]   print `key: value` lines — toplevel,
//                                                    root, relpath, branch_prefix,
//                                                    worktrees_dir, and with a stem also
//                                                    worktree, workdir, plans_link,
//                                                    plans_target
//   node plans-git.js execution-config               print `worktree: off|default|required|pinned`,
//                                                    `keep: true|false` and `path: <pinned path>`,
//                                                    then `review: pinned` when set, and
//                                                    `pinned_worktree:`/`pinned_workdir:` for
//                                                    either pinned form
//                                                    (the optional `execution` config key)
//   node plans-git.js pinned-ensure [--target <b>]   create the pinned worktree if missing
//   node plans-git.js pinned-claim <NNN-slug> --branch <b> [--target <b>]
//                                                    switch the pinned worktree to a task's branch
//   node plans-git.js pinned-release [--target <b>]  switch it back to <b>, detached
//                                                    (each ends with one `OK: …` or `Error: …` line)
//   node plans-git.js worktree-setup <NNN-slug> [--branch <b>]
//                                                    run the optional `worktree_setup`
//                                                    command inside the task's worktree;
//                                                    prints `Skipped: …`, `OK: …`, or a
//                                                    `Warning: …` plus `  | ` log-tail lines
//
// Setup (run from the project root — the current directory is the root):
//
//   node plans-git.js init-branch [--branch <b>] [--remote <r>] [--no-push] [--force-fallback]
//   node plans-git.js migrate     [--branch <b>] [--remote <r>] [--no-push] [--force-fallback]
//   node plans-git.js join        [--branch <b>] [--remote <r>]
//
// Remote sessions (a SessionStart hook; run from anywhere inside the clone):
//
//   node plans-git.js bootstrap   [--branch <b>] [--remote <r>]
//
//   Idempotent: attaches <remote>/<branch> as the .plans worktree when .plans
//   is missing (join), syncs when it is already in branch mode, refuses a plain
//   local .plans/, and is a quiet no-op when there is no plans branch. It
//   prints NOTHING on stdout — every line (including its final `OK: …`,
//   `Skipped: …`, or `Error: …` line) goes to stderr.
//
// Any problem is printed to stdout as a `Warning: …` line for the model to
// surface; sync/renumber print one `Renumbered #A → #B` line per moved task.
// Setup commands end with exactly one `OK: …` or `Error: …` line. The exit
// code is ALWAYS 0: a skill must never fail because of this.
//
// The lib/ directory is a sibling of this script in BOTH layouts:
//   repo:      bin/plans-git.js      + lib/plans-git.js          → ../lib/plans-git
//   installed: plans-cc/plans-git.js + plans-cc/lib/plans-git.js → ./lib/plans-git
// Try the repo path first, fall back to the installed path.
try {
  let plansGit;
  try {
    plansGit = require("../lib/plans-git");
  } catch (_) {
    plansGit = require("./lib/plans-git");
  }
  let findProjectRoot;
  try {
    ({ findProjectRoot } = require("../lib/find-root"));
  } catch (_) {
    ({ findProjectRoot } = require("./lib/find-root"));
  }

  const args = process.argv.slice(2);
  const subcommand = args.shift();
  // Commit/sync the CENTRALIZED project root, wherever we were invoked from.
  // No root up the tree means this isn't a plans-cc project: do nothing.
  const root = findProjectRoot(process.cwd());

  function parseSetupOpts(argv) {
    const opts = {};
    for (let i = 0; i < argv.length; i++) {
      if (argv[i] === "--branch" || argv[i] === "--remote") opts[argv[i].slice(2)] = argv[++i];
      else if (argv[i].startsWith("--branch=")) opts.branch = argv[i].slice("--branch=".length);
      else if (argv[i].startsWith("--remote=")) opts.remote = argv[i].slice("--remote=".length);
      else if (argv[i] === "--no-push") opts.push = false;
      else if (argv[i] === "--force-fallback") opts.forceFallback = true;
    }
    return opts;
  }

  const printWarnings = (warnings) => {
    for (const w of warnings || []) console.log(`Warning: ${w}`);
  };

  if (subcommand === "mode") {
    console.log(root ? plansGit.detectMode(root) : "none");
  } else if (subcommand === "commit") {
    const syncPush = args.includes("--sync-push");
    const msg = args.filter((a) => a !== "--sync-push").join(" ");
    if (!msg) {
      console.log("Warning: plans-git commit needs a message");
    } else if (root) {
      printWarnings(plansGit.commit(root, msg, { syncPush }).warnings);
    }
  } else if (subcommand === "sync" || subcommand === "renumber") {
    if (root) {
      const res = subcommand === "sync" ? plansGit.sync(root) : plansGit.renumber(root);
      for (const m of res.renumbered || []) console.log(`Renumbered #${m.from} → #${m.to}`);
      printWarnings(res.warnings);
    }
  } else if (subcommand === "branch-name") {
    const [type, stem] = args;
    if (!type || !stem) console.log("Warning: plans-git branch-name needs <type> <NNN-slug>");
    else console.log(plansGit.branchName(root, type, stem));
  } else if (subcommand === "worktree-path" || subcommand === "worktree-layout") {
    // Outside any plans-cc project, place worktrees relative to cwd.
    const stem = args[0];
    const layout = plansGit.worktreeLayout(root || process.cwd(), stem);
    if (subcommand === "worktree-path") {
      if (!stem) console.log("Warning: plans-git worktree-path needs <NNN-slug>");
      else console.log(layout.worktree);
    } else {
      const lines = [
        ["toplevel", layout.toplevel],
        ["root", layout.root],
        ["relpath", layout.relpath],
        ["branch_prefix", layout.branchPrefix || ""],
        ["worktrees_dir", layout.worktreesDir],
      ];
      if (stem) {
        lines.push(
          ["worktree", layout.worktree],
          ["workdir", layout.workdir],
          ["plans_link", layout.plansLink],
          ["plans_target", layout.plansTarget]
        );
      }
      for (const [k, v] of lines) console.log(`${k}: ${v}`);
    }
  } else if (subcommand === "execution-config") {
    const ex = plansGit.readExecutionConfig(root);
    console.log(`worktree: ${ex.worktree}`);
    console.log(`keep: ${ex.keep}`);
    console.log(`path: ${ex.path || ""}`);
    if (ex.review === "pinned") console.log("review: pinned");
    if (ex.worktree === "pinned" || ex.review === "pinned") {
      const l = plansGit.pinnedLayout(root);
      console.log(`pinned_worktree: ${l.worktree}`);
      console.log(`pinned_workdir: ${l.workdir}`);
    }
    if (ex.warning) console.log(`Warning: ${ex.warning}`);
  } else if (subcommand === "pinned-ensure" || subcommand === "pinned-claim" || subcommand === "pinned-release") {
    const flag = (name) => {
      const i = args.indexOf(name);
      return i >= 0 ? args[i + 1] : undefined;
    };
    const target = flag("--target");
    const where = root || process.cwd();
    const report = (res, ok) => {
      if (res.setup && res.setup.ran) {
        if (res.setup.ok) console.log(`OK: worktree setup finished in ${res.setup.seconds}s (log: ${res.setup.logPath})`);
      }
      printWarnings(res.warnings);
      for (const line of (res.setup && res.setup.tail) || []) console.log(`  | ${line}`);
      console.log(res.ok ? `OK: ${ok}` : `Error: ${res.error}`);
    };
    if (subcommand === "pinned-ensure") {
      const res = plansGit.ensurePinned(where, { target });
      report(res, `pinned worktree ${res.worktree}${res.created ? " (created)" : ""}`);
    } else if (subcommand === "pinned-claim") {
      const stem = args[0] && !args[0].startsWith("--") ? args[0] : null;
      const branch = flag("--branch");
      if (!stem || !branch) {
        console.log("Error: pinned-claim needs <NNN-slug> --branch <branch> [--target <branch>]");
      } else {
        const res = plansGit.claimPinned(where, stem, { branch, target });
        report(res, `pinned worktree ${res.worktree} on ${res.branch} (workdir: ${res.workdir})`);
      }
    } else {
      const res = plansGit.releasePinned(where, { target });
      report(res, res.target ? `pinned worktree ${res.worktree} released to ${res.target} (detached)` : `pinned worktree ${res.worktree} does not exist — nothing to release`);
    }
  } else if (subcommand === "worktree-setup") {
    const stem = args[0] && !args[0].startsWith("--") ? args[0] : null;
    const bi = args.indexOf("--branch");
    const branch = bi >= 0 ? args[bi + 1] : undefined;
    if (!stem) {
      console.log("Warning: plans-git worktree-setup needs <NNN-slug>");
    } else {
      const res = plansGit.runWorktreeSetup(root || process.cwd(), stem, { branch });
      if (!res.ran && !res.warnings.length) console.log(`Skipped: ${res.reason}`);
      else if (res.ok) console.log(`OK: worktree setup finished in ${res.seconds}s (log: ${res.logPath})`);
      printWarnings(res.warnings);
      for (const line of res.tail || []) console.log(`  | ${line}`);
    }
  } else if (subcommand === "is-plans-branch") {
    console.log(plansGit.isPlansBranch(args[0] || "", root) ? "yes" : "no");
  } else if (subcommand === "bootstrap") {
    // stdout must stay empty (SessionStart hook output is injected as context).
    const opts = parseSetupOpts(args);
    const res = plansGit.bootstrap(process.cwd(), opts);
    const err = (line) => console.error(line);
    for (const m of res.messages || []) err(m);
    for (const m of res.renumbered || []) err(`Renumbered #${m.from} → #${m.to}`);
    for (const w of res.warnings || []) err(`Warning: ${w}`);
    if (!res.ok) err(`Error: ${res.error}`);
    // bootstrap joins with skipGitignore: true, so it never edits the checkout's
    // .gitignore — no "(commit it)" suffix here. A missing slashless `.plans` line
    // is surfaced as a res.messages hint instead (printed above).
    else if (res.action === "joined") err(`OK: .plans is attached to ${res.remote}/${res.branch}`);
    else if (res.action === "synced") err(`OK: .plans synced with ${res.remote}/${res.branch}`);
    else err(`Skipped: ${res.reason || "nothing to bootstrap"}`);
  } else if (subcommand === "init-branch" || subcommand === "migrate" || subcommand === "join") {
    const opts = parseSetupOpts(args);
    const fn = { "init-branch": plansGit.initBranch, migrate: plansGit.migrate, join: plansGit.join }[subcommand];
    const res = fn(process.cwd(), opts);
    for (const m of res.messages || []) console.log(m);
    printWarnings(res.warnings);
    if (res.ok) {
      const pushed = res.pushed ? `pushed to ${res.remote}/${res.branch}` : "not pushed";
      const detail =
        subcommand === "join"
          ? `.plans is attached to ${res.remote}/${res.branch}${res.gitignoreChanged ? "; added `.plans` to .gitignore (commit it)" : ""}`
          : `.plans is on branch ${res.branch} (${pushed})`;
      console.log(`OK: ${detail}`);
    } else {
      console.log(`Error: ${res.error}`);
    }
  } else {
    console.log(
      `Warning: unknown plans-git subcommand "${subcommand || ""}" (expected commit, sync, renumber, mode, is-plans-branch, branch-name, worktree-path, worktree-layout, execution-config, worktree-setup, pinned-ensure, pinned-claim, pinned-release, init-branch, migrate, join, or bootstrap)`
    );
  }
} catch (err) {
  // bootstrap's stdout must stay empty even when something goes wrong.
  const out = process.argv[2] === "bootstrap" ? console.error : console.log;
  out(`Warning: plans-git failed unexpectedly: ${err && err.message}`);
}

process.exit(0);
