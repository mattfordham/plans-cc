const fs = require("fs");
const path = require("path");
const os = require("os");

// True if <dir>/.plans/config.json exists. Best-effort — any filesystem error
// (permissions, ENOENT, a non-directory in the way) reads as "not a root".
function hasPlansConfig(dir) {
  try {
    return fs.statSync(path.join(dir, ".plans", "config.json")).isFile();
  } catch (_) {
    return false;
  }
}

// Map a path inside .worktrees/<name>/ to the same place in the main checkout:
// drop the first `.worktrees` segment and the worktree name after it. Paths
// outside any .worktrees tree come back resolved and otherwise unchanged.
function mapOutOfWorktree(dir) {
  const resolved = path.resolve(dir);
  const parts = resolved.split(path.sep);
  const i = parts.indexOf(".worktrees");
  if (i === -1) return resolved;
  return [...parts.slice(0, i), ...parts.slice(i + 2)].join(path.sep) || path.sep;
}

// Ascend from startDir to the nearest ancestor containing .plans/config.json,
// returning its absolute path — or null if none is found. This is the shared
// project-root discovery walk (see CLAUDE.md "Project-root discovery"):
//
//   - First hit wins: a nested .plans/ closer to cwd shadows a centralized
//     ancestor, preserving any per-repo setup.
//   - Stop conditions: $HOME (inclusive) and the filesystem root. A root above
//     $HOME still resolves — its walk never reaches $HOME and terminates at the
//     filesystem root instead.
//   - Never throws: a permissions error on any probe simply ends the walk with
//     null, so a skill's init check can't crash.
//
// A startDir inside .worktrees/<name>/ is first mapped back to the main
// checkout by dropping the `.worktrees/<name>` segments and keeping the rest:
// <top>/.worktrees/<name>/<rest> → <top>/<rest>. An execution worktree mirrors
// the repo, so <rest> names the same place in the main checkout. When the
// project root is the git toplevel this is the old collapse (every <rest>
// ascends to the path above .worktrees). When the root is nested below the
// toplevel (a monorepo's packages/<x>/.plans, with worktrees at
// <top>/.worktrees/), it lands on the nested root rather than the toplevel.
// The walk only ever probes main-checkout paths, so it can never return a
// .plans/ that lives inside a worktree (where .plans is a symlink back to the
// root). This does not pull a review out of its worktree — which checkout a
// skill works in is decided separately, from the task's **Worktree:** field.
function findProjectRoot(startDir) {
  try {
    const home = path.resolve(os.homedir());
    let dir = mapOutOfWorktree(startDir);

    while (true) {
      if (hasPlansConfig(dir)) return dir;
      if (dir === home) return null;
      const parent = path.dirname(dir);
      if (parent === dir) return null;
      dir = parent;
    }
  } catch (_) {
    return null;
  }
}

module.exports = { findProjectRoot, mapOutOfWorktree };
