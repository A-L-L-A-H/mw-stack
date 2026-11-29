import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = path.join(ROOT, 'scripts', 'ops', 'deploy-canary.sh');

async function runCanary(stack, bin, snapshot) {
  const env = {
    ...process.env,
    PATH: `${bin}${path.delimiter}${process.env.PATH}`,
    MW_STACK_DIR: stack,
    MW_PROFILE: 'business',
    MW_CANARY_SOAK_SEC: '0',
    MW_CANARY_DIGEST_SNAPSHOT: snapshot,
  };
  return new Promise((resolve, reject) => {
    const child = spawn('bash', [SCRIPT], { cwd: stack, env });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, stdout, stderr }));
  });
}

test('V5-16: failed health soak restores every snapshotted image digest', async () => {
  const stack = await mkdtemp(path.join(tmpdir(), 'mw-canary-stack-'));
  const bin = path.join(stack, 'bin');
  await mkdir(bin);
  await mkdir(path.join(stack, 'scripts', 'ci'), { recursive: true });
  await writeFile(path.join(stack, 'scripts', 'ci', 'verify-fleet.sh'), '#!/usr/bin/env bash\nexit 42\n', { mode: 0o755 });
  await writeFile(path.join(stack, 'docker-compose.yml'), 'services: {}\n');

  const dockerLog = path.join(stack, 'docker.log');
  const docker = path.join(bin, 'docker');
  await writeFile(docker, `#!/usr/bin/env bash
set -euo pipefail
printf '%s\\n' "$*" >> "${dockerLog}"
if [[ "$1 $2 $3 $4 $5" == "compose --profile business config --images" ]]; then
  printf '%s\\n' 'registry.local/api' 'registry.local/web'
elif [[ "$1 $2" == "image inspect" ]]; then
  image="\${!#}"
  [[ "$image" == 'registry.local/api' ]] && printf '%s\\n' 'registry.local/api@sha256:old-api'
  [[ "$image" == 'registry.local/web' ]] && printf '%s\\n' 'registry.local/web@sha256:old-web'
elif [[ "$1 $2" == "image tag" ]]; then
  printf 'TAG %s -> %s\\n' "$3" "$4" >> "${dockerLog}"
elif [[ "$1 $2" == "compose business" && "$3" == 'up' ]]; then
  printf 'COMPOSE_UP\\n' >> "${dockerLog}"
fi
`, { mode: 0o755 });

  const snapshot = path.join(stack, 'digests.snapshot');
  const result = await runCanary(stack, bin, snapshot);
  assert.equal(result.code, 1, `${result.stdout}\n${result.stderr}`);
  assert.match(result.stderr, /Health verification failed, rolling back/);
  const saved = await readFile(snapshot, 'utf8');
  assert.match(saved, /registry\.local\/api\|sha256:old-api/);
  assert.match(saved, /registry\.local\/web\|sha256:old-web/);
  const log = await readFile(dockerLog, 'utf8');
  assert.match(log, /image tag registry\.local\/api@sha256:old-api registry\.local\/api/);
  assert.match(log, /image tag registry\.local\/web@sha256:old-web registry\.local\/web/);
  assert.match(log, /compose --profile business up -d --force-recreate --remove-orphans/);
});
