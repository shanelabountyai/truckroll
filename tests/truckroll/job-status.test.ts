import { beforeEach, describe, expect, it } from 'vitest';
import { reopenJob, setJobStatus } from '@/app/o/[org]/dispatch/actions';
import { withOrg } from '@/core/db/rls';
import { dbSystem as db } from '@/core/db/system';
import { buildProblem, savePlanIfValid } from '@/lib/dispatch/plan-store';
import { resetAuthTables, signInAs } from '../helpers/auth';
import { NavSignal } from '../helpers/next';
import { actAs, addMember, makeOrg } from '../helpers/org';
import { seedFixtureDay, translatedGolden, type Seeded } from './dispatch-db';

// Phase 3 statuses (PRD §2, D-44): a technician moves their own stops en route → on site → done (or can't complete);
// another tech's stop is notFound, like a missing one (TR-05); the dispatcher may set any stop; one active job per tech.
const FIX = '03-demo-day';
let slug: string;
let orgId: string;
let seeded: Seeded;
const users: Record<string, string> = {};

beforeEach(async () => {
  await resetAuthTables();
  const org = await makeOrg('shop');
  [slug, orgId] = [org.slug, org.id];
  users.admin = (await addMember(org.id, 'admin', 'dispatch@example.test')).id;
  users.one = (await addMember(org.id, 'member', 'one@example.test')).id;
  users.none = (await addMember(org.id, 'member', 'office@example.test')).id;
  seeded = await seedFixtureDay(org.id, FIX, { 'Muskogee One': users.one! });
  const ctx = await actAs(users.admin!, slug);
  const res = await withOrg(ctx, async (tx) => savePlanIfValid(tx, ctx, await buildProblem(tx, orgId, seeded.date), translatedGolden(FIX, seeded)));
  expect(res.ok).toBe(true);
});

async function as(user: string, input: Record<string, unknown>, fn: (slug: string, input: unknown) => Promise<unknown> = setJobStatus): Promise<{ error?: string; redirected?: string; notFound?: true }> {
  await signInAs(users[user]!, { mfa: true });
  try {
    return ((await fn(slug, input)) ?? {}) as { error?: string };
  } catch (e) {
    if (e instanceof NavSignal) return e.kind === 'redirect' ? { redirected: e.to } : { notFound: true };
    throw e;
  }
}

const job = (ref: string) => db.job.findUniqueOrThrow({ where: { id: seeded.job.get(ref)! } });
// Muskogee One's golden route: J11, J05, J15. Muskogee Two's: J07, …
const MINE = 'J11';
const THEIRS = 'J07';

describe('a technician’s statuses', () => {
  it('en route → on site → done on their own stop, with times and an audit row each', async () => {
    expect(await as('one', { id: seeded.job.get(MINE), status: 'en_route' })).toEqual({ redirected: `/o/${slug}/dispatch/my-day?date=${seeded.date}` });
    expect((await job(MINE)).enRouteAt).toBeInstanceOf(Date);
    expect((await as('one', { id: seeded.job.get(MINE), status: 'on_site' })).redirected).toBeDefined();
    expect((await job(MINE)).onSiteAt).toBeInstanceOf(Date);
    expect((await as('one', { id: seeded.job.get(MINE), status: 'done', back: 'stop' })).redirected).toMatch(new RegExp(`^/o/${slug}/dispatch/stops/[0-9a-f-]{36}$`));
    const j = await job(MINE);
    expect([j.status, j.doneAt instanceof Date]).toEqual(['done', true]);
    const audit = await db.auditEvent.findMany({ where: { orgId, action: 'dispatch.job_status' }, orderBy: { id: 'asc' } });
    expect(audit.map((a) => (a.data as { to: string }).to)).toEqual(['en_route', 'on_site', 'done']);
    expect((audit[0]!.data as { by: string }).by).toBe('technician');
  });

  it('another tech’s stop, a job on no plan and a member who is no tech → notFound (TR-05)', async () => {
    expect(await as('one', { id: seeded.job.get(THEIRS), status: 'on_site' })).toEqual({ notFound: true });
    await db.job.update({ where: { id: seeded.job.get(MINE)! }, data: { status: 'scheduled' } });
    expect(await as('none', { id: seeded.job.get(MINE), status: 'on_site' })).toEqual({ notFound: true });
    const extra = await db.job.create({ data: { orgId, ref: 'X1', customer: 'c', address: 'a', lat: 35.7, lng: -95.3, date: new Date(`${seeded.date}T00:00:00Z`), windowStart: 600, windowEnd: 700, durationMin: 30, skill: 'repair', priority: 'standard' } });
    expect(await as('one', { id: extra.id, status: 'on_site' })).toEqual({ notFound: true });
    expect((await job(THEIRS)).status).toBe('scheduled');
  });

  it('only allowed moves; can’t complete needs a note', async () => {
    expect((await as('one', { id: seeded.job.get(MINE), status: 'done' })).error).toMatch(/is scheduled; it can’t go to done/);
    await as('one', { id: seeded.job.get(MINE), status: 'on_site' });
    expect((await as('one', { id: seeded.job.get(MINE), status: 'cant_complete' })).error).toMatch(/Say why/);
    expect((await as('one', { id: seeded.job.get(MINE), status: 'cant_complete', note: 'Needs a part' })).redirected).toBeDefined();
    const j = await job(MINE);
    expect([j.status, j.statusNote]).toEqual(['cant_complete', 'Needs a part']);
    expect((await as('one', { id: seeded.job.get(MINE), status: 'on_site' })).error).toMatch(/can’t go to on site/);
  });

  it('one active job per technician', async () => {
    await as('one', { id: seeded.job.get(MINE), status: 'on_site' });
    expect((await as('one', { id: seeded.job.get('J05'), status: 'en_route' })).error).toMatch(/Muskogee One is already on site for job J11/);
    await as('one', { id: seeded.job.get(MINE), status: 'done' });
    expect((await as('one', { id: seeded.job.get('J05'), status: 'en_route' })).redirected).toBeDefined();
  });

  it('the dispatcher can set any stop’s status', async () => {
    const r = await as('admin', { id: seeded.job.get(THEIRS), status: 'on_site', back: 'board' });
    expect(r.redirected).toBe(`/o/${slug}/dispatch?date=${seeded.date}`);
    expect((await job(THEIRS)).status).toBe('on_site');
    const audit = await db.auditEvent.findFirstOrThrow({ where: { orgId, action: 'dispatch.job_status' } });
    expect((audit.data as { by: string }).by).toBe('dispatcher');
  });
});

// UX-S11 (D-99): the dispatcher's Reopen, one step back: done → on site, on site → en route, en route → scheduled, can't
// complete → on site. Dispatchers only, audited like D-44 (dispatch.job_status, the dispatcher as actor), refused once a
// plan was saved after the status it would undo (D-104). No technician undo.
describe('Reopen (dispatcher only, one step back)', () => {
  const reopen = (user: string, ref: string, extra: Record<string, unknown> = {}) => as(user, { id: seeded.job.get(ref), ...extra }, reopenJob);
  const reopens = async () => (await db.auditEvent.findMany({ where: { orgId, action: 'dispatch.job_status' }, orderBy: { id: 'asc' } })).filter((a) => (a.data as { reopen?: boolean }).reopen);

  it('done → on site → en route → scheduled, clearing the time each undone step set; then nothing left to undo', async () => {
    for (const status of ['en_route', 'on_site', 'done']) await as('one', { id: seeded.job.get(MINE), status });
    expect((await reopen('admin', MINE)).redirected).toMatch(new RegExp(`^/o/${slug}/dispatch/stops/[0-9a-f-]{36}$`));
    let j = await job(MINE);
    expect([j.status, j.doneAt, j.onSiteAt instanceof Date, j.enRouteAt instanceof Date]).toEqual(['on_site', null, true, true]);
    await reopen('admin', MINE);
    j = await job(MINE);
    expect([j.status, j.onSiteAt, j.enRouteAt instanceof Date]).toEqual(['en_route', null, true]);
    expect((await reopen('admin', MINE, { back: 'board' })).redirected).toBe(`/o/${slug}/dispatch?date=${seeded.date}`);
    j = await job(MINE);
    expect([j.status, j.enRouteAt]).toEqual(['scheduled', null]);
    expect((await reopen('admin', MINE)).error).toMatch(/Job J11 is scheduled; there is no step back to reopen/);
    const rows = await reopens();
    expect(rows.map((a) => [(a.data as { from: string }).from, (a.data as { to: string }).to])).toEqual([['done', 'on_site'], ['on_site', 'en_route'], ['en_route', 'scheduled']]);
    for (const a of rows) expect([a.actorUserId, (a.data as { by: string }).by]).toEqual([users.admin, 'dispatcher']);
  });

  it('never steps back to a status that was skipped (review, D-108): on site straight from scheduled goes back to scheduled; en route → can’t complete goes back to en route', async () => {
    await as('one', { id: seeded.job.get(MINE), status: 'on_site' }); // a mistaken tap, no en route first
    expect((await reopen('admin', MINE)).redirected).toBeDefined();
    let j = await job(MINE);
    expect([j.status, j.onSiteAt, j.enRouteAt]).toEqual(['scheduled', null, null]);
    await as('one', { id: seeded.job.get(MINE), status: 'en_route' });
    await as('one', { id: seeded.job.get(MINE), status: 'cant_complete', note: 'Gate locked' });
    expect((await reopen('admin', MINE)).redirected).toBeDefined();
    j = await job(MINE);
    expect([j.status, j.statusNote, j.doneAt, j.enRouteAt instanceof Date]).toEqual(['en_route', null, null, true]);
    expect((await reopen('admin', MINE)).redirected).toBeDefined();
    expect((await job(MINE)).status).toBe('scheduled');
  });

  it('a status with no recorded time can’t be reopened, and says so', async () => {
    await db.job.update({ where: { id: seeded.job.get(MINE)! }, data: { status: 'done', doneAt: null, onSiteAt: new Date() } });
    expect((await reopen('admin', MINE)).error).toMatch(/no recorded time for its done status/);
  });

  it('can’t complete → on site, and the note goes with it', async () => {
    await as('one', { id: seeded.job.get(MINE), status: 'on_site' });
    await as('one', { id: seeded.job.get(MINE), status: 'cant_complete', note: 'Needs a part' });
    expect((await reopen('admin', MINE)).redirected).toBeDefined();
    const j = await job(MINE);
    expect([j.status, j.statusNote, j.doneAt]).toEqual(['on_site', null, null]);
  });

  it('a technician can’t reopen, not even their own stop (no technician undo)', async () => {
    await as('one', { id: seeded.job.get(MINE), status: 'on_site' });
    await signInAs(users.one!, { mfa: true });
    await expect(reopenJob(slug, { id: seeded.job.get(MINE) })).rejects.toThrow(/Missing permission/);
    expect((await job(MINE)).status).toBe('on_site');
    expect(await reopens()).toHaveLength(0);
  });

  it('refused once a later plan exists: the status was recorded before the current plan was saved', async () => {
    await as('one', { id: seeded.job.get(MINE), status: 'on_site' });
    await as('one', { id: seeded.job.get(MINE), status: 'done' });
    const plan = (await db.dispatchPlan.findFirstOrThrow({ where: { orgId }, orderBy: { createdAt: 'desc' } }))!;
    await db.job.update({ where: { id: seeded.job.get(MINE)! }, data: { doneAt: new Date(plan.createdAt.getTime() - 60_000) } });
    expect((await reopen('admin', MINE)).error).toMatch(/Job J11 can’t be reopened: a plan was saved after it was marked done/);
    expect((await job(MINE)).status).toBe('done');
    expect(await reopens()).toHaveLength(0);
  });

  it('keeps one active job per technician', async () => {
    await as('one', { id: seeded.job.get(MINE), status: 'on_site' });
    await as('one', { id: seeded.job.get(MINE), status: 'done' });
    await as('one', { id: seeded.job.get('J05'), status: 'on_site' });
    expect((await reopen('admin', MINE)).error).toMatch(/Muskogee One is already on site for job J05, so job J11 can’t go back to on site/);
    expect((await job(MINE)).status).toBe('done');
  });

  it('a job on no plan can’t be reopened; another org’s job is notFound', async () => {
    const extra = await db.job.create({ data: { orgId, ref: 'X1', customer: 'c', address: 'a', lat: 35.7, lng: -95.3, date: new Date(`${seeded.date}T00:00:00Z`), windowStart: 600, windowEnd: 700, durationMin: 30, skill: 'repair', priority: 'standard', status: 'done', doneAt: new Date() } });
    expect((await as('admin', { id: extra.id }, reopenJob)).error).toMatch(/not on the current plan/);
    const rival = await makeOrg('rival');
    const theirs = await db.job.create({ data: { orgId: rival.id, ref: 'R1', customer: 'c', address: 'a', lat: 35.7, lng: -95.3, date: new Date(`${seeded.date}T00:00:00Z`), windowStart: 600, windowEnd: 700, durationMin: 30, skill: 'repair', priority: 'standard', status: 'done', doneAt: new Date() } });
    expect(await as('admin', { id: theirs.id }, reopenJob)).toEqual({ notFound: true });
    expect((await db.job.findUniqueOrThrow({ where: { id: theirs.id } })).status).toBe('done');
  });
});
