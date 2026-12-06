import Link from 'next/link';
import { requireOrg } from '@/core/authz/guards';
import { ActionForm } from '@/core/ui/action-form';
import { NEXT_STATUS, reopenTarget, STATUS_LABEL, statusRecordedAt, type JobStatus } from '@/lib/dispatch/replan';
import { isDispatcher } from '@/lib/dispatch/roles';
import { readStop } from '@/lib/dispatch/tech-day';
import { isoDay } from '@/lib/dispatch/time';
import { C, btn } from '@/app/ui/theme';
import { reopenJob } from '../../actions';
import { PRIORITY_LOOK, clock, dayName, dayTitle, minutes, wall } from '../../look';
import { StatusBadge, StatusButtons } from '../../status-buttons';

// A11Y-7 (D-90): the title names the stop, its job and its day. requireOrg is the first await (FR-06); readStop 404s
// another technician's stop exactly as the page does (TR-05), so the title never names a stop the page wouldn't show.
export async function generateMetadata({ params }: { params: Promise<{ org: string; id: string }> }) {
  const ctx = await requireOrg((await params).org);
  const s = await readStop(ctx, (await params).id);
  return { title: dayTitle(`Stop ${s.seq}, job ${s.job.ref}`, isoDay(s.plan.date)) };
}

// One stop, phone-width, with its status buttons (Phase 3), drawn from docs/design/StopDetail.dc.html (gap design,
// D-63). Another technician's stop 404s exactly like a missing one (TR-05). Status buttons show only on a stop of the
// day's current plan (a stop of an older plan is history).
export default async function StopPage({ params }: { params: Promise<{ org: string; id: string }> }) {
  const ctx = await requireOrg((await params).org);
  const s = await readStop(ctx, (await params).id);
  const day = isoDay(s.plan.date);
  const dispatcher = isDispatcher(ctx.role);
  const back = dispatcher ? `/o/${ctx.slug}/dispatch?date=${day}` : `/o/${ctx.slug}/dispatch/my-day?date=${day}`;
  const status = s.job.status as JobStatus;
  const prio = PRIORITY_LOOK[s.job.priority] ?? PRIORITY_LOOK.standard!;
  const emergency = s.job.priority === 'emergency';
  // UX-S11 (D-99): the dispatcher's one step back. Dispatchers only, on a stop of the current plan with a step back, and
  // only while the action would accept it: not once a plan was saved after the status was recorded (D-104, D-108).
  const recorded = statusRecordedAt(s.job);
  const reopenTo = dispatcher && s.current && recorded && s.plan.createdAt <= recorded ? reopenTarget(status, s.job) : undefined;
  return (
    <main style={{ maxWidth: 480, margin: '0 auto', padding: 0, fontSize: 16 }}>
      <div style={{ background: C.card, color: C.ink, borderBottom: `1px solid ${C.cardEdge}`, padding: '4px 16px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
        <Link href={back} style={{ color: C.blue, fontWeight: 600, textDecoration: 'none', minHeight: 44, display: 'inline-flex', alignItems: 'center', gap: 6 }}>
          <span aria-hidden="true">←</span> {dispatcher ? 'Back to the board' : 'Back to my day'}
        </Link>
        <span style={{ fontSize: 14, color: C.text2 }}>{s.tech.name} · {dayName(day, true)}</span>
      </div>
      <div style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 14 }}>
        <section aria-labelledby="stop-title" style={{ background: C.card, border: `2px solid ${emergency ? C.red : C.blue}`, borderRadius: 14, padding: 16, display: 'flex', flexDirection: 'column', gap: 10 }}>
          <span style={{ alignSelf: 'flex-start', background: emergency ? C.red : C.blue, color: '#FFFFFF', borderRadius: 999, padding: '2px 10px', fontSize: 13, fontWeight: 700 }}>
            {emergency && <span aria-hidden="true">! </span>}{prio.label.toUpperCase()} · STOP {s.seq}
          </span>
          <h1 id="stop-title" style={{ margin: 0, fontSize: 22, display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '4px 10px' }}>
            <span>Job {s.job.ref} <span style={{ fontWeight: 600, color: C.text2, fontSize: 18 }}>· {s.job.skill}</span></span> <StatusBadge status={status} />
          </h1>
          <div>
            <div style={{ fontWeight: 600 }}>{s.job.customer}</div>
            <div style={{ color: C.text2 }}>{s.job.address}</div>
            {s.job.customerPhone && <a href={`tel:${s.job.customerPhone}`} style={{ display: 'inline-flex', alignItems: 'center', minHeight: 44, fontWeight: 600 }}>Call {s.job.customerPhone}</a>}
          </div>
          <dl style={{ margin: 0, display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 8, fontSize: 14 }}>
            <Fact label="Technician" value={`${s.tech.name}, stop ${s.seq}`} />
            <Fact label="Work" value={`${clock(s.start)}–${clock(s.end)}`} />
            <Fact label="Customer window" value={`${clock(s.job.windowStart)}–${clock(s.job.windowEnd)}`} />
            <Fact label="Arrive" value={clock(s.arrival)} />
            <Fact label="Wait before start" value={minutes(s.slackMin)} />
            <Fact label="Drive" value={minutes(s.driveMin)} />
            <Fact label="Estimate" value={minutes(s.job.durationMin)} />
          </dl>
          {s.job.statusNote && <p style={{ margin: 0, fontSize: 14 }}><strong>Note:</strong> {s.job.statusNote}</p>}
          {s.current ? (
            <>
              <StatusButtons slug={ctx.slug} jobId={s.job.id} jobRef={s.job.ref} status={status} back="stop" />
              {NEXT_STATUS[status].length > 0 && (
                <span style={{ fontSize: 13, color: C.text3 }}>Only the next allowed moves are shown.{NEXT_STATUS[status].includes('cant_complete') ? ' Can’t complete asks for a short note first.' : ''}</span>
              )}
            </>
          ) : (
            <p style={{ margin: 0, fontSize: 14 }}>This stop is from an earlier plan; open the day’s current plan to update it.</p>
          )}
          {reopenTo && (
            <ActionForm action={reopenJob.bind(null, ctx.slug)}>
              <input type="hidden" name="id" value={s.job.id} />
              <input type="hidden" name="back" value="stop" />
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center', borderTop: `1px solid ${C.ruleSoft}`, paddingTop: 10 }}>
                <button type="submit" style={btn.secondary} aria-label={`Reopen: back to ${STATUS_LABEL[reopenTo]} (job ${s.job.ref})`}>Reopen: back to {STATUS_LABEL[reopenTo]}</button>
                <span style={{ fontSize: 13, color: C.text2, flex: '1 1 200px' }}>Dispatcher only: undoes the last status, one step. Not offered once a plan was saved after it.</span>
              </div>
            </ActionForm>
          )}
        </section>
        <section aria-labelledby="recorded" style={{ background: C.card, border: `1px solid ${C.cardEdge}`, borderRadius: 12, padding: '14px 16px', display: 'flex', flexDirection: 'column', gap: 6 }}>
          <h2 id="recorded" style={{ margin: 0, fontSize: 17 }}>Recorded</h2>
          {([['En route', s.job.enRouteAt], ['On site', s.job.onSiteAt], [status === 'cant_complete' ? 'Can’t complete' : 'Done', s.job.doneAt]] as const).map(([what, at]) => (
            <div key={what} style={{ display: 'flex', justifyContent: 'space-between', gap: 8, fontSize: 14, borderTop: `1px solid ${C.ruleSoft}`, paddingTop: 6 }}>
              <span>{what}</span>
              <span style={{ fontWeight: 700 }}>{wall(at)}</span>
            </div>
          ))}
        </section>
      </div>
    </main>
  );
}

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt style={{ color: C.text3 }}>{label}</dt>
      <dd style={{ margin: 0, fontWeight: 700 }}>{value}</dd>
    </div>
  );
}
