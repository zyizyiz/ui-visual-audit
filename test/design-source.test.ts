import test from "node:test";
import assert from "node:assert/strict";
import { designMcpGuidance, findDesignUrls, parseDesignUrl } from "../src/design-source.ts";

test("parses a Figma file URL and decodes node-id", () => {
  const source = parseDesignUrl("https://www.figma.com/design/abc123/App?node-id=12-34");
  assert.deepEqual(source, {
    provider: "figma",
    url: "https://www.figma.com/design/abc123/App?node-id=12-34",
    fileKey: "abc123",
    nodeId: "12:34",
  });
});

test("parses a Lanhu project URL and removes docId for MCP", () => {
  const source = parseDesignUrl("https://lanhuapp.com/web/#/item/project/stage?tid=t1&pid=p1&docId=d1");
  assert.equal(source?.provider, "lanhu");
  assert.equal(source?.lanhuProjectId, "p1");
  assert.equal(source?.lanhuUrl?.includes("docId"), false);
});

test("finds unique supported design URLs in user text", () => {
  const sources = findDesignUrls([
    "比较 https://www.figma.com/file/key/Page?node-id=1-2。",
    "再看 https://lanhuapp.com/web/#/item/project/stage?pid=p1。",
    "重复 https://www.figma.com/file/key/Page?node-id=1-2。",
  ].join("\n"));
  assert.deepEqual(sources.map((source) => source.provider), ["figma", "lanhu"]);
});

test("rejects unsupported and incomplete URLs", () => {
  assert.equal(parseDesignUrl("https://example.com/design/abc"), undefined);
  assert.equal(parseDesignUrl("https://www.figma.com/design/"), undefined);
  assert.equal(parseDesignUrl("https://lanhuapp.com/web/#/item/project/stage"), undefined);
});

test("guidance names the provider MCP workflow", () => {
  const [figma, lanhu] = findDesignUrls([
    "https://www.figma.com/file/key/Page",
    "https://lanhuapp.com/web/#/item/project/stage?pid=p1",
  ].join(" "));
  assert.match(designMcpGuidance(figma), /figma\/get_figma_data/);
  assert.match(designMcpGuidance(lanhu), /lanhu\/lanhu_get_designs/);
});
