/*
 * Deletes every browser-scoped (demo) profile edit: profile_edits and coach_stints rows with a demo_scope.
 * Run after testing Edit profile by hand or with screenshots (`npm run db:clear-demo-edits`), so no edit
 * typed into a real coach's demo profile stays in the database. A claimed coach's own edits (demo_scope
 * null) are left alone. `npm run db:seed` also clears them (truncating people cascades).
 */
import { isNotNull } from "drizzle-orm";
import { db, pool, schema } from "../src/db";

async function main() {
  const stints = await db.delete(schema.coachStints).where(isNotNull(schema.coachStints.demoScope)).returning({ id: schema.coachStints.id });
  const edits = await db.delete(schema.profileEdits).where(isNotNull(schema.profileEdits.demoScope)).returning({ id: schema.profileEdits.id });
  console.log(`deleted ${stints.length} demo coach stints and ${edits.length} demo profile edit sets`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
