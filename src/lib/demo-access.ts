// The deployed demo's password gate, Truckroll's half (D-82, ported from Turnstile D-46 / Earmark D-42). The check itself
// is core's (`@/core/demo-gate`, v1.6.5: HTTP Basic, any username; on Vercel with no DEMO_ACCESS_PASSWORD it fails
// closed with 503; off Vercel (laptop, CI, e2e) it is open). This file holds only the paths that carry a credential of
// their own and the one decision `src/proxy.ts` makes, so both are testable without a server.
// Not access control: one shared password for everyone, and /demo behind it still signs anyone in as a demo account.
import { CORE_OWN_CREDENTIAL, gate, gateResponse } from '@/core/demo-gate';

/**
 * Paths the password never stands in front of: `/api/cron` (CRON_SECRET; Vercel Cron cannot answer a Basic challenge)
 * and `/api/v1/**` (the apikeys module's bearer keys, which use the same Authorization header).
 */
export const ownCredential = (path: string): boolean =>
  (CORE_OWN_CREDENTIAL as readonly string[]).includes(path) || path.startsWith('/api/v1/');

/** null = let the request through; otherwise the response to send instead (401 challenge, or 503 with no password on Vercel). */
export function admit(path: string, authorization: string | null, e?: Parameters<typeof gate>[1]): Response | null {
  if (ownCredential(path)) return null;
  const g = gate(authorization, e);
  return g === 'open' || g === 'allowed' ? null : gateResponse(g);
}
