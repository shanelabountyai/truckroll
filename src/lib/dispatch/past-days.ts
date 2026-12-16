import { Refused } from '@/core/errors';
import { todayIn } from './time';

// UX-S9 (D-98): a day before today in America/Chicago (D-27) is finished, so its plans, jobs, pins, re-plans, emergency
// inserts and ETA drafts and texts are read-only. Status changes stay allowed (a forgotten "done" is recorded the next
// morning), so setJobStatus and reopenJob never call this. One guard, used by actions.ts and eta-store.ts.

/** True when `day` (YYYY-MM-DD) is before today in the shop's time zone. */
export const isPastDay = (day: string, today: string = todayIn()): boolean => day < today;

/** The board's and the refusals' one sentence on why a past day can't change. */
export const PAST_DAY_RULE = 'Plans, jobs, pins and ETA texts of a finished day are read-only, so its metrics stay as they were; a stop’s status can still be recorded from its stop page.';

/** Throws Refused when `day` is a past day. Call it after the row lookup, so another org's id is notFound first. */
export function refusePastDay(day: string, today: string = todayIn()): void {
  if (isPastDay(day, today)) throw new Refused(`${day} is over. ${PAST_DAY_RULE} Nothing was changed.`);
}
