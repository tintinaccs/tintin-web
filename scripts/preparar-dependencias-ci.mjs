import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { isDeepStrictEqual } from 'node:util';
import { flowFileHash } from './auditar-proteccion-flujos.mjs';
import { planPath, policyPath } from './mantenimiento-flujos-core.mjs';

const lockfile = 'package-lock.json';
const packageFiles = new Set(['package.json', lockfile]);
const generatedPaths = new Set(['diagnostic-manifest.json', 'site-version.json', planPath, policyPath]);
const dependencyFields = new Set([
  'dependencies', 'devDependencies', 'optionalDependencies',
  'peerDependencies', 'peerDependenciesMeta', 'overrides',
]);
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' });
const run = (cwd, command, ...args) => execFileSync(command, args, { cwd, stdio: ['ignore', 2, 2] });
const nonDependencyFields = data => Object.fromEntries(
  Object.entries(JSON.parse(data)).filter(([name]) => !dependencyFields.has(name)),
);

function requireReviewedCommit(root, sha) {
  if (!/^[a-f0-9]{40}$/.test(sha ?? '') || git(root, 'cat-file', '-t', sha).trim() !== 'commit') {
    throw new Error('Indicá los SHA completos de la base y del candidato revisados.');
  }
}

function validateCandidate(root, base, candidate) {
  run(root, 'git', 'merge-base', '--is-ancestor', base, candidate);
  const changes = git(root, 'diff', '--name-status', '--no-renames', '-z', base, candidate, '--')
    .split('\0').filter(Boolean);
  let lockChanged = false;
  for (let i = 0; i < changes.length; i += 2) {
    const [status, file] = changes.slice(i, i + 2);
    if (status !== 'M' || !packageFiles.has(file)) {
      throw new Error(`El candidato revisado debe modificar solo archivos de dependencias: ${status} ${file}`);
    }
    if (file === lockfile) lockChanged = true;
  }
  if (!lockChanged) throw new Error('El candidato revisado debe modificar package-lock.json.');
  for (const file of packageFiles) {
    const mode = ref => git(root, 'ls-tree', ref, '--', file).split(' ')[0];
    if (mode(base) !== '100644' || mode(candidate) !== '100644') {
      throw new Error(`Se esperaba un archivo regular de dependencias: ${file}`);
    }
  }
  if (!isDeepStrictEqual(
    nonDependencyFields(git(root, 'show', `${base}:package.json`)),
    nonDependencyFields(git(root, 'show', `${candidate}:package.json`)),
  )) throw new Error('package.json contiene cambios fuera de las declaraciones de dependencias.');
}

function verifyGeneratedChanges(worktree, candidate) {
  const changed = [
    ...git(worktree, 'diff', '--name-only', '--no-renames', '-z', candidate, '--').split('\0'),
    ...git(worktree, 'ls-files', '--others', '--exclude-standard', '-z').split('\0'),
  ].filter(Boolean);
  const unexpected = changed.filter(file => !generatedPaths.has(file));
  if (unexpected.length) throw new Error(`La preparación cambió archivos inesperados: ${unexpected.join(', ')}`);
}

function prepare(root, base, candidate) {
  validateCandidate(root, base, candidate);
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'tintin-dependencies-'));
  const worktree = path.join(temporary, 'candidate');
  try {
    run(root, 'git', 'worktree', 'add', '--detach', worktree, candidate);
    run(worktree, 'npm', 'ci', '--engine-strict');
    run(worktree, 'npm', 'run', 'build:pages');
    verifyGeneratedChanges(worktree, candidate);

    const policy = JSON.parse(git(root, 'show', `${base}:${policyPath}`));
    const protectedChanges = [...packageFiles].filter(file =>
      flowFileHash(fs.readFileSync(path.join(worktree, file))) !== policy.files[file],
    );
    run(worktree, process.execPath, 'scripts/preparar-mantenimiento-flujos.mjs', base,
      'Regenerar el candidato de dependencias y conservar la protección de los flujos.',
      ...protectedChanges);
    run(worktree, 'npm', 'run', 'build:pages');
    verifyGeneratedChanges(worktree, candidate);
    run(worktree, process.execPath, 'scripts/auditar-proteccion-flujos.mjs');
    run(worktree, 'git', 'diff', '--check', base, '--');

    // La salida estándar contiene exclusivamente el parche para revisar.
    execFileSync('git', ['diff', '--binary', '--no-ext-diff', base, '--'], {
      cwd: worktree, stdio: ['ignore', 'inherit', 'inherit'],
    });
  } finally {
    if (fs.existsSync(worktree)) run(root, 'git', 'worktree', 'remove', '--force', worktree);
    fs.rmdirSync(temporary);
  }
}

try {
  const refs = process.argv.slice(2);
  if (refs.length !== 2) throw new Error('Uso: preparar-dependencias-ci.mjs SHA_BASE SHA_CANDIDATO');
  const root = git(process.cwd(), 'rev-parse', '--show-toplevel').trim();
  const [base, candidate] = refs;
  requireReviewedCommit(root, base);
  requireReviewedCommit(root, candidate);
  prepare(root, base, candidate);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
