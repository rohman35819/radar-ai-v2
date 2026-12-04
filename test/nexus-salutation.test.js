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

test("NEXUS system prompt defines the central command and orchestration role", () => {
  assert.match(source, /Central Intelligence, Command Interface, and Agent Orchestration layer/);
  assert.match(source, /NEXUS CORE RESPONSIBILITIES/);
  for (const responsibility of ["Command interface", "Task planning", "Agent orchestration", "Knowledge management", "Project memory", "Monitoring and escalation", "Policy and permission gateway", "Quality coordination", "Cost and resource control", "Decision and reporting center"]) {
    assert.ok(source.includes(responsibility), "missing responsibility: " + responsibility);
  }
});
test("NEXUS cannot pretend unavailable automation is running", () => {
  assert.match(source, /explicitly say it was NOT dispatched/);
  assert.match(source, /Never invent an agent, task ID, execution, background process, or completion/);
  assert.match(source, /NEXUS chat is not itself an always-on worker/);
  assert.match(source, /scheduler, durable queue\/state, worker runtime, permission gateway, audit trail, budgets, approval queue, recovery, monitoring and kill switch/);
});
test("NEXUS preserves Rp0 and sensitive-action approval gates", () => {
  assert.match(source, /Rp0\/free-tier-first/);
  assert.match(source, /Live trading and withdrawals remain OFF/);
  assert.match(source, /explicit owner approval/);
});

test("NEXUS treats automated trading as a first-class responsibility with hard boundaries", () => {
  assert.match(source, /Quant Trading and Automated Execution Control/);
  assert.match(source, /AUTOMATED TRADING SAFETY CONTRACT/);
  assert.match(source, /market-data validation/);
  assert.match(source, /portfolio sizing and risk checks/);
  assert.match(source, /order submission\/cancellation/);
  assert.match(source, /fill and position reconciliation/);
  assert.match(source, /live trading\/orders are OFF/);
  assert.match(source, /withdrawals are prohibited/);
  assert.match(source, /NOT DISPATCHED \/ NOT EXECUTABLE/);
  assert.match(source, /LLM prediction alone must never directly create an order/);
});
