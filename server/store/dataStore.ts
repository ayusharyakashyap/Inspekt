import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import type { Firestore } from "@google-cloud/firestore";
import type { Org, Property, InspectionTemplate, Inspection, Finding, Check, EventDoc, Report, Decision, User, Concern, Comment } from "../types.js";
import { config } from "../config.js";

export interface DecideResult {
  finding: Finding;
  already_decided: boolean;
}

export type NewEvent = Omit<EventDoc, "id" | "seq" | "inspection_id" | "created_at">;

export interface Catalog {
  orgs: Org[];
  properties: Property[];
  templates: InspectionTemplate[];
  users: User[];
}

export interface DataStore {
  readonly kind: "firestore" | "local";
  /* catalog */
  listOrgs(): Promise<Org[]>;
  listProperties(orgId?: string): Promise<Property[]>;
  listTemplates(orgId?: string): Promise<InspectionTemplate[]>;
  listUsers(): Promise<User[]>;
  getUser(id: string): Promise<User | null>;
  putCatalog(c: Catalog): Promise<void>;
  /* inspections */
  listInspections(orgId?: string): Promise<Inspection[]>;
  getInspection(id: string): Promise<Inspection | null>;
  findInspectionByToken(token: string): Promise<{ inspection: Inspection; role: "worker" | "client" } | null>;
  patchInspection(id: string, patch: Partial<Inspection>): Promise<Inspection>;
  /** Wipes an inspection's findings/checks/events/reports and writes it fresh. */
  resetInspection(insp: Inspection): Promise<void>;
  /** Atomically allocates the next finding sequence number. */
  nextFindingSeq(id: string): Promise<number>;
  /* findings */
  listFindings(id: string): Promise<Finding[]>;
  getFinding(id: string, findingId: string): Promise<Finding | null>;
  putFinding(f: Finding): Promise<void>;
  patchFinding(id: string, findingId: string, patch: Partial<Finding>): Promise<Finding>;
  /** Idempotent ops decision inside a transaction / atomic lock. */
  decideFinding(id: string, findingId: string, decision: Decision, override: boolean): Promise<DecideResult>;
  /* checks, events, reports */
  listChecks(id: string): Promise<Check[]>;
  addCheck(c: Check): Promise<void>;
  appendEvent(id: string, ev: NewEvent): Promise<EventDoc>;
  listEvents(id: string, limit?: number): Promise<EventDoc[]>;
  putReport(r: Report): Promise<void>;
  patchReport(id: string, reportId: string, patch: Partial<Report>): Promise<Report>;
  listReports(id: string): Promise<Report[]>;
  /* client concerns + comment threads */
  nextConcernSeq(id: string): Promise<number>;
  listConcerns(id: string): Promise<Concern[]>;
  getConcern(id: string, concernId: string): Promise<Concern | null>;
  putConcern(c: Concern): Promise<void>;
  patchConcern(id: string, concernId: string, patch: Partial<Concern>): Promise<Concern>;
  listComments(id: string): Promise<Comment[]>;
  addComment(c: Comment): Promise<void>;
}

const now = () => new Date().toISOString();

/* -------------------------------------------------------------------------- */
/* Local JSON fallback                                                         */
/* -------------------------------------------------------------------------- */

interface LocalShape {
  orgs: Record<string, Org>;
  properties: Record<string, Property>;
  templates: Record<string, InspectionTemplate>;
  users: Record<string, User>;
  inspections: Record<string, Inspection>;
  findings: Record<string, Record<string, Finding>>;
  checks: Record<string, Check[]>;
  events: Record<string, EventDoc[]>;
  reports: Record<string, Record<string, Report>>;
  concerns: Record<string, Record<string, Concern>>;
  comments: Record<string, Comment[]>;
}

class Mutex {
  private p: Promise<unknown> = Promise.resolve();
  run<T>(fn: () => Promise<T> | T): Promise<T> {
    const next = this.p.then(fn, fn);
    this.p = next.catch(() => undefined);
    return next;
  }
}

const empty = (): LocalShape => ({ orgs: {}, properties: {}, templates: {}, users: {}, inspections: {}, findings: {}, checks: {}, events: {}, reports: {}, concerns: {}, comments: {} });

export class LocalStore implements DataStore {
  readonly kind = "local" as const;
  private file: string;
  private db: LocalShape;
  private lock = new Mutex();
  private flushTimer: NodeJS.Timeout | null = null;

  constructor(dir = config.dataDir) {
    fs.mkdirSync(dir, { recursive: true });
    this.file = path.join(dir, "store.v2.json");
    this.db = empty();
    if (fs.existsSync(this.file)) {
      try {
        this.db = { ...this.db, ...JSON.parse(fs.readFileSync(this.file, "utf8")) };
      } catch {
        console.warn("[store] store.v2.json unreadable, starting fresh");
      }
    }
  }

  private flush() {
    if (this.flushTimer) return;
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      const tmp = this.file + ".tmp";
      fs.writeFileSync(tmp, JSON.stringify(this.db));
      fs.renameSync(tmp, this.file);
    }, 150);
  }
  private clone<T>(v: T): T {
    return structuredClone(v);
  }
  private insp(id: string) {
    const i = this.db.inspections[id];
    if (!i) throw new Error(`inspection ${id} not found`);
    return i;
  }

  async listOrgs() {
    return this.clone(Object.values(this.db.orgs));
  }
  async listProperties(orgId?: string) {
    return this.clone(Object.values(this.db.properties).filter((p) => !orgId || p.orgId === orgId));
  }
  async listTemplates(orgId?: string) {
    return this.clone(Object.values(this.db.templates).filter((t) => !orgId || t.orgId === orgId));
  }
  async listUsers() {
    return this.clone(Object.values(this.db.users));
  }
  async getUser(id: string) {
    return this.db.users[id] ? this.clone(this.db.users[id]) : null;
  }
  putCatalog(c: Catalog) {
    return this.lock.run(() => {
      for (const u of c.users) this.db.users[u.id] = this.clone(u);
      for (const o of c.orgs) this.db.orgs[o.id] = this.clone(o);
      for (const p of c.properties) this.db.properties[p.id] = this.clone(p);
      for (const t of c.templates) this.db.templates[t.id] = this.clone(t);
      this.flush();
    });
  }

  async listInspections(orgId?: string) {
    return this.clone(Object.values(this.db.inspections).filter((i) => !orgId || i.orgId === orgId)).sort((a, b) => b.scheduledFor.localeCompare(a.scheduledFor));
  }
  async getInspection(id: string) {
    return this.db.inspections[id] ? this.clone(this.db.inspections[id]) : null;
  }
  async findInspectionByToken(token: string) {
    for (const i of Object.values(this.db.inspections)) {
      if (i.tokens.worker === token) return { inspection: this.clone(i), role: "worker" as const };
      if (i.tokens.client === token) return { inspection: this.clone(i), role: "client" as const };
    }
    return null;
  }
  patchInspection(id: string, patch: Partial<Inspection>) {
    return this.lock.run(() => {
      const i = this.insp(id);
      Object.assign(i, patch);
      this.flush();
      return this.clone(i);
    });
  }
  resetInspection(insp: Inspection) {
    return this.lock.run(() => {
      this.db.inspections[insp.id] = this.clone(insp);
      this.db.findings[insp.id] = {};
      this.db.checks[insp.id] = [];
      this.db.events[insp.id] = [];
      this.db.reports[insp.id] = {};
      this.db.concerns[insp.id] = {};
      this.db.comments[insp.id] = [];
      this.flush();
    });
  }
  nextFindingSeq(id: string) {
    return this.lock.run(() => {
      const i = this.insp(id);
      i.findingSeq += 1;
      this.flush();
      return i.findingSeq;
    });
  }

  async listFindings(id: string) {
    return Object.values(this.db.findings[id] ?? {}).map((f) => this.clone(f)).sort((a, b) => a.seq - b.seq);
  }
  async getFinding(id: string, findingId: string) {
    const f = this.db.findings[id]?.[findingId];
    return f ? this.clone(f) : null;
  }
  putFinding(f: Finding) {
    return this.lock.run(() => {
      (this.db.findings[f.inspectionId] ??= {})[f.id] = this.clone(f);
      this.flush();
    });
  }
  patchFinding(id: string, findingId: string, patch: Partial<Finding>) {
    return this.lock.run(() => {
      const f = this.db.findings[id]?.[findingId];
      if (!f) throw new Error("finding not found");
      Object.assign(f, patch, { updatedAt: now() });
      this.flush();
      return this.clone(f);
    });
  }
  decideFinding(id: string, findingId: string, decision: Decision, override: boolean) {
    return this.lock.run(() => {
      const f = this.db.findings[id]?.[findingId];
      if (!f) throw new Error("finding not found");
      if (f.decision && !override) return { finding: this.clone(f), already_decided: true };
      f.decision = decision;
      f.decisionHistory = [...(f.decisionHistory ?? []), decision];
      f.updatedAt = now();
      this.flush();
      return { finding: this.clone(f), already_decided: false };
    });
  }

  async listChecks(id: string) {
    return this.clone(this.db.checks[id] ?? []);
  }
  addCheck(c: Check) {
    return this.lock.run(() => {
      (this.db.checks[c.inspectionId] ??= []).push(this.clone(c));
      this.flush();
    });
  }
  appendEvent(id: string, ev: NewEvent) {
    return this.lock.run(() => {
      const i = this.insp(id);
      i.eventSeq += 1;
      const doc: EventDoc = { id: randomUUID(), inspection_id: id, seq: i.eventSeq, created_at: now(), ...ev };
      (this.db.events[id] ??= []).push(doc);
      this.flush();
      return this.clone(doc);
    });
  }
  async listEvents(id: string, limit = 200) {
    return this.clone((this.db.events[id] ?? []).slice(-limit));
  }
  putReport(r: Report) {
    return this.lock.run(() => {
      (this.db.reports[r.inspectionId] ??= {})[r.id] = this.clone(r);
      this.flush();
    });
  }
  patchReport(id: string, rid: string, patch: Partial<Report>) {
    return this.lock.run(() => {
      const r = this.db.reports[id]?.[rid];
      if (!r) throw new Error("report not found");
      Object.assign(r, patch);
      this.flush();
      return this.clone(r);
    });
  }
  async listReports(id: string) {
    return Object.values(this.db.reports[id] ?? {}).map((r) => this.clone(r)).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }
  nextConcernSeq(id: string) {
    return this.lock.run(() => {
      const i = this.insp(id);
      i.concernSeq = (i.concernSeq ?? 0) + 1;
      this.flush();
      return i.concernSeq;
    });
  }
  async listConcerns(id: string) {
    return Object.values(this.db.concerns[id] ?? {}).map((c) => this.clone(c)).sort((a, b) => a.seq - b.seq);
  }
  async getConcern(id: string, cid: string) {
    const c = this.db.concerns[id]?.[cid];
    return c ? this.clone(c) : null;
  }
  putConcern(c: Concern) {
    return this.lock.run(() => {
      (this.db.concerns[c.inspectionId] ??= {})[c.id] = this.clone(c);
      this.flush();
    });
  }
  patchConcern(id: string, cid: string, patch: Partial<Concern>) {
    return this.lock.run(() => {
      const c = this.db.concerns[id]?.[cid];
      if (!c) throw new Error("concern not found");
      Object.assign(c, patch, { updatedAt: now() });
      this.flush();
      return this.clone(c);
    });
  }
  async listComments(id: string) {
    return this.clone(this.db.comments[id] ?? []);
  }
  addComment(c: Comment) {
    return this.lock.run(() => {
      (this.db.comments[c.inspectionId] ??= []).push(this.clone(c));
      this.flush();
    });
  }
}

/* -------------------------------------------------------------------------- */
/* Firestore (ADC — zero credentials in code)                                  */
/*   orgs/{id} · properties/{id} · templates/{id}                              */
/*   inspections/{id}/{findings,checks,events,reports}/{docId}                 */
/* -------------------------------------------------------------------------- */

type Sub = "findings" | "checks" | "events" | "reports" | "concerns" | "comments";

export class FirestoreStore implements DataStore {
  readonly kind = "firestore" as const;
  constructor(private fs: Firestore) {}

  private ref(id: string) {
    return this.fs.collection("inspections").doc(id);
  }
  private sub(id: string, name: Sub) {
    return this.ref(id).collection(name);
  }

  async listOrgs() {
    return (await this.fs.collection("orgs").get()).docs.map((d) => d.data() as Org);
  }
  async listProperties(orgId?: string) {
    const c = this.fs.collection("properties");
    return (await (orgId ? c.where("orgId", "==", orgId) : c).get()).docs.map((d) => d.data() as Property);
  }
  async listTemplates(orgId?: string) {
    const c = this.fs.collection("templates");
    return (await (orgId ? c.where("orgId", "==", orgId) : c).get()).docs.map((d) => d.data() as InspectionTemplate);
  }
  async listUsers() {
    return (await this.fs.collection("users").get()).docs.map((d) => d.data() as User);
  }
  async getUser(id: string) {
    const d = await this.fs.collection("users").doc(id).get();
    return d.exists ? (d.data() as User) : null;
  }
  async putCatalog(c: Catalog) {
    const b = this.fs.batch();
    for (const u of c.users) b.set(this.fs.collection("users").doc(u.id), u);
    for (const o of c.orgs) b.set(this.fs.collection("orgs").doc(o.id), o);
    for (const p of c.properties) b.set(this.fs.collection("properties").doc(p.id), p);
    for (const t of c.templates) b.set(this.fs.collection("templates").doc(t.id), t);
    await b.commit();
  }

  async listInspections(orgId?: string) {
    const c = this.fs.collection("inspections");
    const list = (await (orgId ? c.where("orgId", "==", orgId) : c).get()).docs.map((d) => d.data() as Inspection);
    return list.sort((a, b) => b.scheduledFor.localeCompare(a.scheduledFor));
  }
  async getInspection(id: string) {
    const d = await this.ref(id).get();
    return d.exists ? (d.data() as Inspection) : null;
  }
  async findInspectionByToken(token: string) {
    for (const [field, role] of [["tokens.worker", "worker"], ["tokens.client", "client"]] as const) {
      const q = await this.fs.collection("inspections").where(field, "==", token).limit(1).get();
      if (!q.empty) return { inspection: q.docs[0].data() as Inspection, role };
    }
    return null;
  }
  async patchInspection(id: string, patch: Partial<Inspection>) {
    await this.ref(id).set(patch, { merge: true });
    return (await this.getInspection(id))!;
  }
  async resetInspection(insp: Inspection) {
    for (const name of ["findings", "checks", "events", "reports", "concerns", "comments"] as const) await this.fs.recursiveDelete(this.sub(insp.id, name));
    await this.ref(insp.id).set(insp);
  }
  async nextFindingSeq(id: string) {
    return this.fs.runTransaction(async (tx) => {
      const d = await tx.get(this.ref(id));
      const seq = ((d.data() as Inspection).findingSeq ?? 0) + 1;
      tx.update(this.ref(id), { findingSeq: seq });
      return seq;
    });
  }

  async listFindings(id: string) {
    return (await this.sub(id, "findings").orderBy("seq").get()).docs.map((d) => d.data() as Finding);
  }
  async getFinding(id: string, findingId: string) {
    const d = await this.sub(id, "findings").doc(findingId).get();
    return d.exists ? (d.data() as Finding) : null;
  }
  async putFinding(f: Finding) {
    await this.sub(f.inspectionId, "findings").doc(f.id).set(f);
  }
  async patchFinding(id: string, findingId: string, patch: Partial<Finding>) {
    const ref = this.sub(id, "findings").doc(findingId);
    await ref.set({ ...patch, updatedAt: now() }, { merge: true });
    return (await ref.get()).data() as Finding;
  }
  async decideFinding(id: string, findingId: string, decision: Decision, override: boolean) {
    return this.fs.runTransaction(async (tx) => {
      const ref = this.sub(id, "findings").doc(findingId);
      const d = await tx.get(ref);
      if (!d.exists) throw new Error("finding not found");
      const f = d.data() as Finding;
      if (f.decision && !override) return { finding: f, already_decided: true };
      const next: Finding = { ...f, decision, decisionHistory: [...(f.decisionHistory ?? []), decision], updatedAt: now() };
      tx.set(ref, next);
      return { finding: next, already_decided: false };
    });
  }

  async listChecks(id: string) {
    return (await this.sub(id, "checks").orderBy("createdAt").get()).docs.map((d) => d.data() as Check);
  }
  async addCheck(c: Check) {
    await this.sub(c.inspectionId, "checks").doc(c.id).set(c);
  }
  async appendEvent(id: string, ev: NewEvent) {
    return this.fs.runTransaction(async (tx) => {
      const d = await tx.get(this.ref(id));
      const seq = ((d.data() as Inspection).eventSeq ?? 0) + 1;
      const doc: EventDoc = { id: randomUUID(), inspection_id: id, seq, created_at: now(), ...ev };
      tx.update(this.ref(id), { eventSeq: seq });
      tx.create(this.sub(id, "events").doc(String(seq).padStart(8, "0")), doc);
      return doc;
    });
  }
  async listEvents(id: string, limit = 200) {
    const q = await this.sub(id, "events").orderBy("seq", "desc").limit(limit).get();
    return q.docs.map((d) => d.data() as EventDoc).reverse();
  }
  async putReport(r: Report) {
    await this.sub(r.inspectionId, "reports").doc(r.id).set(r);
  }
  async patchReport(id: string, rid: string, patch: Partial<Report>) {
    const ref = this.sub(id, "reports").doc(rid);
    await ref.set(patch, { merge: true });
    return (await ref.get()).data() as Report;
  }
  async listReports(id: string) {
    return (await this.sub(id, "reports").orderBy("createdAt", "desc").get()).docs.map((d) => d.data() as Report);
  }
  async nextConcernSeq(id: string) {
    return this.fs.runTransaction(async (tx) => {
      const d = await tx.get(this.ref(id));
      const seq = ((d.data() as Inspection).concernSeq ?? 0) + 1;
      tx.update(this.ref(id), { concernSeq: seq });
      return seq;
    });
  }
  async listConcerns(id: string) {
    return (await this.sub(id, "concerns").orderBy("seq").get()).docs.map((d) => d.data() as Concern);
  }
  async getConcern(id: string, cid: string) {
    const d = await this.sub(id, "concerns").doc(cid).get();
    return d.exists ? (d.data() as Concern) : null;
  }
  async putConcern(c: Concern) {
    await this.sub(c.inspectionId, "concerns").doc(c.id).set(c);
  }
  async patchConcern(id: string, cid: string, patch: Partial<Concern>) {
    const ref = this.sub(id, "concerns").doc(cid);
    await ref.set({ ...patch, updatedAt: now() }, { merge: true });
    return (await ref.get()).data() as Concern;
  }
  async listComments(id: string) {
    return (await this.sub(id, "comments").orderBy("createdAt").get()).docs.map((d) => d.data() as Comment);
  }
  async addComment(c: Comment) {
    await this.sub(c.inspectionId, "comments").doc(c.id).set(c);
  }
}
