import { describe, expect, it, vi } from 'vitest';
import { demoReset, demoResetOn } from '@/app/demo-reset';
import { dbSystem as db } from '@/core/db/system';
import { dayOf, todayIn } from '@/lib/dispatch/time';
import { resetAuthTables } from '../helpers/auth';
import { addMember, makeOrg } from '../helpers/org';

// D-83: the nightly demo reset rides the daily /api/cron, and only when both flags are set. The seed it runs is the one
// tests/truckroll/seed-demo.test.ts drives against Postgres; here the seed is a stub, except in the last block (DF-1).
describe('the nightly demo reset', () => {
  it('runs only with DEMO_MODE=1 and TRUCKROLL_DEMO_RESET=1', () => {
    expect(demoResetOn({ DEMO_MODE: '1', TRUCKROLL_DEMO_RESET: '1' })).toBe(true);
    for (const e of [{}, { DEMO_MODE: '1' }, { TRUCKROLL_DEMO_RESET: '1' }, { DEMO_MODE: '1', TRUCKROLL_DEMO_RESET: 'true' }, { DEMO_MODE: '0', TRUCKROLL_DEMO_RESET: '1' }])
      expect(demoResetOn(e)).toBe(false);
  });

  it('off: the seed is never called', async () => {
    const seed = vi.fn(async () => ['x']);
    expect(await demoReset({ DEMO_MODE: '1' }, seed)).toMatchObject({ ran: false });
    expect(seed).not.toHaveBeenCalled();
  });

  it('on: runs the seed once and reports its lines', async () => {
    const seed = vi.fn(async () => ['acme: 6 technicians, 24 jobs a day']);
    expect(await demoReset({ DEMO_MODE: '1', TRUCKROLL_DEMO_RESET: '1' }, seed)).toEqual({ ran: true, lines: ['acme: 6 technicians, 24 jobs a day'] });
    expect(seed).toHaveBeenCalledTimes(1);
  });

  it('drops the demo member email the seed names, since the cron logs its answer', async () => {
    const seed = vi.fn(async () => ['acme: 6 technicians, 24 jobs a day: 2026-12-02 to plan (member@acme.demo.test is Muskogee One)']);
    expect(await demoReset({ DEMO_MODE: '1', TRUCKROLL_DEMO_RESET: '1' }, seed)).toEqual({ ran: true, lines: ['acme: 6 technicians, 24 jobs a day: 2026-12-02 to plan'] });
  });

  it('a failing seed is reported in the answer, not thrown past the other cron jobs', async () => {
    const seed = vi.fn(async () => {
      throw new Error('seed: the 2026-12-06 plan failed the checker (x)');
    });
    expect(await demoReset({ DEMO_MODE: '1', TRUCKROLL_DEMO_RESET: '1' }, seed)).toEqual({ ran: false, why: 'failed: seed: the 2026-12-06 plan failed the checker (x)' });
  });
});

// DF-1 (D-100): the reset runs the same seed function, now with Globex's planned today. Here with the real default seed
// against Postgres (the rest of this file stubs it): it still runs, reports Globex's staged today without the member
// email, and a second night replaces the day instead of adding to it.
describe('the nightly demo reset with the real seed (DF-1)', () => {
  it('reseeds Globex’s planned today each run, one plan and two unsent drafts every time', async () => {
    await resetAuthTables();
    const a = await makeOrg('acme');
    const g = await makeOrg('globex');
    await addMember(a.id, 'member', 'member@acme.demo.test');
    await addMember(g.id, 'member', 'member@globex.demo.test');
    const on = { DEMO_MODE: '1', TRUCKROLL_DEMO_RESET: '1' };
    const today = todayIn(); // never the fixed day 2026-11-16 again, so today is always a rolling day
    for (let night = 0; night < 2; night++) {
      const r = await demoReset(on);
      expect(r.ran).toBe(true);
      const lines = (r as { lines: string[] }).lines;
      expect(lines.join('\n')).not.toContain('@');
      const globexLine = lines.find((l) => l.startsWith('globex:'))!;
      expect(globexLine).toContain(`${today} planned (4 stops, 1 pinned, 1 not placed, 2 ETA drafts unsent)`);
      expect(await db.dispatchPlan.count({ where: { orgId: g.id, date: dayOf(today) } })).toBe(1);
      expect(await db.etaText.count({ where: { orgId: g.id, status: 'draft' } })).toBe(2);
      expect(await db.dispatchPlan.count({ where: { orgId: a.id, date: dayOf(today) } })).toBe(0); // Acme's today: still to plan
    }
  });
});
