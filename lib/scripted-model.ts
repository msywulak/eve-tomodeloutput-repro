import { appendFileSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";
import type {
  LanguageModelV4,
  LanguageModelV4CallOptions,
  LanguageModelV4StreamPart,
  LanguageModelV4Usage,
} from "@ai-sdk/provider";

// A fully scripted LanguageModel (AI SDK spec v4). No network, no API keys.
//
// Behavior per call:
//   - If the prompt does not yet contain a tool result -> emit a tool call to
//     whichever fetch_profile_* tool the user message names.
//   - If it does -> emit a short text reply and stop.
//
// Every call appends the exact messages it received to
// capture/requests.ndjson. That file is the repro's evidence: it shows the
// tool-result content the framework actually sent to the model provider.

const CAPTURE_DIR = resolve(process.cwd(), "capture");
const CAPTURE_FILE = resolve(CAPTURE_DIR, "requests.ndjson");

const TOOL_NAMES = ["fetch_profile_static", "fetch_profile_dynamic"] as const;

const zeroUsage: LanguageModelV4Usage = {
  inputTokens: { total: 0, noCache: 0, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 0, text: 0, reasoning: 0 },
};

let callCounter = 0;

function captureRequest(prompt: unknown, decision: string): void {
  mkdirSync(CAPTURE_DIR, { recursive: true });
  appendFileSync(
    CAPTURE_FILE,
    JSON.stringify({ call: ++callCounter, decision, prompt }) + "\n",
  );
}

function pickTargetTool(prompt: LanguageModelV4CallOptions["prompt"]): string {
  const userText = prompt
    .filter((m) => m.role === "user")
    .map((m) =>
      typeof m.content === "string"
        ? m.content
        : m.content
            .map((part) => (part.type === "text" ? part.text : ""))
            .join(" "),
    )
    .join(" ");
  return TOOL_NAMES.find((name) => userText.includes(name)) ?? TOOL_NAMES[0];
}

function hasToolResult(prompt: LanguageModelV4CallOptions["prompt"]): boolean {
  return prompt.some((m) => m.role === "tool");
}

function streamOf(
  parts: LanguageModelV4StreamPart[],
): ReadableStream<LanguageModelV4StreamPart> {
  return new ReadableStream({
    start(controller) {
      for (const part of parts) controller.enqueue(part);
      controller.close();
    },
  });
}

export const scriptedModel: LanguageModelV4 = {
  specificationVersion: "v4",
  provider: "scripted",
  modelId: "scripted-repro-model",
  supportedUrls: {},

  async doGenerate(options) {
    const { stream } = await this.doStream(options);
    const reader = stream.getReader();
    const content = [];
    let finishReason = { unified: "stop" as const, raw: undefined };
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value.type === "tool-call") content.push(value);
      if (value.type === "text-delta")
        content.push({ type: "text" as const, text: value.delta });
      if (value.type === "finish") finishReason = value.finishReason as never;
    }
    return { content, finishReason, usage: zeroUsage, warnings: [] };
  },

  async doStream(options: LanguageModelV4CallOptions) {
    const target = pickTargetTool(options.prompt);
    const narrating = hasToolResult(options.prompt);
    captureRequest(
      options.prompt,
      narrating ? `narrate-after:${target}` : `call-tool:${target}`,
    );

    if (!narrating) {
      const id = `call-${callCounter}`;
      return {
        stream: streamOf([
          { type: "stream-start", warnings: [] },
          { type: "tool-input-start", id, toolName: target },
          { type: "tool-input-delta", id, delta: "{}" },
          { type: "tool-input-end", id },
          { type: "tool-call", toolCallId: id, toolName: target, input: "{}" },
          {
            type: "finish",
            usage: zeroUsage,
            finishReason: { unified: "tool-calls", raw: undefined },
          },
        ]),
      };
    }

    const textId = `text-${callCounter}`;
    return {
      stream: streamOf([
        { type: "stream-start", warnings: [] },
        { type: "text-start", id: textId },
        {
          type: "text-delta",
          id: textId,
          delta: `The ${target} tool ran. See capture/requests.ndjson for what the model was shown.`,
        },
        { type: "text-end", id: textId },
        {
          type: "finish",
          usage: zeroUsage,
          finishReason: { unified: "stop", raw: undefined },
        },
      ]),
    };
  },
};
