import test from "node:test";
import assert from "node:assert/strict";
import { buildQuery, decodeRecords, timestamp } from "../src/query.mjs";

test("explicit Beijing time and filters match the webpage wire format", () => {
  const args = {
    start_time: "2026-11-15T00:00:00+08:00",
    end_time: "2026-11-16T00:00:00+08:00",
    level: 8,
    platform: 2,
    openid: " user ",
    page_url: " pages/list/list ",
    filter_msg: " error ",
    trace_id: "trace",
    library_version: "3.18.0",
    client_version: "8.0.80",
  };
  const payload = buildQuery(args);
  assert.equal(payload.right_timestamp - payload.left_timestamp, 86400);
  assert.deepEqual(payload.equal_filter, {
    platform: 2,
    url: "pages/list/list",
    trace_id: "trace",
    library_version: "3.18.0",
    client_version: "8.0.80",
  });
  assert.equal(payload.openid, "user");
  assert.equal(payload.filter, "error");
  assert.equal(payload.limit, 1000);
  assert.deepEqual(
    buildQuery({ start_time: 100, end_time: 200 }).equal_filter,
    {},
  );
});

test("ambiguous time zones, milliseconds and reversed ranges are rejected", () => {
  assert.throws(() => timestamp("2026-11-15 00:00:00"), /时区/);
  assert.throws(() => timestamp(1794758400000), /不能传毫秒/);
  assert.throws(() => timestamp("invalid+08:00"), /无效/);
  assert.throws(() => buildQuery({ start_time: 200, end_time: 100 }), /早于/);
});

test("TSV Base64 logs reconstruct relative timestamps and preserve Chinese", () => {
  const encoded = Buffer.from(
    JSON.stringify([
      [1794750000, ["解析", "车票"], 2],
      [5, ["error"], 8],
    ]),
  ).toString("base64");
  const first = decodeRecords(
    `openid\turl\tmsg\nsynthetic\tpages/list/list\t${encoded}\n`,
  );
  assert.deepEqual(first.records[0].messages, [
    { timestamp: 1794750000, message: "解析 车票", level: 2 },
    { timestamp: 1794750005, message: "error", level: 8 },
  ]);
  assert.equal("msg" in first.records[0], false);
  const second = decodeRecords(
    `other\tpages/list/list\t${encoded}`,
    first.header,
  );
  assert.equal(second.records[0].openid, "other");
});

test("empty and truncated data are handled without silently dropping messages", () => {
  assert.equal(decodeRecords("openid\tmsg\n").records.length, 0);
  const truncated = Buffer.from('[[100,["ok"],2],[3,["partial"').toString(
    "base64",
  );
  const records = decodeRecords(`msg\n${truncated}`).records;
  assert.equal(records[0].messages[0].decode_error, true);
  assert.match(records[0].messages[0].message, /partial/);
});
