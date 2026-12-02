// Backend for the Jira issue panel: the UI sends the pasted lockfile text, this resolver scans it.
import Resolver from "@forge/resolver";
import { scanLockfile } from "./check.js";

const resolver = new Resolver();

// Keep requests bounded: Forge payloads are limited, and very large lockfiles are rarely pasted by hand.
const MAX_CHARS = 2_000_000;

resolver.define("scan", async ({ payload }) => {
  const text = String(payload.text || "");
  if (text.length > MAX_CHARS) {
    return { error: "That file is too large to paste here (over 2 MB).", checked: 0, findings: [] };
  }
  return scanLockfile(payload.kind, text);
});

export const handler = resolver.getDefinitions();
