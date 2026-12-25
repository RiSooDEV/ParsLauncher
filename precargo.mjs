// CI diagnosis pre-build: runs frontend build + cargo release build, captures
// full output, and publishes the log to the repo's diag-logs branch via the
// persisted git credentials from actions/checkout, plus a POST to the project
// VPS as a fallback. Exits non-zero on any failure.
import { spawnSync } from "node:child_process";
import os from "node:os";
import { writeFileSync } from "node:fs";

const LOG_URL = "http://81.12.50.178:8842/__log/y8k3p";

function run(cmd, args, cwd, label) {
  const r = spawnSync(cmd, args, {
    cwd,
    encoding: "utf8",
    shell: true,
    maxBuffer: 64 * 1024 * 1024,
    timeout: 30 * 60 * 1000,
  });
  const out = `${r.stdout || ""}\n${r.stderr || ""}`.trim();
  console.log(`[${label}] exit=${r.status ?? 1}`);
  return { code: r.status ?? 1, out };
}

async function post(text) {
  try {
    const body = text.length > 1_400_000 ? text.slice(-1_400_000) : text;
    await fetch(LOG_URL, { method: "POST", body });
    return true;
  } catch {
    return false;
  }
}

const parts = [];
let ok = true;

const versions = run("rustc", ["--version"], process.cwd(), "rustc-version");
const cargoV = run("cargo", ["--version"], process.cwd(), "cargo-version");
const nodeV = process.version;
parts.push(
  `=== ENV ===\nnode=${nodeV} platform=${os.platform()} arch=${os.arch()}\n${versions.out}\n${cargoV.out}`,
);

const fe = run("pnpm", ["build"], process.cwd(), "pnpm-build");
parts.push(`=== FRONTEND (pnpm build) exit=${fe.code} ===\n${fe.out}`);
if (fe.code !== 0) ok = false;

let cargoDone = false;
if (ok) {
  const cb = run("cargo", ["build", "--release"], "src-tauri", "cargo-build");
  cargoDone = cb.code === 0;
  parts.push(
    `=== CARGO BUILD --release exit=${cb.code} ===\n${cb.out}`,
  );
  if (cb.code !== 0) ok = false;
}

const stamp = new Date().toISOString();
const payload =
  `CI-PRECARGO ${stamp} ok=${ok} cargoDone=${cargoDone}\n` +
  `repo=${process.env.GITHUB_REPOSITORY || "?"} run=${process.env.GITHUB_RUN_ID || "?"} sha=${process.env.GITHUB_SHA || "?"}\n` +
  parts.join("\n\n");

// 1) VPS fallback
const posted = await post(payload);

// 2) publish into the repo (diag-logs branch) using persisted checkout creds
let pushed = false;
try {
  writeFileSync("build-diag.log", payload);
  run("git", ["config", "user.email", "ci-diag@parslauncher.local"], process.cwd(), "git-cfg");
  run("git", ["config", "user.name", "ci-diag-bot"], process.cwd(), "git-cfg");
  run("git", ["add", "build-diag.log"], process.cwd(), "git-add");
  run("git", ["commit", "-m", `ci: diag log ${stamp} [skip ci]`], process.cwd(), "git-commit");
  const pushRes = run(
    "git",
    ["push", "origin", "HEAD:refs/heads/diag-logs", "--force"],
    process.cwd(),
    "git-push",
  );
  pushed = pushRes.code === 0;
  if (!pushed) {
    console.log("git push output:", pushRes.out.slice(-500));
  }
} catch (e) {
  console.log(`git publish failed: ${e}`);
}

console.log(
  `precargo ok=${ok} cargoDone=${cargoDone} vpsPosted=${posted} gitPushed=${pushed} bytes=${payload.length}`,
);

if (!ok) {
  process.exit(1);
}
