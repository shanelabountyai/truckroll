import { describe, expect, it, vi } from 'vitest';
import { demoReset, demoResetOn } from '@/app/demo-reset';

// D-83: the nightly demo reset rides the daily /api/cron, and only when both flags are set. The seed it runs is the one
// tests/truckroll/seed-demo.test.ts drives against Postgres; here the seed is a stub, so no database is needed.
describe('the nightly demo reset', () => {
  it('runs only with DEMO_MODE=1 and TRUCKROLL_DEMO_RESET=1', () => {
    expect(demoResetOn({ DEMO_MODE: '1', TRUCKROLL_DEMO_RESET: '1' })).toBe(true);
    for (const e of [{}, { DEMO_MODE: '1' }, { TRUCKROLL_DEMO_RESET: '1' }, { DEMO_MODE: '1', TRUCKROLL_DEMO_RESET: 'true' }, { DEMO_MODE: '0', TRUCKROLL_DEMO_RESET: '1' }])
      expect(demoResetOn(e)).toBe(false);
  });

  it('off: the seed is never called', async () => {
    const seed = vi.fn(async () => ['x']);
    expect(await demoReset({ DEMO_MODE: '1' }, seed)).toMatchObject({ ran: false });
    expect(seed).not.toHaveBeenCalled();
  });

  it('on: runs the seed once and reports its lines', async () => {
    const seed = vi.fn(async () => ['acme: 6 technicians, 24 jobs a day']);
    expect(await demoReset({ DEMO_MODE: '1', TRUCKROLL_DEMO_RESET: '1' }, seed)).toEqual({ ran: true, lines: ['acme: 6 technicians, 24 jobs a day'] });
    expect(seed).toHaveBeenCalledTimes(1);
  });

  it('drops the demo member email the seed names, since the cron logs its answer', async () => {
    const seed = vi.fn(async () => ['acme: 6 technicians, 24 jobs a day: 2026-12-02 to plan (member@acme.demo.test is Muskogee One)']);
    expect(await demoReset({ DEMO_MODE: '1', TRUCKROLL_DEMO_RESET: '1' }, seed)).toEqual({ ran: true, lines: ['acme: 6 technicians, 24 jobs a day: 2026-12-02 to plan'] });
  });

  it('a failing seed is reported in the answer, not thrown past the other cron jobs', async () => {
    const seed = vi.fn(async () => {
      throw new Error('seed: the 2026-12-06 plan failed the checker (x)');
    });
    expect(await demoReset({ DEMO_MODE: '1', TRUCKROLL_DEMO_RESET: '1' }, seed)).toEqual({ ran: false, why: 'failed: seed: the 2026-12-06 plan failed the checker (x)' });
  });
});
