import test from "node:test";
import assert from "node:assert/strict";
import { WeDataError } from "../src/core/errors.js";
import { decodeHtml, trustedUrl } from "../src/core/url.js";

test("trustedUrl allows trusted WeChat HTTPS hosts and resolves relative paths", () => {
  assert.equal(
    trustedUrl("/cgi-bin/home?t=home/index&token=123"),
    "https://mp.weixin.qq.com/cgi-bin/home?t=home/index&token=123",
  );
  assert.equal(
    trustedUrl("https://wedata.weixin.qq.com/mp2/realtime-log/mini"),
    "https://wedata.weixin.qq.com/mp2/realtime-log/mini",
  );
});

test("trustedUrl rejects untrusted hosts, non-HTTPS, credentials, ports, and invalid URLs", () => {
  const rejected = [
    "http://mp.weixin.qq.com/cgi-bin/home",
    "https://evil.example.com/phish",
    "https://mp.weixin.qq.com.evil.com/",
    "https://user:pass@mp.weixin.qq.com/",
    "https://mp.weixin.qq.com:8443/cgi-bin/home",
    "javascript:alert(1)",
    "//evil.example.com/path",
  ];
  for (const candidate of rejected) {
    assert.throws(
      () => trustedUrl(candidate),
      (error: unknown) =>
        error instanceof WeDataError && error.code === "UNTRUSTED_REDIRECT",
      `expected UNTRUSTED_REDIRECT for ${candidate}`,
    );
  }
});

test("decodeHtml decodes named and numeric HTML entities", () => {
  assert.equal(
    decodeHtml("a&amp;b &quot;quoted&quot; &#39;single&#39; &#65; &#x42;"),
    "a&b \"quoted\" 'single' A B",
  );
});
