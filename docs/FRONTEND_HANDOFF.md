# Frontend handoff: the backend contract after the "general platform" refactor

The backend no longer knows about BTOs, snags or SGD. Everything domain-specific comes from an **inspection template**, which is frozen onto each inspection as `inspection.template`. The current pages in `web/src/` are wired to the new API and work, but they are placeholders. Redesign freely and keep the data bindings listed here.

**Rule of thumb: never hardcode domain words, colors per severity, button lists or crews.** Read them from `inspection.template`.

## 1. Core types (`web/src/lib/types.ts`)

| Old | New | Notes |
|---|---|---|
| `Unit` | `Inspection` | One visit to one property. Has `type`, `status` (`scheduled` / `in_progress` / `completed`), `property`, `parties {worker, ops, client}`, `template`, `knownConditions`, `currency`, `baselineInspectionId` |
| `Snag` | `Finding` | Renamed fields are listed below |
| `unit.rooms` / `unit.specs` | `inspection.template.rooms` / `inspection.template.checklist` | Checklist items have `code, room, title, standard, reference?, category` |
| `unit.waivers` | `inspection.knownConditions` | `source: "waiver" \| "baseline"`. Baseline = carried over from the earlier inspection (move-in → move-out, pre-pack → unpack) |
| `Severity` enum | `template.severities[]` | `{id, label, description, slaDays?, tone}`. Color by `tone` (`critical / major / minor / cosmetic`) |
| `Trade` enum + `TRADE_LABEL` + `CREW` | `template.categories[]` | `{id, label, crews?}` |
| `DecisionType` (3 fixed) | `template.resolutions[]` | `{id, label, tone: go/neutral/warn, withCrew?, requestsCapture?, closes?}`. Render one button each; show crew chips only if `withCrew` |
| hardcoded labels ("Snag", "Homeowner", "Main-Con") | `template.vocabulary` | `{worker, finding, findings, findingPrefix, client, ops, knownCondition, reportTitle}` |
| `Check.status: "acknowledged_waiver"` | `"known_condition"` | `waiverId` → `knownConditionId` |

### Finding field renames

| Snag | Finding |
|---|---|
| `bounding_box` | `boundingBox` |
| `spec_code` | `checklistCode` |
| `spec_clause_cited` | `standardCited` |
| `dlp_claim_sentence` | `recordNote` |
| `trade` | `category` (id; label from `template.categories`) |
| `severity` (enum) | `severity` (id; label + tone from `template.severities`) |
| `estimated_rectification_sgd` | **removed**. The AI never estimates cost |
| n/a | `cost: {amount, currency, note?, by, at} \| null`, **set by Ops only** |
| n/a | `evidence: EvidenceItem[]`: every photo and clip, each with `sha256`, `bytes`, `uploadedBy`, `uploadedAt`. `photoKey` / `clipKey` still point to the latest file |
| `assessMode: "gemini-4-neon"` | `assessMode: "gemini" \| "fast-fallback" \| "heuristic"` plus `assessModel` |

Helpers in `web/src/lib/api.ts`: `severityOf(insp, id)`, `categoryOf(insp, id)`, `money(currency, n)`, `shortHash(sha)`. `sgd`, `TRADE_LABEL` and `CREW` are gone.

## 1b. Baseline comparison (move-out ← move-in, unpack ← pre-pack)

When `inspection.baselineInspectionId` is set, each finding gets `finding.baseline` a moment after it is assessed (another `finding` WS message). It stays `null` while comparing, and always `null` for inspections without a baseline.

```ts
baseline: {
  verdict: "new" | "pre_existing" | "worsened" | "no_baseline",
  basis: "photo" | "checklist_pass" | "text_note" | "none",   // what the verdict rests on
  confidence: "high" | "medium" | "low",                       // high only with a baseline photo
  explanation, indicativeSigns,                                 // indicativeSigns only for no_baseline
  baselineInspectionTitle, baselineAt, baselineRef,             // e.g. "MI-001" or checklist code "MR-01"
  baselineText, baselinePhotoKey, baselinePhotoSha256,          // show the old photo side by side if present
  mode, model
}
```

UI rules:
- Show the verdict and **always show the basis**. "New, based on a passing check, no photo" is weaker than "new, based on a photo", and users should see that.
- `no_baseline` must be visibly flagged: *"No baseline: the decision on this item is a judgment call."* It is never shown as "new".
- Never phrase it as liability ("tenant caused…"). Ops decides that with the resolution buttons.
- `finding.relatedKnownConditionId` is set when the worker said a known condition "got worse" (e.g. "MI-001").

The placeholder `BaselinePanel` lives in `FindingCard.tsx`.

## 2. Routes (pages)

| Route | Who can open it | Was |
|---|---|---|
| `/login` | **New.** Anyone. One-click demo personas | n/a |
| `/` | `admin` (Demo Judge). Studio: inspection picker plus 3 panes. `?inspection=<id>` | open, one unit |
| `/ops` | `ops`, `admin`. Portfolio (own org only for ops) | single unit |
| `/ops/:inspectionId` | `ops` of that org, `admin` | `/ops` |
| `/jobs` | **New.** `worker`: their assigned inspections → `/walk/:token` | n/a |
| `/me` | **New.** `client`: their inspections → `/client/:token` | n/a |
| `/walk/:token` | Magic link, no login. Field worker | same |
| `/client/:token` | Magic link, no login. Client portal | `/unit/:token` (kept as alias) |

Guarded routes use `<RequireRole roles={[...]}>` (`web/src/lib/auth.tsx`): anonymous users go to `/login?next=…`, and users with the wrong role go to their own home. `useAuth()` gives `{me, login, logout}`. `<UserMenu />` is the name chip plus logout.

## 2b. Auth

- Session = HttpOnly cookie `inspekt_session` (HMAC-signed, 7 days). The SPA never handles tokens; `fetch` and WebSockets send the cookie automatically on the same origin.
- Roles: `admin` (judge, all orgs) · `ops` (own org; decide, set costs, ask, generate records) · `worker` (assigned inspections; read + capture evidence) · `client` (assigned inspections; read + generate record).
- `GET /api/auth/personas` → `{admin: User[], orgs: [{id, name, kind, users: User[]}]}`
- `POST /api/auth/demo-login {userId}` → `{user, home}` and sets the cookie
- `POST /api/auth/logout`
- `GET /api/auth/me` → `{user | null, org, home, demoMode}`
- `GET /api/me/inspections` → summaries with a `link` for this user (`/walk/…`, `/client/…` or `/ops/…`)
- Errors: `401` = not logged in, `403` = wrong role or org. Session-based sockets close with `4401` or `4403`.
- Decisions, costs and ops queries are attributed to the signed-in user in `decision.by`, `cost.by` and the event `actor`.

## 3. REST API

| Method | Path | Notes |
|---|---|---|
| GET | `/api/orgs` | Login required. Orgs (admin: all; others: own), each with `templates[]` and the `inspections[]` the user may read |
| GET | `/api/orgs/:orgId/inspections` | ops/admin. Same summaries for one org |
| GET | `/api/templates/:templateId` | Login required. Full template |
| GET | `/api/inspections/:id/state` | Login + access. `{role, user, inspection, baseline, findings, checks, events, reports, concerns, comments, signoff, progress, telemetry, platform}`. `role` is the scope (`ops` / `worker` / `client`) |
| POST | `/api/inspections/:id/findings/:fid/decision` | `{type: resolutionId, crew?, note?, override?}`. 400 if the id isn't in the template |
| POST | `/api/inspections/:id/findings/:fid/cost` | **New.** `{amount: number \| null, note?}` |
| POST | `/api/inspections/:id/ask` | `{question}` → `{answer, mode, calls[]}` |
| POST | `/api/inspections/:id/record` | Generate the record (was the "handover pack") |
| POST | `/api/inspections/:id/status` | `{status}` |
| GET | `/api/t/:token/state` | Worker or client scope (`role` is `worker` / `client`; tokens hidden; client gets no raw events) |
| POST | `/api/t/:token/findings/:fid/evidence` | multipart `photo`, `clip` (was `/snags/:id/evidence`) |
| POST | `/api/t/:token/quick-snap` | unchanged shape. Response: `known` / `known_condition_id` instead of `waived` / `waiver_id`; `finding` instead of `snag` |
| POST | `/api/t/:token/record` | was `/handover` |
| GET | `/api/demo/info?inspection=<id>` | `{tokens: {worker, client}, scenarios[], urls: {walk, ops, client}}`. All `/api/demo/*` need admin, or ops of that org |
| POST | `/api/inspections/:id/concerns` | **New.** Client (session). multipart `text`, `room?`, `photo?` (or JSON `{text, room?}`) → `{concern}` |
| POST | `/api/inspections/:id/concerns/:cid/respond` | **New.** Ops. `{text, aiDrafted?, resolve?}` → posts a comment, status `responded` / `resolved` |
| POST | `/api/inspections/:id/concerns/:cid/convert` | **New.** Ops. Makes a finding (`source: "client_concern"`) carrying the concern's photo (same SHA-256), then the usual assessment. 400 if already converted |
| POST | `/api/inspections/:id/threads/:threadId/comments` | **New.** `{text}`. `threadId` = a finding id or concern id. Ops, assigned client or assigned worker |
| POST | `/api/inspections/:id/signoff` | **New.** `{note?}`. Signs as the caller's party (worker / client / ops; admin counts as ops). Returns `{already_signed, signoff, signoffs, status}` |
| POST | `/api/t/:token/signoff` | **New.** `{name?, note?}` via a worker or client magic link (`name` is typed by the signer) |
| POST | `/api/t/:token/concerns` | **New.** Same as above via the client magic link |
| POST | `/api/t/:token/threads/:threadId/comments` | **New.** Same via a worker or client magic link |
| POST | `/api/demo/reset?inspection=<id>` | omit `inspection` to reset all |
| POST | `/api/demo/:inspectionId/simulate/:scenarioId` | scenario ids come from `/api/demo/info` |

Removed: `/api/ops/state`, `/api/ops/ask`, `/api/ops/snags/...`, `/api/t/:token/handover`, `/api/demo/simulate/:scenario`.

`progress.totals` is now `{checks, known, findings, open, undecided, costTotal, uncosted, currency}`; the old `waived` / `snags` / `exposureSgd` are gone. `progress.rooms[]` has `{room, passed, known, findings, openFindings, pct}`.

## 4. WebSocket `/ws/hub`

Subscribe with **one** of:
- `?token=<worker|client token>` (magic link, no login)
- `?role=ops&inspection=<id>` (also `role=studio`): needs a session with read access
- `?role=ops&org=<orgId>`: **new**, receives events for every inspection of the org (ops of that org, or admin)

Every message now carries `inspectionId`.

| Old message | New |
|---|---|
| `{type:"snag", snag}` | `{type:"finding", finding}` |
| `{type:"unit", unit}` | `{type:"active_room", activeRoom}` |
| `{type:"capture_request", snagId}` | `{type:"capture_request", findingId}` |
| n/a | `{type:"inspection_status", status}` |
| n/a | `{type:"concern", concern}`: **new**; upsert by `id`. Client/worker sockets get `triage: null` |
| n/a | `{type:"comment", comment}`: **new**; append (dedupe by `id`) |
| n/a | `{type:"signoff", signoffs, status}`: **new**; replace `inspection.signoffs` and `status` |
| `check`, `event`, `report`, `telemetry`, `steer`, `sim_utterance`, `reset` | unchanged |

Telemetry metric `neonVision` was renamed to `vision`.

`/ws/live?token=` is unchanged for the client. Tool names in its `tool` messages are now `report_finding` and `get_progress`.

## 5. Event types (audit trail)

`inspection_created`, `inspection_started`, `room_entered`, `check_passed`, `known_condition_acknowledged`, `finding_opened`, `evidence_uploaded` (payload `evidence[]` with `sha256`), `finding_assessed`, `baseline_compared` (`verdict`, `basis`, `baselineRef`; `needs_review` when no baseline), `cost_set`, `ops_decision`, `decision_duplicate_ignored`, `ops_query`, `record_generated`, and for concerns: `concern_raised` (photo `sha256`), `concern_triaged` (`kind`, `relatedRef`), `concern_responded`, `concern_resolved`, `concern_converted` (`findingRef`), `evidence_linked`, `comment_added`, and `inspection_signed` (`party`, `open`, `openRefs`, `note`), `inspection_completed`. `EventDoc.unit_id` is now `inspection_id`.

## 5b. Client concerns + comment threads

- A **Concern** (`CC-001`…) is raised by the client: `{ref, raisedBy, room, text, photoKey, evidence[], status: "triaging" | "open" | "responded" | "resolved", triage, linkedFindingId, linkedFindingRef}`.
- `triage` is an **Ops-only AI draft**: `{kind: "duplicate" | "known_condition" | "new_issue" | "question", relatedFindingRef, relatedKnownConditionId, severity, category, checklistCode, summary, suggestedReply, confidence, mode}`. The server sends `null` to clients and workers. It arrives a moment after the concern (status `triaging` → `open`). The suggested reply never mentions costs or liability. Show it as an editable draft; send `aiDrafted: true` if Ops sent it unedited.
- Ops actions: **Send**, **Send & resolve**, **Log as finding** (convert).
- A **Comment** is `{threadType: "finding" | "concern", threadId, author: {name, role}, text, aiDrafted}`. Group by `threadId`. Clients use finding threads to question or dispute a finding.
- Concerns and comments appear on the generated record.
- Demo: Studio scenario buttons with `tone: "concern"` raise one as the client (e.g. `concern_tap`, `concern_gap` on #14-22, `concern_tile` on the move-out).
- Placeholder UI: `components/Concerns.tsx` (`RaiseConcern`, `ClientConcernCard`, `OpsConcernCard`, `CommentThread`), wired in `Client.tsx`, `Ops.tsx` and `FindingCard.tsx` (`comments` / `postComment` props).

## 5c. Sign-off

- `inspection.signoffs[]`: `{party: "worker" | "client" | "ops", name, via, statement, note, snapshot: {findings, open, openRefs, openConcerns, evidenceItems}, at}`.
- `state.signoff`: `{statements: {worker, client, ops}, required: ["worker", "client"], current: snapshot}`. Show the party's statement and `current` before they sign; the server saves that snapshot with the signature.
- Worker + client signed → `status: "completed"`. Ops countersigning is optional. Signing again returns `already_signed`.
- The record shows each signature, its statement and snapshot, and flags findings added after a signature.
- Placeholder UI: `components/SignOff.tsx` (`SignOffPanel`), used in `Walk.tsx` ("Finish & sign off" overlay), `Client.tsx` and the `Ops.tsx` sidebar.

## 5d. Record generation (Managed Agent removed)

- `Report.mode` is now `"gemini-synthesis" | "deterministic-template"`; `Report.interactionId` is gone. Steps are `info` → `reasoning` → (`fallback`) → `math` → `report`; a record takes about 5 to 10 s.
- `platform.managedAgent` is gone; `platform` now has `fastModel` and `models: {assess, compare, triage, assistant, record}` (for the Demo drawer only).

## 6. Coming next on the backend (so the UI can leave room)

- Nothing contract-changing planned before the demo. Stretch goals: a movers inventory list, and importing an old PDF report as a baseline.

## Reconciling

The current pages in `web/src/pages/*` and `FindingCard.tsx` show every binding above in working code. Copy the data plumbing (`useInspection`, the `api(...)` calls, the template lookups) into the new design rather than the markup.
