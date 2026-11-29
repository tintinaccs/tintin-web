import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../../.github/workflows/auditar-tintin.yml', import.meta.url), 'utf8');

test('CI valida el checkout sin escribir la rama ni invalidar su propio SHA', () => {
  assert.doesNotMatch(source, /contents:\s*write|persist-credentials:\s*true/);
  assert.doesNotMatch(source, /git\s+(?:push|commit|pull)/);
  const driftStep = source.split('      - name: Reject generated artifact drift\n')[1]?.split('      - name: ')[0] || '';
  assert.match(driftStep, /if ! git diff --quiet -- \.\s*; then[\s\S]*?exit 1/);
  assert.match(source, /run: npm run build:pages/);
});
