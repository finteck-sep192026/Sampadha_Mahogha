// Confirms the live site is serving exactly what was published:
//   npm run check:live            (production)
//   npm run check:live:staging    (the staging copy and its branch)
// Compares every script, stylesheet and page on https://racrm.fintecindia.com with the same file on
// the GitHub branch deploy-v2, and asks the PaRRVA relay for its health. Exits 1 on any difference,
// so a publish that Hostinger has not picked up (or picked up half of) is caught before a user does.
import { execFileSync } from 'node:child_process';

const STAGING = process.argv.includes('--staging');
const SITE = STAGING ? 'https://staging-racrm.fintecindia.com' : 'https://racrm.fintecindia.com';
const BRANCH = STAGING ? 'deploy-v2-staging' : 'deploy-v2';
const git = (...args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
const same = (a, b) => a.replace(/\r/g, '') === b.replace(/\r/g, '');

git('fetch', '--quiet', 'origin', BRANCH);
const commit = git('rev-parse', '--short', `origin/${BRANCH}`).trim();
// Files a browser is served as written. The server never hands out .htaccess, README or PHP source,
// and fonts, images and vendor bundles do not change between releases.
const files = git('ls-tree', '-r', '--name-only', `origin/${BRANCH}`)
  .split('\n')
  .filter((f) => /\.(js|css|html)$/.test(f) && !f.startsWith('vendor/'));

const problems = [];
await Promise.all(
  files.map(async (file) => {
    try {
      const response = await fetch(`${SITE}/${file}?check=${Date.now()}`, { cache: 'no-store' });
      if (!response.ok) problems.push(`${file}: HTTP ${response.status}`);
      else if (!same(await response.text(), git('show', `origin/${BRANCH}:${file}`)))
        problems.push(`${file}: differs from ${BRANCH}`);
    } catch (error) {
      problems.push(`${file}: ${error.message}`);
    }
  }),
);

// The PaRRVA relay runs only beside the production site.
if (!STAGING)
  try {
    const health = await fetch(`${SITE}/relay/v1/health`, { cache: 'no-store' });
    const body = await health.json().catch(() => ({}));
    if (!health.ok || body.status !== 'ok') problems.push(`relay/v1/health: HTTP ${health.status}`);
  } catch (error) {
    problems.push(`relay/v1/health: ${error.message}`);
  }

if (problems.length) {
  console.error(`${SITE} does NOT match ${BRANCH} (${commit}):`);
  for (const p of problems.sort()) console.error('  ' + p);
  console.error('If you published in the last minute, wait and run this again.');
  process.exit(1);
}
console.log(`${SITE} matches ${BRANCH} (${commit}): ${files.length} files${STAGING ? '' : ', relay healthy'}.`);
