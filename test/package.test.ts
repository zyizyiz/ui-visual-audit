import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

test("packages the CLI and all UI audit integrations", async () => {
  const packageJson = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
  const skill = await readFile(new URL("../skills/ui-audit/SKILL.md", import.meta.url), "utf8");
  const codexSkill = await readFile(new URL("../.agents/skills/ui-audit/SKILL.md", import.meta.url), "utf8");
  const claudeSkill = await readFile(new URL("../.claude/skills/ui-audit/SKILL.md", import.meta.url), "utf8");
  assert.equal(packageJson.name, "ui-visual-audit");
  assert.equal(packageJson.bin.uiva, "./bin/ui-visual-audit.mjs");
  assert.deepEqual(packageJson.pi.skills, ["./skills"]);
  assert.ok(packageJson.files.includes("skills"));
  assert.ok(packageJson.files.includes("src"));
  assert.match(skill, /ui_audit_reference/);
  assert.match(codexSkill, /uiva reference --source/);
  assert.match(claudeSkill, /uiva reference --source/);
});
