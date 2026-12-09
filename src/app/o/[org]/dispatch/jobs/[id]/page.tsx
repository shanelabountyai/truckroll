import Link from 'next/link';
import { notFound } from 'next/navigation';
import { inOrg, requireOrg } from '@/core/authz/guards';
import { withOrg } from '@/core/db/rls';
import { ActionForm } from '@/core/ui/action-form';
import type { JobStatus } from '@/lib/dispatch/replan';
import { isDispatcher } from '@/lib/dispatch/roles';
import { PAST_DAY_RULE, isPastDay } from '@/lib/dispatch/past-days';
import { isoDay } from '@/lib/dispatch/time';
import { C, btn, field, input } from '@/app/ui/theme';
import { editJobPhone } from '../../actions';
import { PriorityTag, StatusBadge, clock, dayName, dayTitle } from '../../look';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The job a dispatcher may edit: notFound for a technician, a malformed or missing id, and another org's job alike. */
async function readJob(ctx: Awaited<ReturnType<typeof requireOrg>>, id: string) {
  if (!isDispatcher(ctx.role) || !UUID.test(id)) notFound();
  const job = await withOrg(ctx, (tx) => tx.job.findFirst({ where: { ...inOrg(ctx), id } }), { atomic: false });
  if (!job) notFound();
  return job;
}

// A11Y-7 (D-90): the title names the job and its day. requireOrg is the first await (FR-06); readJob 404s exactly as
// the page does, so the title never names a job the page wouldn't show.
export async function generateMetadata({ params }: { params: Promise<{ org: string; id: string }> }) {
  const ctx = await requireOrg((await params).org);
  const job = await readJob(ctx, (await params).id);
  return { title: dayTitle(`Job ${job.ref}, customer phone`, isoDay(job.date)) };
}

// UX-S6 (D-73 leftover, D-89): one job, for the dispatcher, with the one field that can change after the job exists:
// the customer's phone, so an ETA draft without one can be sent. Same look as the stop page (StopDetail.dc.html).
// A technician, a missing id and another org's job all get the same 404.
export default async function JobPage({ params, searchParams }: { params: Promise<{ org: string; id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const ctx = await requireOrg((await params).org);
  const job = await readJob(ctx, (await params).id);
  const back = (await searchParams).from === 'eta' ? 'eta' : 'jobs';
  const day = isoDay(job.date);
  const boardHref = `/o/${ctx.slug}/dispatch?date=${day}#${back}`;
  const past = isPastDay(day); // UX-S9 (D-98): a finished day's job is shown, not edited
  return (
    <main style={{ maxWidth: 480, margin: '0 auto', padding: 0, fontSize: 16 }}>
      <div style={{ background: C.card, color: C.ink, borderBottom: `1px solid ${C.cardEdge}`, padding: '4px 16px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
        <Link href={boardHref} style={{ color: C.blue, fontWeight: 600, textDecoration: 'none', minHeight: 44, display: 'inline-flex', alignItems: 'center', gap: 6 }}>
          <span aria-hidden="true">←</span> Back to the board
        </Link>
        <span style={{ fontSize: 14, color: C.text2 }}>{dayName(day, true)}</span>
      </div>
      <div style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 14 }}>
        <section aria-labelledby="job-title" style={{ background: C.card, border: `1px solid ${C.cardEdge}`, borderRadius: 14, padding: 16, display: 'flex', flexDirection: 'column', gap: 10 }}>
          <h1 id="job-title" style={{ margin: 0, fontSize: 22, display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '4px 10px' }}>
            <span>Job {job.ref} <span style={{ fontWeight: 600, color: C.text2, fontSize: 18 }}>· {job.skill}</span></span> <StatusBadge status={job.status as JobStatus} />
          </h1>
          <div>
            <div style={{ fontWeight: 600 }}>{job.customer}</div>
            <div style={{ color: C.text2 }}>{job.address}</div>
          </div>
          <div style={{ fontSize: 14, display: 'flex', flexWrap: 'wrap', gap: '4px 16px' }}>
            <span>Window {clock(job.windowStart)}–{clock(job.windowEnd)}</span>
            <span>{job.durationMin} min</span>
            <PriorityTag priority={job.priority} />
          </div>
        </section>
        <section aria-labelledby="phone-h" style={{ background: C.card, border: `1px solid ${C.cardEdge}`, borderRadius: 12, padding: '14px 16px', display: 'flex', flexDirection: 'column', gap: 8 }}>
          <h2 id="phone-h" style={{ margin: 0, fontSize: 17 }}>Customer phone</h2>
          {past ? (
            <p style={{ margin: 0, fontSize: 14, color: C.text2 }}>
              {job.customerPhone ? `${job.customerPhone}.` : 'No phone number.'} This day is over. {PAST_DAY_RULE}
            </p>
          ) : (
          <>
          <p style={{ margin: 0, fontSize: 14, color: C.text2 }}>
            {job.customerPhone ? `Now: ${job.customerPhone}.` : 'No phone number yet, so this job’s ETA text can’t be sent.'} Unsent ETA drafts for this job take the number you save; texts already sent keep theirs. Leave it empty to remove the number.
          </p>
          <ActionForm action={editJobPhone.bind(null, ctx.slug)}>
            <input type="hidden" name="id" value={job.id} />
            <input type="hidden" name="back" value={back} />
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'flex-end' }}>
              <label style={{ ...field, flex: '1 1 200px' }}>
                Phone <input name="customerPhone" type="tel" maxLength={32} autoComplete="off" defaultValue={job.customerPhone ?? ''} style={{ ...input, fontSize: 16 }} />
              </label>
              <button type="submit" style={btn.primary}>Save phone</button>
            </div>
          </ActionForm>
          </>
          )}
        </section>
      </div>
    </main>
  );
}
