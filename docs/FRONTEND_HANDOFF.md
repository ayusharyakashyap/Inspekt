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
| GET | `/api/inspections/:id/state` | Login + access. `{role, user, inspection, baseline, findings, checks, events, reports, progress, telemetry, platform}`. `role` is the scope (`ops` / `worker` / `client`) |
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
| `check`, `event`, `report`, `telemetry`, `steer`, `sim_utterance`, `reset` | unchanged |

Telemetry metric `neonVision` was renamed to `vision`.

`/ws/live?token=` is unchanged for the client. Tool names in its `tool` messages are now `report_finding` and `get_progress`.

## 5. Event types (audit trail)

`inspection_created`, `inspection_started`, `room_entered`, `check_passed`, `known_condition_acknowledged`, `finding_opened`, `evidence_uploaded` (payload `evidence[]` with `sha256`), `finding_assessed`, `cost_set`, `ops_decision`, `decision_duplicate_ignored`, `ops_query`, `record_generated`. `EventDoc.unit_id` is now `inspection_id`.

## 6. Coming next on the backend (so the UI can leave room)

- **Baseline comparison:** findings in move-out and unpack get a `baseline` verdict (`new` / `pre_existing` / `worsened`) with a side-by-side photo of the earlier evidence.
- **Client concerns:** the client raises an issue with a photo after move-in, Gemini sorts it, and ops replies. Comment threads on each finding.
- **Sign-off:** worker and client sign the inspection; shown on the record.

## Reconciling

The current pages in `web/src/pages/*` and `FindingCard.tsx` show every binding above in working code. Copy the data plumbing (`useInspection`, the `api(...)` calls, the template lookups) into the new design rather than the markup.
