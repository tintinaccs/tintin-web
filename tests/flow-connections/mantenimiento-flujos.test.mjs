import test from 'node:test';
import assert from 'node:assert/strict';
import { flowFileHash } from '../../scripts/auditar-proteccion-flujos.mjs';
import { inspectMaintenance, mergeValidatedCandidate, selectPrWorkflowChecks, validateAutomaticPullRequest, validateChecks, validateSnapshot } from '../../scripts/mantenimiento-flujos-core.mjs';

const baseSha = 'a'.repeat(40), headSha = 'b'.repeat(40);
const fixture = () => {
  const baseline = { schemaVersion: 1, verifiedAt: 'evidencia histórica', files: { 'js/a.js': flowFileHash('old'), 'js/b.js': flowFileHash('stable') }, records: { a: ['js/a.js'], both: ['js/a.js', 'js/b.js'] } };
  const candidate = structuredClone(baseline);
  candidate.files['js/a.js'] = flowFileHash('new');
  const plan = { schemaVersion: 1, baseCommit: baseSha, reason: 'Corregir un defecto comprobado con pruebas.', files: [{ path: 'js/a.js', oldHash: baseline.files['js/a.js'], newHash: candidate.files['js/a.js'] }], affectedRecords: ['a', 'both'] };
  return { baseline, candidate, plan, baseSha, changedPaths: ['js/a.js', 'config/proteccion-flujos.json'], readFile: path => ({ 'js/a.js': 'new', 'js/b.js': 'stable' })[path] };
};
const config = { repository: 'owner/repo', branch: 'main', automaticMergeAuthorIds: [123], requiredChecks: [{ name: 'audit', appId: 15368, workflowPath: '.github/workflows/audit.yml', workflowEvent: 'pull_request' }, { name: 'pages', appId: 85455 }] };
const checks = () => config.requiredChecks.map((check, id) => ({ id: id + 1, name: check.name, app: { id: check.appId }, workflowPath: check.workflowPath, workflowEvent: check.workflowEvent, head_sha: headSha, status: 'completed', conclusion: 'success' }));
const pr = () => ({ state: 'open', user: { type: 'User', id: 123 }, base: { repo: { full_name: 'owner/repo' }, ref: 'main', sha: baseSha }, head: { sha: headSha, repo: { full_name: 'owner/repo' } } });

test('Plan exacto acepta mantenimiento sin renovar sellos ni modificar scopes', () => {
  const data = fixture(), before = JSON.stringify(data.baseline);
  assert.equal(inspectMaintenance(data).maintenance, true);
  assert.equal(JSON.stringify(data.baseline), before);
});
test('Cambios ajenos a protección siguen funcionando sin autorización de mantenimiento', () => {
  const data = fixture(); data.candidate = structuredClone(data.baseline);
  data.readFile = path => path === 'js/a.js' ? 'old' : 'stable'; delete data.plan;
  assert.equal(inspectMaintenance(data).maintenance, false);
});
for (const [name, mutate] of [
  ['plan ausente', data => { delete data.plan; }],
  ['base antigua', data => { data.plan.baseCommit = 'c'.repeat(40); }],
  ['archivo extra', data => { data.plan.files.push(data.plan.files[0]); }],
  ['archivo omitido', data => { data.plan.files = []; }],
  ['registro omitido', data => { data.plan.affectedRecords = ['a']; }],
  ['hash inventado', data => { data.candidate.files['js/a.js'] = 'f'.repeat(64); }],
  ['archivo protegido retirado', data => { delete data.candidate.files['js/b.js']; }],
  ['scope cambiado', data => { data.candidate.records.a = []; }],
  ['sello actualizado', data => { data.candidate.verifiedAt = 'nuevo PASS'; }],
  ['ruta fuera del plan', data => { data.readFile = () => 'other'; }],
  ['campo inesperado', data => { data.plan.approved = true; }],
  ['workflow nuevo', data => { data.changedPaths.push('.github/workflows/override.yml'); }],
  ['auditor modificado', data => { data.changedPaths.push('scripts/mantenimiento-flujos-core.mjs'); }],
  ['lector del control modificado', data => { data.changedPaths.push('scripts/leer-blobs-mantenimiento.mjs'); }],
  ['revisores modificados', data => { data.changedPaths.push('config/mantenimiento-flujos.json'); }],
]) test(`Rechaza ${name}`, () => { const data = fixture(); mutate(data); assert.throws(() => inspectMaintenance(data)); });

test('Publicación automática acepta un PR propio del titular', () => validateAutomaticPullRequest(pr(), config));
for (const [name, mutate] of [
  ['borrador', item => { item.draft = true; }],
  ['otro autor', item => { item.user.id = 456; }],
  ['bot no autorizado', item => { item.user.type = 'Bot'; }],
  ['fork', item => { item.head.repo.full_name = 'other/repo'; }],
]) test(`Publicación automática rechaza ${name}`, () => { const item = pr(); mutate(item); assert.throws(() => validateAutomaticPullRequest(item, config)); });

test('Cambiar controles también se rechaza si ningún archivo protegido cambió', () => {
  const data = fixture(); data.candidate = structuredClone(data.baseline);
  data.readFile = path => path === 'js/a.js' ? 'old' : 'stable';
  data.changedPaths = ['.github/workflows/nuevo.yml'];
  assert.throws(() => inspectMaintenance(data), /configuración confiable/);
});

test('CI acepta todos los checks correctos del commit exacto', () => validateChecks(checks(), config, headSha));
for (const [name, mutate] of [
  ['SHA antiguo', items => { items[0].head_sha = baseSha; }],
  ['aplicación falsa', items => { items[0].app.id = 999; }],
  ['workflow falso', items => { items[0].workflowPath = '.github/workflows/fake.yml'; }],
  ['evento skipped de pull_request_target', items => { items[0].workflowEvent = 'pull_request_target'; }],
  ['pending', items => { items[0].status = 'in_progress'; }],
  ['failure', items => { items[0].conclusion = 'failure'; }],
  ['skipped', items => { items[0].conclusion = 'skipped'; }],
  ['nuevo reintento pendiente', items => { items.push({ ...items[0], id: 999, status: 'in_progress' }); }],
]) test(`CI rechaza ${name}`, () => { const items = checks(); mutate(items); assert.throws(() => validateChecks(items, config, headSha)); });

test('Snapshot acepta PR abierto y base/head exactos', () => validateSnapshot(pr(), baseSha, baseSha, headSha, config));
test('Avance de main invalida la aprobación anterior', () => assert.throws(() => validateSnapshot(pr(), 'c'.repeat(40), baseSha, headSha, config)));
test('Nuevo commit del PR invalida la aprobación anterior', () => { const item = pr(); item.head.sha = 'c'.repeat(40); assert.throws(() => validateSnapshot(item, baseSha, baseSha, headSha, config)); });
test('PR cerrado no puede producir éxito', () => { const item = pr(); item.state = 'closed'; assert.throws(() => validateSnapshot(item, baseSha, baseSha, headSha, config)); });

test('main puede autorizar mantenimiento de controles sin omitir hashes ni plan', () => {
  const data = fixture(); data.allowControlUpdates = true;
  const control = '.github/workflows/audit.yml';
  for (const policy of [data.baseline, data.candidate]) {
    policy.files[control] = policy.files['js/a.js']; delete policy.files['js/a.js'];
    for (const record of Object.values(policy.records)) record.splice(0, record.length, ...record.map(path => path === 'js/a.js' ? control : path));
  }
  data.plan.files[0].path = control; data.changedPaths = [control, 'config/proteccion-flujos.json'];
  data.readFile = path => path === control ? 'new' : 'stable';
  assert.equal(inspectMaintenance(data).maintenance, true);
  data.plan.files = [];
  assert.throws(() => inspectMaintenance(data), /Plan/);
});
test('un campo candidato no habilita la autorización de controles', () => {
  const data = fixture(); data.changedPaths.push('scripts/mantenimiento-flujos-core.mjs');
  data.candidate.automaticControlMaintenance = true;
  assert.throws(() => inspectMaintenance(data), /configuración confiable/);
});

test('la configuración real reconoce Pages del proyecto Tintin y rechaza otro proyecto o aplicación',async()=>{
  const {readFileSync}=await import('node:fs');
  const actual=JSON.parse(readFileSync(new URL('../../config/mantenimiento-flujos.json',import.meta.url),'utf8'));
  const pages=actual.requiredChecks.find(check=>check.appId===85455);
  const onlyPages={requiredChecks:[pages]};
  const successful={id:100,name:'Cloudflare Pages: tintinaccesorios',app:{id:85455},head_sha:headSha,status:'completed',conclusion:'success'};
  validateChecks([successful],onlyPages,headSha);
  for(const spoof of [{...successful,name:'Cloudflare Pages: otro-proyecto'},{...successful,app:{id:15368}},{...successful,head_sha:baseSha},{...successful,status:'in_progress'}]) {
    assert.throws(()=>validateChecks([spoof],onlyPages,headSha),/CI obligatorio/);
  }
});

// Retiro explícito de un archivo protegido eliminado a propósito.
const removalFixture = () => {
  const data = fixture();
  data.baseline.files['js/gone.js'] = flowFileHash('gone');
  data.candidate = structuredClone(data.baseline);
  data.candidate.files['js/a.js'] = flowFileHash('new');
  delete data.candidate.files['js/gone.js'];
  data.plan.removedFiles = [{ path: 'js/gone.js', oldHash: data.baseline.files['js/gone.js'] }];
  data.readFile = path => { if (path === 'js/gone.js') throw new Error('ENOENT'); return ({ 'js/a.js': 'new', 'js/b.js': 'stable' })[path]; };
  return data;
};
test('Retiro explícito de un archivo ausente sin alcance de registro se acepta', () => {
  const result = inspectMaintenance(removalFixture());
  assert.equal(result.maintenance, true);
  assert.deepEqual(result.removedFiles.map(file => file.path), ['js/gone.js']);
});
for (const [name, mutate] of [
  ['retiro sin declarar en el plan', data => { delete data.plan.removedFiles; }],
  ['retiro con huella distinta en el plan', data => { data.plan.removedFiles[0].oldHash = 'f'.repeat(64); }],
  ['entrada retirada que sigue en la política', data => { data.candidate.files['js/gone.js'] = data.baseline.files['js/gone.js']; }],
  ['retiro de archivo con alcance de registro', data => { data.baseline.records.a.push('js/gone.js'); data.candidate.records.a.push('js/gone.js'); }],
  ['retiro adicional por omisión', data => { delete data.candidate.files['js/b.js']; }],
]) test(`Retiro rechaza ${name}`, () => { const data = removalFixture(); mutate(data); assert.throws(() => inspectMaintenance(data)); });

const githubError = status => Object.assign(new Error(`HTTP ${status}`), { status });

test('El primer 405 se recupera con una nueva validación antes de fusionar', async () => {
  const steps = [];
  let requests = 0;
  const result = await mergeValidatedCandidate(async () => {
    steps.push('merge');
    if (++requests === 1) throw githubError(405);
    return { merged: true };
  }, async () => steps.push('verify'), async ms => steps.push(ms));
  assert.deepEqual(result, { merged: true });
  assert.deepEqual(steps, ['verify', 'merge', 5_000, 'verify', 'merge']);
});

test('No vuelve a intentar un merge si el candidato cambió tras un 405', async () => {
  let validations = 0;
  let requests = 0;
  await assert.rejects(mergeValidatedCandidate(async () => {
    requests++;
    throw githubError(405);
  }, async () => {
    if (++validations === 2) throw new Error('SHA cambió');
  }, async () => {}), /SHA cambió/);
  assert.equal(requests, 1);
});

test('Tiene un límite de espera para 405 y falla inmediatamente ante otros errores', async () => {
  for (const [status, expected] of [[405, [5_000, 15_000, 30_000, 60_000]], [409, []]]) {
    const delays = [];
    await assert.rejects(mergeValidatedCandidate(async () => {
      throw githubError(status);
    }, async () => {}, async ms => delays.push(ms)), { status });
    assert.deepEqual(delays, expected);
  }
});

const contractScope = { repository: 'owner/repo', workflowPath: '.github/workflows/audit.yml',
  workflowEvent: 'pull_request', headSha, headBranch: 'dot/maintenance', prNumber: 1451, prCreatedAt: '2026-12-06T22:01:00Z' };
const contractRun = (id, status = 'completed', conclusion = 'success', overrides = {}) => ({
  id, run_number: id, path: contractScope.workflowPath, event: contractScope.workflowEvent,
  head_repository: { full_name: contractScope.repository }, head_sha: headSha, head_branch: contractScope.headBranch,
  created_at: '2026-12-06T22:02:00Z',
  pull_requests: [{ number: 1451, head: { sha: headSha } }], status, conclusion, ...overrides,
});
const contractCheck = (run, id = run) => ({ ...checks()[0], id,
  details_url: `https://github.com/owner/repo/actions/runs/${run}/job/${id}` });

test('un contrato nuevo en cola invalida el verde anterior aun sin emitir otro check del mismo nombre', () => {
  const old = contractCheck(100), pages = checks()[1];
  validateChecks([old, pages], config, headSha); // La lectura anterior aprobaría.
  const pending = selectPrWorkflowChecks([old], [contractRun(100), contractRun(101, 'queued', null)], contractScope);
  assert.deepEqual(pending, []);
  assert.throws(() => validateChecks([...pending, pages], config, headSha), /CI obligatorio/);
  const verified = selectPrWorkflowChecks([old, contractCheck(101, 99)], [contractRun(101), contractRun(100)], contractScope);
  assert.deepEqual(verified.map(check => check.id), [99]);
  validateChecks([...verified, pages], config, headSha);
});

test('sigue exigiendo el último contrato aprobado y el check dentro de su ejecución', () => {
  const old = contractCheck(100);
  assert.deepEqual(selectPrWorkflowChecks([old], [contractRun(101)], contractScope), []);
  for (const conclusion of ['failure','cancelled','skipped','timed_out']) {
    assert.throws(() => selectPrWorkflowChecks([old], [contractRun(100), contractRun(101,'completed',conclusion)], contractScope),
      /vigente de CI #101 terminó sin aprobar/);
  }
  const controls = [
    contractRun(102, 'queued', null, { path: '.github/workflows/another.yml' }),
    contractRun(103, 'queued', null, { event: 'pull_request_target' }),
    contractRun(104, 'queued', null, { head_repository: { full_name: 'fork/repo' } }),
    contractRun(105, 'queued', null, { pull_requests: [{ number: 1452, head: { sha: headSha } }] }),
    contractRun(106, 'queued', null, { head_sha: baseSha, pull_requests: [] }),
    contractRun(107, 'queued', null, { head_branch: 'dot/otro-pr' }),
    contractRun(108, 'queued', null, { head_branch: 'dot/otro-pr', pull_requests: [] }),
    contractRun(110, 'queued', null, { created_at: '2026-12-06T22:00:00Z', pull_requests: [] }),
  ];
  assert.deepEqual(selectPrWorkflowChecks([old], [...controls, contractRun(100)], contractScope), [old]);
});

test('tras una negativa, una nueva corrida pendiente evita otro intento hasta quedar aprobada', async () => {
  const steps = [];
  let newer = false, attempts = 0;
  const result = await mergeValidatedCandidate(async () => {
    steps.push('merge');
    if (++attempts === 1) throw Object.assign(new Error('Método rechazado'), { status: 405 });
    return { merged: true };
  }, async () => {
    const earlier = contractCheck(100);
    const runs = [contractRun(100)];
    if (newer) {
      runs.push(contractRun(101, 'in_progress', null));
      assert.deepEqual(selectPrWorkflowChecks([earlier], runs, contractScope), []);
      steps.push('espera-CI');
      runs[1] = contractRun(101);
    }
    validateChecks([...selectPrWorkflowChecks([earlier, contractCheck(101)], runs, contractScope), checks()[1]], config, headSha);
  }, async () => { newer = true; });
  assert.deepEqual(result, { merged: true });
  assert.deepEqual(steps, ['merge', 'espera-CI', 'merge']);
});

test('si no hay asociación, exige rama y SHA exactos, y una corrida posterior a la apertura del PR', () => {
  const run = contractRun(101, 'completed', 'success', { pull_requests: [] });
  const passed = contractCheck(101);
  assert.deepEqual(selectPrWorkflowChecks([passed], [run], contractScope), [passed]);
  assert.deepEqual(selectPrWorkflowChecks([passed], [{ ...run, head_branch: 'dot/otro-pr' }], contractScope), []);
  assert.throws(() => selectPrWorkflowChecks([passed], [run], { ...contractScope, headBranch: undefined }), /no informa rama/);
});

test('si faltan metadatos de una corrida posiblemente vigente, no recupera un verde anterior', () => {
  for (const missing of [{ head_branch: undefined }, { head_repository: undefined },
    { pull_requests: [], created_at: undefined }, { pull_requests: 'inválido' }]) {
    const next = contractRun(101, 'queued', null, missing);
    assert.throws(() => selectPrWorkflowChecks([contractCheck(100)], [contractRun(100), next], contractScope),
      /no informa datos suficientes/);
  }
});
