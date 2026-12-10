// Trusted completion resolves original run/attempt/artifact identity; downloaded data is never executed.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { releaseTarget } from './context.mjs';
import { authoritative, github } from '../workflow-supply/public/evidence.mjs';
import {resolveRecovery,recoveryId} from './recovery.mjs';
export const repository = 'dataarthub/eaos';
const workflow = '.github/workflows/publish.yml';
const retryTitle = 'Retry npm staging ';
export function retrySelection(value) {
  if (!value?.startsWith('retry-no-pending:')) return null;
  const match = /^retry-no-pending:([1-9]\d*):([a-z0-9.-]+)$/.exec(value);
  assert(match?.[0] === value && Number.isSafeInteger(Number(match[1])), 'Invalid retry selection');
  return { runId: match[1], tag: releaseTarget(match[2]).tag };
}
export async function githubRequest(path, options = {}) {
  assert(process.env.GITHUB_TOKEN, 'GitHub evidence token unavailable');
  const {timeoutMs=30000,...requestOptions}=options;
  const method=(requestOptions.method??'GET').toUpperCase(),readOnly=method==='GET';
  const deadline=performance.now()+Math.max(1,Math.floor(Math.min(timeoutMs,30000)));
  for(let attempt=1;attempt<=(readOnly?3:1);attempt++){
    try{
      const remaining=Math.max(1,Math.floor(deadline-performance.now()));
      const response=await fetch(`https://api.github.com/repos/${repository}${path}`,{
        ...requestOptions,headers:{Authorization:`Bearer ${process.env.GITHUB_TOKEN}`,Accept:'application/vnd.github+json','Content-Type':'application/json'},
        redirect:'error',signal:AbortSignal.timeout(readOnly?Math.min(remaining,10000):remaining),
      });
      if(response.status===429||response.status>=500)throw new TypeError('GitHub evidence service temporarily unavailable');
      assert(response.ok,'GitHub evidence request failed');
      return response.status===204?null:await response.json();
    }catch(error){
      const transport=error instanceof TypeError||['TimeoutError','AbortError'].includes(error?.name);
      const remaining=deadline-performance.now();
      if(!readOnly||!transport||attempt===3||remaining<=1)throw error;
      await new Promise(resolve=>setTimeout(resolve,Math.min(200,remaining)));
    }
  }

}
async function resolveProducer(value, { request, now, failure = false }) {
  assert(/^[1-9]\d*$/.test(String(value)) && Number.isSafeInteger(Number(value)), 'Invalid staging run ID');
  const runId = Number(value);
  const run = await request(`/actions/runs/${runId}`);
  const owner = await request('/actions/workflows/publish.yml');
  assert.equal(run.id, runId); assert.equal(run.workflow_id, owner.id);
  assert.equal(run.path, workflow);
  assert.equal(run.status, 'completed'); assert.equal(run.conclusion, failure ? 'failure' : 'success', 'Unexpected staging attempt outcome');
  assert.equal(run.head_repository?.full_name, repository);
  let recovery;
  if(run.event==='workflow_dispatch'){
    if (!failure && run.display_title?.startsWith(retryTitle)) {
      assert.equal(run.head_branch, 'main'); assert.equal(run.run_attempt, 1);
      const selection = retrySelection(run.display_title.slice(retryTitle.length));
      assert(selection && Number(selection.runId) !== runId, 'Invalid retry producer');
      const jobs = await request(`/actions/runs/${runId}/attempts/1/jobs?per_page=100`);
      assertJobs(jobs, [['resolve', 'success'], ['complete', 'success']]);
      const original = await resolveProducer(selection.runId, { request, now, failure: true });
      assert.equal(original.release.tag, selection.tag, 'Retry producer targeted another release');
      return { ...original, retryRunId: runId };
    }
    const prefix='Recover npm pre-stage candidate ';assert(run.display_title?.startsWith(prefix),'Completion dispatch cannot be a staging producer');
    const value=run.display_title.slice(prefix.length);recoveryId(value);
    recovery=await resolveRecovery(value,{request,runId,controlCommit:run.head_sha});
  }else assert.equal(run.event,'release');
  const commit=recovery?.commit??run.head_sha;
  const target=releaseTarget(recovery?.tag??run.head_branch);
  const release=await request('/releases/tags/'+encodeURIComponent(target.tag));
  assert(release.tag_name===target.tag&&release.draft===false&&release.prerelease===false,'Original Release unavailable or no longer published');
  assert(Number.isSafeInteger(release.id)&&release.id>0,'Invalid original Release identity');
  let ref=await request('/git/ref/tags/'+encodeURIComponent(target.tag));
  for(let depth=0;ref.object?.type==='tag'&&depth<5;depth++)ref=await request('/git/tags/'+ref.object.sha);
  assert(ref.object?.type==='commit'&&ref.object.sha===commit,'Original release tag moved');
  const comparison=await request('/compare/'+commit+'...main');
  assert(['identical','ahead'].includes(comparison.status),'Original release source is outside main');
  assert.match(run.head_sha, /^[a-f0-9]{40}$/);
  assert(Number.isFinite(Date.parse(run.created_at)), 'Missing original run creation time');
  assert.equal(run.run_attempt, 1, 'A rerun cannot replace the original staging attempt');
  const jobs = await request(`/actions/runs/${runId}/attempts/${run.run_attempt}/jobs?per_page=100`);
  const [verifier, writer] = recovery ? ['resolve', 'complete'] : ['verify', 'stage'];
  assertJobs(jobs, [[verifier, 'success'], [writer, failure ? 'failure' : 'success']]);
  if (failure) assert(Number.isFinite(Date.parse(run.updated_at)), 'Missing failed producer end time');
  const listed = await request(`/actions/runs/${runId}/artifacts?per_page=100`);
  assert(listed.total_count <= 100, 'Ambiguous artifact evidence');
  const artifacts = listed.artifacts.filter(artifact => artifact.name === `verified-npm-release-${runId}-${run.run_attempt}`);
  assert.equal(artifacts.length, 1, 'Missing or ambiguous original artifact');
  const artifact = artifacts[0];
  assert.equal(artifact.expired, false); assert(Date.parse(artifact.expires_at) > now, 'Original evidence expired');
  assert(Number.isSafeInteger(artifact.id) && artifact.id > 0);
  assert.equal(artifact.workflow_run?.id, runId); assert.equal(artifact.workflow_run?.head_sha, run.head_sha);
  assert.match(artifact.digest, /^sha256:[a-f0-9]{64}$/);
  return { release:{id:release.id,tag:target.tag}, repository, runId, createdAt:run.created_at, attempt: run.run_attempt, commit, artifactId: artifact.id, artifactDigest: artifact.digest, expiresAt: artifact.expires_at, ...(failure ? { finishedAt: run.updated_at } : {}), ...(recovery?.sourceCandidate ? { archiveSha256: recovery.sourceCandidate.sha256 } : {}),...(recovery?{recovery:{candidate:recovery.id,originalRun:recovery.originalRun,controlCommit:recovery.controlCommit}}:{}) };
}
function assertJobs(list, expected) {
  assert(list.total_count <= 100 && list.total_count === list.jobs.length, 'Ambiguous job evidence');
  for (const [name, conclusion] of expected) {
    const selected = list.jobs.filter(job => job.name === name);
    assert.equal(selected.length, 1, 'Missing or duplicate required job');
    assert.equal(selected[0].status, 'completed');
    assert.equal(selected[0].conclusion, conclusion, 'Unexpected job outcome: ' + name);
  }
}

export function resolveStagingRun(value, { request = githubRequest, now = Date.now() } = {}) {
  return resolveProducer(value, { request, now });
}

export async function assertRetryInspection({ input, evidence, request, env = process.env, now = Date.now() }) {
  assert.equal(env.GITHUB_RUN_ATTEMPT, '1', 'Registry inspection requires a fresh dispatch');
  const runId = Number(env.GITHUB_RUN_ID);
  assert(Number.isSafeInteger(runId) && runId > 0);
  const title = retryTitle + input;
  const run = await request(`/actions/runs/${runId}`);
  assert.equal(run.id, runId); assert.equal(run.head_sha, env.GITHUB_SHA);
  assert.equal(run.event, 'workflow_dispatch'); assert.equal(run.run_attempt, 1);
  assert.equal(run.display_title, title, 'Run does not record the npm inspection');
  const created = Date.parse(run.created_at);
  assert(created > Date.parse(evidence.finishedAt) && now >= created && now - created <= 15 * 60_000,
    'Registry inspection expired or predates the failed writer');
  const history = await request('/actions/workflows/publish.yml/runs?' + new URLSearchParams({
    event: 'workflow_dispatch', branch: 'main', per_page: '100', created: '>=' + evidence.createdAt,
  }));
  assert(history.total_count <= 100 && history.total_count === history.workflow_runs.length, 'Ambiguous retry history');
  for (const prior of history.workflow_runs) {
    if (prior.id === runId || prior.display_title !== title || Date.parse(prior.created_at) > created) continue;
    assert(prior.status === 'completed' && prior.conclusion !== 'success' && Date.parse(prior.updated_at) < created,
      'A previous retry already succeeded or requires a new npm inspection');
  }
}

export async function resolveDispatch(input, { request = githubRequest, assertInspection = assertRetryInspection } = {}) {
  const selection = retrySelection(input);
  if (!selection) return resolveStagingRun(input, { request });
  const evidence = await resolveProducer(selection.runId, { request, now: Date.now(), failure: true });
  assert.equal(evidence.release.tag, selection.tag, 'Inspected version does not match the original release');
  await assertInspection({ input, evidence, request });
  return evidence;
}

// Choose an installer input only. The writer still authenticates the full
// receipt and compares its execution identity before allowing registry writes.
export async function sourceRuntime(commit, { request, readArtifact } = github(repository)) {
  assert.match(commit, /^[a-f0-9]{40}$/);
  const query = new URLSearchParams({ event: 'push', branch: 'main', per_page: '100', head_sha: commit });
  const runs = await request('/actions/workflows/ci.yml/runs?' + query);
  assert(Array.isArray(runs.workflow_runs) && runs.workflow_runs.length <= 100, 'Invalid Source run list');
  const run = runs.workflow_runs
    .filter(candidate => authoritative(candidate, repository) && candidate.head_sha === commit)
    .sort((left, right) => right.id - left.id)[0];
  assert(run?.status === 'completed' && run.conclusion === 'success', 'Latest exact Source quality did not pass');
  assert(Number.isSafeInteger(run.id) && run.id > 0 && Number.isSafeInteger(run.run_attempt) && run.run_attempt > 0);
  const list = await request(`/actions/runs/${run.id}/artifacts?per_page=100`);
  assert(Array.isArray(list.artifacts) && list.artifacts.length <= 100, 'Invalid Source artifacts');
  const name = `source-evidence-node24-${commit}-${run.id}-${run.run_attempt}`;
  const matches = list.artifacts.filter(item => item.name === name);
  assert.equal(matches.length, 1, 'Expected a single exact Source receipt');
  const artifact = matches[0];
  assert(artifact.expired === false && Date.parse(artifact.expires_at) > Date.now()
    && artifact.workflow_run?.id === run.id && artifact.workflow_run?.head_sha === commit, 'Source receipt is stale or mismatched');
  const receipt = await readArtifact(artifact);
  assert(receipt.schemaVersion === 1 && receipt.repository === repository && receipt.sha === commit
    && receipt.run === run.id && receipt.attempt === run.run_attempt && receipt.status === 'passed', 'Source receipt identity changed');
  const node = receipt.identity?.node;
  assert(receipt.identity?.nodeMajor === 24 && typeof node === 'string' && /^v24\.[0-9]{1,3}\.[0-9]{1,3}$/.test(node), 'Expected an exact Node 24 patch version');
  return node.slice(1);
}

export function assertCompletionContext(env) {
  assert.equal(env.GITHUB_ACTIONS, 'true'); assert.equal(env.GITHUB_REPOSITORY, repository);
  assert.equal(env.GITHUB_EVENT_NAME, 'workflow_dispatch'); assert.equal(env.GITHUB_REF, 'refs/heads/main');
  assert.equal(env.GITHUB_WORKFLOW_REF, `${repository}/${workflow}@refs/heads/main`);
}
async function main() {
  assertCompletionContext(process.env);
  const evidence = await resolveDispatch(process.env.STAGED_RUN);
  await writeFile('.verification/resolved-release.json', JSON.stringify(evidence, null, 2) + '\n', { mode: 0o600 });
  const { appendFile } = await import('node:fs/promises');
  assert(process.env.GITHUB_OUTPUT);
  const numericCompletion = /^[1-9]\d*$/.test(process.env.STAGED_RUN);
  const sourceAdapter = spawnSync('git', ['cat-file', '-e', evidence.commit + ':.github/workflow-adapter.json'], { stdio: 'ignore' });
  const node = numericCompletion && sourceAdapter.status === 0 ? await sourceRuntime(evidence.commit) : '';
  await appendFile(process.env.GITHUB_OUTPUT, `run=${evidence.runId}\nartifact=${evidence.artifactId}\ncommit=${evidence.commit}\nnode=${node}\n`);
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) main().catch(() => { console.error('Original staging evidence or npm inspection unavailable or invalid; no writes permitted.'); process.exitCode = 1; });
