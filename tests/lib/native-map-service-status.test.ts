import test from "node:test";
import assert from "node:assert/strict";
import { MAP_SERVICE_ERROR_HEADER, mapServiceFailureHeaders, mapServiceIssue, mapServiceIssueLabel } from "../../src/lib/native-map/service-status.ts";

test("map failures expose only a bounded public state, never upstream diagnostics", () => {
  const secret = "private-token/path/host";
  for (const error of [new Error(secret), { code: secret, retryAfterSeconds: Infinity, message: secret }, null]) {
    const headers = mapServiceFailureHeaders(error);
    assert.deepEqual(headers, { [MAP_SERVICE_ERROR_HEADER]: "unavailable", "Retry-After": "5" });
    assert.equal(JSON.stringify(headers).includes(secret), false);
  }
  assert.equal(mapServiceFailureHeaders({ code: "CONNECTION_FAILED", retryAfterSeconds: -10 })["Retry-After"], "1");
  assert.equal(mapServiceFailureHeaders({ code: "REQUEST_TIMEOUT", retryAfterSeconds: 1000 })["Retry-After"], "30");
  assert.equal(mapServiceFailureHeaders({ code: "SOURCE_CHANGED" })["Retry-After"], "1");
});

test("connection, configuration and source failures stay distinct through HTTP and Korean viewer status", () => {
  const cases = [
    ["CONNECTION_FAILED", "processor_unavailable", /연결할 수 없습니다/],
    ["REQUEST_TIMEOUT", "processor_unavailable", /연결할 수 없습니다/],
    ["CREDENTIAL_UNAVAILABLE", "processor_configuration", /연결 설정/],
    ["AUTH_FAILED", "processor_configuration", /연결 설정/],
    ["SERVICE_BUSY", "processor_busy", /잠시 대기/],
    ["SOURCE_CHANGED", "source_changed", /변경된 지도/],
  ] as const;
  for (const [code, expected, label] of cases) {
    const headers = new Headers(mapServiceFailureHeaders({ code, message: "secret", retryAfterSeconds: 2 }));
    const issue = mapServiceIssue(503, headers.get(MAP_SERVICE_ERROR_HEADER));
    assert.equal(issue, expected); assert.match(mapServiceIssueLabel(issue), label);
    assert.equal(headers.get("Retry-After"), "2");
  }
  assert.equal(mapServiceIssue(503, "untrusted backend message"), "unavailable");
  assert.equal(mapServiceIssue(429, "processor_configuration"), "rate_limited");
  assert.equal(mapServiceIssue(202, null), "pending");
});
