// Publishes the Sampadha-v2 folder as the root of branch deploy-v2, which Hostinger's Git
// deployment serves at racrm.fintecindia.com. Commit your changes on main first, then:
//   npm run publish:v2
// Hostinger picks the push up by itself within a minute; npm run check:live confirms it.
//   npm run publish:v2:staging
// publishes the same folder to branch deploy-v2-staging, which serves the staging copy.
//
// The push is always a plain fast-forward, never forced. When a commit on main was amended after
// an earlier publish, the folder's history no longer continues from what deploy-v2 holds; the
// script then adds one commit on top of deploy-v2 that carries the new files and joins the two
// histories, so Hostinger can still pull it.
import { execFileSync } from 'node:child_process';

const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
const ok = (...args) => {
  try {
    execFileSync('git', args, { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
};

const branch = process.argv.includes('--staging') ? 'deploy-v2-staging' : 'deploy-v2';
// The commit is fixed first: the split and the "Publish main …" label must be the same commit, even
// if a new commit lands on main while the split runs (on 3 Dec 2026 one did, and deploy-v2 was
// labelled with a commit whose files it did not have).
const head = git('rev-parse', 'HEAD');
const split = git('subtree', 'split', '--prefix', 'Sampadha-v2', head);
// The staging branch does not exist until its first publish.
const remote = ok('fetch', 'origin', branch) ? git('rev-parse', 'FETCH_HEAD') : null;
let commit = split;
if (remote && (remote === split || ok('diff', '--quiet', remote, split))) {
  console.log(`${branch} already has these files; nothing to publish.`);
  process.exit(0);
}
if (remote && !ok('merge-base', '--is-ancestor', remote, split)) {
  commit = git('commit-tree', `${split}^{tree}`, '-p', remote, '-p', split, '-m', `Publish main ${head.slice(0, 7)}`);
}
git('push', 'origin', `${commit}:refs/heads/${branch}`);
console.log(`${branch} -> ${commit.slice(0, 7)}`);
