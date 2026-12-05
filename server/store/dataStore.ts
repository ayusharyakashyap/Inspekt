import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import type { Firestore } from "@google-cloud/firestore";
import type { Unit, Snag, Check, EventDoc, Report, Decision } from "../types.js";
import { config } from "../config.js";

export interface DecideResult {
  snag: Snag;
  already_decided: boolean;
}

export interface DataStore {
  readonly kind: "firestore" | "local";
  getUnit(unitId: string): Promise<Unit | null>;
  findUnitByToken(token: string): Promise<{ unit: Unit; role: "inspector" | "owner" } | null>;
  patchUnit(unitId: string, patch: Partial<Unit>): Promise<Unit>;
  /** Atomically allocates the next snag sequence number. */
  nextSnagSeq(unitId: string): Promise<number>;
  listSnags(unitId: string): Promise<Snag[]>;
  getSnag(unitId: string, snagId: string): Promise<Snag | null>;
  putSnag(snag: Snag): Promise<void>;
  patchSnag(unitId: string, snagId: string, patch: Partial<Snag>): Promise<Snag>;
  listChecks(unitId: string): Promise<Check[]>;
  addCheck(check: Check): Promise<void>;
  appendEvent(unitId: string, ev: Omit<EventDoc, "id" | "seq" | "unit_id" | "created_at">): Promise<EventDoc>;
  listEvents(unitId: string, limit?: number): Promise<EventDoc[]>;
  /** Idempotent Ops decision inside a transaction / atomic lock. */
  decideSnag(unitId: string, snagId: string, decision: Decision, override: boolean): Promise<DecideResult>;
  putReport(r: Report): Promise<void>;
  patchReport(unitId: string, id: string, patch: Partial<Report>): Promise<Report>;
  listReports(unitId: string): Promise<Report[]>;
  resetUnit(unit: Unit): Promise<void>;
}

const now = () => new Date().toISOString();

/* -------------------------------------------------------------------------- */
/* Local JSON fallback                                                         */
/* -------------------------------------------------------------------------- */

interface LocalShape {
  units: Record<string, Unit>;
  snags: Record<string, Record<string, Snag>>;
  checks: Record<string, Check[]>;
  events: Record<string, EventDoc[]>;
  reports: Record<string, Record<string, Report>>;
}

class Mutex {
  private p: Promise<unknown> = Promise.resolve();
  run<T>(fn: () => Promise<T> | T): Promise<T> {
    const next = this.p.then(fn, fn);
    this.p = next.catch(() => undefined);
    return next;
  }
}

export class LocalStore implements DataStore {
  readonly kind = "local" as const;
  private file: string;
  private db: LocalShape;
  private lock = new Mutex();
  private flushTimer: NodeJS.Timeout | null = null;

  constructor(dir = config.dataDir) {
    fs.mkdirSync(dir, { recursive: true });
    this.file = path.join(dir, "store.json");
    this.db = { units: {}, snags: {}, checks: {}, events: {}, reports: {} };
    if (fs.existsSync(this.file)) {
      try {
        this.db = { ...this.db, ...JSON.parse(fs.readFileSync(this.file, "utf8")) };
      } catch {
        console.warn("[store] store.json unreadable, starting fresh");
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

  async getUnit(id: string) {
    return this.db.units[id] ? this.clone(this.db.units[id]) : null;
  }
  async findUnitByToken(token: string) {
    for (const u of Object.values(this.db.units)) {
      if (u.tokens.inspector === token) return { unit: this.clone(u), role: "inspector" as const };
      if (u.tokens.owner === token) return { unit: this.clone(u), role: "owner" as const };
    }
    return null;
  }
  patchUnit(id: string, patch: Partial<Unit>) {
    return this.lock.run(() => {
      const u = this.db.units[id];
      if (!u) throw new Error("unit not found");
      Object.assign(u, patch);
      this.flush();
      return this.clone(u);
    });
  }
  nextSnagSeq(id: string) {
    return this.lock.run(() => {
      const u = this.db.units[id];
      u.snagSeq += 1;
      this.flush();
      return u.snagSeq;
    });
  }
  async listSnags(id: string) {
    return Object.values(this.db.snags[id] ?? {}).map((s) => this.clone(s)).sort((a, b) => a.seq - b.seq);
  }
  async getSnag(id: string, snagId: string) {
    const s = this.db.snags[id]?.[snagId];
    return s ? this.clone(s) : null;
  }
  putSnag(s: Snag) {
    return this.lock.run(() => {
      (this.db.snags[s.unitId] ??= {})[s.id] = this.clone(s);
      this.flush();
    });
  }
  patchSnag(id: string, snagId: string, patch: Partial<Snag>) {
    return this.lock.run(() => {
      const s = this.db.snags[id]?.[snagId];
      if (!s) throw new Error("snag not found");
      Object.assign(s, patch, { updatedAt: now() });
      this.flush();
      return this.clone(s);
    });
  }
  async listChecks(id: string) {
    return this.clone(this.db.checks[id] ?? []);
  }
  addCheck(c: Check) {
    return this.lock.run(() => {
      (this.db.checks[c.unitId] ??= []).push(this.clone(c));
      this.flush();
    });
  }
  appendEvent(id: string, ev: Omit<EventDoc, "id" | "seq" | "unit_id" | "created_at">) {
    return this.lock.run(() => {
      const u = this.db.units[id];
      u.eventSeq += 1;
      const doc: EventDoc = { id: randomUUID(), unit_id: id, seq: u.eventSeq, created_at: now(), ...ev };
      (this.db.events[id] ??= []).push(doc);
      this.flush();
      return this.clone(doc);
    });
  }
  async listEvents(id: string, limit = 200) {
    return this.clone((this.db.events[id] ?? []).slice(-limit));
  }
  decideSnag(id: string, snagId: string, decision: Decision, override: boolean) {
    return this.lock.run(() => {
      const s = this.db.snags[id]?.[snagId];
      if (!s) throw new Error("snag not found");
      if (s.decision && !override) return { snag: this.clone(s), already_decided: true };
      s.decision = decision;
      s.decisionHistory = [...(s.decisionHistory ?? []), decision];
      s.updatedAt = now();
      this.flush();
      return { snag: this.clone(s), already_decided: false };
    });
  }
  putReport(r: Report) {
    return this.lock.run(() => {
      (this.db.reports[r.unitId] ??= {})[r.id] = this.clone(r);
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
  resetUnit(unit: Unit) {
    return this.lock.run(() => {
      this.db.units[unit.id] = this.clone(unit);
      this.db.snags[unit.id] = {};
      this.db.checks[unit.id] = [];
      this.db.events[unit.id] = [];
      this.db.reports[unit.id] = {};
      this.flush();
    });
  }
}

/* -------------------------------------------------------------------------- */
/* Firestore (ADC — zero credentials in code)                                  */
/* -------------------------------------------------------------------------- */

export class FirestoreStore implements DataStore {
  readonly kind = "firestore" as const;
  constructor(private fs: Firestore) {}

  private unitRef(id: string) {
    return this.fs.collection("units").doc(id);
  }
  private sub(id: string, name: "snags" | "checks" | "events" | "reports" | "waivers") {
    return this.unitRef(id).collection(name);
  }

  async getUnit(id: string) {
    const d = await this.unitRef(id).get();
    return d.exists ? (d.data() as Unit) : null;
  }
  async findUnitByToken(token: string) {
    for (const [field, role] of [["tokens.inspector", "inspector"], ["tokens.owner", "owner"]] as const) {
      const q = await this.fs.collection("units").where(field, "==", token).limit(1).get();
      if (!q.empty) return { unit: q.docs[0].data() as Unit, role };
    }
    return null;
  }
  async patchUnit(id: string, patch: Partial<Unit>) {
    await this.unitRef(id).set(patch, { merge: true });
    return (await this.getUnit(id))!;
  }
  async nextSnagSeq(id: string) {
    return this.fs.runTransaction(async (tx) => {
      const ref = this.unitRef(id);
      const d = await tx.get(ref);
      const seq = ((d.data() as Unit).snagSeq ?? 0) + 1;
      tx.update(ref, { snagSeq: seq });
      return seq;
    });
  }
  async listSnags(id: string) {
    const q = await this.sub(id, "snags").orderBy("seq").get();
    return q.docs.map((d) => d.data() as Snag);
  }
  async getSnag(id: string, snagId: string) {
    const d = await this.sub(id, "snags").doc(snagId).get();
    return d.exists ? (d.data() as Snag) : null;
  }
  async putSnag(s: Snag) {
    await this.sub(s.unitId, "snags").doc(s.id).set(s);
  }
  async patchSnag(id: string, snagId: string, patch: Partial<Snag>) {
    const ref = this.sub(id, "snags").doc(snagId);
    await ref.set({ ...patch, updatedAt: now() }, { merge: true });
    return (await ref.get()).data() as Snag;
  }
  async listChecks(id: string) {
    const q = await this.sub(id, "checks").orderBy("createdAt").get();
    return q.docs.map((d) => d.data() as Check);
  }
  async addCheck(c: Check) {
    await this.sub(c.unitId, "checks").doc(c.id).set(c);
  }
  async appendEvent(id: string, ev: Omit<EventDoc, "id" | "seq" | "unit_id" | "created_at">) {
    return this.fs.runTransaction(async (tx) => {
      const ref = this.unitRef(id);
      const d = await tx.get(ref);
      const seq = ((d.data() as Unit).eventSeq ?? 0) + 1;
      const doc: EventDoc = { id: randomUUID(), unit_id: id, seq, created_at: now(), ...ev };
      tx.update(ref, { eventSeq: seq });
      tx.create(this.sub(id, "events").doc(String(seq).padStart(8, "0")), doc);
      return doc;
    });
  }
  async listEvents(id: string, limit = 200) {
    const q = await this.sub(id, "events").orderBy("seq", "desc").limit(limit).get();
    return q.docs.map((d) => d.data() as EventDoc).reverse();
  }
  async decideSnag(id: string, snagId: string, decision: Decision, override: boolean) {
    return this.fs.runTransaction(async (tx) => {
      const ref = this.sub(id, "snags").doc(snagId);
      const d = await tx.get(ref);
      if (!d.exists) throw new Error("snag not found");
      const s = d.data() as Snag;
      if (s.decision && !override) return { snag: s, already_decided: true };
      const next: Snag = { ...s, decision, decisionHistory: [...(s.decisionHistory ?? []), decision], updatedAt: now() };
      tx.set(ref, next);
      return { snag: next, already_decided: false };
    });
  }
  async putReport(r: Report) {
    await this.sub(r.unitId, "reports").doc(r.id).set(r);
  }
  async patchReport(id: string, rid: string, patch: Partial<Report>) {
    const ref = this.sub(id, "reports").doc(rid);
    await ref.set(patch, { merge: true });
    return (await ref.get()).data() as Report;
  }
  async listReports(id: string) {
    const q = await this.sub(id, "reports").orderBy("createdAt", "desc").get();
    return q.docs.map((d) => d.data() as Report);
  }
  async resetUnit(unit: Unit) {
    for (const name of ["snags", "checks", "events", "reports", "waivers"] as const) {
      await this.fs.recursiveDelete(this.sub(unit.id, name));
    }
    await this.unitRef(unit.id).set(unit);
    const batch = this.fs.batch();
    for (const w of unit.waivers) batch.set(this.sub(unit.id, "waivers").doc(w.id), w);
    await batch.commit();
  }
}
