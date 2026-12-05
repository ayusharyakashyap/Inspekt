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
| — | `cost: {amount, currency, note?, by, at} \| null`, **set by Ops only** |
| — | `evidence: EvidenceItem[]`: every photo and clip, each with `sha256`, `bytes`, `uploadedBy`, `uploadedAt`. `photoKey` / `clipKey` still point to the latest file |
| `assessMode: "gemini-4-neon"` | `assessMode: "gemini" \| "fast-fallback" \| "heuristic"` plus `assessModel` |

Helpers in `web/src/lib/api.ts`: `severityOf(insp, id)`, `categoryOf(insp, id)`, `money(currency, n)`, `shortHash(sha)`. `sgd`, `TRADE_LABEL` and `CREW` are gone.

## 2. Routes (pages)

| Route | Who | Was |
|---|---|---|
| `/` | Judge studio. Inspection picker plus 3 panes. `?inspection=<id>` | same, fixed to one unit |
| `/ops` | **New.** Portfolio of all orgs and inspections | single unit |
| `/ops/:inspectionId` | Ops console for one inspection | `/ops` |
| `/walk/:token` | Field worker (any role: inspector, agent, crew lead) | same |
| `/client/:token` | Client portal (homeowner, tenant, buyer, moving customer) | `/unit/:token` (kept as alias) |

## 3. REST API

| Method | Path | Notes |
|---|---|---|
| GET | `/api/orgs` | Orgs, each with `templates[]` and `inspections[]` (summary + `totals`). Use it for the portfolio and persona pickers |
| GET | `/api/orgs/:orgId/inspections` | Same summaries for one org |
| GET | `/api/templates/:templateId` | Full template |
| GET | `/api/inspections/:id/state` | Ops view: `{role, inspection, baseline, findings, checks, events, reports, progress, telemetry, platform}` |
| POST | `/api/inspections/:id/findings/:fid/decision` | `{type: resolutionId, crew?, note?, override?}`. 400 if the id isn't in the template |
| POST | `/api/inspections/:id/findings/:fid/cost` | **New.** `{amount: number \| null, note?}` |
| POST | `/api/inspections/:id/ask` | `{question}` → `{answer, mode, calls[]}` |
| POST | `/api/inspections/:id/record` | Generate the record (was the "handover pack") |
| POST | `/api/inspections/:id/status` | `{status}` |
| GET | `/api/t/:token/state` | Worker or client scope (`role` is `worker` / `client`; tokens hidden; client gets no raw events) |
| POST | `/api/t/:token/findings/:fid/evidence` | multipart `photo`, `clip` (was `/snags/:id/evidence`) |
| POST | `/api/t/:token/quick-snap` | unchanged shape. Response: `known` / `known_condition_id` instead of `waived` / `waiver_id`; `finding` instead of `snag` |
| POST | `/api/t/:token/record` | was `/handover` |
| GET | `/api/demo/info?inspection=<id>` | `{tokens: {worker, client}, scenarios[], urls: {walk, ops, client}}` |
| POST | `/api/demo/reset?inspection=<id>` | omit `inspection` to reset all |
| POST | `/api/demo/:inspectionId/simulate/:scenarioId` | scenario ids come from `/api/demo/info` |

Removed: `/api/ops/state`, `/api/ops/ask`, `/api/ops/snags/...`, `/api/t/:token/handover`, `/api/demo/simulate/:scenario`.

`progress.totals` is now `{checks, known, findings, open, undecided, costTotal, uncosted, currency}`; the old `waived` / `snags` / `exposureSgd` are gone. `progress.rooms[]` has `{room, passed, known, findings, openFindings, pct}`.

## 4. WebSocket `/ws/hub`

Subscribe with **one** of:
- `?token=<worker|client token>`
- `?role=ops&inspection=<id>` (also `role=studio`)
- `?role=ops&org=<orgId>`: **new**, receives events for every inspection of the org

Every message now carries `inspectionId`.

| Old message | New |
|---|---|
| `{type:"snag", snag}` | `{type:"finding", finding}` |
| `{type:"unit", unit}` | `{type:"active_room", activeRoom}` |
| `{type:"capture_request", snagId}` | `{type:"capture_request", findingId}` |
| — | `{type:"inspection_status", status}` |
| `check`, `event`, `report`, `telemetry`, `steer`, `sim_utterance`, `reset` | unchanged |

Telemetry metric `neonVision` was renamed to `vision`.

`/ws/live?token=` is unchanged for the client. Tool names in its `tool` messages are now `report_finding` and `get_progress`.

## 5. Event types (audit trail)

`inspection_created`, `inspection_started`, `room_entered`, `check_passed`, `known_condition_acknowledged`, `finding_opened`, `evidence_uploaded` (payload `evidence[]` with `sha256`), `finding_assessed`, `cost_set`, `ops_decision`, `decision_duplicate_ignored`, `ops_query`, `record_generated`. `EventDoc.unit_id` is now `inspection_id`.

## 6. Coming next on the backend (so the UI can leave room)

- **Auth / personas:** login as worker, ops or client per org. Routes stay the same and gain a session.
- **Baseline comparison:** findings in move-out and unpack get a `baseline` verdict (`new` / `pre_existing` / `worsened`) with a side-by-side photo of the earlier evidence.
- **Client concerns:** the client raises an issue with a photo after move-in, Gemini sorts it, and ops replies. Comment threads on each finding.
- **Sign-off:** worker and client sign the inspection; shown on the record.

## Reconciling

The current pages in `web/src/pages/*` and `FindingCard.tsx` show every binding above in working code. Copy the data plumbing (`useInspection`, the `api(...)` calls, the template lookups) into the new design rather than the markup.
