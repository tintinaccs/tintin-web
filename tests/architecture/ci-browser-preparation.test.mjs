import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const apt = 'scripts/preparar-red-apt-ci.sh';
const runtime = 'scripts/probar-flujos-runtime.mjs';

test('APT normaliza mirrors de Ubuntu sin alterar repositorios, suites ni firmas', { skip: process.platform === 'win32' }, () => {
  const entries = [
    ['http://us-west-2.ec2.archive.ubuntu.com/ubuntu/', 'https://archive.ubuntu.com/ubuntu/'],
    ['https://us-east-1.ec2.archive.ubuntu.com/ubuntu', 'https://archive.ubuntu.com/ubuntu'],
    ['URIs: http://azure.archive.ubuntu.com/ubuntu/', 'URIs: https://archive.ubuntu.com/ubuntu/'],
    ['deb [signed-by=/keys/ubuntu.gpg] http://archive.ubuntu.com/ubuntu noble main', 'deb [signed-by=/keys/ubuntu.gpg] https://archive.ubuntu.com/ubuntu noble main'],
    ['http://security.ubuntu.com/ubuntu', 'https://security.ubuntu.com/ubuntu'],
    ['URIs: mirror+file:/etc/apt/apt-mirrors.txt'],
    ['Suites: noble noble-updates noble-security'],
    ['Signed-By: /usr/share/keyrings/ubuntu-archive-keyring.gpg'],
    ['URIs: https://packages.microsoft.com/ubuntu/24.04/prod'],
    ['URIs: https://ports.ubuntu.com/ubuntu-ports'],
  ];
  const input = entries.map(([source]) => source).join('\n') + '\n';
  const expected = entries.map(([source, result = source]) => result).join('\n') + '\n';
  const normalize = (contents) => execFileSync('bash', ['-c', 'source "$1"; normalizar_mirrors_ubuntu', 'test', apt], { input: contents, encoding: 'utf8' });
  assert.equal(normalize(input), expected);
  assert.equal(normalize(expected), expected);
});

test('los tres jobs de runtime preparan Chromium y WebKit antes de las pruebas', () => {
  const workflows = [
    ['auditar-tintin.yml', 'quality', 'browser', 'npm run ci:quality'],
    ['diagnostico-maestro.yml', 'static', 'commerce', 'node scripts/ejecutar-diagnostico-maestro.mjs static'],
    ['diagnostico-maestro.yml', 'commerce', 'public-ui', 'node scripts/ejecutar-diagnostico-maestro.mjs commerce'],
  ];
  for (const [file, job, next, command] of workflows) {
    const yml = readFileSync('.github/workflows/' + file, 'utf8');
    const block = yml.split('\n  ' + job + ':\n')[1].split('\n  ' + next + ':\n')[0];
    assert.match(block, /timeout-minutes: 25\n\s+run: \|\n\s+bash scripts\/preparar-red-apt-ci\.sh\n\s+node node_modules\/playwright\/cli\.js install --with-deps chromium webkit/);
    assert.ok(block.indexOf('install --with-deps chromium webkit') < block.indexOf(command));
    assert.equal(block.match(/install --with-deps/g).length, 1);
  }
  const script = readFileSync(runtime, 'utf8');
  assert.doesNotMatch(script, /['"]install['"]|install-deps|with-deps/);
  assert.match(script, /if\(process\.env\.CI && !fs\.existsSync\(webkit\.executablePath\(\)\)\)\{\s*throw new Error/);
});
