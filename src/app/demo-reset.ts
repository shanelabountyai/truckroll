// Truckroll D-83: the nightly demo reset. The daily /api/cron call (vercel.json, 06:00 UTC = midnight in Chicago in
// winter, 01:00 in summer; Vercel Hobby fires it within that hour) re-runs the demo seed, so a deployed demo always has a
// finished yesterday and an unplanned today and tomorrow (D-58), whatever day someone opens it. It runs only when BOTH
// are set: DEMO_MODE=1 (core env: the demo is on) and TRUCKROLL_DEMO_RESET=1 (read here, like SOLVER_URL, D-26: core
// env.ts is template-owned). Off by default, so a laptop, CI and the e2e never reseed from the cron.
// What it replaces: the jobs, plans, stops and ETA texts of the seeded days only (the fixed day, yesterday, today,
// tomorrow); demo accounts, the audit log and other days are not touched. It takes no dispatch lock (D-28): it runs at
// night, and a dispatcher saving at that minute would see the save refused or the day replaced.
import { env } from '@/core/env';
import { log } from '@/core/log';

type Source = { DEMO_MODE?: string; TRUCKROLL_DEMO_RESET?: string };
export type DemoReset = { ran: true; lines: string[] } | { ran: false; why: string };

export const demoResetOn = (e: Source): boolean => e.DEMO_MODE === '1' && e.TRUCKROLL_DEMO_RESET === '1';

/** One reset. `seed` is injectable for tests; a failure is reported in the cron's answer, never thrown past it. */
export async function demoReset(
  e: Source = { DEMO_MODE: env.DEMO_MODE, TRUCKROLL_DEMO_RESET: process.env.TRUCKROLL_DEMO_RESET },
  seed: () => Promise<string[]> = async () => (await import('@/lib/dispatch/demo-seed')).seedDispatch(),
): Promise<DemoReset> {
  if (!demoResetOn(e)) return { ran: false, why: 'off (needs DEMO_MODE=1 and TRUCKROLL_DEMO_RESET=1)' };
  try {
    // The seed's lines end "(member@acme.demo.test is Muskogee One)"; the cron logs its answer, and logs carry no
    // email address (src/core/log.ts), synthetic or not, so that suffix is dropped.
    return { ran: true, lines: (await seed()).map((l) => l.replace(/ \([^()]*@[^()]*\)$/, '')) };
  } catch (err) {
    const why = err instanceof Error ? err.message : String(err);
    log('truckroll.demo_reset_failed', { why });
    return { ran: false, why: `failed: ${why}` };
  }
}
