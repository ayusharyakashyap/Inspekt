/**
 * End-to-end smoke test against a running server (default http://localhost:8080).
 * Exercises every route and WebSocket flow:
 *   seed/reset → hub subscribe (ops + walk) → live socket tool loop → waiver filtering → snag + capture_request
 *   → evidence upload (photo + clip) → Neon assessment → idempotent decision → earbud steering + ack → telemetry
 *   → ops assistant → managed-agent handover pack → media streaming (incl. Range) → SPA routes → QR.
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
const j = async (path: string, init?: RequestInit & { json?: unknown }) => {
  const res = await fetch(BASE + path, {
    ...init,
    method: init?.method ?? (init?.json ? "POST" : "GET"),
    headers: init?.json ? { "content-type": "application/json" } : undefined,
    body: init?.json ? JSON.stringify(init.json) : init?.body,
  });
  return { status: res.status, body: (await res.json().catch(() => null)) as any };
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function socket(path: string) {
  const ws = new WebSocket(WS + path);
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

console.log(`SnagLoop smoke test → ${BASE}\n`);

console.log("platform");
const health = await j("/api/health");
ok(health.status === 200 && health.body.ok, `health · storage=${health.body?.storage} · gemini=${health.body?.gemini}`);
ok((await j("/api/demo/reset", { method: "POST" })).body?.ok, "demo reset");
const info = (await j("/api/demo/info")).body;
ok(info?.tokens?.inspector && info?.tokens?.owner, "demo info exposes walk/unit tokens");
const { inspector, owner } = info.tokens;

console.log("\nsockets");
const ops = socket("/ws/hub?role=ops");
const walkHub = socket(`/ws/hub?token=${inspector}`);
await Promise.all([ops.ready, walkHub.ready]);
ok(!!(await ops.waitFor((m) => m.type === "hello")), "ops hub hello");
ok((await walkHub.waitFor((m) => m.type === "hello"))?.role === "walk", "walk hub resolves inspector token");
const bad = new WebSocket(`${WS}/ws/hub?token=nope`);
ok(await new Promise((r) => bad.on("close", (code) => r(code === 4403))), "bad token rejected (4403)");

const live = socket(`/ws/live?token=${inspector}`);
await live.ready;
const status = await live.waitFor((m) => m.type === "status" && m.mode !== "connecting", 15000);
ok(!!status, `live session status → ${status?.mode}${status?.reason ? ` (${String(status.reason).slice(0, 60)})` : ""}`);
const localMode = status?.mode === "local-intent";

console.log("\nwalkthrough loop" + (localMode ? " (local intent engine)" : " (gemini-4-live — sending typed turns)"));
live.send({ type: "text", text: "Entering Kitchen" });
ok(!!(await ops.waitFor((m) => m.type === "event" && m.event.event_type === "room_entered", 20000)), "room_entered event broadcast to /ops");
live.send({ type: "text", text: "Soft-close cabinet hinges flush, all good" });
ok(!!(await ops.waitFor((m) => m.type === "check", 20000)), "log_check → check broadcast");
live.send({ type: "text", text: "Entering Living and Dining" });
await ops.waitFor((m) => m.type === "event" && m.event.room === "Living & Dining", 20000);
live.send({ type: "text", text: "The dining pendant light wire is capped" });
const waived = await ops.waitFor((m) => m.type === "event" && m.event.event_type === "acknowledged_waiver", 20000);
ok(waived?.event.payload.waiverId === "W-01", "waived item filtered via W-01 (no snag opened)");
ok(!ops.msgs.some((m) => m.type === "snag"), "no Ops alarm for waived item");

live.send({ type: "text", text: "Entering Kitchen" });
await sleep(300);
live.send({ type: "text", text: "There is a 4mm gap along the quartz backsplash silicone line" });
const capReq = await walkHub.waitFor((m) => m.type === "capture_request", 20000);
ok(!!capReq, "report_snag → capture_request pushed to /walk");
const snagMsg = await ops.waitFor((m) => m.type === "snag", 5000);
ok(snagMsg?.snag.status === "awaiting_evidence", `snag ${snagMsg?.snag.ref} card on /ops (awaiting evidence)`);
const snagId = capReq?.snagId ?? snagMsg?.snag.id;

console.log("\nevidence + Gemini 4 Neon");
const fd = new FormData();
fd.append("photo", new Blob([fs.readFileSync("web/public/samples/quartz-gap.jpg")], { type: "image/jpeg" }), "photo.jpg");
const fakeClip = Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.alloc(4096, 1)]);
fd.append("clip", new Blob([fakeClip], { type: "video/webm" }), "clip.webm");
const up = await fetch(`${BASE}/api/t/${inspector}/snags/${snagId}/evidence`, { method: "POST", body: fd });
const upBody: any = await up.json();
ok(up.ok && upBody.snag.photoKey && upBody.snag.clipKey, "photo + 5s clip stored");
ok((await fetch(`${BASE}/api/t/${owner}/snags/${snagId}/evidence`, { method: "POST", body: fd })).status === 403, "owner token cannot upload evidence");
const assessed = await ops.waitFor((m) => m.type === "snag" && m.snag.id === snagId && m.snag.status === "assessed", 45000);
ok(!!assessed, `assessed via ${assessed?.snag.assessMode} in ${assessed?.snag.assessLatencyMs}ms`);
ok(!!assessed?.snag.spec_clause_cited && assessed?.snag.estimated_rectification_sgd > 0, `clause + SGD: ${assessed?.snag.spec_clause_cited?.slice(0, 70)}…`);
const photo = await fetch(`${BASE}/media/${upBody.snag.photoKey}`);
ok(photo.ok && photo.headers.get("content-type") === "image/jpeg", "photo streams from /media");
const range = await fetch(`${BASE}/media/${upBody.snag.clipKey}`, { headers: { range: "bytes=0-99" } });
ok(range.status === 206 && (await range.arrayBuffer()).byteLength === 100, "clip supports HTTP Range (206)");

console.log("\nops decision → earbuds");
const d1 = await j(`/api/ops/snags/${snagId}/decision`, { json: { type: "FIX_ON_SITE", crew: "Tiler Ah Kow at #14-20 · 10m" } });
ok(d1.body?.ok && !d1.body.already_decided, `decision committed · steer via ${d1.body?.steer?.via}`);
const steer = await walkHub.waitFor((m) => m.type === "steer", 5000);
ok(!!steer && /fix on-site/i.test(steer.text), `/walk receives steer: "${steer?.text}"`);
walkHub.send({ type: "steer_ack", id: steer?.id, kind: "heard" });
const tel = await ops.waitFor((m) => m.type === "telemetry" && m.metric === "earbudSteering", 5000);
ok(!!tel, `earbud steering latency measured: ${tel?.ms}ms`);
const d2 = await j(`/api/ops/snags/${snagId}/decision`, { json: { type: "ACCEPT_DLP" } });
ok(d2.body?.already_decided === true && d2.body.snag.decision.type === "FIX_ON_SITE", "duplicate tap is idempotent (standing decision returned)");
await sleep(300);
ok(walkHub.msgs.filter((m) => m.type === "steer").length === 1, "duplicate decision NOT re-announced in earbuds");

console.log("\nsimulation bar");
for (const s of ["pass_kitchen", "waived_pendant", "hollow_tile"]) ok((await j(`/api/demo/simulate/${s}`, { method: "POST" })).body?.ok, `simulate ${s}`);
const tile = await ops.waitFor((m) => m.type === "snag" && m.snag.room === "Master Bathroom" && m.snag.status === "assessed", 45000);
ok(!!tile?.snag.bounding_box, "hollow tile assessed with bounding box");

console.log("\nquick snap");
const qs = new FormData();
qs.append("photo", new Blob([fs.readFileSync("web/public/samples/laminate-peel.jpg")], { type: "image/jpeg" }), "p.jpg");
qs.append("transcript", "Walnut laminate edge-banding peeling at wardrobe handle");
qs.append("room", "Master Bedroom");
const qsr: any = await (await fetch(`${BASE}/api/t/${inspector}/quick-snap`, { method: "POST", body: qs })).json();
ok(qsr.ok && qsr.snag?.photoKey, `quick snap → ${qsr.ref}`);

console.log("\nops assistant");
const ask = await j("/api/ops/ask", { json: { question: "Total SGD rework exposure so far?" } });
ok(ask.body?.ok && ask.body.calls?.length > 0, `answer via ${ask.body?.mode}: ${String(ask.body?.answer).split("\n")[0].slice(0, 90)}`);
const ask2 = await j("/api/ops/ask", { json: { question: "Which carpentry snags are undecided?" } });
ok(ask2.body?.ok, `carpentry query via ${ask2.body?.mode}`);

console.log("\nhomeowner + handover pack");
const us = await j(`/api/t/${owner}/state`);
ok(us.body?.role === "owner" && !us.body.unit.tokens && us.body.events.length === 0, "owner scope is read-only & token-free");
ok(us.body?.unit.rooms.length === 7, "manifest built from Firestore room list (7 rooms)");
const hp = await j(`/api/t/${owner}/handover`, { method: "POST" });
ok(hp.body?.ok, "handover pack started");
const done = await ops.waitFor((m) => m.type === "report" && m.report.status !== "running", 120000);
ok(done?.report.status === "completed", `report ${done?.report.status} · mode=${done?.report.mode} · ${done?.report.steps.length} steps`);
const html = await fetch(`${BASE}/media/${done?.report.htmlKey}`);
const htmlText = await html.text();
ok(html.ok && htmlText.includes("DEFECT LIABILITY") && htmlText.includes("SN-001"), "report HTML served from storage");

console.log("\naudit trail");
const st = await j("/api/ops/state");
const types = new Set(st.body.events.map((e: any) => e.event_type));
for (const t of ["room_entered", "check_passed", "acknowledged_waiver", "snag_opened", "evidence_uploaded", "snag_assessed", "ops_decision", "decision_duplicate_ignored", "handover_pack_generated"]) ok(types.has(t), `event ${t}`);
const seqs = st.body.events.map((e: any) => e.seq);
ok(seqs.every((s: number, i: number) => i === 0 || s === seqs[i - 1] + 1), "event seq strictly monotonic");

console.log("\nspa + misc");
for (const p of ["/", "/ops", `/walk/${inspector}`, `/unit/${owner}`]) {
  const r = await fetch(BASE + p);
  ok(r.ok && (await r.text()).includes('<div id="root">'), `GET ${p}`);
}
ok((await fetch(`${BASE}/api/qr?url=${encodeURIComponent(info.urls.walk)}`)).headers.get("content-type")?.includes("svg"), "QR code");
ok((await fetch(`${BASE}/media/..%2F..%2Fetc%2Fpasswd`)).status === 404, "media path traversal blocked");

for (const s of [ops, walkHub, live]) s.ws.close();
console.log(failures ? `\n✗ ${failures} check(s) failed` : "\n✓ all checks passed");
process.exit(failures ? 1 : 0);
