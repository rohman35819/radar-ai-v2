import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const source = readFileSync(
  new URL("../supabase/functions/nexus-chat/index.ts", import.meta.url),
  "utf8",
);

test("NEXUS loads approved shared knowledge independent of the first user message", () => {
  assert.match(source, /nexus_retrieve_knowledge".*p_query:"",p_limit:20/);
});

test("NEXUS injects retrieved project knowledge and scoped memory into model messages", () => {
  assert.match(source, /PERSISTENT RADAR AI V2 PROJECT KNOWLEDGE/);
  assert.match(source, /OWNER-SCOPED PROJECT \/ USER MEMORY/);
  assert.match(source, /messages\.splice\(1,0,\{role:"system",content:persistentKnowledgeMessage\}\)/);
  assert.match(source, /context\|\|["']No approved, non-expired shared knowledge documents were returned/);
  assert.match(source, /memoryContext\|\|["']No matching owner-scoped memory was returned/);
  assert.match(source, /p_owner_subject:"project:radar-ai-v2".*p_query:"",p_limit:10,p_include_confidential:false/);
  assert.match(source, /p_owner_subject:owner,p_scope:"user",p_scope_id:owner,p_query:content,p_limit:4,p_include_confidential:true/);
});

test("NEXUS does not mistake organization divisions for registered agents or drop existing actions", () => {
  assert.match(source, /Divisions 01-08 are organizational scopes, not proof of agent registration/);
  assert.doesNotMatch(source, /Eight division agents .* are registered in NEXUS/);
  assert.match(source, /SIGNAL_READY proposal with reference entry and SL\/TP levels/);
  assert.match(source, /QUANT RESULT DELIVERY POLICY/);
  assert.match(source, /quant_task_id:quantTaskId/);
  for (const action of ["quant_task_status", "quant_analyze", "exchange_preflight_status", "exchange_preflight"]) {
    assert.ok(source.includes(`if(action==="${action}")`), `preserves ${action} action`);
  }
});
