// GET ?service=prime&title=B0XXXXXXX, x-sans-device: <token>
//   →  { segments: [{id,start,end,category,severity,source,status}] }
// Sans is invite-only: the device must be linked to an approved account (401 / 403 otherwise).
import { createClient } from "npm:@supabase/supabase-js@2.45.4";
import { titleMap } from "../_shared/segments.ts";
import { CORS, linkedDevice, refuse } from "../_shared/guard.ts";

const HEADERS = { ...CORS, "Access-Control-Allow-Methods": "GET, OPTIONS" };

Deno.serve(async (req) => {
  // The device header makes the browser send a preflight first.
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: HEADERS });
  const u = new URL(req.url);
  const service = u.searchParams.get("service"), title = u.searchParams.get("title");
  if (!service || !title) return new Response("missing params", { status: 400, headers: HEADERS });
  const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const denied = refuse(await linkedDevice(db, req), HEADERS);
  if (denied) return denied;
  const { data: t } = await db.from("titles").select("id").eq("service", service).eq("service_id", title).maybeSingle();
  if (!t) return Response.json({ segments: [] }, { headers: HEADERS });
  return Response.json({ segments: await titleMap(db, t.id) }, { headers: HEADERS });
});
