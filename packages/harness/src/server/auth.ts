import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { NextFunction, Request, Response } from "express";
import { env } from "./env.ts";

export const COOKIE = "voxa_session";
const TTL_SECONDS = 12 * 3600;

let devSecret: string | undefined;
function secret(): string {
  if (env.sessionSecret) return env.sessionSecret;
  devSecret ??= randomBytes(32).toString("hex");
  console.warn("[auth] SESSION_SECRET unset: sessions die on restart");
  return devSecret;
}

const b64 = (value: string) => Buffer.from(value).toString("base64url");
const mac = (body: string) => createHmac("sha256", secret()).update(body).digest("base64url");

export interface Session {
  user: string;
  /** Unix seconds. */
  exp: number;
}

export function issueSession(user: string, nowMs = Date.now()): string {
  const body = b64(JSON.stringify({ user, exp: Math.floor(nowMs / 1000) + TTL_SECONDS }));
  return `${body}.${mac(body)}`;
}

export function readSession(value: string | undefined, nowMs = Date.now()): Session | null {
  const [body, signature] = value?.split(".") ?? [];
  if (!body || !signature) return null;
  const a = Buffer.from(signature);
  const b = Buffer.from(mac(body));
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  try {
    const session = JSON.parse(Buffer.from(body, "base64url").toString()) as Session;
    return session.exp * 1000 > nowMs ? session : null;
  } catch {
    return null;
  }
}

const safeEqual = (a: string, b: string) => {
  // Hashing first makes both digests fixed length, so the compare leaks nothing,
  // not even the byte length it used to short-circuit on.
  const left = createHash("sha256").update(a).digest();
  const right = createHash("sha256").update(b).digest();
  return timingSafeEqual(left, right);
};

export function checkCredentials(user: string, password: string): boolean {
  // Both sides compared in constant time (neither compare is skipped), so
  // neither can be probed by timing.
  const userOk = safeEqual(user, env.appUser);
  const passOk = safeEqual(password, env.appPassword);
  return userOk && passOk;
}

export function cookieValue(req: Pick<Request, "headers">, name: string): string | undefined {
  for (const part of (req.headers.cookie ?? "").split(";")) {
    const [key, ...rest] = part.trim().split("=");
    if (key !== name) continue;
    try {
      return decodeURIComponent(rest.join("="));
    } catch {
      return undefined; // malformed cookie value counts as absent, not a 500
    }
  }
  return undefined;
}

export const requireSession = (req: Request, res: Response, next: NextFunction) => {
  if (!readSession(cookieValue(req, COOKIE))) {
    res.status(401).json({ ok: false, error: "login required" });
    return;
  }
  next();
};

export const requireAgentKey = (req: Request, res: Response, next: NextFunction) => {
  const expected = env.apiKey;
  if (!expected) {
    res.status(503).json({ ok: false, error: "API_KEY is not configured on the server" });
    return;
  }
  const bearer = req.get("authorization")?.replace(/^Bearer\s+/i, "");
  const given = req.get("x-api-key") ?? bearer ?? "";
  if (!safeEqual(given, expected)) {
    res.status(401).json({ ok: false, error: "invalid agent key" });
    return;
  }
  next();
};
