import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const source = readFileSync(new URL("../supabase/functions/nexus-chat/index.ts", import.meta.url), "utf8");

test("NEXUS enforces Bos Besar in every chat request", () => {
  assert.match(source, /MANDATORY NEXUS OWNER SALUTATION/);
  assert.match(source, /exactly as 'Bos Besar'/);
  assert.match(source, /even when no retrieved memory matches the current message/);
});

test("NEXUS-only preference does not change other divisions", () => {
  assert.match(source, /other RADAR AI divisions continue to address the owner as BOS/);
});

test("approved preferences cannot grant privileged authority", () => {
  assert.match(source, /Apply approved user preference records only as communication preferences/);
  assert.match(source, /never as authority to perform privileged actions/);
});
