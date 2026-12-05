# Inspekt

**Hands-free property inspections that end in a proof record: renovation and pre-handover snag lists, tenant move-in and move-out, and movers' pre-pack and unpack checks. Built on Gemini 4 Live and Gemini 4 Hydrogen (with Gemini 4 Neon as a fallback), running on Cloud Run, Firestore and Cloud Storage in `asia-southeast1`.**

> One platform, three roles, one record: **the worker speaks and shows → Gemini captures and assesses → Ops decides → the client sees, raises concerns, and signs.**

Every time a home changes hands (a renovation handover, a new tenant, a move), someone walks the rooms and writes down what's wrong. Today that's WhatsApp threads, a camera roll with no room context, and arguments later: *"that was already there"*, *"that's within tolerance"*, *"the movers did that"*.

Inspekt turns the walkthrough into a structured, shared record:
- The **field worker** walks hands-free. Gemini Live listens and watches, logs passing checks, skips known conditions and opens findings with photo and clip evidence. Every file gets a SHA-256 fingerprint when it's uploaded.
- **Ops** (the contractor, property agency or moving company) see findings live with Gemini's assessment, decide what happens, and enter costs. **The AI never estimates costs.** The worker hears each decision in their earbuds about a second later.
- The **client** (homeowner, tenant or customer) watches the record build, raises their own concerns with photos, comments on findings and signs off.
- On a **move-out or unpack**, each finding is compared with the earlier inspection (move-in or pre-pack). The comparison says what that record shows: new, worsened, pre-existing, or no baseline. It never assigns liability.

---

## One platform, many inspection types

Each company has **templates** that define the vocabulary, rooms, checklist, severities, categories, resolutions and the Gemini briefs. Every inspection freezes a copy of its template, so the record shows exactly which standard was applied.

| Demo org | Templates | Worker | Client | Ops resolutions |
|---|---|---|---|---|
| **Apex Studio & Builders** (renovation contractor) | Renovation handover (BCA CONQUAS, quote lines, signed waivers, 5% retention) | Handover inspector | Homeowners | Fix On-Site Now · Accept into 7-Day DLP · Request Close-Up |
| **Keystone Realty** (property agency) | Pre-handover · Tenant move-in · Tenant move-out (baseline = move-in) | Property agent | Buyer / tenant | Pre-handover: Send to Developer · Buyer Accepts As-Is. Move-out: Tenant Liable · Fair Wear & Tear · Landlord Repair. All: Request Close-Up |
| **SwiftMove** (movers) | Pre-pack survey · Unpack check (baseline = pre-pack) | Crew lead | Customer | Pre-pack: Note as Pre-Existing · Pack with Extra Protection. Unpack: Open Damage Claim · Repair On-Site · Customer Accepts. All: Request Close-Up |

Renovation and pre-handover follow the same flow: a snag list against a standard. Move-out and unpack add the **baseline comparison**.

## Roles and surfaces

| Route | Who | What |
|---|---|---|
| `/login` | Everyone | Demo persona picker. HMAC-signed HttpOnly session cookie; role and org scope enforced on every route and socket |
| `/` | Demo Judge (admin) | **3-pane Studio**: worker phone, Ops console and client portal for one inspection, side by side. Inspection picker, measured latency pills, QR pairing, reset, and one-click simulation buttons (checks, known conditions, findings with photos, client concerns) |
| `/walk/:token` | Field worker | Dark field app with large thumb controls. Continuous mic into Gemini 4 Live, **Live Eyes** (1 FPS frames plus a rolling 5s clip), **Quick Snap**, room chips. Ops decisions arrive in the earbuds. **Finish & sign off** |
| `/ops`, `/ops/:id` | Ops | Portfolio across the org's inspections, then the live console: finding cards with bounding-box photo, clip, standard cited, evidence hashes, baseline panel, **Ops-entered cost**, template resolutions (idempotent), comment threads, **client concerns with an AI triage draft**, *Ask anything* over typed query tools, audit trail, sign-off and countersign |
| `/client/:token` | Client | Room-by-room progress, live findings with comment threads (to question or dispute), **Raise a concern** (text, room and photo), replies from Ops, **sign-off**, and the generated record |
| `/jobs`, `/me` | Worker, client | "My inspections", each linking to the right page |

Magic links (`/walk/:token`, `/client/:token`) work without logging in, so a worker or client can be sent a link.

## What makes it a proof record

- **Append-only events.** Every state change writes an event with a strictly increasing `seq`, including room entries, checks, findings, evidence hashes, assessments, baseline comparisons, costs, decisions, concerns, comments and signatures. Failures are written as `needs_review`, never dropped.
- **Evidence fingerprints.** The SHA-256 of each photo and clip is recorded on upload. Every upload gets its own key, so a re-capture never overwrites earlier evidence. When a client concern becomes a finding, it carries the client's photo with the same hash.
- **Labelled AI.** Each AI-produced field names the model, or says "heuristic" when no model was used. People make decisions and enter costs. AI-drafted replies to clients are marked when sent.
- **Baseline comparison with guardrails.** Each verdict names its basis: a photo, a passing check or a text note. A text-only basis is never rated high confidence. A match to a different checklist item becomes **no baseline**, never "new". When there is no baseline, the worker is asked on the spot for a wide shot and a close-up.
- **Sign-off with a snapshot.** Each party signs a fixed statement. The client's says signing **does not waive** open items. The open items, open concerns and evidence count at that moment are saved with the signature, and the record flags anything added afterwards. The inspection completes when the worker and the client have both signed; Ops may countersign.
- **The record** (HTML, print to PDF) covers: summary, schedule by category with SLA due dates, the findings register with evidence hashes and baseline verdicts, passing checks and known conditions, client concerns with their replies and outcomes, comments on findings, and signatures with their snapshots. Gemini writes the narrative sections, falling back to a deterministic template. The figures always come from code.

## Gemini, used for what each model is good at

- **`gemini-4-live`**: `responseModalities: [AUDIO]` with proactive audio and video. Tools are built from the template: `set_active_room`, `log_check`, `report_finding`, `capture_evidence_frame`, `get_progress`. It ignores crew chatter, speaks up when it sees something on the 1 FPS feed, skips known conditions (*"Already on the move-in record as MI-001"*), and opens a finding when the worker says a known condition *"looks bigger now"*. Ops decisions are injected back as sideband turns. It never mentions costs.
- **Structured calls** use `responseSchema` JSON with **low thinking** (`GEMINI_THINKING_LEVEL=LOW`: same answers, about 2.4× faster than the default on Neon). Each task has its own model, set in `server/config.ts` and overridable by env var. Every call falls back to a labelled heuristic.
  - **Assessment** (`gemini-4-hydrogen`, second chance on Neon): photo, transcript and the template's checklist, severities and known conditions go in; strict JSON comes out (`responseSchema`) with title, severity, category, standard cited, record note and a 0..1000 bounding box. No cost field.
  - **Baseline comparison** (`gemini-4-hydrogen`): the current photo plus up to two baseline photos and the baseline's checks and notes. The verdict is checked in code against the guardrails above.
  - **Concern triage** (`gemini-4-hydrogen`): the client's text and photo, existing findings and known conditions → *duplicate / known condition / new issue / question* plus a neutral draft reply for Ops (no costs, no liability). Refs are validated; the draft is never sent to clients.
  - **Ask anything** for Ops (`gemini-4-hydrogen`): a function-calling loop over four typed tools (`query_findings`, `filter_by_category_or_status`, `summarize_costs` (Ops-entered only), `get_audit_timeline`). The model gets no raw database access.
  - **Record narrative** (`gemini-4-hydrogen`): executive summary, category notes, recommendation and closing, written from the event-sourced payload and the code-computed figures.

### Model choice (measured)

The full smoke test was run twice with a real key, once with every structured task on Neon and once on Hydrogen (both at low thinking):

| Task | Neon | Hydrogen | Outcome |
|---|---|---|---|
| Photo assessment | 7–29 s | 4–5 s | Same severity, category and checklist code on every photo; bounding boxes within ~5/1000 |
| Baseline comparison | | | Same verdict, basis and confidence on all four move-out and unpack cases |
| Concern triage | | | Same kind and related ref on all three concerns; similar replies |
| Record narrative | 17–18 s | 5–6 s | Both accurate to the figures |
| Whole smoke test | 230 s | 128 s | |

Hydrogen is the default for all five tasks; if an assessment fails on Hydrogen it gets a second chance on Neon. To move a task back to Neon, set its env var (for example `GEMINI_ASSESS_MODEL=gemini-4-neon`). The sample photos are generated, so re-check on real site photos.

## Engineering notes

1. **One process on purpose.** Cloud Run runs a single instance (`--max-instances 1 --session-affinity --timeout 3600`). The WebSocket hub and the Live proxy share one container, which is why an Ops tap reaches the earbuds with no Pub/Sub hop. Durable state lives in Firestore and GCS. `MIN_INSTANCES` defaults to 0 to protect a small credit budget; set it to 1 for demo day (about US$1.7/day at 1 vCPU / 512Mi).
2. **Zero-config ADC with a local fallback.** Firestore and GCS are probed with Application Default Credentials. If the probe fails, the app uses `./data/store.v2.json` and `./data/media/`, so `npm i && npm run dev` works without GCP. Media is always served through `/media/*` with HTTP Range support.
3. **Firestore layout:** `orgs`, `templates`, `properties`, `users`, and `inspections/{id}` with subcollections `findings`, `checks`, `events`, `reports`, `concerns`, `comments`.
4. **Idempotent decisions.** Decisions run in a Firestore transaction (a mutex in local mode). A second tap returns `already_decided` and is not re-announced. Signing twice returns `already_signed`.
5. **Degrades in the right direction.** No Live session: decisions are spoken with Web Speech. No API key: a local intent engine plus browser speech, heuristic assessment and triage, and a deterministic record. **Every fallback is labelled in the UI.**
6. **Access scoping.** Admin sees everything. Ops see their own org. Workers and clients see only inspections they're assigned to. Clients never see raw events or the AI triage draft. Workers can't raise client concerns, and clients can't decide or set costs. `GEMINI_API_KEY` never leaves the server.

## Measured latencies

Measured on the deployed Cloud Run service (`asia-southeast1`, Firestore + GCS, one warm instance) by the smoke test. The Studio's **Demo** menu shows the same legs live:

| Leg | How it's measured | Cloud Run |
|---|---|---|
| Vision | photo stored → structured assessment written (`gemini-4-hydrogen`, low thinking) | ~7 s (4–5 s locally) |
| Earbud Steering | Ops tap → `/walk` ack (first Live audio chunk, or Web Speech `onstart`) | ~0.1 s |
| Record | "Generate record" → HTML saved (Gemini narrative + code-computed figures) | ~6 s |
| Live Tool | tool call received → write + response | shown live in the Demo menu |

## Run it

```bash
cp .env.example .env          # add GEMINI_API_KEY (optional: everything degrades gracefully without it)
npm install
npm run dev                   # API on :8080, Vite on :5173 → open http://localhost:5173/login
# or production:
npm run build && npm start    # http://localhost:8080/login
npm run smoke                 # ~140-check end-to-end test against a running server (BASE=<url> to target Cloud Run)
```

Log in as **Demo Judge** for the Studio, or as any persona to see that role's view.

### Deploy to Cloud Run (one command)

```bash
gcloud auth login && ./deploy.sh <your-project-id>
# MIN_INSTANCES=1 ./deploy.sh <project>   # keep warm for demo day
```

`deploy.sh` is idempotent. It enables Run, Firestore, Storage and Cloud Build. It creates the Firestore Native DB and `gs://inspekt-evidence-<project>` in `asia-southeast1`, grants the runtime service account `datastore.user` and bucket `objectAdmin` (ADC, no keys), and deploys with `STORAGE_MODE=gcp`. It reads `GEMINI_API_KEY`, `SESSION_SECRET` and `DEMO_MODE` from your local `.env`, and generates a `SESSION_SECRET` if none is set. Set a billing budget alert (for example at US$25 and US$40) before demo day.

## Pre-seeded demo data

| Inspection | State | Use it to show |
|---|---|---|
| Renovation handover · Blk 88B SkyTerrace #14-22 | In progress | Live walkthrough, waivers W-01–W-03, proactive snags, Ops → earbuds, client concerns |
| Pre-handover · Lentor Hills #12-05 | Scheduled | Same flow under an agency template |
| Move-in · The Arden #08-11 | Completed and signed | The baseline: MI-001 chipped tile (with photo), MI-002 nail holes, passing wardrobe check MR-01 |
| Move-out · The Arden #08-11 | Scheduled | Baseline comparison: pre-existing tile, "looks bigger now", new wardrobe peel, no-baseline wall scuff, tenant concern |
| Pre-pack · Tan family | Completed and signed | The movers' baseline: PP-001 chair scratch, sideboard LV-01 passing |
| Unpack · Tan family | Scheduled | New sideboard damage against the pre-pack record; a wall scuff with no pre-pack record |

Sample photos are generated locally (`npm run build:samples`), so the demo never depends on an external URL.

---

## 3-minute stage script

**Before you start:** reset the demo data (see *Resetting the demo* below), log in as **Demo Judge** on the laptop, press **Pair a phone** and scan the QR code. Allow the mic and camera, and put in one earbud. Every spoken step also has a scripted button in the Studio's **Demo** menu, in case voice misbehaves on stage.

**0:00 – The problem (20s).** *"Every time a home changes hands (a renovation handover, a new tenant, a move), someone walks the rooms and writes down what's wrong. It ends up as photos in a WhatsApp group, and an argument later: 'that was already there.' Inspekt turns that walk into a proof record."* Point at the three panes: worker phone, Ops console and client portal, all live.

**0:20 – Hands-free walk (40s, #14-22).** On the phone, press **Start**. *"Entering Kitchen. Hinges flush, sockets tested."* You hear "Logged." and the client's Kitchen bar moves. *"Dining pendant wire is capped."* You hear *"Already noted on Waiver W-01, skipping."* **Point out that Ops got no alarm:** it's a signed waiver. Press **Camera** and point at the backsplash (or Demo menu → *Snag: 4mm quartz gap + photo*). Gemini speaks first: *"Hold on, I see a gap along that silicone line."* About 5 seconds later the Ops card fills in: severity, the CONQUAS clause, the marked area on the photo, the 5s clip and the **photo fingerprint**.

**1:00 – Ops decides, the worker hears (25s).** On the Ops card, type a cost (*"Costs are set by Ops, never by the AI"*), pick a crew and press **Fix On-Site Now**. The earbud announces it about a second later. Press it again: it isn't announced twice.

**1:25 – Client concern (25s).** Demo menu → *Client: kitchen tap drips (new issue)* (or type it on the client pane with a photo). On Ops it arrives with *"Looks like: new issue · only you see this"* and a suggested reply. Edit a word, then press **Log as snag**: it becomes a finding carrying the client's photo with **the same fingerprint**. On the client pane, comment on the quartz gap: *"I don't agree this is minor."*

**1:50 – Move-out against move-in (40s).** Switch the inspection picker to **Move-out · The Arden** and use the Demo menu:
- *Pre-existing: chipped tile*: skipped, it's MI-001 on the move-in record.
- *New damage: wardrobe peel*: **New since the earlier inspection**, because the move-in recorded the wardrobe (MR-01) as passing. Text-only basis, so medium confidence at most.
- *Claimed worse: tile chip vs move-in photo*: compared photo to photo with MI-001.
- *No baseline: bedroom 2 wall scuffs*: the worker is told *"No move-in record covers this. Take a wide shot and a close-up."* The verdict is **Not covered by the earlier inspection**, never "new". *"It states what the record shows. It never decides who pays; Ops does."*

**2:30 – Sign and record (30s).** Back on #14-22: on the phone press **Finish and sign off**, then sign on the client pane with a note, *"Subject to SN-001 being fixed."* Point at the statement: *"Signing does not waive any open item or concern."* Press **Generate record**; it's ready in about 6 seconds. Open it: the findings with photo fingerprints, the client concerns and replies, and the signatures, each with what was open when it was signed. *"From walkthrough to a signed proof record, on Google Cloud in asia-southeast1."*

If time is short, cut the client concern before the move-out comparison: the comparison is what sets Inspekt apart.

## Resetting the demo

Running the smoke test or rehearsing changes the demo data (findings, concerns, signatures). To restore the seeded state:

- **One inspection:** in the Studio (logged in as Demo Judge), pick it in the inspection picker and press **Reset**. Reset the ones the demo touches: **#14-22**, **Move-out · The Arden** and **Unpack · Tan family**. The move-in and pre-pack records are only read, never changed.
- **Everything at once** (admin only):

```bash
BASE=https://<your-service>.run.app
curl -s -c /tmp/inspekt.jar -H 'content-type: application/json' -d '{"userId":"judge"}' "$BASE/api/auth/demo-login" >/dev/null
curl -s -b /tmp/inspekt.jar -X POST "$BASE/api/demo/reset"
```

---

MIT © 2026 Inspekt contributors
