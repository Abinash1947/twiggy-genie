import { createApp } from './app.ts';
import { config } from './config.ts';
import { createDb } from './db.ts';
import { migrateAndSeed, seedDemoUsers } from './schema.ts';

const db = await createDb();
await migrateAndSeed(db);
if (process.env.SEED_DEMO_USERS !== 'false') await seedDemoUsers(db);
createApp(db).listen(config.port, () => {
  console.log(`Twiggy on http://localhost:${config.port}  (agent: ${config.llm ? config.llm.model : 'offline rules planner'})`);
});
for (const sig of ['SIGINT', 'SIGTERM'] as const) process.on(sig, () => void db.close().finally(() => process.exit(0)));
