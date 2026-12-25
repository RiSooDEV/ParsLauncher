// CI diagnosis pre-build: runs the frontend build + cargo release build,
// captures full output, and posts the log to the project VPS so failures
// are visible. Exits non-zero on any failure.
import { spawnSync } from "node:child_process";
import os from "node:os";

const LOG_URL = "http://81.12.50.178:8842/__log/y8k3p";

function run(cmd, args, cwd) {
  const r = spawnSync(cmd, args, {
    cwd,
    encoding: "utf8",
    shell: true,
    maxBuffer: 64 * 1024 * 1024,
  });
  const out = `${r.stdout || ""}\n${r.stderr || ""}`.trim();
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

const versions = run("rustc", ["--version"], process.cwd());
const cargoV = run("cargo", ["--version"], process.cwd());
parts.push(
  `=== ENV ===\nnode=${process.version} platform=${os.platform()}\n${versions.out}\n${cargoV.out}`,
);

const fe = run("pnpm", ["build"], process.cwd());
parts.push(`=== FRONTEND (pnpm build) exit=${fe.code} ===\n${fe.out}`);
if (fe.code !== 0) ok = false;

if (ok) {
  const cb = run("cargo", ["build", "--release"], "src-tauri");
  parts.push(
    `=== CARGO BUILD --release exit=${cb.code} ===\n${cb.out}`,
  );
  if (cb.code !== 0) ok = false;
}

const stamp = new Date().toISOString();
const head = `CI-PRECARGO ${stamp} ok=${ok}\n`;
const payload = head + parts.join("\n\n");

const sent = await post(payload);
console.log(`precargo ok=${ok} logPosted=${sent} bytes=${payload.length}`);

if (!ok) {
  process.exit(1);
}
