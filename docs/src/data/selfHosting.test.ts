import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { composeFile, upCommand } from "./selfHostingCommands.ts";

const guide = readFileSync(new URL("../../docs/install/docker.md", import.meta.url), "utf8");
// The guide indents its code blocks under list items.
const flat = (s: string) =>
  s
    .split("\n")
    .map((l) => l.trim())
    .join("\n");

test("self-hosting page steps appear in the Docker guide", () => {
  assert.ok(flat(guide).includes(flat(composeFile).trim()), "compose file");
  assert.ok(guide.includes(upCommand), upCommand);
});
