import { beforeEach, describe, expect, it } from 'vitest';
import { dbSystem as db } from '@/core/db/system';
import { checkPlan } from '@/lib/dispatch/check';
import { Problem } from '@/lib/dispatch/contract';
import { dayOf, localMinuteOn } from '@/lib/dispatch/time';
import { seedDispatch } from '../../scripts/truckroll/seed-dispatch';
import { resetAuthTables } from '../helpers/auth';
import { addMember, makeOrg } from '../helpers/org';

// Phase 4 demo seed (PRD §7, D-58): the fixed e2e day plus rolling days around "today" in America/Chicago, synthetic
// Muskogee-area data with fictional phones. The finished day's plan went through the checker (TR-02).

const FIXED = '2026-11-16';
let acme: string;
let globex: string;

beforeEach(async () => {
  await resetAuthTables();
  const a = await makeOrg('acme');
  const g = await makeOrg('globex');
  acme = a.id;
  globex = g.id;
  await addMember(a.id, 'member', 'member@acme.demo.test');
  await addMember(g.id, 'member', 'member@globex.demo.test');
});

const jobsOn = (orgId: string, day: string) => db.job.findMany({ where: { orgId, date: dayOf(day) }, orderBy: { ref: 'asc' } });
const plansOn = (orgId: string, day: string) => db.dispatchPlan.findMany({ where: { orgId, date: dayOf(day) } });

describe('seed:dispatch (the demo seed)', () => {
  it('seeds the fixed day and three rolling days; yesterday is finished with a checked plan and recorded times', async () => {
    const lines = await seedDispatch({ today: '2026-11-20' });
    expect(lines).toHaveLength(2);
    for (const day of [FIXED, '2026-11-19', '2026-11-20', '2026-11-21']) expect(await jobsOn(acme, day)).toHaveLength(24);
    for (const day of [FIXED, '2026-11-20', '2026-11-21']) expect(await plansOn(acme, day)).toHaveLength(0);

    const [plan] = await plansOn(acme, '2026-11-19');
    expect(plan).toBeDefined();
    expect(checkPlan(Problem.parse(plan!.problem), plan!.plan).ok).toBe(true);
    const done = await jobsOn(acme, '2026-11-19');
    expect(done.filter((j) => j.status === 'done')).toHaveLength(23);
    expect(done.filter((j) => j.status === 'cant_complete')).toHaveLength(1);
    for (const j of done) {
      const on = localMinuteOn(j.onSiteAt, '2026-11-19');
      const off = localMinuteOn(j.doneAt, '2026-11-19');
      expect(on).not.toBeNull();
      expect(off!).toBeGreaterThan(on!);
    }
    expect((await db.technician.findFirst({ where: { orgId: acme, name: 'Muskogee One' }, include: { user: true } }))?.user?.email).toBe('member@acme.demo.test');
  });

  it('synthetic only: fictional 555-01xx phones, "Synthetic OK" addresses; the fixed day keeps the fixture names', async () => {
    await seedDispatch({ today: '2026-11-20' });
    for (const j of await db.job.findMany()) {
      expect(j.customerPhone).toMatch(/^918-555-01\d\d$/);
      expect(j.address).toMatch(/Synthetic OK$/);
    }
    expect((await jobsOn(acme, FIXED)).every((j) => j.customer.startsWith('Customer '))).toBe(true);
    expect((await jobsOn(acme, '2026-11-20')).some((j) => j.customer.startsWith('Customer '))).toBe(false);
  });

  it('idempotent: a second run replaces the days instead of adding to them', async () => {
    await seedDispatch({ today: '2026-11-20' });
    await seedDispatch({ today: '2026-11-20' });
    expect(await db.job.count({ where: { orgId: acme } })).toBe(4 * 24);
    expect(await db.dispatchPlan.count({ where: { orgId: acme } })).toBe(1);
    expect(await db.technician.count({ where: { orgId: acme } })).toBe(6);
  });

  it('the fixed e2e day wins when a rolling day falls on it', async () => {
    await seedDispatch({ today: '2026-11-17' }); // yesterday would be the fixed day
    expect(await plansOn(acme, FIXED)).toHaveLength(0);
    expect((await jobsOn(acme, FIXED)).every((j) => j.status === 'unscheduled' && j.customer.startsWith('Customer '))).toBe(true);
  });
});

// DF-1 (D-100, Shane's option (b) 2026-12-06): Globex's today arrives planned with the states a visitor otherwise sees only
// after the demo script; Acme's days stay exactly as they were (the e2e and docs/DEMO.md stand on them).
describe('DF-1: Globex’s today shows a pin, a job not placed and unsent ETA drafts', () => {
  const TODAY = '2026-11-20';

  it('a pinned job with a position, a job no technician can reach in its window, a checked plan, template drafts for half the stops, nothing sent', async () => {
    const lines = await seedDispatch({ today: TODAY });
    expect(lines.find((l) => l.startsWith('globex:'))).toContain(`${TODAY} planned (4 stops, 1 pinned, 1 not placed, 2 ETA drafts unsent)`);
    const jobs = await jobsOn(globex, TODAY);
    expect(jobs.map((j) => j.ref)).toEqual(['J1', 'J2', 'J3', 'J4', 'J5']);
    const repair = await db.technician.findFirstOrThrow({ where: { orgId: globex, name: 'Tech Repair' } });
    const pinned = jobs.filter((j) => j.pinTechId);
    expect(pinned.map((j) => [j.ref, j.pinTechId, j.pinPosition])).toEqual([['J3', repair.id, 2]]);

    const [plan] = await plansOn(globex, TODAY);
    expect(plan).toBeDefined();
    const problem = Problem.parse(plan!.problem);
    expect(checkPlan(problem, plan!.plan).ok).toBe(true); // the checker re-derives J5's reason and checks the pin
    const saved = plan!.plan as { routes: { techId: string; stops: { jobId: string; seq: number }[] }[]; unassigned: { jobId: string; reasons: string[] }[] };
    const j5 = jobs.find((j) => j.ref === 'J5')!;
    expect(saved.unassigned).toEqual([{ jobId: j5.id, reasons: ['no-window-fit'] }]);
    expect(j5.status).toBe('unscheduled');
    const j3 = jobs.find((j) => j.ref === 'J3')!;
    expect(saved.routes.find((r) => r.techId === repair.id)!.stops.find((st) => st.jobId === j3.id)!.seq).toBe(2);

    const texts = await db.etaText.findMany({ where: { orgId: globex, planId: plan!.id }, include: { job: true } });
    expect(texts).toHaveLength(2);
    const firsts = saved.routes.map((r) => r.stops.find((st) => st.seq === 1)!.jobId).sort();
    expect(texts.map((t) => t.jobId).sort()).toEqual(firsts);
    for (const t of texts) {
      expect([t.status, t.source, t.sentAt, t.approvedById, t.capturedMessageId, t.createdById]).toEqual(['draft', 'template', null, null, null, null]);
      expect(t.phone).toBe(t.job.customerPhone);
      expect(t.body).toContain(t.job.customer);
    }
    expect(await db.capturedMessage.count()).toBe(0);
    expect(await db.auditEvent.count({ where: { orgId: globex, action: 'dispatch.eta_approved' } })).toBe(0);
  });

  it('Acme’s days, and Globex’s other days, are as before: no plan, pin or draft on today or tomorrow', async () => {
    await seedDispatch({ today: TODAY });
    for (const day of [TODAY, '2026-11-21']) {
      expect((await jobsOn(acme, day)).filter((j) => j.pinTechId)).toHaveLength(0);
      expect(await plansOn(acme, day)).toHaveLength(0);
    }
    expect(await jobsOn(globex, '2026-11-21')).toHaveLength(4);
    expect(await plansOn(globex, '2026-11-21')).toHaveLength(0);
    expect(await jobsOn(globex, '2026-11-19')).toHaveLength(4); // yesterday: the finished fixture day, no extra job
    expect(await db.etaText.count({ where: { orgId: acme } })).toBe(0);
  });

  it('idempotent: a second run (the nightly reset) leaves one plan and the same two drafts on Globex’s today', async () => {
    await seedDispatch({ today: TODAY });
    await seedDispatch({ today: TODAY });
    expect(await plansOn(globex, TODAY)).toHaveLength(1);
    expect(await jobsOn(globex, TODAY)).toHaveLength(5);
    expect(await db.etaText.count({ where: { orgId: globex } })).toBe(2);
  });
});
