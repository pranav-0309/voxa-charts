import assert from "node:assert/strict";
import { test } from "node:test";
import type { Request } from "express";
import { checkCredentials, cookieValue, issueSession, readSession } from "./auth.ts";

test("session roundtrip keeps the user and rejects a tampered signature", () => {
  const token = issueSession("demo");
  assert.equal(readSession(token)?.user, "demo");

  const [body] = token.split(".");
  const forged = `${body}.${"A".repeat(43)}`;
  assert.equal(readSession(forged), null);

  const payload = JSON.parse(Buffer.from(body!, "base64url").toString());
  const swapped = Buffer.from(JSON.stringify({ ...payload, user: "admin" })).toString("base64url");
  assert.equal(readSession(`${swapped}.${token.split(".")[1]}`), null);
});

test("expired sessions are rejected", () => {
  const token = issueSession("demo", Date.now() - 13 * 3600 * 1000);
  assert.equal(readSession(token), null);
});

test("credentials compare exactly and cookie parsing finds the session", () => {
  assert.equal(checkCredentials("demo", "demo1234"), true);
  assert.equal(checkCredentials("demo", "wrong"), false);
  assert.equal(checkCredentials("nobody", "demo1234"), false);

  const req = { headers: { cookie: "a=1; voxa_session=abc.def; b=2" } } as unknown as Request;
  assert.equal(cookieValue(req, "voxa_session"), "abc.def");
  assert.equal(cookieValue(req, "missing"), undefined);
});

test("same-length wrong credentials are rejected, malformed cookies do not throw", () => {
  assert.equal(checkCredentials("demo", "demo1235"), false);
  assert.equal(checkCredentials("demox", "demo1234"), false);

  const bad = { headers: { cookie: "voxa_session=%zz" } } as unknown as Request;
  assert.equal(cookieValue(bad, "voxa_session"), undefined);
});
