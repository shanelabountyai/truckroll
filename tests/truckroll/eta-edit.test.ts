import { beforeEach, describe, expect, it } from 'vitest';
import { draftEtas, editEta } from '@/app/o/[org]/dispatch/actions';
import { AuthzError } from '@/core/authz/guards';
import { withOrg } from '@/core/db/rls';
import { dbSystem as db } from '@/core/db/system';
import { Refused } from '@/core/errors';
import { ETA_MAX_CHARS } from '@/lib/dispatch/eta';
import { editEtaText } from '@/lib/dispatch/eta-store';
import { resetAuthTables, signInAs } from '../helpers/auth';
import { NavSignal } from '../helpers/next';
import { actAs } from '../helpers/org';
import { etaWorld, type EtaWorld } from './eta-setup';

// UX-S5 (D-73 leftover, D-88): a dispatcher's edit of an ETA draft runs the same D-51 checks a model's text runs before
// it can become a draft: the exact arrival time(s), the technician's name, at most 320 characters, one message, no
// links, phone numbers, address handles, money, other times or control characters. A refused edit changes nothing.

let w: EtaWorld;
beforeEach(async () => {
  await resetAuthTables();
  delete process.env.ANTHROPIC_API_KEY; // template drafts
  w = await etaWorld();
});

type Out = { error?: string; redirected?: string; notFound?: true; guard?: string };
async function as(user: string, fn: (slug: string, input: unknown) => Promise<unknown>, input: unknown): Promise<Out> {
  await signInAs(user, { mfa: true });
  try {
    return ((await fn(w.slug, input)) ?? {}) as Out;
  } catch (e) {
    if (e instanceof NavSignal) return e.kind === 'redirect' ? { redirected: e.to } : { notFound: true };
    if (e instanceof Refused) return { error: e.message };
    if (e instanceof AuthzError) return { guard: e.message };
    throw e;
  }
}

/** One template draft, with the arrival times and technician its own body names. */
async function oneDraft() {
  await as(w.admin, draftEtas, { date: w.seeded.date });
  const t = (await db.etaText.findMany({ where: { orgId: w.orgId, status: 'draft' }, orderBy: { id: 'asc' }, include: { job: true } }))[0]!;
  const times = [...t.body.matchAll(/\b\d{1,2}:\d{2} [AP]M/g)].map((m) => m[0]);
  const tech = /, this is .*?\. .*?: (.+?) should arrive/.exec(t.body)![1]!;
  return { t, times, tech };
}
const edits = () => db.auditEvent.count({ where: { orgId: w.orgId, action: 'dispatch.eta_edited' } });

describe('UX-S5: dispatcher edits run the D-51 checks', () => {
  it('a good edit (times and technician kept) is saved and audited', async () => {
    const { t, times, tech } = await oneDraft();
    const body = `${tech} is on the way to you between ${times.join(' and ')}. Reply here to move it.`;
    expect((await as(w.admin, editEta, { id: t.id, body })).redirected).toBe(`/o/${w.slug}/dispatch?date=${w.seeded.date}#eta`);
    expect((await db.etaText.findUniqueOrThrow({ where: { id: t.id } })).body).toBe(body);
    expect(await edits()).toBe(1);
  });

  it.each([
    ['drops the arrival time', (b: string, times: string[]) => b.replace(times[0]!, 'soon'), /missing the arrival time/],
    ['drops the technician', (b: string, _t: string[], tech: string) => b.replaceAll(tech, 'your tech'), /technician/],
    ['adds another time', (b: string) => `${b} Or 4:45 PM.`, /another time \(4:45 PM\)/],
    ['adds a link', (b: string) => `${b} Track at https://example.test/x`, /link/],
    ['adds a phone number', (b: string) => `${b} Call 918-555-0199.`, /phone number/],
    ['mentions money', (b: string) => `${b} The fee is $89.`, /money/],
    ['adds an address handle', (b: string) => `${b} Write to ops@example.test`, /address handle|link/],
    ['becomes two messages', (b: string) => `${b}\n\nSecond message.`, /more than one message/],
    ['runs past 320 characters', (b: string) => `${b} ${'Thanks again for choosing us. '.repeat(10)}`.slice(0, ETA_MAX_CHARS + 20), /longer than 320/],
  ] as const)('an edit that %s is refused and changes nothing', async (_what, change, why) => {
    const { t, times, tech } = await oneDraft();
    const body = change(t.body, times, tech);
    const r = await as(w.admin, editEta, { id: t.id, body });
    expect(r.error, JSON.stringify(r)).toMatch(why);
    expect(r.error).toMatch(new RegExp(`job ${t.job.ref}`));
    const after = await db.etaText.findUniqueOrThrow({ where: { id: t.id } });
    expect(after.body).toBe(t.body);
    expect(after.editedAt).toBeNull();
    expect(await edits()).toBe(0);
  });

  it('the store refuses too, so no caller can skip the checks', async () => {
    const { t } = await oneDraft();
    const ctx = await actAs(w.admin, w.slug);
    await expect(withOrg(ctx, (tx) => editEtaText(tx, ctx, t.id, 'Edited by the dispatcher.'))).rejects.toThrow(Refused);
    expect((await db.etaText.findUniqueOrThrow({ where: { id: t.id } })).body).toBe(t.body);
  });

  it('the unedited template text passes, so saving it unchanged is allowed', async () => {
    const { t } = await oneDraft();
    expect((await as(w.admin, editEta, { id: t.id, body: t.body })).redirected).toBeDefined();
  });
});
