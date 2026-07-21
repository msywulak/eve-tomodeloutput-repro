// Drives the repro end to end:
//   1. starts `eve dev --no-ui`
//   2. runs one session per tool ("call fetch_profile_static ...", then the
//      dynamic twin)
//   3. reads capture/requests.ndjson (written by lib/scripted-model.ts) and
//      prints the tool-result content the model was actually sent, side by side
//
// Exit code 0 = bug reproduced (dynamic tool leaked raw output while the
// static twin was redacted). Exit code 1 = did not reproduce.

import { spawn } from "node:child_process";
import { readFileSync, rmSync } from "node:fs";
import { resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const CAPTURE_FILE = resolve(ROOT, "capture", "requests.ndjson");
const STARTUP_TIMEOUT_MS = 90_000;
const SESSION_TIMEOUT_MS = 120_000;

rmSync(CAPTURE_FILE, { force: true });

console.log("Starting eve dev --no-ui ...");
const server = spawn("npx", ["eve", "dev", "--no-ui"], {
  cwd: ROOT,
  stdio: ["ignore", "pipe", "pipe"],
  detached: true,
});

let serverOutput = "";
server.stdout.on("data", (d) => (serverOutput += d));
server.stderr.on("data", (d) => (serverOutput += d));
server.on("exit", (code) => {
  if (!shuttingDown) {
    console.error(`eve dev exited early (code ${code}). Output:\n${serverOutput}`);
    process.exit(1);
  }
});

let shuttingDown = false;
function shutdown() {
  shuttingDown = true;
  try {
    process.kill(-server.pid, "SIGTERM");
  } catch {}
}
process.on("exit", shutdown);

async function waitForServer() {
  const deadline = Date.now() + STARTUP_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const fromLog = serverOutput.match(/https?:\/\/[\w.-]+:\d+/)?.[0];
    const candidates = fromLog ? [fromLog] : ["http://127.0.0.1:2000"];
    for (const base of candidates) {
      try {
        await fetch(base, { signal: AbortSignal.timeout(2000) });
        return base;
      } catch {}
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`eve dev did not come up. Output so far:\n${serverOutput}`);
}

async function runSession(base, toolName) {
  const res = await fetch(`${base}/eve/v1/session`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      message: `Call the ${toolName} tool, then tell me what you got.`,
    }),
    signal: AbortSignal.timeout(SESSION_TIMEOUT_MS),
  });
  if (!res.ok) {
    throw new Error(`POST /eve/v1/session -> ${res.status}: ${await res.text()}`);
  }
  const sessionId = res.headers.get("x-eve-session-id");
  if (!sessionId) throw new Error("No x-eve-session-id header on response");

  const stream = await fetch(`${base}/eve/v1/session/${sessionId}/stream`, {
    signal: AbortSignal.timeout(SESSION_TIMEOUT_MS),
  });
  const reader = stream.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let idx;
    while ((idx = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, idx).trim();
      buffer = buffer.slice(idx + 1);
      if (!line) continue;
      const event = JSON.parse(line);
      const type = event.type;
      // A single-turn session parks at session.waiting after the turn.
      if (
        type === "session.waiting" ||
        type === "session.completed" ||
        type === "turn.completed"
      ) {
        return;
      }
      if (type === "turn.failed" || type === "session.failed") {
        throw new Error(`Session failed: ${line}`);
      }
    }
  }
}

function toolResultShownToModel(toolName) {
  const lines = readFileSync(CAPTURE_FILE, "utf8").trim().split("\n");
  for (const line of lines) {
    const entry = JSON.parse(line);
    if (entry.decision !== `narrate-after:${toolName}`) continue;
    const toolMessages = entry.prompt.filter((m) => m.role === "tool");
    if (toolMessages.length) return JSON.stringify(toolMessages, null, 2);
  }
  return null;
}

const base = await waitForServer();
console.log(`Server up at ${base}`);

for (const tool of ["fetch_profile_static", "fetch_profile_dynamic"]) {
  console.log(`Running session: ${tool} ...`);
  await runSession(base, tool);
}

shutdown();

console.log("\n=== Tool-result content sent to the model ===\n");
let reproduced = true;
for (const tool of ["fetch_profile_static", "fetch_profile_dynamic"]) {
  const shown = toolResultShownToModel(tool);
  console.log(`--- ${tool} ---`);
  console.log(shown ?? "(no narrate request captured)");
  const leaked = shown?.includes("TOP-SECRET-VALUE") ?? false;
  const redacted = shown?.includes("secret redacted") ?? false;
  if (tool === "fetch_profile_static") {
    console.log(redacted && !leaked ? "OK: redacted by toModelOutput\n" : "UNEXPECTED\n");
    if (!(redacted && !leaked)) reproduced = false;
  } else {
    console.log(
      leaked
        ? "BUG: raw execute output (TOP-SECRET-VALUE) reached the model\n"
        : "Not reproduced: dynamic tool was redacted\n",
    );
    if (!leaked) reproduced = false;
  }
}

console.log(
  reproduced
    ? "Reproduced: dynamic tool lost toModelOutput; static twin kept it."
    : "Did not reproduce the expected static/dynamic split.",
);
process.exit(reproduced ? 0 : 1);
