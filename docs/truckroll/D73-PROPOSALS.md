# D-73 leftovers: proposals (nothing here is built)

Written 2026-12-04 by the unattended D-73 leftovers run (branch `design/leftovers`, D-88 onward). D-73 left these
design-pass review findings (PR #8) unfixed because each changes a business rule or the seed. Each section gives the
problem, two or three options and a recommendation. **Nothing in this file is built.** Shane decides; the next session
records his answer as a `D-` row in `docs/truckroll/DECISIONS.md` before building it.

The live gate is Mon 2026-12-07. Every recommendation below is meant for **after** the gate unless it says otherwise;
none of them touches the deploy path (`docs/DEPLOY.md`, `vercel.json`, `scripts/vercel-ignore.sh`, `src/proxy.ts`,
`src/lib/demo-access.ts`, the cron demo reset, `src/lib/dispatch/demo-seed.ts`, env handling, migrations) except DF-1,
which is why DF-1 waits.

## UX-M2: a re-plan treats unmarked stops as not started (D-40)

**Problem.** With no GPS, a re-plan reads where each technician is from the statuses (D-40). A stop nobody marked counts
as not started and is re-planned like any open job, so a 10:40 re-plan on a day where the techs worked all morning but
tapped nothing moves the morning's jobs into the afternoon or drops them to Not placed. The design pass only changed the
copy (the board tells you to mark started stops first, DR-13).

**Options.**
- (a) **Keep D-40, warn harder.** Before a re-plan, if any stop planned to *start* before the re-plan time is still
  `scheduled`, refuse with a message naming those stops ("J03, J07 were due to start before 10:40 and nobody marked
  them. Mark them, or tick 'Re-plan them anyway'."), with an explicit checkbox to go on. No engine change.
- (b) **Assume the plan was followed.** Treat an unmarked stop whose planned end is before `asOf` as done, and one
  in progress at `asOf` as on site, in `techStart` (`replan.ts`). A new input to the re-plan's state (not a stored
  status), so a job is never marked done that nobody marked. Changes D-40, the TR-03 scenarios and the fixtures that
  cover re-plan starts.
- (c) **Ask per stop.** The re-plan form lists the unmarked past stops with a "started / not started" choice each,
  and the answers are saved as statuses (with the dispatcher as the actor) before the re-plan runs.

**Recommendation: (a).** It keeps D-40's rule that every status the re-plan reads is one somebody set, needs no engine
or fixture change, and turns the silent loss into a refusal with the list of stops in front of the dispatcher. (b) is
the most convenient but writes the plan's guess into the day's history; (c) is the most accurate but is a second form
inside the 10:40 emergency path. Size: one check in `replan` in `actions.ts`, one checkbox, tests in
`tests/truckroll/dispatch-actions.test.ts` and `e2e/dispatch.spec.ts`.

## UX-S9: past days stay editable

**Problem.** The board for any past date still offers Plan the day, Add a job, pins, Re-plan from, Emergency insert,
status changes and ETA drafts. A dispatcher who opens yesterday by mistake can change history, and the metrics for a
finished day (plan vs actual) then move.

**Options.**
- (a) **Read-only past days.** Every dispatch write refuses when the job's or plan's day is before today in
  America/Chicago (`todayIn()`), with one helper used by every action; the board hides the forms on past days and
  says why. Status changes too.
- (b) **Read-only except statuses.** As (a), but a dispatcher may still set a status on yesterday's stops, so a
  forgotten "done" can be recorded after the fact (the recorded time is then the time of the tap, which the stop
  page already shows).
- (c) **Leave it editable, warn.** A banner on past days ("You are changing a finished day; the metrics will change")
  and nothing refused.

**Recommendation: (b).** Plans, jobs, pins and texts for a finished day have no reason to change, and refusing them
protects the metrics; a late "done" is the one edit an office really makes the next morning. The demo seed keeps
working: it writes through the database, not the actions, and its "yesterday" is already finished. Size: one guard
in `actions.ts` (and `eta-store.ts` for drafts), board copy, tests for each refused action.

## UX-S11: no undo on a status tap (D-44)

**Problem.** D-44 allows only forward moves (scheduled → en route → on site → done or can't complete) and has no
undo; a technician who taps "Done" on the wrong job has to call the office, and the dispatcher can only re-plan around
it. On a phone with 64 px buttons, a mistaken tap is likely.

**Options.**
- (a) **A short undo for the technician.** After a status tap, the page offers "Undo" for that one move for a fixed
  number of minutes (the number is Shane's to set; none is proposed here). Undo is a new move back to the previous
  status, audited as `dispatch.job_status` with `undo: true`, clears the time it set, and is refused once anything
  later happened (another status on that tech, a re-plan, an ETA text sent).
- (b) **A dispatcher-only "Reopen".** The dispatcher may move a job back one step (done → on site, on site → en route,
  en route → scheduled, can't complete → on site), audited, refused once a later plan exists. No time limit; the
  technician still calls the office.
- (c) **Keep D-44.** No undo; document the call-the-office path in DEMO.md.

**Recommendation: (b) first, (a) later if pilots ask.** A reopen by the dispatcher is one new move in `NEXT_STATUS` for
one role, with D-44's audit, and keeps every status the re-plan reads one a person chose. A technician's undo needs a
time limit and a clock rule, which is a product call (and a number) this run should not invent. Size: `NEXT_STATUS` /
a `REOPEN` table in `replan.ts`, the action, the stop page button for dispatchers, `tests/truckroll/job-status.test.ts`.

## DF-1: the seeded days show no unplaced, pinned or texted states

**Problem.** The demo seed's rolling days (D-58) have every job placed, no pins and no ETA texts, so a visitor sees
the Not placed list, the pin badges and the ETA card only after following the DEMO.md script. The design review
wanted those states visible on arrival.

**Constraint.** The seed (`src/lib/dispatch/demo-seed.ts` and its fixtures) is what the nightly `/api/cron` demo reset
runs on the deployed demo (D-83). Changing it before Mon 2026-12-07 changes what the live gate shows. **No seed change
before the gate.**

**Options.**
- (a) **Seed the states into "today".** After the gate, the seed adds to today's day: one pinned job (with a position),
  one job no tech can reach in its window (so it is unplaced with a reason), and a saved plan with template ETA drafts
  for half the stops (drafted, not sent: sending needs a dispatcher's approval event, TR-06). The e2e that plans
  "today" from scratch (`design.spec.ts`, `dispatch.spec.ts`) then needs a fixture day of its own.
- (b) **A second demo shop for the states.** Leave Acme's days as they are (the e2e and DEMO.md stops depend on them)
  and seed Globex's today with the pinned, unplaced and drafted states.
- (c) **Leave the seed; improve the script.** DEMO.md gets a "two-minute tour" that creates each state in three clicks.

**Recommendation: (b), after the gate.** It shows the states on arrival without moving any stop of DEMO.md or any
e2e that plans Acme's "today", and the reset keeps working because it is the same seed function with one more shop
block. (a) is the closest to the review's ask but rewrites what the e2e and DEMO.md stand on. Size: Globex's block in
`demo-seed.ts`, a fixture, `tests/truckroll/seed-demo.test.ts` and `demo-reset.test.ts`, DEMO.md.

## Template-owned (listed for a saas-foundation release, not touched here)

| Finding | Where | What the release needs |
|---|---|---|
| UX-M4 / A11Y-11: a refused form clears its fields | `src/core/ui/action-form.tsx` (React form actions reset an uncontrolled form after the action returns) | `ActionForm` keeps the submitted `FormData` on a refusal and re-fills the fields (or renders the form with the submitted values as `defaultValue`s keyed by the attempt), and moves focus to the refusal message. Affects every clone's forms, so it is a template change, tested in the template's own e2e. Truckroll's ETA edit (UX-S5, D-88) is the clearest case: a refused edit loses the dispatcher's text |
| UX-S14: `/onboarding` markup | `src/app/onboarding/**` | a render hook or slot so a clone can lay out "Your orgs" in its own look without editing the page |
| UX-S15 / A11Y-12: Members page "Leave org" | `src/app/o/[org]/settings/members/**` | the "Leave org" control needs a confirmation step and an accessible name that says which org; a template change to the members page |
| `/demo` grouped layout (D-64, DF-18) | `src/app/(public)/demo/**` | a `/demo` render hook so `DemoEntry.dc.html`'s shop-and-role grouping can be built in the clone |
