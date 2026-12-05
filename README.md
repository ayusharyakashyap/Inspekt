# SnagLoop

**Hands-free BTO / condo / renovation defect walkthroughs and handover sign-off. Built on Gemini 4 Live, Gemini 4 Neon and Gemini Managed Agents, running on Cloud Run, Firestore and Cloud Storage in `asia-southeast1`.**

> One agent, three surfaces, one closed loop: **Speak & Show → Proactive Capture → Gemini 4 Neon → Ops Tap → Hear.**

Inspectors walk newly completed HDB BTO and condo units with both hands full: tapping rod, spirit level, masking tape. Today their defects end up in WhatsApp threads and a camera roll of 200 photos with no room context. Contractors push back with *"that's within tolerance"* or *"that was already waived"*, and someone types up the CONQUAS / DLP report at night.

SnagLoop puts the inspector's voice and camera into a live Gemini session. Gemini decides what counts as a defect, checks it against the quote and the waivers, and captures evidence. The contractor's console assesses each defect with Gemini 4 Neon. When the contractor taps a decision, the inspector hears it in their earbuds about a second later.

---

## The loop

```
  INSPECTOR (/walk/:token)                    ONE CLOUD RUN PROCESS (Node 22 · Hono · ws)               OPS (/ops)            HOMEOWNER (/unit/:token)
  ───────────────────────                    ───────────────────────────────────────────               ──────────            ────────────────────────
  🎙 16kHz PCM ─────────────┐
  👁 1 FPS JPEG (Live Eyes) ─┼──► /ws/live ──► gemini-4-live  (proactiveAudio + proactiveVideo)
  📼 5s WebM ring buffer     │                    │ tool call: set_active_room / log_check /
                             │                    │            report_snag / capture_evidence_frame
                             │                    ▼
                             │            snagEngine ── waiver + BCA CONQUAS spec check ──► waived? "Already noted on W-01" (no alarm)
                             │                    │ new snag
  📸 HD still + 5s clip ◄────┼── capture_request ─┘
       │ POST /evidence      │
       └─────────────────────┴──► GCS (photo.jpg, clip.webm) + Firestore snag + events ──► /ws/hub ──► card: "Assessing with Gemini 4 Neon…"
                                          │
                                          ▼
                                   gemini-4-neon  (photo + transcript + quote line + tolerance + waivers → strict JSON + bbox)
                                          │
                                          └──────────────────────────────────────────────► card hydrates: severity · clause · S$ · DLP · CAD bbox
                                                                                                     │
                                                                                          1-tap decision (Firestore runTransaction, idempotent)
                                                                                                     │
  🎧 "Ops: fix on-site now,  ◄── sideband turn injected into the live session ◄─── steerInspectorVoice ┘
      Tiler Ah Kow, 10 min"      (+ Web Speech fallback on /walk, ack → measured latency)

                                   Managed Agent (antigravity-preview-09-2026, environment: remote)  ◄─────────────────────────── "Generate Official
                                   interactions.create → poll interactions.get → steps timeline ──────────────────────────────►  BCA / DLP Pack"
                                   SLA schedule + 5% retention math → HTML report → GCS
```

## Four surfaces

| Route | Who | What |
|---|---|---|
| `/` | Judges | **3-pane studio**: phone, Ops and homeowner views side by side and in sync. Measured latency pills (`Live Tool`, `Gemini 4 Neon Vision`, `Earbud Steering`), a storage badge, a QR pairing modal, **Reset Demo Unit**, and a 1-click simulation bar |
| `/walk/:token` | Inspector | Dark field app with large thumb controls. Continuous mic into Gemini 4 Live. **Live Eyes** toggle: 1 FPS frames plus a rolling 5s clip. **Quick Snap**. Room state machine. Ops decisions arrive in the earbuds |
| `/ops` | Main contractor | Live snag cards with a CAD bounding-box photo (toggle), a playable 5s clip, the spec clause, S$ exposure and a DLP sentence. **Three idempotent 1-tap decisions** with crew chips. *Ask the Site Anything* bar backed by typed query tools. Immutable audit trail |
| `/unit/:token` | Homeowners | Read-only room-by-room manifest built from the Firestore room/spec list. Live snag register. **SGD rework / retention holdback meter**. **Managed Agent handover pack** with a live steps timeline and a print-to-PDF report |

## Gemini, used for what each model is good at

- **`gemini-4-live`** (`@google/genai`, `v1beta`): `responseModalities: [AUDIO]`, `proactivity: { proactiveAudio: true, proactiveVideo: true }`, input and output transcription, and 5 tools. `proactiveAudio` lets the model ignore crew chatter. `proactiveVideo` lets it watch the 1 FPS feed and speak up unprompted (*"Hold on, I see a gap along that silicone line"*) before calling `report_snag`. Ops decisions come back in as `[OPS SIDEBAND]` turns through `sendClientContent`.
- **`gemini-4-neon`**: does all the Ops-side reasoning. It assesses each photo against the quote, CONQUAS tolerances and waivers, and returns structured JSON (`responseSchema`) with a `[ymin, xmin, ymax, xmax]` 0..1000 box. It also runs the site assistant through a manual function-calling loop over four typed tools: `query_snags`, `filter_by_trade_or_status`, `calculate_retention_exposure`, `get_audit_timeline`. The model gets no raw database access.
- **Gemini Managed Agents**: `ai.interactions.create({ agent: "antigravity-preview-09-2026", environment: "remote", background: true, input })`, polled with `interactions.get(id)`. Each `thought`, `code_execution_call` and `code_execution_result` step streams to the homeowner timeline.

## Engineering notes

1. **One process on purpose.** Cloud Run runs with `--min-instances 1 --max-instances 1 --session-affinity --timeout 3600`. The WebSocket registry and the Live sideband proxy live in one container, which is why Ops → earbuds needs no Pub/Sub hop. Durable state sits in co-located Firestore and GCS.
2. **Zero-config ADC with a local fallback.** `DataStore` (Firestore) and `MediaStore` (GCS) start by probing both services with Application Default Credentials. If the probe fails, they fall back to `./data/store.json` and `./data/media/`, so `git clone && npm i && npm run dev` works without any GCP setup. Media is always served through `/media/*` (with HTTP Range support), so bucket ACLs and CORS never affect playback.
3. **Event-sourced: no utterance is dropped.** Every state change appends an immutable `units/{id}/events` doc with a strictly increasing `seq`, assigned inside a transaction. When a tool or model fails, the event is written as `needs_review` and the inspector is told what happened. The app never claims a write that didn't land.
4. **Idempotency carries real weight.** Decisions run inside `firestore.runTransaction()` (or a mutex in local mode). If someone taps twice, the second tap returns `already_decided: true` with the standing decision and is **not** re-announced in the earbuds. Shift-click overrides on purpose.
5. **Degrades in the right direction.**
   - No Live session: the decision still commits and broadcasts, and `/walk` speaks it with Web Speech.
   - Neon slow: the photo card posts immediately and fills in when the assessment arrives. The chain is `gemini-4-neon` → `gemini-4-hydrogen` → a labelled heuristic.
   - Managed Agent unavailable or over 25s: Neon writes the narrative instead, then a deterministic template if needed.
   - No API key: a local intent engine plus browser speech recognition. **Every fallback is labelled in the UI.**
6. **The money math is deterministic.** Trade SLAs (CRITICAL 1d · MAJOR 3d · MINOR 7d · COSMETIC 14d) and the holdback, `max(5% retention, 1.5 × open exposure)`, are computed in code. That keeps the S$ figures identical whichever engine writes the narrative.
7. **Security.** `GEMINI_API_KEY` never leaves the server. Every Gemini call is proxied. Scoped tokens: the owner token is read-only and can't upload evidence. The media key guard blocks path traversal.

## Measured latencies

The Studio telemetry bar measures these live on every interaction:

| Leg | How it's measured | Local fallback (smoke run) |
|---|---|---|
| Live Tool | tool call received → Firestore write + response | ~1–3 ms |
| Gemini 4 Neon Vision | photo stored → structured assessment written | heuristic: <5 ms · **Neon: shown live when keyed** |
| Earbud Steering | Ops tap → `/walk` ack (first Live audio chunk, or Web Speech `onstart`) | ~1 s incl. TTS start |
| Decision tx | `runTransaction` commit | ~1 ms local |

> Before submitting, run the demo with your key on Cloud Run and copy the real numbers from the telemetry bar into this table.

## Run it

```bash
cp .env.example .env          # add GEMINI_API_KEY (optional: everything degrades gracefully without it)
npm install
npm run dev                   # API on :8080, Vite on :5173 → open http://localhost:5173
# or production:
npm run build && npm start    # http://localhost:8080
npm run smoke                 # 50+ check end-to-end test against a running server
```

### Deploy to Cloud Run (one command)

```bash
gcloud auth login && ./deploy.sh <your-project-id>
```

`deploy.sh` is idempotent. It enables Run, Firestore, Storage and Cloud Build. It creates the Firestore Native DB and `gs://snagloop-evidence-<project>` in `asia-southeast1`, grants the runtime service account `datastore.user` and bucket `objectAdmin` (ADC, no keys), and deploys with `STORAGE_MODE=gcp`. It reads `GEMINI_API_KEY` from your local `.env` and never commits it.

## Pre-seeded unit

`Blk 88B SkyTerrace @ Dawson, #14-22`: 4-Room HDB BTO, $68,500 ID renovation. Inspector **Aryan (Owner's Rep)**, Main-Con **Apex Studio & Builders Pte Ltd**, homeowners **Wei Jie & Priya**. Seven rooms. Quote and CONQUAS lines `K-01 K-02 K-03 MB-01 MBR-01 EL-01`. Waivers `W-01` (capped pendant), `W-02` (Carrara veining), `W-03` (HDB window scratch). Three sample defect photos are generated locally (`npm run build:samples`) so the demo never depends on an external URL.

---

## 3-minute stage script

**0:00 – The problem (20s).** *"Every BTO handover in Singapore looks like this: 200 photos, one WhatsApp group, and a contractor saying 'that's within tolerance.' SnagLoop turns the walkthrough into a closed loop you can run hands-free."* Show the Studio with three panes, latency pills and the Firestore + GCS badge.

**0:20 – Hands-free voice (35s).** Pair the phone with the QR code and put in earbuds. *"Entering Kitchen."* The room pill turns amber. *"Soft-close hinges flush, sockets tested okay."* You hear "Logged." and the Kitchen bar moves on the homeowner pane. *"Dining pendant wire is capped."* You hear "Already noted on Waiver W-01, skipping." **Point out that Ops got no alarm.**

**0:55 – Proactive video (45s).** Tap **Live Eyes** and point at the countertop (or press *Proactive Snag: 4mm Quartz Gap*). Gemini speaks up first: *"Hold on, I see a gap along that backsplash silicone line…"* The Ops card appears instantly with *"Assessing with Gemini 4 Neon…"*, then fills in with MAJOR, *BCA CONQUAS §4.1 / Quote #K-02: ~4.0mm exceeds 1.5mm*, **S$380**, the CAD bounding box and the playable 5-second clip.

**1:40 – Tap → Hear (30s).** On Ops, choose crew chip *Tiler Ah Kow · 10m* and tap **Fix On-Site Now**. About a second later the inspector hears *"Ops: fix on-site now, Tiler Ah Kow at #14-20, 10 minutes."* The Earbud Steering pill shows the measured ms. Tap again: *"Already decided, not re-announced."* That's the Firestore transaction.

**2:10 – Ask the site (15s).** *"Total SGD rework exposure so far?"* Gemini 4 Neon calls `calculate_retention_exposure` and the answer shows its tool chips.

**2:25 – Handover pack (30s).** On the homeowner pane, tap **Generate Official BCA / DLP Handover Pack**. The Managed Agent steps stream in: reasoning, remote sandbox, SLA and 5% retention math, final report. Open the print view: holdback, releasable amount, defect register with bounding boxes, signature block. *"From walkthrough to a payment-release document in one loop, all on Google Cloud in asia-southeast1."*

---

MIT © 2026 SnagLoop contributors
