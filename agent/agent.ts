import { defineAgent } from "eve";
import { scriptedModel } from "../lib/scripted-model";

export default defineAgent({
  // A scripted in-process model: first call emits a tool call to whichever
  // fetch_profile_* tool the user message names, second call emits plain text.
  // Every request's messages are appended to capture/requests.ndjson; that
  // log records exactly what was sent to the provider. No API keys involved.
  model: scriptedModel,
  // Required for a model the AI Gateway catalog doesn't know; any sane number.
  modelContextWindowTokens: 200_000,
});
