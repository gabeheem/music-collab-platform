import assert from 'node:assert/strict';

const base = 'http://localhost:8000/api';
const suffix = Date.now();
const password = 'TestPassword123!';
let token = '';

async function request(method, path, body, status = 200, auth = token) {
  const headers = {};
  if (auth) headers.Authorization = 'Bearer ' + auth;
  const match = path.match(/^\/repositories\/([^/?]+)/);
  if (match && method !== 'GET') {
    const snapshot = await fetch(base + '/repositories/' + match[1], {headers});
    const data = await snapshot.json();
    headers['If-Match'] = String(data.repository?.revision || 0);
  }
  const options = { method, headers };
  if (body instanceof FormData) {
    options.body = body;
  } else if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    options.body = JSON.stringify(body);
  }
  const response = await fetch(base + path, options);
  const data = await response.json();
  assert.equal(response.status, status, method + ' ' + path + ': ' + JSON.stringify(data));
  return data;
}

const health = await request('GET', '/health');
assert.equal(health.status, 'ok');
assert.equal(health.authMode, 'local-persistent', 'Use a disposable local server');

const owner = await request('POST', '/auth/register', {
  username: 'owner' + suffix,
  email: 'owner' + suffix + '@example.com',
  password
}, 201);
const login = await request('POST', '/auth/login', { email: owner.user.email, password });
token = login.token;
assert.equal((await request('GET', '/users/me')).user.id, owner.user.id);

const viewer = await request('POST', '/auth/register', {
  username: 'viewer' + suffix,
  email: 'viewer' + suffix + '@example.com',
  password
}, 201, '');
console.log('PASS: account registration, login and profile');

const created = await request('POST', '/repositories', {
  name: 'api-check-' + suffix,
  description: 'Temporary integration test',
  visibility: 'private'
}, 201);
const repo = '/repositories/' + created.repository.id;
assert.equal(created.repository.ownerId, owner.user.id);
await request('GET', repo, undefined, 403, viewer.token);
await request('POST', repo + '/collaborators', {
  identifier: viewer.user.username, role: 'viewer'
}, 201);
assert.equal((await request('GET', repo, undefined, 200, viewer.token)).role, 'viewer');
await request('POST', repo + '/checkout', { branchName: 'main' }, 403, viewer.token);
console.log('PASS: repository creation and access checks');

async function upload(text) {
  const form = new FormData();
  form.append('files', new Blob([text]), 'notes.txt');
  return request('POST', repo + '/push', form);
}

const firstUpload = await upload('version one');
assert.equal(firstUpload.stagedFiles.length, 1);
assert.equal((await request('GET', repo)).repository.commits.length, 1);
const first = await request('POST', repo + '/commits', { message: 'First version' }, 201);
await upload('version two');
const second = await request('POST', repo + '/commits', { message: 'Second version' }, 201);
const diff = await request('GET', repo + '/compare?base=' + first.commit.id + '&head=' + second.commit.id);
assert.equal(diff.diff.modified.length, 1);
assert.notEqual(first.commit.projectState[0].checksum, second.commit.projectState[0].checksum);
console.log('PASS: file upload, separate commits, version comparison');

const pulled = await request('GET', repo + '/pull?commitId=' + first.commit.id);
assert.equal(pulled.commitId, first.commit.id);
assert.equal(pulled.files[0].checksum, first.commit.projectState[0].checksum);
const restored = await request('POST', repo + '/restore/' + first.commit.id);
assert.equal(restored.repository.stagedFiles[0].checksum, first.commit.projectState[0].checksum);
console.log('PASS: pull manifest and restore (not actual file download)');

await request('POST', repo + '/branches', { name: 'test', sourceCommitId: 'missing' }, 404);
const branch = await request('POST', repo + '/branches', { name: 'test', sourceCommitId: first.commit.id }, 201);
assert.equal(branch.repository.activeBranch, 'test');
await upload('branch version');
await request('POST', repo + '/commits', { message: 'Branch version' }, 201);
const merge = { sourceBranchName: 'test', destinationBranchName: 'main' };
const preview = await request('POST', repo + '/merge', { ...merge, preview: true });
assert.equal(preview.preview, true);
const merged = await request('POST', repo + '/merge', { ...merge, previewToken: preview.previewToken, acceptConflicts: true });
assert.equal(merged.repository.activeBranch, 'main');
assert.ok(merged.repository.commits[0].secondParentCommitId);
console.log('PASS: branch creation, merge preview and merge');

console.log('API integration checks passed.');
