// Publishes the Sampadha-v2 folder as the root of branch deploy-v2, which Hostinger's Git
// deployment serves at racrm.fintecindia.com. Commit your changes on main first, then:
//   npm run publish:v2
// and press Deploy in hPanel (or let the auto-deploy webhook do it).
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

const split = git('subtree', 'split', '--prefix', 'Sampadha-v2');
git('fetch', 'origin', 'deploy-v2');
const remote = git('rev-parse', 'FETCH_HEAD');
let commit = split;
if (remote === split || ok('diff', '--quiet', remote, split)) {
  console.log('deploy-v2 already has these files; nothing to publish.');
  process.exit(0);
}
if (!ok('merge-base', '--is-ancestor', remote, split)) {
  const main = git('rev-parse', '--short', 'HEAD');
  commit = git('commit-tree', `${split}^{tree}`, '-p', remote, '-p', split, '-m', `Publish main ${main}`);
}
git('push', 'origin', `${commit}:refs/heads/deploy-v2`);
console.log(`deploy-v2 -> ${commit.slice(0, 7)}`);
