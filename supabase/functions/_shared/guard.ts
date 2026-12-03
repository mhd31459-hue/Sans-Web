// Shared by the public edge functions: CORS, rate limiting, viewer keys, title-ID rules.
// The extension calls this from www.amazon.com / www.disneyplus.com pages, so the
// browser sends a CORS preflight first. Without these headers every request is blocked.
export const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "content-type, authorization, apikey, x-client-info, x-sans-device",
};

export type Limit = { windowS: number; max: number };

// Returns true (allowed), false (over the limit) or null (limiter unavailable).
// deno-lint-ignore no-explicit-any
export async function hit(db: any, bucket: string, l: Limit): Promise<boolean | null> {
  const { data, error } = await db.rpc("rate_limit_hit", { p_bucket: bucket, p_window_s: l.windowS, p_max: l.max });
  return error ? null : data === true;
}

// Cloudflare sets cf-connecting-ip and rejects or overwrites client-supplied copies
// (tested 2026-11-21), unlike x-forwarded-for. Only a truncated hash is stored.
export async function clientKey(req: Request): Promise<string> {
  const ip = req.headers.get("cf-connecting-ip") ?? req.headers.get("sb-forwarded-for") ?? "unknown";
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("sans-rl:" + ip));
  return [...new Uint8Array(digest).slice(0, 8)].map(b => b.toString(16).padStart(2, "0")).join("");
}

export async function sha256(s: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map(b => b.toString(16).padStart(2, "0")).join("");
}

// Sans is invite-only (migration 20261202000000_members_only.sql): every request from the
// extension carries its device token, and the account behind it must be on the members list.
export type Device = { id: number; uid: string; member: boolean };

// deno-lint-ignore no-explicit-any
export async function linkedDevice(db: any, req: Request): Promise<Device | null> {
  const token = req.headers.get("x-sans-device") ?? "";
  if (!token.startsWith("sd_")) return null;
  const { data: dev } = await db.from("devices").select("id,user_id").eq("token_hash", await sha256(token)).maybeSingle();
  if (!dev) return null;   // unknown, or unlinked on the website
  const { data: member } = await db.rpc("is_member", { uid: dev.user_id });
  return { id: dev.id, uid: dev.user_id, member: member === true };
}

// The refusal for a device that may not use Sans, or null when it may.
export function refuse(dev: Device | null, headers: Record<string, string> = CORS): Response | null {
  if (!dev) return Response.json({ error: "not linked" }, { status: 401, headers });
  if (!dev.member) return Response.json({ error: "not approved" }, { status: 403, headers });
  return null;
}

// Title IDs as the extension's adapters read them from page URLs.
export const TITLE_ID: Record<string, RegExp> = {
  prime:   /^[A-Za-z0-9.\-]{6,80}$/,   // ASIN (B0B6RPP9KQ) or amzn1.dv.gti.<uuid>
  disney:  /^[A-Za-z0-9\-]{4,80}$/,
  netflix: /^\d{3,12}$/,
};
