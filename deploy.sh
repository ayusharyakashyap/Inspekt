#!/usr/bin/env bash
# One-command, idempotent GCP bootstrap + Cloud Run deploy for Inspekt (asia-southeast1).
# Usage: ./deploy.sh [PROJECT_ID]     (reads GEMINI_API_KEY etc. from ./.env — never committed)
set -euo pipefail

REGION="asia-southeast1"
SERVICE="inspekt"
PROJECT_ID="${1:-${GOOGLE_CLOUD_PROJECT:-$(gcloud config get-value project 2>/dev/null)}}"
[[ -z "${PROJECT_ID}" || "${PROJECT_ID}" == "your-gcp-project-id" ]] && { echo "✗ Set a project: ./deploy.sh my-project-id"; exit 1; }

# Load .env (only the keys we need), without echoing secrets.
# Read line by line: `source <(...)` silently loads nothing on macOS's bash 3.2. Shell env vars take precedence.
if [[ -f .env ]]; then
  while IFS= read -r line || [[ -n "$line" ]]; do
    key="${line%%=*}"; val="${line#*=}"; val="${val%$'\r'}"
    val="${val#\"}"; val="${val%\"}"; val="${val#\'}"; val="${val%\'}"
    if [[ -z "${!key:-}" ]]; then export "${key}=${val}"; fi
  done < <(grep -E '^(GEMINI_[A-Z_]+|FIRESTORE_DATABASE|SESSION_SECRET|DEMO_MODE)=' .env)
fi
[[ -z "${GEMINI_API_KEY:-}" || "${GEMINI_API_KEY}" == "your_gemini_api_key_here" ]] && echo "⚠ GEMINI_API_KEY not set in .env — app will deploy in graceful-fallback mode."

BUCKET="${GCS_BUCKET:-inspekt-evidence-${PROJECT_ID}}"
# Cost control on a $50 credit: scale to zero by default (~free when idle).
# For judging day keep one warm instance: MIN_INSTANCES=1 ./deploy.sh <project>   (≈ US$1.7/day at 1 vCPU / 512Mi, always-on CPU)
MIN_INSTANCES="${MIN_INSTANCES:-0}"
# Signs login cookies. Set SESSION_SECRET in .env to keep people logged in across deploys; otherwise a new one per deploy.
SESSION_SECRET="${SESSION_SECRET:-$(openssl rand -hex 32)}"
FIRESTORE_DATABASE="${FIRESTORE_DATABASE:-(default)}"
echo "▶ project=${PROJECT_ID} region=${REGION} bucket=gs://${BUCKET} firestore=${FIRESTORE_DATABASE}"
gcloud config set project "${PROJECT_ID}" >/dev/null

echo "▶ enabling APIs"
gcloud services enable run.googleapis.com firestore.googleapis.com storage.googleapis.com \
  cloudbuild.googleapis.com artifactregistry.googleapis.com --quiet

echo "▶ Firestore Native (${REGION})"
if gcloud firestore databases describe --database="${FIRESTORE_DATABASE}" >/dev/null 2>&1; then
  echo "  exists"
else
  gcloud firestore databases create --database="${FIRESTORE_DATABASE}" --location="${REGION}" --type=firestore-native --quiet
fi

echo "▶ GCS bucket"
if gcloud storage buckets describe "gs://${BUCKET}" >/dev/null 2>&1; then
  echo "  exists"
else
  gcloud storage buckets create "gs://${BUCKET}" --location="${REGION}" --uniform-bucket-level-access --public-access-prevention --quiet
fi

echo "▶ IAM for the Cloud Run runtime service account (ADC — no keys)"
PROJECT_NUMBER="$(gcloud projects describe "${PROJECT_ID}" --format='value(projectNumber)')"
RUN_SA="${PROJECT_NUMBER}-compute@developer.gserviceaccount.com"
gcloud projects add-iam-policy-binding "${PROJECT_ID}" --member="serviceAccount:${RUN_SA}" --role="roles/datastore.user" --condition=None --quiet >/dev/null
gcloud storage buckets add-iam-policy-binding "gs://${BUCKET}" --member="serviceAccount:${RUN_SA}" --role="roles/storage.objectAdmin" --quiet >/dev/null

ENV_VARS="STORAGE_MODE=gcp,GOOGLE_CLOUD_PROJECT=${PROJECT_ID},GCS_BUCKET=${BUCKET},FIRESTORE_DATABASE=${FIRESTORE_DATABASE}"
for k in GEMINI_API_KEY GEMINI_LIVE_MODEL GEMINI_OPS_MODEL GEMINI_FAST_FALLBACK_MODEL GEMINI_THINKING_LEVEL GEMINI_TIMEOUT_MS GEMINI_ASSESS_MODEL GEMINI_COMPARE_MODEL GEMINI_TRIAGE_MODEL GEMINI_ASSISTANT_MODEL GEMINI_RECORD_MODEL SESSION_SECRET DEMO_MODE; do
  [[ -n "${!k:-}" ]] && ENV_VARS="${ENV_VARS},${k}=${!k}"
done

echo "▶ deploying ${SERVICE} to Cloud Run (build via Cloud Build from ./Dockerfile)"
gcloud run deploy "${SERVICE}" \
  --source . \
  --region "${REGION}" \
  --allow-unauthenticated \
  --min-instances "${MIN_INSTANCES}" --max-instances 1 \
  --concurrency 200 --session-affinity \
  --memory 512Mi --cpu 1 --no-cpu-throttling \
  --timeout 3600 \
  --set-env-vars "^@^${ENV_VARS//,/@}" \
  --quiet

URL="$(gcloud run services describe "${SERVICE}" --region "${REGION}" --format='value(status.url)')"
echo
echo "✓ Inspekt live: ${URL}"
echo "  Login        : ${URL}/login   (pick 'Demo Judge' for the 3-pane studio)"
echo "  Ops console  : ${URL}/ops"
echo "  Smoke test   : BASE=${URL} npm run smoke"
