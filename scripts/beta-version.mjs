// The version of a beta built from main (.github/workflows/release.yml): the version after the newest release
// this commit contains, then -beta and the number of commits since that release. With v1.2.0 released and 14
// commits on main since, it prints 1.2.1-beta.14. If package.json already says more (1.3.0, set for the next
// release), that is the version: 1.3.0-beta.14.
//
// A beta is newer than the release before it and than every earlier beta, and older than the release that follows,
// so installed apps on the Beta channel always move forward, and onto that release once it's out. The same commit
// always gets the same version, so the workflow can tell that a beta of it exists already.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
const parse = (v) => v.replace(/^v/, '').split('.').map(Number);
const newer = (a, b) => {
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i];
  return false;
};

const ours = parse(JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version.replace(/-.*/, ''));
// Releases only: v1.2.0, not v1.2.0-rc.1 or an earlier beta. The newest one this commit contains.
const released = git('tag', '--list', 'v*', '--sort=-v:refname', '--merged', 'HEAD')
  .split('\n')
  .find((t) => /^v\d+\.\d+\.\d+$/.test(t));

let base = ours;
let commits;
if (released) {
  const [major, minor, patch] = parse(released);
  const next = [major, minor, patch + 1];
  if (!newer(ours, next)) base = next;
  commits = git('rev-list', '--count', `${released}..HEAD`);
} else {
  // Nothing released yet: betas of the first release, package.json's version.
  commits = git('rev-list', '--count', 'HEAD');
}
console.log(`${base.join('.')}-beta.${commits}`);
