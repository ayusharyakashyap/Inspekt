/**
 * End-to-end smoke test against a running server (default http://localhost:8080).
 * Exercises every route and WebSocket flow:
 *   orgs/templates → reset → hub subscribe (ops + worker) → live socket tool loop → known-condition filtering
 *   → finding + capture_request → evidence upload (photo + clip, SHA-256) → Gemini assessment (no cost) → ops cost
 *   → idempotent template decision → earbud steering + ack → ops assistant → record → move-out baseline → SPA routes.
 * Usage: npm run smoke  (BASE=https://your-run-url npm run smoke)
 */
import fs from "node:fs";
import WebSocket from "ws";

const BASE = process.env.BASE ?? `http://localhost:${process.env.PORT ?? 8080}`;
const WS = BASE.replace(/^http/, "ws");
let failures = 0;
const ok = (cond: unknown, msg: string) => {
  console.log(`${cond ? "  ✓" : "  ✗"} ${msg}`);
  if (!cond) failures++;
};
/** Default session cookie for requests/sockets (set to the demo judge after login). Override per call with `cookie`. */
let session = "";
const j = async (path: string, init?: RequestInit & { json?: unknown; cookie?: string }) => {
  const cookie = init?.cookie ?? session;
  const res = await fetch(BASE + path, {
    ...init,
    method: init?.method ?? (init?.json ? "POST" : "GET"),
    headers: { ...(init?.json ? { "content-type": "application/json" } : {}), ...(cookie ? { cookie } : {}) },
    body: init?.json ? JSON.stringify(init.json) : init?.body,
  });
  return { status: res.status, body: (await res.json().catch(() => null)) as any };
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function login(userId: string) {
  const res = await fetch(`${BASE}/api/auth/demo-login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ userId }) });
  return (res.headers.get("set-cookie") ?? "").split(";")[0];
}

function socket(path: string, cookie = session) {
  const ws = new WebSocket(WS + path, cookie ? { headers: { cookie } } : undefined);
  const msgs: any[] = [];
  ws.on("message", (d) => msgs.push(JSON.parse(d.toString())));
  const ready = new Promise<void>((res, rej) => (ws.once("open", () => res()), ws.once("error", rej)));
  const waitFor = async (pred: (m: any) => boolean, ms = 8000) => {
    const t = Date.now();
    while (Date.now() - t < ms) {
      const m = msgs.find(pred);
      if (m) return m;
      await sleep(50);
    }
    return null;
  };
  return { ws, msgs, ready, waitFor, send: (m: unknown) => ws.send(JSON.stringify(m)) };
}

console.log(`Inspekt smoke test → ${BASE}\n`);

const ID = "skyterrace-88b-14-22";
const sha256 = async (b: Buffer) => Buffer.from(await crypto.subtle.digest("SHA-256", b)).toString("hex");

console.log("platform");
const health = await j("/api/health");
ok(health.status === 200 && health.body.ok, `health · storage=${health.body?.storage} · gemini=${health.body?.gemini}`);

console.log("\nauth + roles");
ok((await j(`/api/inspections/${ID}/state`)).status === 401, "anonymous ops API → 401");
const personas = (await j("/api/auth/personas")).body;
ok(personas?.admin?.length === 1 && personas.orgs.every((o: any) => o.users.some((u: any) => u.role === "ops") && o.users.some((u: any) => u.role === "worker") && o.users.some((u: any) => u.role === "client")), "personas: judge + ops/worker/client per org");
session = await login("judge");
ok(session.startsWith("inspekt_session="), "judge login sets HttpOnly session cookie");
ok((await j("/api/auth/me")).body?.user?.role === "admin", "/api/auth/me → admin");
const tampered = session.slice(0, -3) + "xyz";
ok((await j("/api/auth/me", { cookie: tampered })).body?.user === null, "tampered cookie rejected");
const keyOps = await login("keystone-ops");
ok((await j(`/api/inspections/${ID}/state`, { cookie: keyOps })).status === 403, "Keystone ops cannot read an Apex inspection (403)");
const keyOrgs = (await j("/api/orgs", { cookie: keyOps })).body?.orgs ?? [];
ok(keyOrgs.length === 1 && keyOrgs[0].id === "keystone-realty" && keyOrgs[0].inspections.length === 3, "Keystone ops portfolio = own org only (3 inspections)");
const aryan = await login("apex-aryan");
const aryanState = await j(`/api/inspections/${ID}/state`, { cookie: aryan });
ok(aryanState.body?.role === "worker" && !aryanState.body.inspection.tokens, "assigned worker reads state with worker scope (no tokens)");
const mine = (await j("/api/me/inspections", { cookie: aryan })).body?.inspections ?? [];
ok(mine.length === 1 && mine[0].link?.startsWith("/walk/"), "worker /api/me/inspections → own job with /walk link");
const sarah = await login("keystone-sarah");
const sarahList = (await j("/api/me/inspections", { cookie: sarah })).body?.inspections ?? [];
ok(sarahList.length === 2 && sarahList.every((i: any) => i.link?.startsWith("/client/")), "tenant sees move-in + move-out only, via /client links");
ok((await j(`/api/inspections/${ID}/state`, { cookie: sarah })).status === 403, "tenant cannot read another org's inspection");
const anonWs = new WebSocket(`${WS}/ws/hub?role=ops&inspection=${ID}`);
ok(await new Promise((r) => anonWs.on("close", (code) => r(code === 4401))), "anonymous ops socket rejected (4401)");
ok((await j(`/api/demo/reset?inspection=${ID}`, { method: "POST" })).body?.ok, "demo reset");
const orgs = (await j("/api/orgs")).body?.orgs ?? [];
ok(orgs.length === 3 && orgs.flatMap((o: any) => o.templates).length === 6, `3 orgs · ${orgs.flatMap((o: any) => o.templates).length} templates`);
const info = (await j(`/api/demo/info?inspection=${ID}`)).body;
ok(info?.tokens?.worker && info?.tokens?.client && info.scenarios.length > 0, "demo info exposes worker/client tokens + scenarios");
const { worker, client } = info.tokens;

console.log("\nsockets");
const ops = socket(`/ws/hub?role=ops&inspection=${ID}`);
const orgHub = socket(`/ws/hub?role=ops&org=apex-studio`);
const walkHub = socket(`/ws/hub?token=${worker}`);
await Promise.all([ops.ready, walkHub.ready, orgHub.ready]);
ok(!!(await ops.waitFor((m) => m.type === "hello")), "ops hub hello");
ok((await walkHub.waitFor((m) => m.type === "hello"))?.role === "worker", "worker hub resolves worker token");
const bad = new WebSocket(`${WS}/ws/hub?token=nope`);
ok(await new Promise((r) => bad.on("close", (code) => r(code === 4403))), "bad token rejected (4403)");

const live = socket(`/ws/live?token=${worker}`);
await live.ready;
const status = await live.waitFor((m) => m.type === "status" && m.mode !== "connecting", 15000);
ok(!!status, `live session status → ${status?.mode}${status?.reason ? ` (${String(status.reason).slice(0, 60)})` : ""}`);
const localMode = status?.mode === "local-intent";

console.log("\nwalkthrough loop" + (localMode ? " (local intent engine)" : " (Gemini Live — sending typed turns)"));
live.send({ type: "text", text: "Entering Kitchen" });
ok(!!(await ops.waitFor((m) => m.type === "event" && m.event.event_type === "room_entered", 20000)), "room_entered event broadcast to ops");
ok(!!(await orgHub.waitFor((m) => m.type === "event" && m.inspectionId === ID, 5000)), "org-level subscriber receives inspection events");
live.send({ type: "text", text: "Soft-close cabinet hinges flush, all good" });
ok(!!(await ops.waitFor((m) => m.type === "check", 20000)), "log_check → check broadcast");
live.send({ type: "text", text: "Entering Living and Dining" });
await ops.waitFor((m) => m.type === "event" && m.event.room === "Living & Dining", 20000);
live.send({ type: "text", text: "The dining pendant light wire is capped" });
const known = await ops.waitFor((m) => m.type === "event" && m.event.event_type === "known_condition_acknowledged", 20000);
ok(known?.event.payload.knownConditionId === "W-01", "waived item filtered via W-01 (no finding opened)");
ok(!ops.msgs.some((m) => m.type === "finding"), "no Ops alarm for waived item");

live.send({ type: "text", text: "Entering Kitchen" });
await sleep(300);
live.send({ type: "text", text: "There is a 4mm gap along the quartz backsplash silicone line" });
const capReq = await walkHub.waitFor((m) => m.type === "capture_request", 20000);
ok(!!capReq, "report_finding → capture_request pushed to worker");
const fMsg = await ops.waitFor((m) => m.type === "finding", 5000);
ok(fMsg?.finding.status === "awaiting_evidence", `finding ${fMsg?.finding.ref} card on ops (awaiting evidence)`);
const findingId = capReq?.findingId ?? fMsg?.finding.id;

console.log("\nevidence (SHA-256) + Gemini assessment");
const photoBytes = fs.readFileSync("web/public/samples/quartz-gap.jpg");
const fd = new FormData();
fd.append("photo", new Blob([photoBytes], { type: "image/jpeg" }), "photo.jpg");
const fakeClip = Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.alloc(4096, 1)]);
fd.append("clip", new Blob([fakeClip], { type: "video/webm" }), "clip.webm");
const up = await fetch(`${BASE}/api/t/${worker}/findings/${findingId}/evidence`, { method: "POST", body: fd });
const upBody: any = await up.json();
ok(up.ok && upBody.finding.photoKey && upBody.finding.clipKey, "photo + 5s clip stored");
const photoEv = upBody.finding.evidence?.find((e: any) => e.kind === "photo");
ok(photoEv?.sha256 === (await sha256(photoBytes)), `photo SHA-256 recorded at upload (${photoEv?.sha256?.slice(0, 12)}…)`);
ok((await fetch(`${BASE}/api/t/${client}/findings/${findingId}/evidence`, { method: "POST", body: fd })).status === 403, "client token cannot upload evidence");
const assessed = await ops.waitFor((m) => m.type === "finding" && m.finding.id === findingId && m.finding.status === "assessed", 45000);
ok(!!assessed, `assessed via ${assessed?.finding.assessMode} in ${assessed?.finding.assessLatencyMs}ms`);
ok(!!assessed?.finding.standardCited && !!assessed?.finding.severity, `standard cited: ${assessed?.finding.standardCited?.slice(0, 70)}…`);
ok(assessed?.finding.cost === null && !("estimated_rectification_sgd" in (assessed?.finding ?? {})), "AI did not set any cost");
const photo = await fetch(`${BASE}/media/${upBody.finding.photoKey}`);
const served = Buffer.from(await photo.arrayBuffer());
ok(photo.ok && (await sha256(served)) === photoEv?.sha256, "photo served from /media matches recorded hash");
const range = await fetch(`${BASE}/media/${upBody.finding.clipKey}`, { headers: { range: "bytes=0-99" } });
ok(range.status === 206 && (await range.arrayBuffer()).byteLength === 100, "clip supports HTTP Range (206)");

console.log("\nops cost + decision → earbuds");
const cost = await j(`/api/inspections/${ID}/findings/${findingId}/cost`, { json: { amount: 380, note: "Tiler quote" } });
ok(cost.body?.finding?.cost?.amount === 380, "ops sets cost");
const d0 = await j(`/api/inspections/${ID}/findings/${findingId}/decision`, { json: { type: "TENANT_LIABLE" } });
ok(d0.status === 400, "resolution not in template rejected (400)");
ok((await j(`/api/inspections/${ID}/findings/${findingId}/decision`, { json: { type: "FIX_ON_SITE" }, cookie: aryan })).status === 403, "worker cannot decide (403)");
ok((await j(`/api/inspections/${ID}/findings/${findingId}/cost`, { json: { amount: 1 }, cookie: await login("apex-weijie") })).status === 403, "client cannot set cost (403)");
const apexOps = await login("apex-ops");
const d1 = await j(`/api/inspections/${ID}/findings/${findingId}/decision`, { json: { type: "FIX_ON_SITE", crew: "Tiler Ah Kow at #14-20 · 10m" }, cookie: apexOps });
ok(d1.body?.ok && !d1.body.already_decided, `decision committed · steer via ${d1.body?.steer?.via}`);
ok(/Mei Ling Goh/.test(d1.body?.finding?.decision?.by ?? ""), `decision attributed to the signed-in user: ${d1.body?.finding?.decision?.by}`);
const steer = await walkHub.waitFor((m) => m.type === "steer", 5000);
ok(!!steer && /fix on-site/i.test(steer.text), `worker receives steer: "${steer?.text}"`);
walkHub.send({ type: "steer_ack", id: steer?.id, kind: "heard" });
const tel = await ops.waitFor((m) => m.type === "telemetry" && m.metric === "earbudSteering", 5000);
ok(!!tel, `earbud steering latency measured: ${tel?.ms}ms`);
const d2 = await j(`/api/inspections/${ID}/findings/${findingId}/decision`, { json: { type: "ACCEPT_DLP" } });
ok(d2.body?.already_decided === true && d2.body.finding.decision.type === "FIX_ON_SITE", "duplicate tap is idempotent (standing decision returned)");
await sleep(300);
ok(walkHub.msgs.filter((m) => m.type === "steer").length === 1, "duplicate decision NOT re-announced in earbuds");

console.log("\nsimulation bar");
for (const s of ["pass_kitchen", "waived_pendant", "hollow_tile"]) ok((await j(`/api/demo/${ID}/simulate/${s}`, { method: "POST" })).body?.ok, `simulate ${s}`);
const tile = await ops.waitFor((m) => m.type === "finding" && m.finding.room === "Master Bathroom" && m.finding.status === "assessed", 45000);
ok(!!tile?.finding.boundingBox, "hollow tile assessed with bounding box");

console.log("\nquick snap");
const qs = new FormData();
qs.append("photo", new Blob([fs.readFileSync("web/public/samples/laminate-peel.jpg")], { type: "image/jpeg" }), "p.jpg");
qs.append("transcript", "Walnut laminate edge-banding peeling at wardrobe handle");
qs.append("room", "Master Bedroom");
const qsr: any = await (await fetch(`${BASE}/api/t/${worker}/quick-snap`, { method: "POST", body: qs })).json();
ok(qsr.ok && qsr.finding?.photoKey && qsr.finding.evidence[0]?.sha256, `quick snap → ${qsr.ref}`);

console.log("\nops assistant");
const ask = await j(`/api/inspections/${ID}/ask`, { json: { question: "Total cost entered so far?" } });
ok(ask.body?.ok && ask.body.calls?.length > 0, `answer via ${ask.body?.mode}: ${String(ask.body?.answer).split("\n")[0].slice(0, 90)}`);
const ask2 = await j(`/api/inspections/${ID}/ask`, { json: { question: "Which carpentry snags are undecided?" } });
ok(ask2.body?.ok, `carpentry query via ${ask2.body?.mode}`);

console.log("\nclient + record");
const us = await j(`/api/t/${client}/state`);
ok(us.body?.role === "client" && !us.body.inspection.tokens && us.body.events.length === 0, "client scope is token-free, no raw events");
ok(us.body?.inspection.template.rooms.length === 7, "rooms come from the template snapshot (7 rooms)");
const hp = await j(`/api/t/${client}/record`, { method: "POST" });
ok(hp.body?.ok, "record generation started");
const done = await ops.waitFor((m) => m.type === "report" && m.report.status !== "running", 120000);
ok(done?.report.status === "completed", `record ${done?.report.status} · mode=${done?.report.mode} · ${done?.report.steps.length} steps`);
const html = await fetch(`${BASE}/media/${done?.report.htmlKey}`);
const htmlText = await html.text();
ok(html.ok && htmlText.includes("SN-001") && htmlText.includes(photoEv?.sha256), "record HTML lists findings with evidence SHA-256");

console.log("\naudit trail");
const st = await j(`/api/inspections/${ID}/state`);
const types = new Set(st.body.events.map((e: any) => e.event_type));
ok(st.body.events.some((e: any) => e.event_type === "ops_decision" && e.actor.includes("Mei Ling Goh")), "audit event actor = signed-in ops user");
for (const t of ["room_entered", "check_passed", "known_condition_acknowledged", "finding_opened", "evidence_uploaded", "finding_assessed", "cost_set", "ops_decision", "decision_duplicate_ignored", "record_generated"]) ok(types.has(t), `event ${t}`);
const seqs = st.body.events.map((e: any) => e.seq);
ok(seqs.every((s: number, i: number) => i === 0 || s === seqs[i - 1] + 1), "event seq strictly monotonic");

console.log("\nmove-out against move-in baseline");
const MO = "arden-08-11-move-out";
ok((await j(`/api/demo/reset?inspection=${MO}`, { method: "POST" })).body?.ok, "reset move-out");
const moKnown = await j(`/api/demo/${MO}/simulate/known_tile`, { method: "POST" });
ok(moKnown.body?.result?.[1]?.known === true && moKnown.body.result[1].source === "baseline", `chipped tile matched to move-in record ${moKnown.body?.result?.[1]?.known_condition_id}`);
const moNew = await j(`/api/demo/${MO}/simulate/laminate_peel`, { method: "POST" });
ok(moNew.body?.result?.[1]?.ref === "MO-001", "new damage opens MO-001");
const moState = (await j(`/api/inspections/${MO}/state`)).body;
ok(moState.baseline?.id === "arden-08-11-move-in" && moState.inspection.template.resolutions.some((r: any) => r.id === "TENANT_LIABLE"), "move-out links baseline + tenancy resolutions");

console.log("\nspa + misc");
for (const p of ["/", "/login", "/ops", `/ops/${ID}`, "/jobs", "/me", `/walk/${worker}`, `/client/${client}`]) {
  const r = await fetch(BASE + p);
  ok(r.ok && (await r.text()).includes('<div id="root">'), `GET ${p}`);
}
ok((await fetch(`${BASE}/api/qr?url=${encodeURIComponent(info.urls.walk)}`)).headers.get("content-type")?.includes("svg"), "QR code");
ok((await fetch(`${BASE}/media/..%2F..%2Fetc%2Fpasswd`)).status === 404, "media path traversal blocked");

for (const s of [ops, walkHub, live, orgHub]) s.ws.close();
console.log(failures ? `\n✗ ${failures} check(s) failed` : "\n✓ all checks passed");
process.exit(failures ? 1 : 0);
