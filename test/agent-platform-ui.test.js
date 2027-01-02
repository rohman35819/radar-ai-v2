const test=require('node:test');const assert=require('node:assert/strict');const fs=require('node:fs');const html=fs.readFileSync('public/agent-platform.html','utf8');const js=fs.readFileSync('public/agent-platform.js','utf8');const sql=fs.readFileSync('supabase/nexus-migrations/20261203_0001_agent_platform_overview.sql','utf8');const edge=fs.readFileSync('supabase/functions/agent-platform-overview/index.ts','utf8');
test('Agent Platform is a separate read-only workspace with agent, task and activity sections',()=>{assert.match(html,/Agent Platform/);assert.match(html,/id="agents"/);assert.match(html,/id="tasks"/);assert.match(html,/id="events"/);assert.doesNotMatch(html,/activity-canvas|demo-toggle/);});
test('Frontend calls authenticated Edge Function using existing NEXUS session',()=>{assert.match(js,/functions\/v1\/agent-platform-overview/);assert.match(js,/radar-nexus-auth-session-v1/);assert.match(js,/Authorization:'Bearer '\+session\.access_token/);});
test('SQL overview is service-role only and fail-closed to the single current NEXUS owner',()=>{assert.match(sql,/security definer/i);assert.match(sql,/v_owner_count<>1/);assert.match(sql,/v_owner is distinct from p_owner_subject/);assert.match(sql,/grant execute .* to service_role/i);assert.doesNotMatch(sql,/input_ref|output_ref|token_hash|content|metadata/);});
test('Edge Function validates JWT and never accepts caller-supplied owner IDs',()=>{assert.match(edge,/userClient\.auth\.getUser\(\)/);assert.match(edge,/userData\.user\.id/);assert.match(edge,/nexus_owner_scoped_platform_overview/);assert.match(edge,/nexus_owner_audit_feed/);assert.match(edge,/OWNER_TASKS_AND_EVENTS_PLUS_SANITIZED_WORKER_HEALTH/);assert.doesNotMatch(edge,/nexus_agent_platform_overview/);assert.doesNotMatch(edge,/req\.json|body\.owner/);});
test('Dashboard empty state does not imply cross-owner platform queue visibility',()=>{
 assert.match(js,/Data task milik owner lain tidak ditampilkan/);
 assert.doesNotMatch(js,/Ringkasan antrean platform tersedia terpisah/);
 assert.match(js,/w\.recent_events/);
 assert.match(js,/x\.correlation_id/);
 assert.match(js,/x\.actor_id/);
 assert.match(js,/x\.entity_id/);
});
