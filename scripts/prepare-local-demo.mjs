// Run after pnpm build. Keep generated paths relative to the built Worker.
import { randomBytes } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';

const built = JSON.parse(await readFile('dist/server/wrangler.json', 'utf8'));
const example = JSON.parse(await readFile('wrangler.demo.example.json', 'utf8'));
const db = example.d1_databases.find(row => row.binding === 'DB');
if (!db || !built.main || !built.assets?.directory) {
  throw new Error('Expected the built Worker, its assets and the example DB binding.');
}

const local = {
  ...built,
  name: 'proof-of-touch-local',
  triggers: { crons: [] },
  d1_databases: [{
    binding: 'DB',
    database_name: 'proof-of-touch-local',
    database_id: db.database_id,
    migrations_dir: '../../drizzle',
  }],
  vars: { POT_DEMO: '1', POT_RATE_SALT: randomBytes(24).toString('hex') },
};

await writeFile('dist/server/wrangler.local.json', JSON.stringify(local, null, 2) + '\n', { mode: 0o600 });
console.log('Prepared dist/server/wrangler.local.json for local use.');
