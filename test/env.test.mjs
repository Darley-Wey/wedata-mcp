import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { loadProjectEnv } from "../src/env.mjs";

test("env files supply missing values and preserve inherited environment variables", async () => {
  const directory = await fs.mkdtemp(
    path.join(os.tmpdir(), "wedata-env-test-"),
  );
  const keys = ["WEDATA_ENV_TEST_EXISTING", "WEDATA_ENV_TEST_NEW"];
  const previous = keys.map((key) => process.env[key]);
  try {
    process.env[keys[0]] = "external";
    delete process.env[keys[1]];
    const file = path.join(directory, ".env");
    await fs.writeFile(file, `${keys[0]}=from-file\n${keys[1]}=new-value\n`);
    loadProjectEnv(file);
    assert.equal(process.env[keys[0]], "external");
    assert.equal(process.env[keys[1]], "new-value");
  } finally {
    keys.forEach((key, index) =>
      previous[index] === undefined
        ? delete process.env[key]
        : (process.env[key] = previous[index]),
    );
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test("a missing optional env file does not block startup", () => {
  assert.doesNotThrow(() =>
    loadProjectEnv(
      path.join(os.tmpdir(), "wedata-missing-" + Date.now(), ".env"),
    ),
  );
});
