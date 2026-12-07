import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { isDeepStrictEqual } from 'node:util';
import { flowFileHash } from './auditar-proteccion-flujos.mjs';
import { planPath, policyPath } from './mantenimiento-flujos-core.mjs';

const lockfile = 'package-lock.json';
const packageFiles = ['package.json', lockfile];
const manifests = ['diagnostic-manifest.json', 'site-version.json'];
const allowedPaths = new Set([...packageFiles, ...manifests, planPath, policyPath]);
const dependencyFields = new Set([
  'dependencies', 'devDependencies', 'optionalDependencies',
  'peerDependencies', 'peerDependenciesMeta', 'overrides',
]);
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' });
const run = (command, args) => execFileSync(command, args, { stdio: 'inherit' });

function dependencyChanges(base) {
  const paths = [
    ...git('diff', '--name-only', '--no-renames', '-z', base, '--').split('\0'),
    ...git('diff', '--cached', '--name-only', '--no-renames', '-z', base, '--').split('\0'),
    ...git('ls-files', '--others', '--exclude-standard', '-z').split('\0'),
  ].filter(Boolean);
  const unexpected = [...new Set(paths.filter(file => !allowedPaths.has(file)))];
  if (unexpected.length) throw new Error(`La preparación de dependencias requiere un candidato dedicado. Revisá: ${unexpected.join(', ')}`);
  if (!paths.includes(lockfile)) throw new Error('Aplicá primero el cambio revisado de package-lock.json sobre la rama de trabajo.');
  const nonDependencyFields = data => Object.fromEntries(
    Object.entries(JSON.parse(data)).filter(([name]) => !dependencyFields.has(name)),
  );
  const original = nonDependencyFields(git('show', `${base}:package.json`));
  const candidate = nonDependencyFields(fs.readFileSync('package.json', 'utf8'));
  if (!isDeepStrictEqual(original, candidate)) throw new Error('package.json contiene cambios fuera de las declaraciones de dependencias.');
}

try {
  const base = git('rev-parse', '--verify', 'origin/main^{commit}').trim();
  const branch = git('branch', '--show-current').trim();
  if (!branch || branch === 'main') throw new Error('Usá una rama de trabajo dedicada a las dependencias.');
  run('git', ['merge-base', '--is-ancestor', base, 'HEAD']);
  dependencyChanges(base);

  run('npm', ['ci', '--engine-strict']);
  run('npm', ['run', 'build:pages']);
  dependencyChanges(base);

  const policy = JSON.parse(git('show', `${base}:${policyPath}`));
  const protectedChanges = packageFiles.filter(file => flowFileHash(fs.readFileSync(file)) !== policy.files[file]);
  // El diagnóstico también inventaría las huellas y el plan. Se actualiza
  // después de prepararlos con la herramienta oficial y la base vigente.
  run(process.execPath, [
    'scripts/preparar-mantenimiento-flujos.mjs', base,
    'Regenerar el candidato de dependencias y conservar la protección de los flujos.',
    ...protectedChanges,
  ]);
  run('npm', ['run', 'build:pages']);
  dependencyChanges(base);
  run(process.execPath, ['scripts/auditar-proteccion-flujos.mjs']);
  run('git', ['diff', '--check', base, '--']);
  console.log('Candidato preparado. Revisá los cambios y verificá el SHA final con CI y Maintenance.');
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
