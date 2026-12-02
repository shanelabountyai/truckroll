import { afterEach, describe, expect, it, vi } from 'vitest';
import { solveProblem, SolverUnavailable } from '@/lib/dispatch/solver-client';

// D-37: POST /solve answers 422 with a pin-conflict body when the pins can't all be kept. The client hands that body
// back (untrusted; the checker verifies it) instead of calling the solver unavailable. Any other 422 still is.
const problem = { version: 1 as const, date: '2026-11-16', techs: [], jobs: [] };
const reply = (status: number, body: unknown) => vi.fn(async () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }));

describe('solver client', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it('a 422 pin-conflict comes back as the body', async () => {
    const body = { error: 'pin-conflict', pins: [{ code: 'no-skill', jobId: 'J1', techId: 'T1' }], detail: 'pins can’t all be honoured' };
    vi.stubGlobal('fetch', reply(422, body));
    await expect(solveProblem(problem)).resolves.toEqual(body);
  });

  it('any other 422 (a refused request) is SolverUnavailable', async () => {
    vi.stubGlobal('fetch', reply(422, { detail: [{ msg: 'Extra inputs are not permitted' }] }));
    await expect(solveProblem(problem)).rejects.toBeInstanceOf(SolverUnavailable);
  });

  it('a 503 time-limit is SolverUnavailable', async () => {
    vi.stubGlobal('fetch', reply(503, { error: 'time-limit' }));
    await expect(solveProblem(problem)).rejects.toBeInstanceOf(SolverUnavailable);
  });

  // D-81: the deployed solver wants a bearer; the laptop and CI solver want none.
  const sentAuth = async () => {
    const f = reply(200, { ok: true });
    vi.stubGlobal('fetch', f);
    await solveProblem(problem);
    const init = (f.mock.calls[0] as unknown as [string, RequestInit])[1];
    return (init.headers as Record<string, string>).authorization;
  };

  it('SOLVER_TOKEN set: the request carries it as a bearer', async () => {
    vi.stubEnv('SOLVER_TOKEN', 'tok-0123456789abcdef');
    expect(await sentAuth()).toBe('Bearer tok-0123456789abcdef');
  });

  it('SOLVER_TOKEN unset or empty: no authorization header', async () => {
    vi.stubEnv('SOLVER_TOKEN', '');
    expect(await sentAuth()).toBeUndefined();
  });

  it('a 401 from a solver that wants a token is SolverUnavailable', async () => {
    vi.stubGlobal('fetch', reply(401, { error: 'unauthorized' }));
    await expect(solveProblem(problem)).rejects.toBeInstanceOf(SolverUnavailable);
  });
});
