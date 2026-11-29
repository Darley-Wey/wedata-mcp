import test from "node:test";
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createServer } from "../src/server.mjs";
import { WeDataError } from "../src/client.mjs";

test("MCP desktop login defaults to native HTTP and allows an explicit browser fallback", async () => {
  const calls = [];
  const backend = {
    exclusive: (fn) => fn(),
    nativeDesktop: {
      start: async (args) => {
        calls.push({ method: "native", args });
        return { mode: "native", status: "waiting_confirmation" };
      },
      cancel: () => calls.push({ method: "cancel-native" }),
    },
    desktop: {
      start: async (args) => {
        calls.push({ method: "browser", args });
        return { status: "waiting_browser_confirmation" };
      },
      cancel() {},
    },
  };
  const server = createServer(backend);
  const client = new Client({ name: "mode-verification", version: "1" });
  const [ct, st] = InMemoryTransport.createLinkedPair();
  await server.connect(st);
  await client.connect(ct);
  try {
    await client.callTool({
      name: "wedata_desktop_login_start",
      arguments: { username: "known" },
    });
    assert.equal(calls[0].method, "native");
    assert.equal(calls[0].args.mode, "native");
    assert.equal(calls[0].args.username, "known");
    await client.callTool({
      name: "wedata_desktop_login_start",
      arguments: { mode: "browser" },
    });
    assert.equal(calls[1].method, "cancel-native");
    assert.equal(calls[2].method, "browser");
  } finally {
    await client.close();
    await server.close();
  }
});

test("MCP client discovers tool schemas, returns QR image and receives auth errors", async () => {
  const backend = {
    exclusive: (fn) => fn(),
    loginStart: async () => ({
      data: Buffer.from("synthetic-image"),
      mimeType: "image/png",
    }),
    search: async () => {
      throw new WeDataError("请先登录", "AUTH_REQUIRED");
    },
  };
  const server = createServer(backend);
  const client = new Client({ name: "verification", version: "1" });
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  try {
    const { tools } = await client.listTools();
    assert.equal(tools.length, 10);
    const select = tools.find(
      (tool) => tool.name === "wedata_login_select_account",
    );
    assert.deepEqual(select.inputSchema.required, ["username"]);
    const selectCall = () =>
      client.callTool({
        name: select.name,
        arguments: { username: "offered" },
      });
    assert.equal(
      JSON.parse((await selectCall()).content[0].text).code,
      "LOGIN_STATE_ERROR",
    );
    const query = tools.find((tool) => tool.name === "wedata_search_logs");
    assert.deepEqual(query.inputSchema.required.sort(), [
      "end_time",
      "start_time",
    ]);
    assert.equal(query.annotations.readOnlyHint, true);
    const qr = await client.callTool({
      name: "wedata_login_start",
      arguments: {},
    });
    assert.equal(qr.content[0].type, "image");
    backend.activeLogin = {
      select: (username) => ({ username, status: "logging_in" }),
    };
    assert.equal(
      JSON.parse((await selectCall()).content[0].text).username,
      "offered",
    );
    const result = await client.callTool({
      name: "wedata_search_logs",
      arguments: { start_time: 10, end_time: 20 },
    });
    assert.equal(result.isError, true);
    assert.equal(JSON.parse(result.content[0].text).code, "AUTH_REQUIRED");
    const invalid = await client.callTool({
      name: "wedata_search_logs",
      arguments: { start_time: 10, end_time: 20, max_records: 1001 },
    });
    assert.equal(invalid.isError, true);
  } finally {
    await client.close();
    await server.close();
  }
});
