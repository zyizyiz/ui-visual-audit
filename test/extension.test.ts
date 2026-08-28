import test from "node:test";
import assert from "node:assert/strict";
import extension from "../src/index.ts";

test("registers the UI audit command and model tools", () => {
  const commands: string[] = [];
  const tools: string[] = [];
  const events: string[] = [];
  const pi = {
    registerCommand(name: string) {
      commands.push(name);
    },
    registerTool(definition: { name: string }) {
      tools.push(definition.name);
    },
    on(event: string) {
      events.push(event);
    },
  };
  extension(pi as never);
  assert.deepEqual(commands, ["ui-audit"]);
  assert.deepEqual(tools.sort(), [
    "ui_audit_compare",
    "ui_audit_flow",
    "ui_audit_flow_latest",
    "ui_audit_latest",
    "ui_audit_reference",
    "ui_audit_repair",
    "ui_audit_resume",
    "ui_audit_stop",
  ]);
  assert.deepEqual(events.sort(), ["agent_end", "before_agent_start", "message_start", "session_start"]);
});
