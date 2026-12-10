import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = new URL('../', import.meta.url);

function readHistory() {
  const changelog = readFileSync(new URL('CHANGELOG.md', root), 'utf8');
  return changelog.split(/^## /m).slice(1).flatMap(section => {
    const [heading, ...body] = section.split(/\r?\n/);
    const match = /^\[(\d+\.\d+\.\d+)\] - (\d{4}-\d{2}-\d{2})$/.exec(heading.trim());
    if (!match) return [];
    const [, version, date] = match;
    return [{ version, date, changes: body.filter(line => line.startsWith('- ')).map(line => line.slice(2)) }];
  });
}

export function readReleaseInfo() {
  const { version } = JSON.parse(readFileSync(new URL('package.json', root), 'utf8'));
  const history = readHistory();
  let build = `local-${new Date().toISOString().replace(/\D/g, '').slice(0, 14)}`;
  try {
    const revision = execFileSync('git', ['rev-parse', '--short=12', 'HEAD'], {
      cwd: fileURLToPath(root), encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    if (/^[0-9a-f]{7,40}$/.test(revision)) build = revision;
  } catch {
    // Builds made outside a Git checkout still receive a public identifier.
  }
  return {
    version,
    build,
    publishedOn: history.find(entry => entry.version === version)?.date ?? null,
    history: history.slice(0, 5),
  };
}

if (process.argv.includes('--check')) {
  const release = readReleaseInfo();
  const lock = JSON.parse(readFileSync(new URL('package-lock.json', root), 'utf8'));
  if (!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(release.version)
    || lock.version !== release.version || lock.packages[''].version !== release.version
    || release.history[0]?.version !== release.version || !release.history[0]?.changes.length) {
    throw new Error('Sincronize a versão SemVer, o lockfile e a primeira entrada publicada do CHANGELOG.md.');
  }
  console.log(`Versão ${release.version} conferida no pacote, no lockfile e no histórico.`);
}
