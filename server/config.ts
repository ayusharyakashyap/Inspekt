import "dotenv/config";

const env = (k: string, d = "") => (process.env[k] ?? d).trim();
const isPlaceholder = (v: string) => !v || /your[-_]|_here$|^changeme$/i.test(v);

export const config = {
  port: Number(env("PORT", "8080")),
  geminiApiKey: isPlaceholder(env("GEMINI_API_KEY")) ? "" : env("GEMINI_API_KEY"),
  liveModel: env("GEMINI_LIVE_MODEL", "gemini-4-live"),
  opsModel: env("GEMINI_OPS_MODEL", "gemini-4-neon"),
  fastModel: env("GEMINI_FAST_FALLBACK_MODEL", "gemini-4-hydrogen"),
  managedAgent: env("GEMINI_MANAGED_AGENT", "antigravity-preview-09-2026"),
  managedAgentTimeoutMs: Number(env("MANAGED_AGENT_TIMEOUT_MS", "25000")),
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
