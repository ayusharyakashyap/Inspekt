import "dotenv/config";

const env = (k: string, d = "") => (process.env[k] ?? d).trim();
const isPlaceholder = (v: string) => !v || /your[-_]|_here$|^changeme$/i.test(v);

export const config = {
  port: Number(env("PORT", "8080")),
  geminiApiKey: isPlaceholder(env("GEMINI_API_KEY")) ? "" : env("GEMINI_API_KEY"),
  liveModel: env("GEMINI_LIVE_MODEL", "gemini-4-live"),
  opsModel: env("GEMINI_OPS_MODEL", "gemini-4-neon"),
  fastModel: env("GEMINI_FAST_FALLBACK_MODEL", "gemini-4-hydrogen"),
  /** Thinking level for structured (non-Live) calls. LOW is ~2.4× faster than the default on neon with the same output. "" = model default. */
  thinkingLevel: env("GEMINI_THINKING_LEVEL", "LOW").toUpperCase(),
  /** Per-call timeout for structured calls before falling back. */
  aiTimeoutMs: Number(env("GEMINI_TIMEOUT_MS", "30000")),
  storageMode: env("STORAGE_MODE", "auto") as "auto" | "gcp" | "local",
  gcpProject: isPlaceholder(env("GOOGLE_CLOUD_PROJECT")) ? "" : env("GOOGLE_CLOUD_PROJECT"),
  firestoreDatabase: env("FIRESTORE_DATABASE", "(default)"),
  gcsBucket: isPlaceholder(env("GCS_BUCKET")) ? "" : env("GCS_BUCKET"),
  onCloudRun: !!process.env.K_SERVICE,
  publicBaseUrl: env("PUBLIC_BASE_URL"),
  sessionSecret: env("SESSION_SECRET"),
  /** Shows the persona picker + /api/demo/* (judge studio, simulations, reset). */
  demoMode: env("DEMO_MODE", "true") !== "false",
  region: "asia-southeast1",
  dataDir: env("DATA_DIR", "./data"),
};

export const hasGemini = () => !!config.geminiApiKey;

/**
 * Model per task (each can be overridden). All default to the fast model: it matched the ops model on every test case at about half the latency.
 * Defaults chosen from a side-by-side run of the smoke test on both models (see README → Model choice).
 */
export const models = {
  assess: env("GEMINI_ASSESS_MODEL") || config.fastModel,
  compare: env("GEMINI_COMPARE_MODEL") || config.fastModel,
  triage: env("GEMINI_TRIAGE_MODEL") || config.fastModel,
  assistant: env("GEMINI_ASSISTANT_MODEL") || config.fastModel,
  record: env("GEMINI_RECORD_MODEL") || config.fastModel,
};
