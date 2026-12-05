import { beforeEach, describe, expect, it } from 'vitest';
import { approveEtas, draftEtas, editJobPhone } from '@/app/o/[org]/dispatch/actions';
import { ETA_MODEL, type EtaModel } from '@/lib/dispatch/eta-llm';
import { draftEtaTexts } from '@/lib/dispatch/eta-store';
import { actAs } from '../helpers/org';
import { AuthzError } from '@/core/authz/guards';
import { dbSystem as db } from '@/core/db/system';
import { Refused } from '@/core/errors';
import { resetAuthTables, signInAs } from '../helpers/auth';
import { NavSignal } from '../helpers/next';
import { etaWorld, type EtaWorld } from './eta-setup';

// UX-S6 (D-73 leftover, D-89): a job's customer phone can be added or changed after the job exists, so a draft that
// "can't be sent without a phone number" can be sent. Dispatchers only; org-scoped (another org's job is notFound, like
// a missing one); audited in the same transaction; the job's unsent drafts take the new number, sent texts never change.

let w: EtaWorld;
beforeEach(async () => {
  await resetAuthTables();
  delete process.env.ANTHROPIC_API_KEY;
  w = await etaWorld();
});

type Out = { error?: string; redirected?: string; notFound?: true; guard?: string };
async function as(user: string, fn: (slug: string, input: unknown) => Promise<unknown>, input: unknown, slug = w.slug): Promise<Out> {
  await signInAs(user, { mfa: true });
  try {
    return ((await fn(slug, input)) ?? {}) as Out;
  } catch (e) {
    if (e instanceof NavSignal) return e.kind === 'redirect' ? { redirected: e.to } : { notFound: true };
    if (e instanceof Refused) return { error: e.message };
    if (e instanceof AuthzError) return { guard: e.message };
    throw e;
  }
}

const NEW = '918-555-0177';
const anyJob = async () => db.job.findFirstOrThrow({ where: { orgId: w.orgId }, orderBy: { ref: 'asc' } });
const edits = (jobId?: string) => db.auditEvent.findMany({ where: { orgId: w.orgId, action: 'dispatch.job_edited', ...(jobId ? { targetId: jobId } : {}) } });

describe('UX-S6: editJobPhone', () => {
  it('adds a missing phone, audits it, and goes back where it was asked to', async () => {
    const j = await anyJob();
    await db.job.update({ where: { id: j.id }, data: { customerPhone: null } });
    expect((await as(w.admin, editJobPhone, { id: j.id, customerPhone: NEW, back: 'eta' })).redirected).toBe(`/o/${w.slug}/dispatch?date=${w.seeded.date}#eta`);
    expect((await db.job.findUniqueOrThrow({ where: { id: j.id } })).customerPhone).toBe(NEW);
    const [e] = await edits(j.id);
    expect(e).toMatchObject({ actorUserId: w.admin, targetType: 'job', data: { field: 'customerPhone', had: false, has: true, draftsUpdated: 0 } });
    expect((await as(w.admin, editJobPhone, { id: j.id, customerPhone: '918-555-0178' })).redirected).toBe(`/o/${w.slug}/dispatch?date=${w.seeded.date}#jobs`);
  });

  it('the job’s unsent draft takes the new phone, so it can then be approved and sent to it', async () => {
    const j = await anyJob();
    await db.job.update({ where: { id: j.id }, data: { customerPhone: null } });
    await as(w.admin, draftEtas, { date: w.seeded.date });
    const draft = await db.etaText.findFirstOrThrow({ where: { orgId: w.orgId, jobId: j.id, status: 'draft' } });
    expect(draft.phone).toBeNull();
    expect((await as(w.admin, approveEtas, { ids: [draft.id] })).error).toMatch(/no customer phone number/);

    await as(w.admin, editJobPhone, { id: j.id, customerPhone: NEW, back: 'eta' });
    expect((await db.etaText.findUniqueOrThrow({ where: { id: draft.id } })).phone).toBe(NEW);
    expect((await edits(j.id))[0]!.data).toMatchObject({ draftsUpdated: 1 });
    expect((await as(w.admin, approveEtas, { ids: [draft.id] })).redirected).toBeDefined();
    const sent = await db.etaText.findUniqueOrThrow({ where: { id: draft.id } });
    expect(sent.status).toBe('sent');
    expect((await db.capturedMessage.findUniqueOrThrow({ where: { id: sent.capturedMessageId! } })).to).toBe(NEW);
  });

  it('a sent text keeps the number it was sent to', async () => {
    const j = await anyJob();
    await as(w.admin, draftEtas, { date: w.seeded.date });
    const draft = await db.etaText.findFirstOrThrow({ where: { orgId: w.orgId, jobId: j.id, status: 'draft' } });
    await as(w.admin, approveEtas, { ids: [draft.id] });
    const before = await db.etaText.findUniqueOrThrow({ where: { id: draft.id } });
    expect((await as(w.admin, editJobPhone, { id: j.id, customerPhone: NEW })).redirected).toBeDefined();
    expect((await db.etaText.findUniqueOrThrow({ where: { id: draft.id } })).phone).toBe(before.phone);
    expect((await db.job.findUniqueOrThrow({ where: { id: j.id } })).customerPhone).toBe(NEW);
  });

  it('an empty phone clears it; an unchanged phone writes nothing', async () => {
    const j = await anyJob();
    const was = j.customerPhone!;
    expect((await as(w.admin, editJobPhone, { id: j.id, customerPhone: was })).redirected).toBeDefined();
    expect(await edits()).toHaveLength(0);
    expect((await as(w.admin, editJobPhone, { id: j.id, customerPhone: '' })).redirected).toBeDefined();
    expect((await db.job.findUniqueOrThrow({ where: { id: j.id } })).customerPhone).toBeNull();
    expect((await edits(j.id))[0]!.data).toMatchObject({ had: true, has: false });
  });

  it('refuses a malformed phone and changes nothing', async () => {
    const j = await anyJob();
    const r = await as(w.admin, editJobPhone, { id: j.id, customerPhone: 'call me' });
    expect(r.error, JSON.stringify(r)).toMatch(/Phone: digits/);
    expect((await db.job.findUniqueOrThrow({ where: { id: j.id } })).customerPhone).toBe(j.customerPhone);
    expect(await edits()).toHaveLength(0);
  });

  it('a call without the phone field is refused, not taken as “clear it”', async () => {
    const j = await anyJob();
    expect((await as(w.admin, editJobPhone, { id: j.id })).error).toBeDefined();
    expect((await db.job.findUniqueOrThrow({ where: { id: j.id } })).customerPhone).toBe(j.customerPhone);
    expect(await edits()).toHaveLength(0);
  });

  it('a technician can’t edit a job', async () => {
    const j = await anyJob();
    expect(await as(w.tech, editJobPhone, { id: j.id, customerPhone: NEW })).toEqual({ guard: 'Missing permission: org.update' });
    expect((await db.job.findUniqueOrThrow({ where: { id: j.id } })).customerPhone).toBe(j.customerPhone);
  });

  it('another org’s job is notFound, exactly like a missing one, and nothing changes in either org', async () => {
    const mine = w;
    const other = await etaWorld('other');
    const theirs = await db.job.findFirstOrThrow({ where: { orgId: other.orgId }, orderBy: { ref: 'asc' } });
    w = mine;
    expect(await as(w.admin, editJobPhone, { id: theirs.id, customerPhone: NEW })).toEqual({ notFound: true });
    expect(await as(w.admin, editJobPhone, { id: '00000000-0000-4000-8000-0000000000ff', customerPhone: NEW })).toEqual({ notFound: true });
    expect((await db.job.findUniqueOrThrow({ where: { id: theirs.id } })).customerPhone).toBe(theirs.customerPhone);
    expect(await db.auditEvent.count({ where: { action: 'dispatch.job_edited' } })).toBe(0);
  });

  it('a phone saved while a draft run is calling the model ends up on that job’s new draft (review, D-94)', async () => {
    // Drafting reads the jobs, calls the model outside any transaction, then writes under the dispatch lock. A phone
    // saved in between must not be overwritten by the number read before the model calls.
    const j = await anyJob();
    await db.aiBudget.create({ data: { orgId: w.orgId, monthlyCapMicros: 25_000_000n } });
    await signInAs(w.admin, { mfa: true });
    let edited = false;
    const model: EtaModel = async ({ user }) => {
      if (!edited) {
        edited = true;
        await editJobPhone(w.slug, { id: j.id, customerPhone: NEW }).catch((e) => { if (!(e instanceof NavSignal)) throw e; });
      }
      const f = JSON.parse(user) as { technician: string; arrivalFrom: string; arrivalTo?: string };
      return { text: `${f.technician} will arrive ${f.arrivalTo ? `between ${f.arrivalFrom} and ${f.arrivalTo}` : `at about ${f.arrivalFrom}`}.`, usage: { provider: 'anthropic', model: ETA_MODEL, inputTokens: 100, outputTokens: 30 } };
    };
    const ctx = await actAs(w.admin, w.slug);
    await draftEtaTexts(ctx, w.seeded.date, model);
    expect(edited).toBe(true);
    expect((await db.job.findUniqueOrThrow({ where: { id: j.id } })).customerPhone).toBe(NEW);
    expect((await db.etaText.findFirstOrThrow({ where: { orgId: w.orgId, jobId: j.id, status: 'draft' } })).phone).toBe(NEW);
  });
});
