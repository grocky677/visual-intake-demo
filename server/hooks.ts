import { createHmac } from 'node:crypto';
import { enqueueWebhookJob } from './store';
import { tenantById, webhookSecret } from './tenants';

export async function emitTenantEvent(tenantId: string, event: string, data: unknown): Promise<void> {
  const tenant = await tenantById(tenantId);
  if (!tenant?.webhookUrl) return;
  await enqueueWebhookJob(tenantId, event, { event, at: Date.now(), tenant: tenant.slug, data });
}

export async function deliverWebhookJob(tenantId: string, payloadJson: string): Promise<boolean> {
  const tenant = await tenantById(tenantId);
  const secret = webhookSecret(tenantId);
  if (!tenant?.webhookUrl) return true;
  if (!/^https?:\/\//i.test(tenant.webhookUrl)) return false;
  const signature = createHmac('sha256', secret).update(payloadJson).digest('hex');
  const response = await fetch(tenant.webhookUrl, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Visual-Intake-Signature': signature,
    },
    body: payloadJson,
    signal: AbortSignal.timeout(8000),
  });
  return response.ok;
}
