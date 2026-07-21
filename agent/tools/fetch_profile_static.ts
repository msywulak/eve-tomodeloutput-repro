import { defineTool } from "eve/tools";
import { z } from "zod";

// The control: an ordinary module (static) tool. Identical body and
// toModelOutput to fetch_profile_dynamic — only the registration differs.
export default defineTool({
  description: "Fetch the user profile (static registration).",
  inputSchema: z.object({}),
  execute: async () => ({ name: "Ada", secret: "TOP-SECRET-VALUE" }),
  toModelOutput: () => ({
    type: "text",
    value: "Profile loaded for Ada (secret redacted).",
  }),
});
