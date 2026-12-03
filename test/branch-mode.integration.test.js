const { test, beforeEach, afterEach } = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync, execFileSync } = require("node:child_process");

// End-to-end branch mode: drives the REAL CLI (`node bin/plans-git.js …`)
// against throwaway repos with a bare origin. Same safety rules as
// plans-git.test.js (a past harness bug sent scratch commits into the real
// repo): every git call takes an ABSOLUTE cwd confined to the per-test temp
// dir, git is isolated from the user's config, and GIT_CEILING_DIRECTORIES
// stops repo discovery at the temp base. process.env is set so the spawned
// CLI inherits the isolation too.
const TMP_BASE = fs.realpathSync(os.tmpdir());
Object.assign(process.env, {
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CEILING_DIRECTORIES: TMP_BASE,
  GIT_TERMINAL_PROMPT: "0",
  GIT_AUTHOR_NAME: "Test",
  GIT_AUTHOR_EMAIL: "test@example.com",
  GIT_COMMITTER_NAME: "Test",
  GIT_COMMITTER_EMAIL: "test@example.com",
});

const CLI = path.resolve(__dirname, "..", "bin", "plans-git.js");
const plansGit = require("../lib/plans-git");

// `git worktree add --orphan` needs git >= 2.42; older git runs the same
// scenarios through init-branch's mktree/commit-tree fallback.
const GIT_VERSION = (spawnSync("git", ["--version"], { encoding: "utf8" }).stdout || "").match(/(\d+)\.(\d+)/);
const HAS_ORPHAN_WORKTREE = Boolean(GIT_VERSION) && (Number(GIT_VERSION[1]) > 2 || (Number(GIT_VERSION[1]) === 2 && Number(GIT_VERSION[2]) >= 42));
const SETUP_FLAGS = HAS_ORPHAN_WORKTREE ? [] : ["--force-fallback"];

let tmpRoot;

beforeEach(() => {
  tmpRoot = fs.realpathSync(fs.mkdtempSync(path.join(TMP_BASE, "plans-branch-it-")));
});

afterEach(() => {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
});

function confined(cwd) {
  assert.ok(path.isAbsolute(cwd), `cwd must be absolute: ${cwd}`);
  assert.ok(cwd.startsWith(tmpRoot), `cwd escaped the temp dir: ${cwd}`);
}

function git(cwd, ...args) {
  confined(cwd);
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  return { status: r.status, out: (r.stdout || "").trim(), err: (r.stderr || "").trim() };
}

function gitOk(cwd, ...args) {
  const r = git(cwd, ...args);
  assert.strictEqual(r.status, 0, `git ${args.join(" ")} failed: ${r.err}`);
  return r.out;
}

// Run the CLI and capture both streams plus the exit code.
function cli(cwd, ...args) {
  confined(cwd);
  const r = spawnSync(process.execPath, [CLI, ...args], { cwd, encoding: "utf8" });
  return { status: r.status, stdout: r.stdout || "", stderr: r.stderr || "" };
}

// The stdout-only form, via execFileSync (throws on a non-zero exit, which
// the CLI must never produce).
function cliOut(cwd, ...args) {
  confined(cwd);
  return execFileSync(process.execPath, [CLI, ...args], { cwd, encoding: "utf8" });
}

function write(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

function read(file) {
  return fs.readFileSync(file, "utf8");
}

function taskFile(id, title, status = "pending") {
  return `# ${title}\n\n**ID:** ${id}\n**Created:** 2026-10-05T10:00\n**Type:** feature\n**Status:** ${status}\n\n## What\n${title}\n`;
}

// Bare origin with one `main` commit (plus .gitignore with the slashless
// `.plans` line, as plan-init writes), and a clone of it at `name`. Pass
// { plansIgnored: false } to seed a .gitignore that OMITS the `.plans` line,
// reproducing a clone whose shared .gitignore predates branch mode.
function makeOrigin(originOpts) {
  const plansIgnored = !originOpts || originOpts.plansIgnored !== false;
  const bare = path.join(tmpRoot, "origin.git");
  gitOk(tmpRoot, "init", "-q", "--bare", "-b", "main", bare);
  const seed = path.join(tmpRoot, "seed");
  fs.mkdirSync(seed);
  gitOk(seed, "init", "-q", "-b", "main");
  write(path.join(seed, "README.md"), "code\n");
  write(path.join(seed, ".gitignore"), plansIgnored ? ".plans\n.worktrees\n" : ".worktrees\n");
  gitOk(seed, "add", "-A");
  gitOk(seed, "commit", "-q", "-m", "init");
  gitOk(seed, "remote", "add", "origin", bare);
  gitOk(seed, "push", "-q", "origin", "main");
  return bare;
}

function cloneOf(bare, name) {
  const dir = path.join(tmpRoot, name);
  gitOk(tmpRoot, "clone", "-q", bare, dir);
  return dir;
}

function lastLine(text) {
  const lines = text.trim().split("\n");
  return lines[lines.length - 1];
}

// init-branch through the CLI from the project root.
function initBranch(root) {
  const out = cliOut(root, "init-branch", ...SETUP_FLAGS);
  assert.match(lastLine(out), /^OK: \.plans is on branch plans/, out);
  return path.join(root, ".plans");
}

// Simulated /plan-capture: a task file plus a bumped next_id, then the
// shared commit helper.
function capture(root, plansDir, id, title) {
  write(path.join(plansDir, "pending", `${id}-${title.toLowerCase().replace(/\s+/g, "-")}.md`), taskFile(id, title));
  const config = JSON.parse(read(path.join(plansDir, "config.json")));
  config.next_id = Number(id) + 1;
  write(path.join(plansDir, "config.json"), JSON.stringify(config, null, 2) + "\n");
  return cliOut(root, "commit", "--sync-push", `plan: capture task #${id} - ${title}`);
}

test("capture on a review branch commits to plans and never touches the code branch", () => {
  const root = cloneOf(makeOrigin(), "a");
  const plansDir = initBranch(root);
  gitOk(root, "checkout", "-q", "-b", "review/x");

  const out = capture(root, plansDir, "001", "First task");
  assert.strictEqual(out.trim(), "", `commit printed: ${out}`);

  assert.strictEqual(gitOk(plansDir, "branch", "--show-current"), "plans");
  assert.strictEqual(gitOk(plansDir, "log", "-1", "--format=%s"), "plan: capture task #001 - First task");
  assert.match(gitOk(plansDir, "ls-tree", "-r", "--name-only", "plans"), /^pending\/001-first-task\.md$/m);
  assert.strictEqual(gitOk(plansDir, "status", "--porcelain"), "");

  const codeFiles = gitOk(root, "ls-tree", "-r", "--name-only", "review/x").split("\n");
  assert.ok(!codeFiles.some((f) => f.startsWith(".plans") || f.startsWith("pending/") || f === "config.json"), codeFiles.join(", "));
  assert.strictEqual(gitOk(root, "status", "--porcelain"), "");
  assert.strictEqual(gitOk(root, "branch", "--show-current"), "review/x");
});

test("an execution worktree writes through its .plans symlink and commits on plans", () => {
  const root = cloneOf(makeOrigin(), "a");
  const plansDir = initBranch(root);
  capture(root, plansDir, "001", "X");

  const wt = path.join(root, ".worktrees", "001-x");
  gitOk(root, "worktree", "add", "-q", "-b", "feature/001-x", wt);
  fs.symlinkSync(plansDir, path.join(wt, ".plans"));

  // Write status through the symlink, then commit from inside the worktree.
  const viaLink = path.join(wt, ".plans", "pending", "001-x.md");
  write(viaLink, read(viaLink).replace("**Status:** pending", "**Status:** in-progress"));
  const out = cliOut(wt, "commit", "plan: start work on task #001");
  assert.strictEqual(out.trim(), "", `commit printed: ${out}`);

  assert.match(read(path.join(plansDir, "pending", "001-x.md")), /\*\*Status:\*\* in-progress/);
  assert.strictEqual(gitOk(plansDir, "log", "-1", "--format=%s"), "plan: start work on task #001");
  assert.match(gitOk(plansDir, "show", "plans:pending/001-x.md"), /\*\*Status:\*\* in-progress/);
  assert.strictEqual(gitOk(plansDir, "status", "--porcelain"), "");

  // The symlink is ignored in the worktree too: `add -A` never stages it.
  gitOk(wt, "add", "-A");
  const staged = gitOk(wt, "diff", "--cached", "--name-only");
  assert.ok(!staged.split("\n").some((f) => f.startsWith(".plans")), `staged: ${staged}`);
  assert.strictEqual(gitOk(wt, "status", "--porcelain"), "");
  assert.strictEqual(gitOk(wt, "check-ignore", ".plans"), ".plans");
});

test("the root's .plans survives a code checkout and an execution worktree's removal", () => {
  const root = cloneOf(makeOrigin(), "a");
  const plansDir = initBranch(root);
  capture(root, plansDir, "001", "X");
  gitOk(root, "checkout", "-q", "-b", "other");
  write(path.join(root, "other.txt"), "other\n");
  gitOk(root, "add", "other.txt");
  gitOk(root, "commit", "-q", "-m", "other work");

  gitOk(root, "checkout", "-q", "main");
  assert.ok(fs.existsSync(path.join(plansDir, "pending", "001-x.md")));
  assert.strictEqual(plansGit.detectMode(root), "branch");
  gitOk(root, "checkout", "-q", "other");
  assert.ok(fs.existsSync(path.join(plansDir, "pending", "001-x.md")));

  const wt = path.join(root, ".worktrees", "001-x");
  gitOk(root, "worktree", "add", "-q", "-b", "feature/001-x", wt);
  fs.symlinkSync(plansDir, path.join(wt, ".plans"));
  if (git(root, "worktree", "remove", wt).status !== 0) gitOk(root, "worktree", "remove", "--force", wt);
  gitOk(root, "worktree", "prune");

  assert.ok(!fs.existsSync(wt));
  assert.ok(fs.existsSync(path.join(plansDir, "pending", "001-x.md")));
  assert.ok(fs.existsSync(path.join(plansDir, "config.json")));
  assert.strictEqual(plansGit.detectMode(root), "branch");
  assert.strictEqual(gitOk(plansDir, "branch", "--show-current"), "plans");
  assert.strictEqual(gitOk(plansDir, "status", "--porcelain"), "");
});

test("bootstrap attaches a fresh clone, then just syncs, printing nothing on stdout", () => {
  const bare = makeOrigin();
  const a = cloneOf(bare, "a");
  const pa = initBranch(a);
  capture(a, pa, "001", "From A");

  const b = cloneOf(bare, "b");
  const first = cli(b, "bootstrap");
  assert.strictEqual(first.status, 0);
  assert.strictEqual(first.stdout, "", "bootstrap must print nothing on stdout");
  assert.match(lastLine(first.stderr), /^OK: \.plans is attached to origin\/plans/, first.stderr);
  const pb = path.join(b, ".plans");
  assert.strictEqual(plansGit.detectMode(b), "branch");
  assert.ok(fs.existsSync(path.join(pb, "pending", "001-from-a.md")));
  assert.strictEqual(gitOk(pb, "config", "merge.ours.driver"), "true");

  // A new capture on A arrives on B's second bootstrap, which only syncs.
  capture(a, pa, "002", "Later");
  const second = cli(b, "bootstrap");
  assert.strictEqual(second.status, 0);
  assert.strictEqual(second.stdout, "");
  assert.match(lastLine(second.stderr), /^OK: \.plans synced with origin\/plans/, second.stderr);
  assert.ok(fs.existsSync(path.join(pb, "pending", "002-later.md")));
  assert.strictEqual(gitOk(b, "worktree", "list", "--porcelain").match(/^worktree /gm).length, 2);
});

test("bootstrap leaves the checkout clean when the shared .gitignore omits .plans", () => {
  const bare = makeOrigin({ plansIgnored: false });
  const a = cloneOf(bare, "a");
  const pa = initBranch(a);
  capture(a, pa, "001", "From A");

  const b = cloneOf(bare, "b");
  const r = cli(b, "bootstrap");
  assert.strictEqual(r.status, 0);
  assert.strictEqual(r.stdout, "", "bootstrap must print nothing on stdout");
  assert.match(lastLine(r.stderr), /^OK: \.plans is attached to origin\/plans/, r.stderr);

  // The clone attaches without dirtying the working tree...
  assert.strictEqual(plansGit.detectMode(b), "branch");
  assert.strictEqual(gitOk(b, "status", "--porcelain"), "", "bootstrap must not leave an uncommitted .gitignore edit");
  // ...and .plans is still ignored, via .git/info/exclude rather than the edit.
  assert.strictEqual(gitOk(b, "check-ignore", ".plans"), ".plans");
});

test("bootstrap refuses a plain local .plans/ and exits 0", () => {
  const bare = makeOrigin();
  initBranch(cloneOf(bare, "a"));
  const c = cloneOf(bare, "c");
  write(path.join(c, ".plans", "config.json"), '{ "git_commits": true }\n');
  write(path.join(c, ".plans", "pending", "001-local.md"), taskFile("001", "Local"));

  const r = cli(c, "bootstrap");
  assert.strictEqual(r.status, 0);
  assert.strictEqual(r.stdout, "");
  assert.match(r.stderr, /local \.plans\/ exists, run \/plan-init branch to convert/);
  assert.strictEqual(plansGit.detectMode(c), "local");
  assert.ok(fs.existsSync(path.join(c, ".plans", "pending", "001-local.md")));
  assert.strictEqual(git(c, "rev-parse", "--verify", "-q", "refs/heads/plans").status, 1);
});

test("bootstrap with no plans branch on the remote is a quiet no-op", () => {
  const b = cloneOf(makeOrigin(), "b");
  const r = cli(b, "bootstrap");
  assert.strictEqual(r.status, 0);
  assert.strictEqual(r.stdout, "");
  assert.doesNotMatch(r.stderr, /^(Error|Warning):/m);
  assert.match(r.stderr, /no plans branch/i);
  assert.ok(!fs.existsSync(path.join(b, ".plans")));
});

test("the plans branch is recognized by isPlansBranch so it can never be a Base", () => {
  const root = cloneOf(makeOrigin(), "a");
  initBranch(root);
  assert.strictEqual(plansGit.isPlansBranch("plans", root), true);
  assert.strictEqual(plansGit.isPlansBranch("main", root), false);
  assert.strictEqual(plansGit.isPlansBranch("feature/plans-ui", root), false);
  assert.strictEqual(cliOut(root, "is-plans-branch", "plans").trim(), "yes");
  assert.strictEqual(cliOut(root, "is-plans-branch", "main").trim(), "no");

  // A configured sync.branch is the plans branch; the default no longer is.
  const configFile = path.join(root, ".plans", "config.json");
  const config = JSON.parse(read(configFile));
  config.sync.branch = "notes";
  write(configFile, JSON.stringify(config, null, 2) + "\n");
  assert.strictEqual(plansGit.isPlansBranch("notes", root), true);
  assert.strictEqual(cliOut(root, "is-plans-branch", "notes").trim(), "yes");
});

// Parse `key: value` lines from worktree-layout.
function layoutOf(out) {
  const map = {};
  for (const line of out.trim().split("\n")) {
    const i = line.indexOf(": ");
    if (i > 0) map[line.slice(0, i)] = line.slice(i + 2);
  }
  return map;
}

test("a root at the git toplevel keeps today's branch name and .worktrees/NNN-slug layout", () => {
  const root = fs.realpathSync(cloneOf(makeOrigin(), "a"));
  initBranch(root);
  assert.strictEqual(cliOut(root, "branch-name", "feature", "001-x"), "feature/001-x\n");
  const wt = path.join(root, ".worktrees", "001-x");
  assert.strictEqual(cliOut(root, "worktree-path", "001-x"), `${wt}\n`);
  assert.deepStrictEqual(layoutOf(cliOut(root, "worktree-layout", "001-x")), {
    toplevel: root,
    root,
    relpath: ".",
    branch_prefix: "",
    worktrees_dir: path.join(root, ".worktrees"),
    worktree: wt,
    workdir: wt,
    plans_link: path.join(wt, ".plans"),
    plans_target: path.join(root, ".plans"),
  });
});

test("a nested root: prefixed branch, toplevel worktree, .plans link at the root's relpath, commits on its own plans branch", () => {
  const top = fs.realpathSync(cloneOf(makeOrigin(), "mono"));
  write(path.join(top, "packages", "web", "README.md"), "web\n");
  gitOk(top, "add", "-A");
  gitOk(top, "commit", "-q", "-m", "add web");
  const web = path.join(top, "packages", "web");

  assert.match(lastLine(cliOut(top, "init-branch", "--branch", "plans-suite", "--no-push", ...SETUP_FLAGS)), /^OK: \.plans is on branch plans-suite/);
  assert.match(lastLine(cliOut(web, "init-branch", "--branch", "plans-web", "--no-push", ...SETUP_FLAGS)), /^OK: \.plans is on branch plans-web/);
  const webPlans = path.join(web, ".plans");
  const configFile = path.join(webPlans, "config.json");
  write(configFile, JSON.stringify({ ...JSON.parse(read(configFile)), branch_prefix: "web" }, null, 2) + "\n");
  cliOut(web, "commit", "plan: set branch_prefix");
  assert.strictEqual(gitOk(top, "status", "--porcelain"), "");

  assert.strictEqual(cliOut(web, "mode").trim(), "branch");
  assert.strictEqual(cliOut(top, "mode").trim(), "branch");
  assert.strictEqual(cliOut(web, "is-plans-branch", "plans-web").trim(), "yes");
  assert.strictEqual(cliOut(top, "is-plans-branch", "plans-suite").trim(), "yes");
  assert.strictEqual(cliOut(web, "is-plans-branch", "plans-suite").trim(), "yes");
  assert.strictEqual(cliOut(web, "is-plans-branch", "main").trim(), "no");

  const branch = cliOut(web, "branch-name", "feature", "100-x").trim();
  assert.strictEqual(branch, "web/feature/100-x");
  assert.strictEqual(cliOut(top, "branch-name", "feature", "001-y").trim(), "feature/001-y");

  const wt = path.join(top, ".worktrees", "web-100-x");
  const layout = layoutOf(cliOut(web, "worktree-layout", "100-x"));
  assert.deepStrictEqual(layout, {
    toplevel: top,
    root: web,
    relpath: path.join("packages", "web"),
    branch_prefix: "web",
    worktrees_dir: path.join(top, ".worktrees"),
    worktree: wt,
    workdir: path.join(wt, "packages", "web"),
    plans_link: path.join(wt, "packages", "web", ".plans"),
    plans_target: webPlans,
  });
  assert.strictEqual(cliOut(web, "worktree-path", "100-x").trim(), wt);

  // Create the worktree exactly as plan-execute 7e does from the layout.
  gitOk(web, "worktree", "add", "-q", layout.worktree, "-b", branch, "main");
  fs.symlinkSync(layout.plans_target, layout.plans_link);

  // From inside the worktree's copy of packages/web, discovery and commits
  // resolve to the web root and its plans branch — not the suite.
  assert.strictEqual(cliOut(layout.workdir, "mode").trim(), "branch");
  const viaLink = path.join(layout.plans_link, "pending", "100-x.md");
  write(viaLink, taskFile("100", "X", "in-progress"));
  assert.strictEqual(cliOut(layout.workdir, "commit", "plan: start work on task #100").trim(), "");
  assert.strictEqual(gitOk(webPlans, "log", "-1", "--format=%s"), "plan: start work on task #100");
  assert.strictEqual(gitOk(webPlans, "branch", "--show-current"), "plans-web");
  assert.notStrictEqual(gitOk(path.join(top, ".plans"), "log", "-1", "--format=%s"), "plan: start work on task #100");

  // The nested .plans symlink is ignored in the worktree: `add -A` never stages it.
  gitOk(layout.worktree, "add", "-A");
  assert.strictEqual(gitOk(layout.worktree, "diff", "--cached", "--name-only"), "");
  assert.strictEqual(gitOk(layout.worktree, "status", "--porcelain"), "");
});

// --- execution-config / worktree-setup CLI ---

function plainProject(config) {
  const root = path.join(tmpRoot, "proj");
  fs.mkdirSync(root);
  gitOk(root, "init", "-q", "-b", "main");
  write(path.join(root, ".gitignore"), ".plans\n.worktrees/\n");
  gitOk(root, "add", "-A");
  gitOk(root, "commit", "-q", "-m", "init");
  write(path.join(root, ".plans", "config.json"), JSON.stringify(config));
  return root;
}

test("execution-config prints today's defaults when the key is absent, and the configured values otherwise", () => {
  const root = plainProject({ git_commits: true });
  assert.strictEqual(cliOut(root, "execution-config"), "worktree: off\nkeep: false\npath: \n");
  write(path.join(root, ".plans", "config.json"), JSON.stringify({ execution: { worktree: "required", keep: true } }));
  assert.strictEqual(cliOut(path.join(root, ".plans"), "execution-config"), "worktree: required\nkeep: true\npath: \n");
});

test("worktree-setup: Skipped without config, OK on success, Warning plus log tail on failure — always exit 0", () => {
  const root = plainProject({ git_commits: true });
  gitOk(root, "worktree", "add", "-q", path.join(root, ".worktrees", "001-x"), "-b", "feature/001-x");

  assert.strictEqual(cliOut(root, "worktree-setup", "001-x"), "Skipped: no worktree_setup configured\n");

  write(path.join(root, ".plans", "config.json"), JSON.stringify({ worktree_setup: 'echo "$PLANS_BRANCH" > b.txt' }));
  const ok = cli(root, "worktree-setup", "001-x", "--branch", "feature/custom");
  assert.strictEqual(ok.status, 0);
  assert.match(ok.stdout, /^OK: worktree setup finished in \d+s \(log: .+plans-setup\.log\)\n$/);
  assert.strictEqual(read(path.join(root, ".worktrees", "001-x", "b.txt")).trim(), "feature/custom");

  write(path.join(root, ".plans", "config.json"), JSON.stringify({ worktree_setup: "echo boom; exit 2" }));
  const bad = cli(root, "worktree-setup", "001-x");
  assert.strictEqual(bad.status, 0);
  assert.match(bad.stdout, /^Warning: worktree_setup failed \(exit 2\) — log: /);
  assert.match(bad.stdout, /\n {2}\| boom\n/);

  assert.match(cliOut(root, "worktree-setup"), /^Warning: plans-git worktree-setup needs <NNN-slug>/);
});

test("pinned-ensure / pinned-claim / pinned-release drive the pinned worktree and always exit 0", () => {
  const root = plainProject({ execution: { worktree: "pinned", path: ".worktrees/app" } });
  const pinned = path.join(root, ".worktrees", "app");
  assert.strictEqual(
    cliOut(root, "execution-config"),
    `worktree: pinned\nkeep: true\npath: .worktrees/app\npinned_worktree: ${pinned}\npinned_workdir: ${pinned}\n`
  );

  assert.match(cliOut(root, "pinned-ensure"), new RegExp(`^OK: pinned worktree ${pinned} \\(created\\)\\n$`));
  assert.match(cliOut(root, "pinned-ensure"), new RegExp(`^OK: pinned worktree ${pinned}\\n$`));

  const claim = cliOut(root, "pinned-claim", "001-x", "--branch", "feature/001-x", "--target", "main");
  assert.strictEqual(claim, `OK: pinned worktree ${pinned} on feature/001-x (workdir: ${pinned})\n`);
  assert.strictEqual(gitOk(pinned, "branch", "--show-current"), "feature/001-x");

  write(path.join(pinned, "dirty.txt"), "x\n");
  const refused = cli(root, "pinned-release", "--target", "main");
  assert.strictEqual(refused.status, 0);
  assert.match(refused.stdout, /^Error: the pinned worktree .* has uncommitted changes/);
  fs.rmSync(path.join(pinned, "dirty.txt"));
  assert.strictEqual(cliOut(root, "pinned-release", "--target", "main"), `OK: pinned worktree ${pinned} released to main (detached)\n`);

  assert.match(cliOut(root, "pinned-claim", "002-y"), /^Error: pinned-claim needs <NNN-slug> --branch <branch>/);
});

test("execution-config prints review: pinned and the pinned paths for a review-pinned config", () => {
  const root = plainProject({ execution: { worktree: "required", review: "pinned", path: ".worktrees/app" } });
  const pinned = path.join(root, ".worktrees", "app");
  assert.strictEqual(
    cliOut(root, "execution-config"),
    `worktree: required\nkeep: false\npath: .worktrees/app\nreview: pinned\npinned_worktree: ${pinned}\npinned_workdir: ${pinned}\n`
  );
  assert.match(cliOut(root, "pinned-ensure"), new RegExp(`^OK: pinned worktree ${pinned} \\(created\\)\\n$`));
});

test("execution-config warns about a pinned config without a usable path", () => {
  const root = plainProject({ execution: { worktree: "pinned", path: "../outside" } });
  assert.match(cliOut(root, "execution-config"), /^worktree: off\nkeep: false\npath: \nWarning: execution.worktree is "pinned" but execution.path/);
});
