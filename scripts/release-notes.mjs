// Print the GitHub release notes for a version: its CHANGELOG section, then what the zips hold.
// Usage: node scripts/release-notes.mjs <version> [commit]
// The section is "## <version>" when there is one, otherwise "## Unreleased".
import {readFile} from 'node:fs/promises';

const [version, commit = process.env.GITHUB_SHA ?? ''] = process.argv.slice(2);
if (!version) throw Error('Usage: node scripts/release-notes.mjs <version> [commit]');

const lines = (await readFile(new URL('../CHANGELOG.md', import.meta.url), 'utf8')).split('\n');
const section = isHeading => {
  const start = lines.findIndex(isHeading);
  if (start < 0) return '';
  const end = lines.findIndex((line, i) => i > start && line.startsWith('## '));
  return lines.slice(start + 1, end < 0 ? undefined : end).join('\n').trim();
};
const escaped = version.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const changes =
  section(line => new RegExp(`^## ${escaped}(?:\\s|$)`).test(line)) ||
  section(line => /^## Unreleased\s*$/.test(line));

const zip = target => `\`neurai-webwallet-${version}-${target}.zip\``;
console.log(`${changes || 'No changelog entry for this version.'}

## Downloads

| File | Networks |
| --- | --- |
| ${zip('all')} | Mainnet and testnet |
| ${zip('mainnet')} | Mainnet only |
| ${zip('testnet')} | Testnet only |

Each zip holds the static production build of one target. Serve its contents over HTTPS from the root of a domain. \`SHA256SUMS.txt\` lists the SHA-256 of every zip.

The Privacy Pool proving files (about 88 MiB) are not in the zips. To enable Privacy in the \`all\` or \`testnet\` build, install them in the unzipped folder from a checkout of this tag: \`npm run privacy:install:c7 -- <C6 artifact directory> <unzipped folder>/privacy-c7\`.${commit ? `

Built from commit ${commit}.` : ''}`);
