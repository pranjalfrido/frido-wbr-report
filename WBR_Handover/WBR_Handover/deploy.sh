#!/bin/bash
# Deploy the WBR email report to Cloud Run + Cloud Scheduler (every Monday 10:00 IST).
# Usage: bash wbrreport/WBR_Handover/WBR_Handover/deploy.sh   (run from MIS root)

set -e

PROJECT=frido-429506
REGION=asia-south1
SERVICE=wbr-email-report
IMAGE=gcr.io/$PROJECT/$SERVICE
WBR_DIR=wbrreport/WBR_Handover/WBR_Handover

echo "=== Building image ==="
gcloud builds submit --tag $IMAGE $WBR_DIR/

echo "=== Deploying to Cloud Run ==="
gcloud run deploy $SERVICE \
  --image $IMAGE \
  --region $REGION \
  --platform managed \
  --no-allow-unauthenticated \
  --env-vars-file $WBR_DIR/env.yaml \
  --memory 2Gi \
  --timeout 900

echo "=== Getting service URL ==="
SERVICE_URL=$(gcloud run services describe $SERVICE --region $REGION --format 'value(status.url)')
echo "Service URL: $SERVICE_URL"

echo "=== Setting up Cloud Scheduler (Monday 10:00 IST = 04:30 UTC) ==="
gcloud scheduler jobs delete wbr-email-weekly --location $REGION --quiet 2>/dev/null || true

gcloud scheduler jobs create http wbr-email-weekly \
  --location $REGION \
  --schedule "30 4 * * 1" \
  --time-zone "UTC" \
  --uri "$SERVICE_URL" \
  --http-method GET \
  --oidc-service-account-email "$(gcloud iam service-accounts list --filter='email~compute' --format='value(email)' | head -1)" \
  --description "WBR Weekly Email — every Monday at 10:00 IST (Ops, Logistics, Returns, CS)"

echo ""
echo "Done. Scheduler will trigger every Monday at 10:00 IST."
echo "Service: $SERVICE_URL"
