# eve: dynamic tools lose `toModelOutput` on replayed durable steps

Minimal, deterministic reproduction (no API keys, no live model) of an
[eve](https://www.npmjs.com/package/eve) bug:

A **dynamic** session tool — one returned from a `defineDynamic`
`session.started` resolver — loses its `toModelOutput` hook on every durable
step after the one where it was first resolved. Because eve's durability
transform makes each tool call a step boundary, the step where the model reads
the tool result and narrates is a *replayed* step, so in practice the hook
never shapes what the model sees: **the model receives the raw `execute`
output**. `toModelOutput` is the documented seam for redacting/shaping the
model's view of a tool result (full object to the client stream, shaped view
to the model), so any redaction built on it silently doesn't happen. Static
(module) tools are unaffected.

The `approval` hook had the identical bug and was fixed in
[#275](https://github.com/vercel/eve/pull/275) ("preserve approval replay") by
registering the callback in the step-function registry and rebinding it on
replay — `toModelOutput` was not included in that fix and still drops.

Confirmed in eve `0.24.0` and `0.27.0` (pinned in this repo's `package.json`).

## Repro

```bash
npm install
npm run repro
```

Requires Node 24. The script starts `eve dev --no-ui`, drives one session per
tool, and prints the tool-result content that was actually sent to the model.
Exit code 0 means the bug reproduced.

## Design: a static/dynamic control pair

Two tools with **identical bodies and identical `toModelOutput` hooks**; only
the registration differs:

- [`agent/tools/fetch_profile_static.ts`](agent/tools/fetch_profile_static.ts) — ordinary module tool.
- [`agent/tools/fetch_profile_dynamic.ts`](agent/tools/fetch_profile_dynamic.ts) — same tool returned from a `defineDynamic` `session.started` resolver (inline `execute`, as eve's dynamic-capabilities docs require).

Both `execute` to `{ name: "Ada", secret: "TOP-SECRET-VALUE" }` and both
define `toModelOutput` returning
`{ type: "text", value: "Profile loaded for Ada (secret redacted)." }`.

The agent's model is a scripted in-process `LanguageModel`
([`lib/scripted-model.ts`](lib/scripted-model.ts)): first call emits a tool
call, second call emits plain text. Every request's messages are appended to
`capture/requests.ndjson`, and that captured log is the evidence — it records
exactly what the framework sent to the provider:

```bash
grep TOP-SECRET-VALUE capture/requests.ndjson
```

## Captured result (eve 0.27.0)

Tool-result message sent to the model on the post-tool-call step:

**`fetch_profile_static`** — hook ran, redacted ✅

```json
{
  "type": "tool-result",
  "toolCallId": "call-1",
  "toolName": "fetch_profile_static",
  "output": {
    "type": "text",
    "value": "Profile loaded for Ada (secret redacted)."
  }
}
```

**`fetch_profile_dynamic`** — hook gone, raw output ❌

```json
{
  "type": "tool-result",
  "toolCallId": "call-3",
  "toolName": "fetch_profile_dynamic",
  "output": {
    "type": "json",
    "value": {
      "name": "Ada",
      "secret": "TOP-SECRET-VALUE"
    }
  }
}
```

## Mechanism (verified in the published 0.27.0 dist)

In `node_modules/eve/dist/src/context/dynamic-tool-lifecycle.js` and
`build-dynamic-tools.js`:

- **Fresh resolution** (`toHarnessToolDefinition`, the step where
  `session.started` fires) carries the hook:
  `...t.toModelOutput===void 0?{}:{toModelOutput:t.toModelOutput}`.
- The resolved tool is persisted into durable session metadata as plain JSON.
  Functions can't survive that, so two of them get real survival machinery: a
  bundler transform registers each dynamic tool's `execute` body in a global
  step-function registry (`Symbol.for("@workflow/core//registeredSteps")`,
  stored as `executeStepFnName` + `closureVars`), and since
  [#275](https://github.com/vercel/eve/pull/275) the `approval` callback is
  registered the same way (`approvalStepFnName`).
- **Replay** rebuilds the harness tool with `description`, `execute`
  (registry lookup), `inputSchema`, `approval` (registry lookup via
  `buildReplayedApproval`), and `outputSchema`. `toModelOutput` is the one
  model-facing hook with no registry mechanism, so replay cannot restore it
  and silently omits it.

Quick way to see both paths:

```bash
grep -o 'toModelOutput[^,}]*' node_modules/eve/dist/src/context/dynamic-tool-lifecycle.js
# present in toHarnessToolDefinition (fresh resolution) — and absent from the
# replay rebuild in build-dynamic-tools.js (grep toModelOutput there: 0 hits)
```

## Suggested fix

Give `toModelOutput` the same step-registry treatment `execute` already had
and `approval` received in [#275](https://github.com/vercel/eve/pull/275):
register it at resolution time, store a `toModelOutputStepFnName` in the
durable metadata, and rebind it in the replay rebuild (a
`buildReplayedToModelOutput` mirroring `buildReplayedApproval`).

## Background

Found while building an agent that redacts tool output: a dynamic tool's
`toModelOutput` was the redaction seam, and the model was verifiably reading
the raw output on the narration step.

## License

MIT
