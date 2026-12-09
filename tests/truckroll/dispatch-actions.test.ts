import { beforeEach, describe, expect, it } from 'vitest';
import { addJob, addTech, approveEtas, discardEta, draftEtas, editEta, editJobPhone, insertEmergency, pinJob, planDay, reopenJob, replanDay, setJobStatus, unpinJob } from '@/app/o/[org]/dispatch/actions';
import { audit } from '@/core/audit';
import { withOrg } from '@/core/db/rls';
import { dbSystem as db } from '@/core/db/system';
import { Refused } from '@/core/errors';
import { Problem } from '@/lib/dispatch/contract';
import { bodySha256 } from '@/lib/dispatch/eta';
import { APPROVED, sendApprovedEta } from '@/lib/dispatch/eta-store';
import { buildProblem, savePlanIfValid } from '@/lib/dispatch/plan-store';
import { DEFAULT_SOLVER_URL } from '@/lib/dispatch/solver-client';
import { addDays, dayOf, todayIn } from '@/lib/dispatch/time';
import { resetAuthTables, signInAs } from '../helpers/auth';
import { NavSignal } from '../helpers/next';
import { actAs, addMember, makeOrg } from '../helpers/org';
import { fixtures } from './helpers';
import { seedFixtureDay, TEST_DAY, translatedGolden, type Seeded } from './dispatch-db';
import { requireSolver } from './helpers';

const SOLVER = (process.env.SOLVER_URL || DEFAULT_SOLVER_URL).replace(/\/+$/, '');
const solverUp = await fetch(`${SOLVER}/health`).then((r) => r.ok, () => false);
if (requireSolver && !solverUp) throw new Error(`TRUCKROLL_REQUIRE_SOLVER=1 but no solver service at ${SOLVER}`);

let slug: string;
let orgId: string;
let seeded: Seeded;
let admin: string;

const outcome = async (p: Promise<unknown>) => {
  try {
    return { result: await p };
  } catch (e) {
    if (e instanceof NavSignal) return { nav: e.kind, to: e.to };
    throw e;
  }
};

beforeEach(async () => {
  await resetAuthTables();
  const org = await makeOrg('shop');
  [slug, orgId] = [org.slug, org.id];
  admin = (await addMember(org.id, 'admin', 'dispatch@example.test')).id;
  seeded = await seedFixtureDay(org.id, '03-demo-day');
  await signInAs(admin, { mfa: true });
});

describe('buildProblem', () => {
  it('rebuilds the fixture problem from the database (same techs, jobs and values, new ids)', async () => {
    const ctx = await actAs(admin, slug);
    const built = Problem.parse(await withOrg(ctx, (tx) => buildProblem(tx, orgId, seeded.date)));
    const fx = Problem.parse(fixtures.find((f) => f.name === '03-demo-day')!.problem);
    expect(built.jobs).toHaveLength(fx.jobs.length);
    expect(built.techs).toHaveLength(fx.techs.length);
    const byRef = new Map(fx.jobs.map((j) => [seeded.job.get(j.id), j]));
    for (const j of built.jobs) expect({ ...j, id: 'x' }).toEqual({ ...byRef.get(j.id)!, id: 'x' });
  });
});

describe('pins', () => {
  it('pin with a position, then unpin', async () => {
    const job = seeded.job.get('J01')!;
    const tech = seeded.techByName.get('Tahlequah One')!; // all four fixture skills, so any job can pin here
    expect(await outcome(pinJob(slug, { id: job, techId: tech, position: '2' }))).toMatchObject({ nav: 'redirect' });
    expect(await db.job.findUnique({ where: { id: job }, select: { pinTechId: true, pinPosition: true } })).toEqual({ pinTechId: tech, pinPosition: 2 });
    const ctx = await actAs(admin, slug);
    const p = await withOrg(ctx, (tx) => buildProblem(tx, orgId, seeded.date));
    expect(p.jobs.find((j) => j.id === job)!.pin).toEqual({ techId: tech, position: 2 });
    await outcome(unpinJob(slug, { id: job }));
    expect(await db.job.findUnique({ where: { id: job }, select: { pinTechId: true, pinPosition: true } })).toEqual({ pinTechId: null, pinPosition: null });
  });

  it('a blank position pins to the tech only', async () => {
    const job = seeded.job.get('J02')!;
    await outcome(pinJob(slug, { id: job, techId: seeded.techByName.get('Muskogee One')!, position: '' }));
    expect((await db.job.findUnique({ where: { id: job } }))!.pinPosition).toBeNull();
  });

  it('a technician from another org is notFound, and nothing changes', async () => {
    const other = await makeOrg('rival');
    const rivalTech = await db.technician.create({ data: { orgId: other.id, name: 'Rival', skills: ['repair'], shiftStart: 480, shiftEnd: 1020, homeLat: 35.7, homeLng: -95.3, lunchEarliest: 690, lunchLatest: 780, maxJobs: 8 } });
    expect(await outcome(pinJob(slug, { id: seeded.job.get('J01')!, techId: rivalTech.id }))).toEqual({ nav: 'notFound', to: undefined });
    expect((await db.job.findUnique({ where: { id: seeded.job.get('J01')! } }))!.pinTechId).toBeNull();
  });

  it('pinning to a tech without the job\'s skill is refused at pin time', async () => {
    const install = (await db.job.findFirst({ where: { orgId, skill: 'install' } }))!;
    const r = await outcome(pinJob(slug, { id: install.id, techId: seeded.techByName.get('Muskogee Two')!, position: '' }));
    expect(r.result).toMatchObject({ error: expect.stringMatching(/doesn't have the install skill/) });
    expect((await db.job.findUnique({ where: { id: install.id } }))!.pinTechId).toBeNull();
  });

  it('a member cannot pin (dispatcher only, D-25)', async () => {
    const m = await addMember(orgId, 'member', 'tech@example.test');
    await signInAs(m.id, { mfa: true });
    await expect(pinJob(slug, { id: seeded.job.get('J01')!, techId: seeded.techByName.get('Muskogee One')! })).rejects.toThrow(/Missing permission/);
  });
});

describe('add job / add technician', () => {
  const job = { date: TEST_DAY, ref: 'N1', customer: 'Customer New', address: '9 Example Rd', lat: '35.75', lng: '-95.36', windowStart: '09:00', windowEnd: '11:00', durationMin: '45', skill: 'repair', priority: 'emergency' };
  it('adds a job from form strings', async () => {
    expect(await outcome(addJob(slug, job))).toMatchObject({ nav: 'redirect', to: `/o/${slug}/dispatch?date=${TEST_DAY}` });
    expect(await db.job.findFirst({ where: { orgId, ref: 'N1' }, select: { windowStart: true, windowEnd: true, durationMin: true, priority: true } })).toEqual({ windowStart: 540, windowEnd: 660, durationMin: 45, priority: 'emergency' });
  });
  it.each([
    ['a window that ends first', { windowStart: '11:00', windowEnd: '09:00' }, /ends before it starts/],
    ['a duplicate job number', { ref: 'J01' }, /already exists/],
    ['a bad time', { windowStart: '9am' }, /HH:MM/],
    ['an unknown skill', { skill: 'plumbing' }, /Pick a skill/],
    ['a day that does not exist', { date: '2026-02-30' }, /real date/],
  ])('refuses %s', async (_, patch, msg) => {
    expect((await outcome(addJob(slug, { ...job, ...patch }))).result).toMatchObject({ error: expect.stringMatching(msg) });
  });

  const tech = { date: '2026-11-16', name: 'New Tech', skills: ['repair', 'install'], shiftStart: '07:00', shiftEnd: '15:30', lunchEarliest: '11:00', lunchLatest: '12:30', homeLat: '35.7', homeLng: '-95.3', maxJobs: '6', userId: '' };
  it('adds a technician, optionally linked to a member', async () => {
    const m = await addMember(orgId, 'member', 'newtech@example.test');
    expect(await outcome(addTech(slug, { ...tech, userId: m.id }))).toMatchObject({ nav: 'redirect' });
    expect(await db.technician.findFirst({ where: { orgId, name: 'New Tech' }, select: { userId: true, shiftStart: true, skills: true } })).toEqual({ userId: m.id, shiftStart: 420, skills: ['repair', 'install'] });
  });
  it('refuses a lunch window outside the shift, and a user from another org is notFound', async () => {
    expect((await outcome(addTech(slug, { ...tech, lunchLatest: '15:20' }))).result).toMatchObject({ error: expect.stringMatching(/lunch window/) });
    const other = await makeOrg('rival');
    const outsider = await addMember(other.id, 'member', 'outsider@example.test');
    expect(await outcome(addTech(slug, { ...tech, userId: outsider.id }))).toEqual({ nav: 'notFound', to: undefined });
  });
});

describe('plan history (PR #2 review)', () => {
  async function savedPlan() {
    const ctx = await actAs(admin, slug);
    const { savePlanIfValid } = await import('@/lib/dispatch/plan-store');
    const { translatedGolden } = await import('./dispatch-db');
    const r = await withOrg(ctx, async (tx) => savePlanIfValid(tx, ctx, await buildProblem(tx, orgId, seeded.date), translatedGolden('03-demo-day', seeded)));
    expect(r.ok).toBe(true);
  }
  it('a tech or job with saved stops cannot be deleted out from under the plan', async () => {
    await savedPlan();
    const stop = (await db.planStop.findFirst({ where: { orgId } }))!;
    await expect(db.technician.delete({ where: { id: stop.techId } })).rejects.toThrow();
    await expect(db.job.delete({ where: { id: stop.jobId } })).rejects.toThrow();
    expect(await db.planStop.count({ where: { orgId } })).toBe(24);
  });
  it('deleting the org still removes everything (cascade)', async () => {
    await savedPlan();
    await db.org.delete({ where: { id: orgId } });
    expect(await db.planStop.count({ where: { orgId } })).toBe(0);
    expect(await db.technician.count({ where: { orgId } })).toBe(0);
  });
  it('concurrent dispatch writes serialize on the org lock instead of failing', async () => {
    const results = await Promise.all(['J01', 'J02', 'J03', 'J04'].map((ref) => outcome(pinJob(slug, { id: seeded.job.get(ref)!, techId: seeded.techByName.get('Tahlequah One')! }))));
    expect(results.every((r) => 'nav' in r && r.nav === 'redirect')).toBe(true);
    expect(await db.job.count({ where: { orgId, pinTechId: seeded.techByName.get('Tahlequah One')! } })).toBe(4);
  });
});

/** Saves the fixture's golden plan as the current plan of the seeded day, the way the board's Plan the day would. */
async function saveGolden(org: { slug: string; id: string }, user: string, s: Seeded): Promise<string> {
  const ctx = await actAs(user, org.slug);
  const r = await withOrg(ctx, async (tx) => savePlanIfValid(tx, ctx, await buildProblem(tx, org.id, s.date), translatedGolden('03-demo-day', s)));
  if (!r.ok) throw new Error(`golden plan refused: ${r.codes}`);
  return r.planId;
}

// UX-M2 (D-97, Shane's option (a) 2026-12-06): before a re-plan, stops of the current plan due to start before the
// re-plan time that are still `scheduled` (nobody marked them) make it refuse, naming them; "Re-plan them anyway" goes
// on as D-40 always did. No engine change.
describe('UX-M2: unmarked stops due before the re-plan time', () => {
  const ASOF = 10 * 60 + 40;
  let due: string[]; // the golden plan's stops that start before 10:40, in the order the refusal names them
  beforeEach(async () => {
    await saveGolden({ slug, id: orgId }, admin, seeded);
    const stops = await db.planStop.findMany({ where: { orgId, start: { lt: ASOF } }, include: { job: { select: { ref: true } } } });
    due = stops.sort((a, b) => a.start - b.start || a.job.ref.localeCompare(b.job.ref)).map((x) => x.job.ref);
    expect(due.length).toBeGreaterThan(1);
  });
  const plans = () => db.dispatchPlan.count({ where: { orgId } });
  const markDone = (refs: string[]) => db.job.updateMany({ where: { orgId, ref: { in: refs } }, data: { status: 'done' } });

  it('refuses and names every unmarked stop due before 10:40; nothing is saved', async () => {
    const r = await outcome(replanDay(slug, { date: TEST_DAY, asOf: '10:40' }));
    expect(r.result).toEqual({ error: `Jobs ${due.join(', ')} were due to start before 10:40 and nobody marked them. A re-plan counts an unmarked stop as not started and plans it again. Mark them on their stop pages (On site, Done), or tick “Re-plan them anyway”. Nothing was saved.` });
    expect(await plans()).toBe(1);
    expect(await db.auditEvent.count({ where: { orgId, action: { in: ['dispatch.replan_saved', 'dispatch.replan_rejected'] } } })).toBe(0);
  });

  it('only stops planned to start before the re-plan time count, and only while still scheduled', async () => {
    await markDone(due.slice(0, -1));
    const r = await outcome(replanDay(slug, { date: TEST_DAY, asOf: '10:40' }));
    expect(r.result).toMatchObject({ error: expect.stringMatching(new RegExp(`^Job ${due.at(-1)} was due to start before 10:40 and nobody marked it\\.`)) });
    // At 08:00 nothing was due yet: no refusal for unmarked stops (whatever the planner answers next).
    const early = await outcome(replanDay(slug, { date: TEST_DAY, asOf: '08:00' }));
    expect(JSON.stringify(early)).not.toMatch(/nobody marked/);
  });

  it('Emergency insert is refused before the job is added', async () => {
    const form = { date: TEST_DAY, asOf: '10:40', ref: 'E1', customer: 'Customer E', address: '1 Example Rd, Synthetic OK', lat: '35.765', lng: '-95.345', windowEnd: '12:40', durationMin: '60', skill: 'repair' };
    const r = await outcome(insertEmergency(slug, form));
    expect(r.result).toMatchObject({ error: expect.stringMatching(/^Emergency job E1 was not added\. Jobs .* were due to start before 10:40 and nobody marked them\./) });
    expect(await db.job.count({ where: { orgId, ref: 'E1' } })).toBe(0);
    expect(await plans()).toBe(1);
  });

  it.skipIf(!solverUp)('marked stops: the re-plan goes through without the checkbox', async () => {
    await markDone(due);
    expect(await outcome(replanDay(slug, { date: TEST_DAY, asOf: '10:40' }))).toMatchObject({ nav: 'redirect', to: `/o/${slug}/dispatch?date=${TEST_DAY}&replanned=1040` });
    expect(await plans()).toBe(2);
  });

  it.skipIf(!solverUp)('“Re-plan them anyway” goes on as before (D-40): unmarked stops are re-planned as not started', async () => {
    expect(await outcome(replanDay(slug, { date: TEST_DAY, asOf: '10:40', anyway: 'on' }))).toMatchObject({ nav: 'redirect', to: `/o/${slug}/dispatch?date=${TEST_DAY}&replanned=1040` });
    const latest = await db.dispatchPlan.findFirstOrThrow({ where: { orgId }, orderBy: { createdAt: 'desc' } });
    expect(latest.asOf).toBe(ASOF);
    // The emergency form's checkbox too: the job is added and the day re-planned.
    const form = { date: TEST_DAY, asOf: '10:40', ref: 'E2', customer: 'Customer E', address: '1 Example Rd, Synthetic OK', lat: '35.765', lng: '-95.345', windowEnd: '12:40', durationMin: '60', skill: 'repair', anyway: 'on' };
    expect(await outcome(insertEmergency(slug, form))).toMatchObject({ nav: 'redirect' });
    expect(await db.job.count({ where: { orgId, ref: 'E2' } })).toBe(1);
  });
});

// UX-S9 (D-98, Shane's option (b) 2026-12-06): a day before today in America/Chicago is read-only for plans, jobs,
// pins, re-plans, emergency inserts and ETA drafts and texts; status changes on it stay allowed.
describe('UX-S9: past days are read-only except statuses', () => {
  const YESTERDAY = addDays(todayIn(), -1);
  let past: { slug: string; id: string };
  let s: Seeded;
  let boss: string;
  let planId: string;
  let draftId: string;
  const PAST = new RegExp(`^${YESTERDAY} is over\\. Plans, jobs, pins and ETA texts of a finished day are read-only`);

  beforeEach(async () => {
    past = await makeOrg('past');
    boss = (await addMember(past.id, 'admin', 'boss@example.test')).id;
    s = await seedFixtureDay(past.id, '03-demo-day', {}, YESTERDAY);
    await db.job.updateMany({ where: { orgId: past.id }, data: { customerPhone: '918-555-0100' } });
    planId = await saveGolden(past, boss, s);
    const j = s.job.get('J07')!;
    draftId = (await db.etaText.create({ data: { orgId: past.id, planId, jobId: j, phone: '918-555-0100', body: 'Seeded draft.', source: 'template' } })).id;
    await signInAs(boss, { mfa: true });
  });

  /** One snapshot of everything a refused action must leave alone. */
  const snapshot = async () => ({
    jobs: await db.job.findMany({ where: { orgId: past.id }, orderBy: { id: 'asc' } }),
    plans: await db.dispatchPlan.count({ where: { orgId: past.id } }),
    etas: await db.etaText.findMany({ where: { orgId: past.id }, orderBy: { id: 'asc' } }),
    captured: await db.capturedMessage.count(),
  });

  const refused: [string, () => Promise<unknown>][] = [
    ['Plan the day', () => planDay(past.slug, { date: YESTERDAY })],
    ['Re-plan', () => replanDay(past.slug, { date: YESTERDAY, asOf: '10:40', anyway: 'on' })],
    ['Emergency insert', () => insertEmergency(past.slug, { date: YESTERDAY, asOf: '10:40', ref: 'E1', customer: 'c', address: 'a, Synthetic OK', lat: '35.76', lng: '-95.34', windowEnd: '12:40', durationMin: '60', skill: 'repair', anyway: 'on' })],
    ['Add a job', () => addJob(past.slug, { date: YESTERDAY, ref: 'N1', customer: 'c', address: 'a', lat: '35.75', lng: '-95.36', windowStart: '09:00', windowEnd: '11:00', durationMin: '45', skill: 'repair', priority: 'standard' })],
    ['the job’s phone', () => editJobPhone(past.slug, { id: s.job.get('J01')!, customerPhone: '918-555-0177' })],
    ['Pin', () => pinJob(past.slug, { id: s.job.get('J01')!, techId: s.techByName.get('Tahlequah One')!, position: '' })],
    ['Unpin', () => unpinJob(past.slug, { id: s.job.get('J01')! })],
    ['Draft ETA texts', () => draftEtas(past.slug, { date: YESTERDAY })],
    ['Edit an ETA text', () => editEta(past.slug, { id: draftId, body: 'Edited.' })],
    ['Discard an ETA text', () => discardEta(past.slug, { id: draftId })],
    ['Approve and send', () => approveEtas(past.slug, { ids: [draftId] })],
  ];

  it.each(refused)('%s is refused on yesterday and changes nothing', async (_, act) => {
    const before = await snapshot();
    expect((await outcome(act())).result).toMatchObject({ error: expect.stringMatching(PAST) });
    expect(await snapshot()).toEqual(before);
  });

  it('the send guard itself refuses a past day’s text, even with a dispatcher approval', async () => {
    const ctx = await actAs(boss, past.slug);
    const t = await db.etaText.findUniqueOrThrow({ where: { id: draftId } });
    await withOrg(ctx, (tx) => audit(ctx, APPROVED, { targetType: 'etaText', targetId: t.id, data: { planId, jobId: t.jobId, bodySha256: bodySha256(t.body), phone: t.phone } }, tx));
    await expect(withOrg(ctx, (tx) => sendApprovedEta(tx, ctx, t.id))).rejects.toThrow(Refused);
    expect(await db.capturedMessage.count()).toBe(0);
    expect((await db.etaText.findUniqueOrThrow({ where: { id: draftId } })).status).toBe('draft');
  });

  it('a status change on yesterday still works (a forgotten “done” recorded the next morning), and so does Reopen', async () => {
    const j = s.job.get('J07')!;
    expect(await outcome(setJobStatus(past.slug, { id: j, status: 'on_site', back: 'board' }))).toMatchObject({ nav: 'redirect', to: `/o/${past.slug}/dispatch?date=${YESTERDAY}` });
    expect(await outcome(setJobStatus(past.slug, { id: j, status: 'done' }))).toMatchObject({ nav: 'redirect' });
    expect((await db.job.findUniqueOrThrow({ where: { id: j } })).status).toBe('done');
    expect(await outcome(reopenJob(past.slug, { id: j }))).toMatchObject({ nav: 'redirect' });
    expect((await db.job.findUniqueOrThrow({ where: { id: j } })).status).toBe('on_site');
  });

  it('another org’s job on a past day is still notFound, not "over" (the ref is checked before the day)', async () => {
    const theirs = await db.job.create({ data: { orgId, ref: 'R1', customer: 'c', address: 'a', lat: 35.7, lng: -95.3, date: dayOf(YESTERDAY), windowStart: 600, windowEnd: 700, durationMin: 30, skill: 'repair', priority: 'standard' } });
    expect(await outcome(pinJob(past.slug, { id: theirs.id, techId: s.techByName.get('Tahlequah One')! }))).toEqual({ nav: 'notFound', to: undefined });
    expect(await outcome(editJobPhone(past.slug, { id: theirs.id, customerPhone: '' }))).toEqual({ nav: 'notFound', to: undefined });
  });

  it('today and later are not past', async () => {
    const { isPastDay } = await import('@/lib/dispatch/past-days');
    expect([isPastDay(YESTERDAY), isPastDay(todayIn()), isPastDay(addDays(todayIn(), 1))]).toEqual([true, false, false]);
    expect(isPastDay('2026-12-06', '2026-12-07')).toBe(true);
    expect(isPastDay('2026-12-07', '2026-12-07')).toBe(false);
  });
});
