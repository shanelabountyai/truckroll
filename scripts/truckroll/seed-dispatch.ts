import { pathToFileURL } from 'node:url';
import { db } from '@/core/db'; // refuses a cloud database unless deployed or ALLOW_CLOUD_DB=1 (INV-18)
import { seedDispatch } from '@/lib/dispatch/demo-seed';

// `npm run seed:dispatch` (after seed:demo): the Truckroll demo seed. The seed itself moved to
// src/lib/dispatch/demo-seed.ts unchanged (D-83) so the nightly demo reset in /api/cron can run the same code.
export { demoCustomer, demoPhone, seedDispatch } from '@/lib/dispatch/demo-seed';

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  for (const line of await seedDispatch()) console.log(line);
  await db.$disconnect();
}
