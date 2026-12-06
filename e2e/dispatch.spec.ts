import { execSync } from 'node:child_process';
import { expect, test } from '@playwright/test';
import pg from 'pg';

// Truckroll Phase 2–4 gates (PRD §7): a dispatcher plans the demo day; a technician sees only their own day (TR-05);
// the 10:40 emergency (TR-03); ETA texts sent only after approval (TR-06); the metrics page.
// Needs the solver service: CI starts it (`uvicorn app:app --port 7801` in solver/); locally run the same first.
// The day: the demo seed's "tomorrow" in America/Chicago (Acme's 24 jobs, unplanned). It used to be the fixed day
// 2026-11-16, which is now in the past, and a past day is read-only for plans, pins, re-plans and ETA texts (UX-S9,
// D-98, D-102). Tomorrow is never today, so a status tapped here (stamped with the real clock) never falls on the plan's
// day, exactly as on the fixed day; and design.spec.ts plans "today", so the two specs never share a day.
const chicago = (offsetDays: number) =>
  new Date(Date.parse(`${new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago' }).format(new Date())}T00:00:00Z`) + offsetDays * 86_400_000).toISOString().slice(0, 10);
const DAY = chicago(1);
const SOLVER = (process.env.SOLVER_URL || 'http://127.0.0.1:7801').replace(/\/+$/, '');
const db = new pg.Pool({ connectionString: process.env.DATABASE_URL_SYSTEM ?? process.env.DATABASE_URL, max: 1 });

test.describe.configure({ mode: 'serial' });
test.afterAll(() => db.end());
test.beforeAll(async () => {
  const health = await fetch(`${SOLVER}/health`).catch(() => null);
  expect(health?.ok, `solver not running at ${SOLVER}: start it with "cd solver && .venv/bin/uvicorn app:app --port 7801"`).toBe(true);
  await db.query('DELETE FROM "RateLimit"'); // the server sees every local run as one IP
  // Seeded as child processes, like e2e/demo.spec.ts (F-08).
  execSync('npm run seed:demo:test');
  execSync('npm run seed:dispatch:test');
});

async function demoSignIn(page: import('@playwright/test').Page, email: string) {
  await page.goto('/demo');
  await page.getByRole('button', { name: email }).click();
  await expect(page.getByRole('heading', { name: 'Your orgs' })).toBeVisible();
}

test('dispatcher pins a job and plans the demo day', async ({ page }) => {
  await demoSignIn(page, 'admin@acme.demo.test');
  await page.goto(`/o/acme/dispatch?date=${DAY}`);
  await expect(page.getByRole('heading', { name: `Dispatch · ${DAY}` })).toBeVisible();
  const jobs = page.getByRole('table', { name: 'Jobs' });
  await expect(jobs.locator('tbody tr')).toHaveCount(24);
  await expect(page.getByRole('table', { name: 'Technicians' }).locator('tbody tr')).toHaveCount(6);
  await expect(page.getByText('No plan saved for this day yet.')).toBeVisible();

  // Pin J02 (a Tahlequah-side job) to Tahlequah One.
  await page.getByLabel('Pin J02 to').selectOption({ label: 'Tahlequah One' });
  await page.getByRole('button', { name: 'Pin J02' }).click();
  await expect(page.getByRole('row', { name: 'Job J02' })).toContainText('Pinned to Tahlequah One');

  await page.getByRole('button', { name: 'Plan the day' }).click();
  await expect(page.getByRole('status')).toContainText('Plan saved: 24 stops, 0 unassigned', { timeout: 30_000 });
  await expect(page.getByLabel('Plan summary')).toContainText('0 unassigned');
  await expect(page.getByRole('region', { name: /^Route for / })).toHaveCount(6);
  // The pin held: J02 is on Tahlequah One's route and the jobs table says so.
  await expect(page.getByRole('table', { name: 'Stops for Tahlequah One' })).toContainText('J02');
  await expect(page.getByRole('row', { name: 'Job J02' })).toContainText(/Tahlequah One #\d+/);
  for (const row of await jobs.locator('tbody tr').all()) await expect(row).toContainText('scheduled');
});

test('a technician sees only their own day; another tech’s stop is a 404', async ({ page }) => {
  await demoSignIn(page, 'member@acme.demo.test');
  await page.goto(`/o/acme/dispatch/my-day?date=${DAY}`);
  const mine = page.getByRole('list', { name: 'Stops for Muskogee One' });
  await expect(mine.getByRole('listitem').first()).toBeVisible();
  const own = await db.query(
    `SELECT s.id FROM "PlanStop" s JOIN "Technician" t ON t.id = s."techId" JOIN "Org" o ON o.id = s."orgId"
     WHERE o.slug = 'acme' AND s."planId" = (SELECT id FROM "DispatchPlan" p WHERE p."orgId" = o.id ORDER BY "createdAt" DESC LIMIT 1)
     ORDER BY (t.name = 'Muskogee One') DESC, s.seq`,
  );
  const ownCount = (await db.query(`SELECT count(*)::int AS n FROM "PlanStop" s JOIN "Technician" t ON t.id = s."techId" WHERE t.name = 'Muskogee One' AND s."planId" = (SELECT "planId" FROM "PlanStop" WHERE id = $1)`, [own.rows[0].id])).rows[0].n;
  await expect(mine.getByRole('listitem')).toHaveCount(ownCount);

  await mine.getByRole('link').first().click();
  await expect(page.getByText('Muskogee One, stop 1')).toBeVisible();
  await expect(page.getByRole('button', { name: /^Reopen/ })).toHaveCount(0); // UX-S11 (D-99): no technician undo

  const theirs = await db.query(
    `SELECT s.id FROM "PlanStop" s JOIN "Technician" t ON t.id = s."techId" WHERE t.name <> 'Muskogee One' AND s."planId" = (SELECT "planId" FROM "PlanStop" WHERE id = $1) LIMIT 1`,
    [own.rows[0].id],
  );
  const res = await page.goto(`/o/acme/dispatch/stops/${theirs.rows[0].id}`);
  expect(res!.status()).toBe(404);
  const missing = await page.goto('/o/acme/dispatch/stops/00000000-0000-4000-8000-000000000000');
  expect(missing!.status()).toBe(404);
});

// ---------- Truckroll Phase 3 gate (PRD §7): the emergency at 10:40 lands with pins intact; TR-03 ----------

const AS_OF = 10 * 60 + 40;
type StopRow = { id: string; job: string; tech: string; seq: number; arrival: number; start: number; end: number };

/** The current plan's stops for Acme on the demo day, by job number. */
async function currentStops(): Promise<Map<string, StopRow>> {
  const { rows } = await db.query<StopRow>(
    `SELECT s.id, j.ref AS job, t.name AS tech, s.seq, s.arrival, s.start, s."end" FROM "PlanStop" s
       JOIN "Job" j ON j.id = s."jobId" JOIN "Technician" t ON t.id = s."techId"
      WHERE s."planId" = (SELECT p.id FROM "DispatchPlan" p JOIN "Org" o ON o.id = p."orgId" WHERE o.slug = 'acme' AND p.date = $1 ORDER BY p."createdAt" DESC, p.id DESC LIMIT 1)`,
    [DAY],
  );
  return new Map(rows.map((r) => [r.job, r]));
}

test('a technician works their day at phone width', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await demoSignIn(page, 'member@acme.demo.test');
  await page.goto(`/o/acme/dispatch/my-day?date=${DAY}`);
  const mine = page.getByRole('list', { name: 'Stops for Muskogee One' });
  await expect(mine.getByRole('listitem').first()).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);

  // Stops of Muskogee One that started by 10:40 on the plan: on site where 10:40 falls inside the stop, done before.
  const stops = [...(await currentStops()).values()].filter((s) => s.tech === 'Muskogee One').sort((a, b) => a.seq - b.seq);
  const started = stops.filter((s) => s.start <= AS_OF);
  expect(started.length).toBeGreaterThan(0);
  for (const s of started) {
    const card = mine.getByRole('listitem').filter({ hasText: s.job });
    await card.getByRole('button', { name: `On site: job ${s.job}` }).click();
    await expect(card).toContainText('on site');
    if (s.end <= AS_OF) {
      await card.getByRole('button', { name: `Done: job ${s.job}` }).click();
      await expect(card).toContainText('done');
    }
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test('the emergency at 10:40 lands with pins and started work intact (TR-03)', async ({ page }) => {
  await demoSignIn(page, 'admin@acme.demo.test');
  const base = await currentStops();

  // UX-M2 (D-97): with the other technicians' morning stops still unmarked, a 10:40 re-plan is refused and names them;
  // nothing is saved. "Re-plan them anyway" is there to go on regardless (vitest covers that path).
  const unmarked = [...base.values()].filter((s) => s.tech !== 'Muskogee One' && s.start < AS_OF).map((s) => s.job);
  expect(unmarked.length).toBeGreaterThan(0);
  await page.goto(`/o/acme/dispatch?date=${DAY}`);
  const replanForm = page.getByRole('region', { name: 'Re-plan' });
  await replanForm.getByLabel('Re-plan from', { exact: true }).fill('10:40');
  await expect(replanForm.getByLabel('Re-plan them anyway', { exact: true })).not.toBeChecked();
  await replanForm.getByRole('button', { name: 'Re-plan', exact: true }).click();
  const refusal = replanForm.getByRole('alert');
  await expect(refusal).toContainText('were due to start before 10:40 and nobody marked them');
  for (const job of unmarked) await expect(refusal).toContainText(job);
  await expect(refusal).toContainText('Re-plan them anyway');
  const plansNow = await db.query(`SELECT count(*)::int AS n FROM "DispatchPlan" p JOIN "Org" o ON o.id = p."orgId" WHERE o.slug = 'acme' AND p.date = $1`, [DAY]);
  expect(plansNow.rows[0].n).toBe(1);

  // The dispatcher records the rest of the work started by 10:40 from the stop pages (other techs have no login here).
  for (const s of [...base.values()].sort((a, b) => a.tech.localeCompare(b.tech) || a.seq - b.seq)) {
    if (s.tech === 'Muskogee One' || s.start > AS_OF) continue;
    await page.goto(`/o/acme/dispatch/stops/${s.id}`);
    await page.getByRole('button', { name: `On site: job ${s.job}` }).click();
    await expect(page.getByRole('heading', { name: new RegExp(`Job ${s.job}`) })).toContainText('on site');
    if (s.end <= AS_OF) {
      await page.getByRole('button', { name: `Done: job ${s.job}` }).click();
      await expect(page.getByRole('heading', { name: new RegExp(`Job ${s.job}`) })).toContainText('done');
    }
    // UX-S11 (D-99): the dispatcher is offered Reopen on a stop just marked (no plan saved since).
    await expect(page.getByRole('button', { name: `Reopen: back to on site (job ${s.job})` }).or(page.getByRole('button', { name: `Reopen: back to scheduled (job ${s.job})` }))).toBeVisible();
  }
  const startedJobs = [...base.values()].filter((s) => s.start <= AS_OF).map((s) => s.job);

  // A position pin on work that hasn't started: Tahlequah One's last stop stays its stop #N.
  const q1 = [...base.values()].filter((s) => s.tech === 'Tahlequah One').sort((a, b) => a.seq - b.seq);
  const pinned = q1[q1.length - 1]!;
  expect(pinned.start).toBeGreaterThan(AS_OF);
  await page.goto(`/o/acme/dispatch?date=${DAY}`);
  await page.getByLabel(`Pin ${pinned.job} to`).selectOption({ label: 'Tahlequah One' });
  await page.getByLabel(`Position for ${pinned.job}`).fill(String(pinned.seq));
  await page.getByRole('button', { name: `Pin ${pinned.job}`, exact: true }).click();
  await expect(page.getByRole('row', { name: `Job ${pinned.job}` })).toContainText(`Pinned to Tahlequah One at #${pinned.seq}`);
  // Work has started, so the board offers a re-plan instead of Plan the day.
  await expect(page.getByRole('button', { name: 'Plan the day' })).toHaveCount(0);

  // 10:40: a no-heat call. Emergency insert = add the job and re-plan from 10:40.
  await page.locator('summary', { hasText: 'Emergency insert' }).click();
  await page.getByLabel('Emergency re-plan time').fill('10:40');
  await page.getByLabel('Emergency window end').fill('12:40');
  await page.getByLabel('Emergency job number').fill('E1040');
  await page.getByLabel('Emergency customer').fill('Customer E-1040');
  await page.getByLabel('Emergency address').fill('1040 Example Rd, Synthetic OK');
  await page.getByLabel('Emergency latitude').fill('35.765');
  await page.getByLabel('Emergency longitude').fill('-95.345');
  await page.getByRole('button', { name: 'Add emergency and re-plan' }).click();
  await expect(page.getByRole('status')).toContainText('Re-plan saved as of 10:40', { timeout: 30_000 });
  await expect(page.getByLabel('Plan summary')).toContainText('Re-plan as of 10:40');
  await expect(page.getByLabel('Unplaced emergencies')).toHaveCount(0);

  // The emergency is on a route.
  const after = await currentStops();
  const e = after.get('E1040');
  expect(e, 'E1040 is routed').toBeDefined();
  await expect(page.getByRole('row', { name: 'Job E1040' })).toContainText(`${e!.tech} #${e!.seq}`);
  await expect(page.getByRole('table', { name: `Stops for ${e!.tech}` })).toContainText('E1040');
  // Pins intact: J02 (pinned in Phase 2's test) and the position pin.
  expect(after.get('J02')!.tech).toBe('Tahlequah One');
  expect([after.get(pinned.job)!.tech, after.get(pinned.job)!.seq]).toEqual(['Tahlequah One', pinned.seq]);
  await expect(page.getByRole('row', { name: `Job ${pinned.job}` })).toContainText(`Tahlequah One #${pinned.seq}`);
  // Started work intact (TR-03): same tech, same times, ahead of new work, status unchanged.
  for (const job of startedJobs) {
    const [b, a] = [base.get(job)!, after.get(job)!];
    expect({ job, tech: a.tech, arrival: a.arrival, start: a.start, end: a.end }).toEqual({ job, tech: b.tech, arrival: b.arrival, start: b.start, end: b.end });
    await expect(page.getByRole('row', { name: `Job ${job}` })).toContainText(/on site|done/);
  }
  for (const s of after.values()) {
    if (startedJobs.includes(s.job)) continue;
    const startedOnTech = startedJobs.filter((j) => after.get(j)!.tech === s.tech).length;
    expect(s.seq, `${s.job} comes after ${s.tech}'s started work`).toBeGreaterThan(startedOnTech);
  }

});

test('the technician’s phone shows the re-planned day', async ({ page }) => {
  const after = await currentStops();
  await page.setViewportSize({ width: 390, height: 844 });
  await demoSignIn(page, 'member@acme.demo.test');
  await page.goto(`/o/acme/dispatch/my-day?date=${DAY}`);
  const mine = page.getByRole('list', { name: 'Stops for Muskogee One' });
  await expect(mine.getByRole('listitem')).toHaveCount([...after.values()].filter((s) => s.tech === 'Muskogee One').length);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

// ---------- Truckroll Phase 4 (PRD §7): ETA texts with dispatcher approval (TR-06), metrics page ----------

test('the dispatcher drafts, edits and approves ETA texts; only approved texts are sent (TR-06)', async ({ page }) => {
  await demoSignIn(page, 'admin@acme.demo.test');
  const before = (await db.query(`SELECT count(*)::int AS n FROM "CapturedMessage" WHERE subject = 'sms'`)).rows[0].n as number;
  await page.goto(`/o/acme/dispatch?date=${DAY}`);
  const panel = page.getByRole('region', { name: 'ETA texts' });
  await expect(panel).toContainText('No AI key is set'); // CI has no key: the template path, no model call
  await panel.getByRole('button', { name: 'Draft ETA texts' }).click();
  await expect(panel.getByRole('status')).toContainText('ready for review. Nothing has been sent.', { timeout: 30_000 });
  const drafts = panel.getByRole('list', { name: 'ETA drafts' }).getByRole('listitem');
  const n = await drafts.count();
  expect(n).toBeGreaterThan(0);
  // Drafting sent nothing.
  expect((await db.query(`SELECT count(*)::int AS n FROM "CapturedMessage" WHERE subject = 'sms'`)).rows[0].n).toBe(before);

  // The emergency added from the board has no phone: its draft can't be sent.
  const emergency = panel.getByRole('listitem', { name: 'ETA draft E1040' });
  await expect(emergency).toContainText('no phone number');
  await expect(emergency.getByRole('button', { name: 'Approve and send E1040' })).toHaveCount(0);
  // UX-S6 (D-89): the draft links to the job page where the phone can be added.
  await expect(emergency.getByRole('link', { name: 'Add a phone number for E1040' })).toHaveAttribute('href', /\/o\/acme\/dispatch\/jobs\/[0-9a-f-]{36}\?from=eta$/);

  // Edit one draft, then approve and send just that one.
  const first = drafts.filter({ hasNot: page.getByText('no phone number') }).first();
  const ref = ((await first.getAttribute('aria-label')) ?? '').replace('ETA draft ', '');
  await first.locator('summary', { hasText: 'Edit' }).click();
  const original = (await first.getByLabel(`ETA text for ${ref}`, { exact: true }).textContent())!;
  // UX-S5 (D-88): an edit runs the D-51 checks. One that drops the arrival time and the technician is refused and
  // nothing changes; the box says beforehand what to keep.
  await expect(first).toContainText('An edit that breaks these isn’t saved.');
  await first.getByLabel(`Edit ETA text for ${ref}`).fill(`Hi from Acme! Your technician is on the way for job ${ref}.`);
  await first.getByRole('button', { name: `Save ETA text for ${ref}` }).click();
  await expect(first.getByRole('alert')).toContainText(`The edited ETA text for job ${ref} wasn’t saved (missing the arrival time`);
  await expect(first.getByLabel(`ETA text for ${ref}`, { exact: true })).toHaveText(original);
  // An edit that keeps the times and the technician is saved.
  await first.getByLabel(`Edit ETA text for ${ref}`).fill(original.replace('Reply to this message if you need to reschedule.', `Your technician is on the way for job ${ref}.`));
  await first.getByRole('button', { name: `Save ETA text for ${ref}` }).click();
  await expect(panel.getByLabel(`ETA text for ${ref}`, { exact: true })).toContainText(`Your technician is on the way for job ${ref}.`);
  await panel.getByRole('button', { name: `Approve and send ${ref}` }).click();
  await expect(panel.getByRole('status')).toContainText('1 ETA text approved and sent');
  await expect(panel.getByRole('listitem', { name: `Sent ETA ${ref}` })).toContainText('approved by admin@acme.demo.test');

  // Then the rest that have a phone.
  await panel.getByRole('button', { name: /^Approve and send all \d+$/ }).click();
  await expect(panel.getByRole('status')).toContainText(`${n - 2} ETA texts approved and sent`);
  await expect(panel.getByRole('listitem', { name: 'ETA draft E1040' })).toBeVisible(); // still a draft

  // TR-06 in the database: every sent text has its dispatcher approval for exactly that body, before it was sent.
  const { rows } = await db.query(
    `SELECT e.id, e.body, e."capturedMessageId", m.body AS sent_body,
            (SELECT count(*)::int FROM "AuditEvent" a WHERE a.action = 'dispatch.eta_approved' AND a."targetId" = e.id::text
               AND a."data"->>'bodySha256' = encode(sha256(convert_to(e.body, 'UTF8')), 'hex')) AS approvals
       FROM "EtaText" e JOIN "Org" o ON o.id = e."orgId" LEFT JOIN "CapturedMessage" m ON m.id = e."capturedMessageId"
      WHERE o.slug = 'acme' AND e.status = 'sent'`,
  );
  expect(rows).toHaveLength(n - 1);
  for (const r of rows) expect([r.approvals > 0, r.sent_body === r.body]).toEqual([true, true]);
  expect((await db.query(`SELECT count(*)::int AS n FROM "CapturedMessage" WHERE subject = 'sms'`)).rows[0].n).toBe(before + n - 1);
});

test('the metrics page shows the day’s plans and plan vs actual', async ({ page }) => {
  await demoSignIn(page, 'admin@acme.demo.test');
  await page.goto(`/o/acme/dispatch?date=${DAY}`);
  await page.getByRole('link', { name: `Metrics for ${DAY}` }).click();
  await expect(page.getByRole('heading', { name: `Metrics · ${DAY}` })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Current plan' })).toContainText('re-plan as of 10:40');
  await expect(page.getByLabel('ETA texts')).toContainText('sent');
  const history = page.getByRole('table', { name: 'Plan history' }).locator('tbody tr');
  await expect(history).toHaveCount(2); // Plan the day, then the 10:40 re-plan
  await expect(page.getByLabel('Started')).toContainText('of');
  await expect(page.getByRole('table', { name: 'Stops, plan vs actual' }).locator('tbody tr').first()).toBeVisible();

  // The seeded finished day (yesterday in America/Chicago, unless that is the fixed day): plan vs actual for every stop.
  const yesterday = new Date(Date.parse(`${new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago' }).format(new Date())}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
  if (yesterday !== DAY) {
    await page.goto(`/o/acme/dispatch/metrics?date=${yesterday}`);
    await expect(page.getByLabel('Done')).toContainText('23');
    await expect(page.getByLabel('Arrived in window')).toContainText('%');
    await expect(page.getByRole('table', { name: 'Stops, plan vs actual' }).locator('tbody tr')).toHaveCount(24);
  }
});

// UX-S9 (D-98): the seeded finished day (yesterday) is read-only on the board except statuses; the board says why.
test('a finished day’s board offers no plan, re-plan, pin, new job or ETA buttons', async ({ page }) => {
  const yesterday = chicago(-1);
  await demoSignIn(page, 'admin@acme.demo.test');
  await page.goto(`/o/acme/dispatch?date=${yesterday}`);
  await expect(page.getByLabel('Finished day')).toContainText('This day is over.');
  for (const name of ['Plan the day', 'Plan the day again', 'Re-plan', 'Add emergency and re-plan', 'Add job', 'Draft ETA texts', 'Draft ETA texts again']) await expect(page.getByRole('button', { name, exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /^Pin J/ })).toHaveCount(0);
  await expect(page.getByRole('link', { name: /^View phone for J/ }).first()).toBeVisible();
  // The stop page still opens; Reopen is not offered there, because the seeded plan was saved after the seeded times
  // (D-104, D-108): the action would refuse it.
  await page.getByRole('region', { name: /^Route for / }).first().getByRole('link').first().click();
  await expect(page.getByRole('heading', { name: /^Job J\d+/ })).toBeVisible();
  await expect(page.getByRole('button', { name: /^Reopen: back to / })).toHaveCount(0);
});

test('a technician can’t open the metrics page or approve texts', async ({ page }) => {
  await demoSignIn(page, 'member@acme.demo.test');
  await page.goto(`/o/acme/dispatch/metrics?date=${DAY}`);
  await expect(page).toHaveURL(new RegExp(`/o/acme/dispatch/my-day\\?date=${DAY}$`));
  await page.goto(`/o/acme/dispatch?date=${DAY}`);
  await expect(page).toHaveURL(new RegExp(`/o/acme/dispatch/my-day\\?date=${DAY}$`));
});
