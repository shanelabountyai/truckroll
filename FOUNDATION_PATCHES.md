# Foundation patches

Template-owned files this clone has changed, each excused by its diff hash (`foundation:drift` prints it). Each moves
upstream at the next template release and its line is then deleted.

- `src/proxy.ts` `be6c0174d550` — Truckroll D-82 (deploy prep, 2026-12-02): an added file, no template line changed, the same shape as Turnstile's D-46 patch. The path is on drift's owned list, but the template ships no `proxy.ts`; core's `src/core/demo-gate.ts` says the gate is "checked by the clone's proxy.ts", and the v1.7.0 changelog says a clone's "own exempt paths stay in its `proxy.ts`". It calls core's `gate` through `admit` in clone-owned `src/lib/demo-access.ts` (exempt: `/api/cron`, `/api/v1/**`). Propose upstream with Turnstile's: ship a template `proxy.ts` that reads the clone's exempt paths from a clone-owned file, or take `src/proxy.ts` off the owned list.
