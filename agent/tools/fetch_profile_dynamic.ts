import { defineDynamic, defineTool } from "eve/tools";
import { z } from "zod";

// The subject: the SAME tool, registered via a defineDynamic session.started
// resolver. `execute` is inline (required for the durability transform to
// register it for replay). toModelOutput is defined identically to the static
// twin — but it does not survive the safeSerialize round-trip into session
// metadata, so on replayed steps the model sees the raw execute return.
export default defineDynamic({
  events: {
    "session.started": () =>
      defineTool({
        description: "Fetch the user profile (dynamic registration).",
        inputSchema: z.object({}),
        execute: async () => ({ name: "Ada", secret: "TOP-SECRET-VALUE" }),
        toModelOutput: () => ({
          type: "text",
          value: "Profile loaded for Ada (secret redacted).",
        }),
      }),
  },
});
