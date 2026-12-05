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
/** Real Gemini calls take seconds, not milliseconds: stretch every polling window when a key is configured. */
const SLOW = health.body?.gemini ? 4 : 1;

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

console.log("\nwalkthrough loop" + (localMode ? " (local intent engine)" : " (Gemini Live, sending typed turns)"));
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

console.log("\nbaseline comparison");
const compared = async (inspId: string, ref: string) => {
  for (let i = 0; i < 120 * SLOW; i++) {
    const f = (await j(`/api/inspections/${inspId}/state`)).body?.findings?.find((x: any) => x.ref === ref);
    if (f?.baseline) return f;
    await sleep(250);
  }
  return null;
};
ok((await j(`/api/inspections/${ID}/state`)).body.findings.every((f: any) => f.baseline === null), "inspection without a baseline → no comparison");
const peel = await compared(MO, "MO-001");
ok(peel?.baseline?.verdict === "new" && peel.baseline.basis === "checklist_pass" && peel.baseline.baselineRef === "MR-01", `case 1 (text-only baseline): ${peel?.baseline?.verdict} · basis ${peel?.baseline?.basis} ${peel?.baseline?.baselineRef} · ${peel?.baseline?.confidence}`);
ok(peel?.baseline?.confidence !== "high", "text-only basis is never high confidence");
const worse = await j(`/api/demo/${MO}/simulate/worse_tile`, { method: "POST" });
ok(worse.body?.result?.[1]?.known === false, "\"looks bigger now\" on a move-in condition opens a finding instead of being skipped");
const tileF = await compared(MO, worse.body?.result?.[1]?.ref);
ok(tileF?.relatedKnownConditionId === "MI-001", "finding linked to move-in condition MI-001");
ok(tileF?.baseline?.basis === "photo" && tileF.baseline.baselineRef === "MI-001" && tileF.baseline.verdict !== "new" && !!tileF.baseline.baselinePhotoSha256, `compared with the move-in photo: ${tileF?.baseline?.verdict} (${tileF?.baseline?.confidence}) — ${tileF?.baseline?.explanation?.slice(0, 70)}`);
const scuff = await j(`/api/demo/${MO}/simulate/wall_scuff`, { method: "POST" });
ok(/wide shot and a close-up/.test(scuff.body?.result?.[1]?.say ?? "") && scuff.body.result[1].baseline === "none", `case 2: worker prompted on the spot — "${scuff.body?.result?.[1]?.say}"`);
const scuffF = await compared(MO, scuff.body?.result?.[1]?.ref);
ok(scuffF?.baseline?.verdict === "no_baseline" && scuffF.baseline.basis === "none" && scuffF.baseline.confidence === "low", "case 2: no baseline record → no_baseline, never \"new\"");
const moEvents = (await j(`/api/inspections/${MO}/state`)).body.events;
ok(moEvents.filter((e: any) => e.event_type === "baseline_compared").length === 3, "baseline_compared events logged (no_baseline flagged needs_review)");
ok(moEvents.some((e: any) => e.event_type === "baseline_compared" && e.payload.verdict === "no_baseline" && e.status === "needs_review"), "no_baseline event marked needs_review");
const moRec = await j(`/api/inspections/${MO}/record`, { method: "POST" });
ok(moRec.body?.ok, "move-out record started");
let moHtml = "";
for (let i = 0; i < 60 * SLOW && !moHtml; i++) {
  await sleep(250);
  const r = (await j(`/api/inspections/${MO}/state`)).body.reports.find((x: any) => x.id === moRec.body.report.id);
  if (r?.status === "completed") moHtml = await (await fetch(`${BASE}/media/${r.htmlKey}`)).text();
}
ok(moHtml.includes("NEW SINCE BASELINE") && moHtml.includes("NO BASELINE RECORD") && moHtml.includes("judgment call"), "record shows verdict, basis and the no-baseline warning");
const UP = "tan-unpack";
ok((await j(`/api/demo/reset?inspection=${UP}`, { method: "POST" })).body?.ok, "reset unpack");
const sb = await j(`/api/demo/${UP}/simulate/sideboard_peel`, { method: "POST" });
const sbF = await compared(UP, sb.body?.result?.[1]?.ref);
ok(sbF?.baseline?.verdict === "new" && sbF.baseline.baselineRef === "LV-01", "movers: sideboard new vs pre-pack check LV-01");
const lob = await j(`/api/demo/${UP}/simulate/lobby_scuff`, { method: "POST" });
const lobF = await compared(UP, lob.body?.result?.[1]?.ref);
ok(lobF?.baseline?.verdict === "no_baseline", "movers: wall scuff with no pre-pack record → no_baseline (not pinned on the sideboard check)");

console.log("\nclient concerns + threads");
ok((await j(`/api/demo/reset?inspection=${ID}`, { method: "POST" })).body?.ok, "reset apex inspection");
const weijie = await login("apex-weijie");
const clientHub = socket(`/ws/hub?token=${client}`, "");
const opsHub2 = socket(`/ws/hub?role=ops&inspection=${ID}`);
await Promise.all([clientHub.ready, opsHub2.ready]);
const triaged = async (inspId: string, ref: string, cookie = session) => {
  for (let i = 0; i < 80 * SLOW; i++) {
    const c = (await j(`/api/inspections/${inspId}/state`, { cookie })).body?.concerns?.find((x: any) => x.ref === ref);
    if (c && c.status !== "triaging") return c;
    await sleep(200);
  }
  return null;
};
ok((await j(`/api/inspections/${ID}/concerns`, { json: { text: "Tap drips" }, cookie: aryan })).status === 403, "worker cannot raise a client concern (403)");
const tapPhoto = fs.readFileSync("web/public/samples/quartz-gap.jpg");
const cfd = new FormData();
cfd.set("text", "The kitchen sink tap keeps dripping even when fully closed.");
cfd.set("room", "kitchen");
cfd.set("photo", new Blob([tapPhoto], { type: "image/jpeg" }), "tap.jpg");
const raised = await j(`/api/inspections/${ID}/concerns`, { method: "POST", body: cfd, cookie: weijie });
ok(raised.body?.ok && raised.body.concern.ref === "CC-001" && raised.body.concern.room === "Kitchen", `client raises CC-001 with photo (room normalised to ${raised.body?.concern?.room})`);
ok(raised.body?.concern?.evidence?.[0]?.sha256 === (await sha256(tapPhoto)), "concern photo SHA-256 recorded at upload");
const cc1 = await triaged(ID, "CC-001");
ok(cc1?.triage?.kind === "new_issue" && !!cc1.triage.suggestedReply, `triage draft for Ops: ${cc1?.triage?.kind} (${cc1?.triage?.mode}) — "${cc1?.triage?.suggestedReply?.slice(0, 60)}…"`);
ok(!/\$|SGD|cost/i.test(cc1?.triage?.suggestedReply ?? ""), "suggested reply mentions no costs");
const asClient = (await j(`/api/inspections/${ID}/state`, { cookie: weijie })).body;
ok(asClient.concerns.length === 1 && asClient.concerns[0].triage === null, "client state hides the AI triage draft");
const tokState = (await j(`/api/t/${client}/state`)).body;
ok(tokState.concerns[0]?.triage === null, "magic-link client state hides triage too");
ok(!!(await opsHub2.waitFor((m) => m.type === "concern" && m.concern.triage)), "ops socket gets the triaged concern");
await sleep(200);
ok(clientHub.msgs.filter((m) => m.type === "concern").every((m) => m.concern.triage === null) && clientHub.msgs.some((m) => m.type === "concern"), "client socket gets concerns without triage");
ok((await j(`/api/inspections/${ID}/concerns/${cc1.id}/respond`, { json: { text: "x" }, cookie: weijie })).status === 403, "client cannot respond as Ops (403)");
const resp = await j(`/api/inspections/${ID}/concerns/${cc1.id}/respond`, { json: { text: cc1.triage.suggestedReply, aiDrafted: true }, cookie: await login("apex-ops") });
ok(resp.body?.concern?.status === "responded" && resp.body.comment.aiDrafted && resp.body.comment.author.name === "Mei Ling Goh", "Ops sends the (AI-drafted) reply, attributed to Mei Ling Goh");
const conv = await j(`/api/inspections/${ID}/concerns/${cc1.id}/convert`, { method: "POST", cookie: await login("apex-ops") });
const convF = conv.body?.finding;
ok(convF?.source === "client_concern" && conv.body.concern.linkedFindingRef === convF.ref, `converted to ${convF?.ref} (source client_concern)`);
ok(convF?.evidence?.[0]?.sha256 === (await sha256(tapPhoto)) && convF.evidence[0].key === cc1.evidence[0].key, "finding carries the client's photo with the same SHA-256");
ok((await j(`/api/inspections/${ID}/concerns/${cc1.id}/convert`, { method: "POST" })).status === 400, "converting twice → 400");
let assessedConv = null;
for (let i = 0; i < 60 * SLOW && !assessedConv; i++) {
  await sleep(250);
  assessedConv = (await j(`/api/inspections/${ID}/state`)).body.findings.find((f: any) => f.id === convF?.id && f.status === "assessed");
}
ok(!!assessedConv, "converted finding assessed through the normal pipeline");
const dup = await j(`/api/demo/${ID}/simulate/quartz_gap`, { method: "POST" });
const gapRef = dup.body?.result?.[1]?.ref;
await j(`/api/demo/${ID}/simulate/concern_gap`, { method: "POST" });
const cc2 = await triaged(ID, "CC-002");
ok(cc2?.triage?.kind === "duplicate" && cc2.triage.relatedFindingRef === gapRef, `client backsplash concern triaged as duplicate of ${cc2?.triage?.relatedFindingRef}`);
const tc = await j(`/api/t/${client}/threads/${dup.body?.result?.[1]?.finding_id}/comments`, { json: { text: "I don't agree this is minor — the gap is wide." } });
ok(tc.body?.comment?.threadType === "finding" && tc.body.comment.author.role === "client", "client disputes a finding in its thread (magic link)");
ok((await j(`/api/t/${client}/threads/nope/comments`, { json: { text: "hi" } })).status === 404, "unknown thread → 404");
ok(!!(await opsHub2.waitFor((m) => m.type === "comment" && m.comment.threadType === "finding")), "comment pushed to ops socket");
const res2 = !cc2 ? { body: null } : await j(`/api/inspections/${ID}/concerns/${cc2.id}/respond`, { json: { text: "Same as the logged item; we'll update you there.", resolve: true } });
ok(res2.body?.concern?.status === "resolved", "Ops send & resolve");
const ccEvents = (await j(`/api/inspections/${ID}/state`)).body.events.map((e: any) => e.event_type);
ok(["concern_raised", "concern_triaged", "concern_responded", "concern_converted", "evidence_linked", "comment_added", "concern_resolved"].every((t) => ccEvents.includes(t)), "concern events in the audit trail");
ok((await j(`/api/demo/reset?inspection=${MO}`, { method: "POST" })).body?.ok, "reset move-out");
await j(`/api/demo/${MO}/simulate/concern_tile`, { method: "POST" });
const cc3 = await triaged(MO, "CC-001");
ok(cc3?.triage?.kind === "known_condition" && cc3.triage.relatedKnownConditionId === "MI-001", `tenant's "was there at move-in" → known condition ${cc3?.triage?.relatedKnownConditionId}`);
const ccRec = await j(`/api/inspections/${ID}/record`, { method: "POST" });
let ccHtml = "";
for (let i = 0; i < 60 * SLOW && !ccHtml; i++) {
  await sleep(250);
  const r = (await j(`/api/inspections/${ID}/state`)).body.reports.find((x: any) => x.id === ccRec.body?.report?.id);
  if (r?.status === "completed") ccHtml = await (await fetch(`${BASE}/media/${r.htmlKey}`)).text();
}
ok(ccHtml.includes("CC-001") && ccHtml.includes("AI-drafted, sent by Ops") && /I don(&#39;|&#x27;|')t agree/.test(ccHtml), "record lists client concerns, replies and finding comments");
clientHub.ws.close();
opsHub2.ws.close();

console.log("\nsign-off");
const mi = (await j(`/api/inspections/arden-08-11-move-in/state`)).body;
ok(mi.inspection.signoffs?.length === 2 && mi.inspection.status === "completed", "seeded move-in is already signed by agent + tenant");
const soState = (await j(`/api/inspections/${ID}/state`)).body;
ok(/does not waive/.test(soState.signoff?.statements?.client ?? "") && soState.signoff.required.join() === "worker,client", "client statement says signing doesn't waive open items; worker + client required");
ok((await j(`/api/inspections/${ID}/signoff`, { json: {}, cookie: keyOps })).status === 403, "other org's ops cannot sign (403)");
const signHub = socket(`/ws/hub?token=${client}`, "");
await signHub.ready;
const ws1 = await j(`/api/t/${worker}/signoff`, { json: { name: "Aryan Mehta", note: "All rooms walked." } });
ok(ws1.body?.signoff?.party === "worker" && ws1.body.signoff.name === "Aryan Mehta" && ws1.body.signoff.via === "magic_link" && ws1.body.status !== "completed", "worker signs via magic link with typed name; not complete yet");
ok(ws1.body?.signoff?.snapshot?.open === soState.signoff.current.open && ws1.body.signoff.snapshot.findings === soState.findings.length, `snapshot saved: ${ws1.body?.signoff?.snapshot?.findings} findings, ${ws1.body?.signoff?.snapshot?.open} open`);
ok((await j(`/api/t/${worker}/signoff`, { json: {} })).body?.already_signed === true, "signing twice is idempotent");
const cs = await j(`/api/inspections/${ID}/signoff`, { json: { note: "Subject to open items being fixed." }, cookie: weijie });
ok(cs.body?.signoff?.party === "client" && cs.body.signoff.name === "Wei Jie & Priya" && cs.body.signoff.via === "session", "client signs with their session (name from account)");
ok(cs.body?.status === "completed", "worker + client signed → inspection completed");
ok(!!(await signHub.waitFor((m) => m.type === "signoff" && m.status === "completed")), "client socket gets the signoff update");
const os = await j(`/api/inspections/${ID}/signoff`, { json: {}, cookie: await login("apex-ops") });
ok(os.body?.signoff?.party === "ops" && os.body.signoffs.length === 3, "Ops countersigns");
await j(`/api/demo/${ID}/simulate/laminate_peel`, { method: "POST" });
const soEv = (await j(`/api/inspections/${ID}/state`)).body.events.map((e: any) => e.event_type);
ok(soEv.filter((t: string) => t === "inspection_signed").length === 3 && soEv.includes("inspection_completed"), "inspection_signed ×3 + inspection_completed in the audit trail");
const soRec = await j(`/api/inspections/${ID}/record`, { method: "POST" });
let soHtml = "";
for (let i = 0; i < 60 * SLOW && !soHtml; i++) {
  await sleep(250);
  const r = (await j(`/api/inspections/${ID}/state`)).body.reports.find((x: any) => x.id === soRec.body?.report?.id);
  if (r?.status === "completed") soHtml = await (await fetch(`${BASE}/media/${r.htmlKey}`)).text();
}
ok(soHtml.includes("Aryan Mehta") && soHtml.includes("does not waive") && soHtml.includes("At signing:"), "record shows signatures, statements and snapshots");
ok(/added after this signature/.test(soHtml), "record flags a finding added after signing");
signHub.ws.close();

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
