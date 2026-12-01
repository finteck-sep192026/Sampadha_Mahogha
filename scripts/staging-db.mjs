// Builds the staging database: applies every migration, oldest first, to the staging Supabase
// project, then the demo data in supabase/seed_v2.sql.
//   npm run staging:db -- <staging-project-ref>
// It refuses the production project, and stops at the first file that fails. Running it again on a
// database that already has some migrations fails at the first one ("already exists"): it is for
// building a new staging project, not for updating one. To update, apply the new migration alone:
//   npx supabase db query --remote=<staging-project-ref> --yes --file supabase/migrations/<file>.sql
import { execFileSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { resolve } from 'node:path';

const PRODUCTION = 'nxtyswlxnmekpvlfuucg';
const ref = process.argv[2];
if (!/^[a-z]{20}$/.test(ref || '')) {
  console.error('Give the staging project ref: npm run staging:db -- <ref>');
  process.exit(1);
}
if (ref === PRODUCTION) {
  console.error('That is the production project. This script only builds staging.');
  process.exit(1);
}

const root = resolve(import.meta.dirname, '..');
const dir = resolve(root, 'supabase', 'migrations');
const files = [
  ...readdirSync(dir).filter((f) => f.endsWith('.sql')).sort().map((f) => resolve(dir, f)),
  resolve(root, 'supabase', 'seed_v2.sql'),
];
for (const file of files) {
  console.log('Applying ' + file.slice(root.length + 1));
  try {
    execFileSync(
      process.platform === 'win32' ? 'npx.cmd' : 'npx',
      ['supabase', 'db', 'query', '--remote=' + ref, '--workdir', root, '--yes', '--file', file],
      { stdio: ['ignore', 'ignore', 'inherit'], shell: process.platform === 'win32' },
    );
  } catch {
    console.error('Stopped at this file. Fix the cause and apply the rest one at a time.');
    process.exit(1);
  }
}
console.log(`Staging database built from ${files.length} files.`);
