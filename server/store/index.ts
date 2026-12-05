import { config } from "../config.js";
import { LocalStore, FirestoreStore, type DataStore } from "./dataStore.js";
import { LocalMediaStore, GcsMediaStore, type MediaStore } from "./mediaStore.js";

export interface Stores {
  data: DataStore;
  media: MediaStore;
  label: string;
  mode: "gcp" | "local";
  reason: string;
}

const withTimeout = <T>(p: Promise<T>, ms: number) =>
  Promise.race([p, new Promise<never>((_, rej) => setTimeout(() => rej(new Error(`timeout after ${ms}ms`)), ms))]);

async function initGcp(): Promise<Stores> {
  const { Firestore } = await import("@google-cloud/firestore");
  const { Storage } = await import("@google-cloud/storage");
  const fsdb = new Firestore({
    projectId: config.gcpProject || undefined,
    databaseId: config.firestoreDatabase === "(default)" ? undefined : config.firestoreDatabase,
    ignoreUndefinedProperties: true,
  });
  const storage = new Storage({ projectId: config.gcpProject || undefined });
  const bucketName = config.gcsBucket || (config.gcpProject ? `inspekt-evidence-${config.gcpProject}` : "");
  if (!bucketName) throw new Error("GCS_BUCKET not set");
  const bucket = storage.bucket(bucketName);
  // Probe both services with ADC so we fail fast and fall back cleanly.
  await withTimeout(fsdb.collection("inspections").limit(1).get(), 6000);
  await withTimeout(bucket.exists().then(([ok]) => { if (!ok) throw new Error(`bucket ${bucketName} missing`); }), 6000);
  return {
    data: new FirestoreStore(fsdb),
    media: new GcsMediaStore(bucket),
    mode: "gcp",
    label: `Firestore + GCS · ${config.region}`,
    reason: `ADC · gs://${bucketName}`,
  };
}

function local(reason: string): Stores {
  return { data: new LocalStore(), media: new LocalMediaStore(), mode: "local", label: "Local Dev Fallback", reason };
}

export async function initStores(): Promise<Stores> {
  const mode = config.storageMode;
  if (mode === "local") return local("STORAGE_MODE=local");
  const wantGcp = mode === "gcp" || config.onCloudRun || !!config.gcsBucket || !!config.gcpProject;
  if (!wantGcp) return local("no GCP project configured");
  try {
    const s = await initGcp();
    console.log(`[store] ${s.label} (${s.reason})`);
    return s;
  } catch (e: any) {
    const msg = `GCP init failed: ${e?.message ?? e}`;
    if (mode === "gcp") console.error(`[store] ${msg} — STORAGE_MODE=gcp requested, falling back to local so the demo stays up`);
    else console.warn(`[store] ${msg} — using local fallback`);
    return local(msg);
  }
}
