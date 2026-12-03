import { drainOutbox, sweepOutbox } from '@/modules/notifications/outbox'; // notifications
import { recheckSsoDomains, sweepSsoStates } from '@/modules/sso/hooks'; // sso
import { cronWebhooks } from '@/modules/apikeys/webhooks'; // apikeys
import { demoReset } from '@/app/demo-reset';

// Clone-owned (plan §3.2): /api/cron calls this after its own core sweeps. A clone adds its jobs here,
// and removing the notifications module deletes the lines marked `// notifications`.
export async function cronJobs(): Promise<Record<string, unknown>> {
  const jobs: Record<string, unknown> = {};
  jobs.outbox = { ...(await drainOutbox()), swept: await sweepOutbox() }; // notifications
  jobs.ssoStates = await sweepSsoStates(); // sso
  jobs.ssoDomains = await recheckSsoDomains(); // sso
  jobs.webhooks = await cronWebhooks(); // apikeys
  jobs.demoReset = await demoReset(); // Truckroll D-83: off unless DEMO_MODE=1 and TRUCKROLL_DEMO_RESET=1
  return jobs;
}
