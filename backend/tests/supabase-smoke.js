import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createClient } from '@supabase/supabase-js';
import { createApp } from '../src/app.js';

const { SUPABASE_URL: url, SUPABASE_SERVICE_ROLE_KEY: key } = process.env;
assert.ok(url && key, 'Configure the authorized Supabase test project first.');
delete process.env.SUPABASE_PUBLISHABLE_KEY;
const admin = createClient(url, key);
const suffix = randomUUID();
const credentials = { username: 'smoke-' + suffix, email: suffix + '@example.com', password: randomUUID() };
let server;
let base;
let token;
let userId;
let repoId;
let revision;
let stage;

async function start() {
  server = createApp().listen(0, '127.0.0.1');
  await once(server, 'listening');
  base = 'http://127.0.0.1:' + server.address().port + '/api';
}

async function stop() {
  if (server?.listening) await new Promise(resolve => server.close(resolve));
}

async function request(path, { method = 'GET', body, guest = false, status = 200, bytes = false } = {}) {
  stage = method + ' ' + path;
  const headers = {};
  if (!guest && token) headers.Authorization = 'Bearer ' + token;
  if (revision !== undefined) headers['If-Match'] = String(revision);
  if (body && !(body instanceof FormData)) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(body);
  }
  const response = await fetch(base + path, { method, headers, body });
  assert.equal(response.status, status, stage);
  if (bytes) return Buffer.from(await response.arrayBuffer());
  const data = await response.json();
  if (data.repository) revision = data.repository.revision;
  return data;
}

try {
  await start();
  assert.equal((await request('/health')).storageMode, 'supabase');
  const account = await request('/auth/register', { method: 'POST', body: credentials, status: 201 });
  userId = account.user.id;
  token = (await request('/auth/login', { method: 'POST', body: credentials })).token;
  const { repository } = await request('/repositories', {
    method: 'POST', body: { name: 'Smoke ' + suffix, visibility: 'private' }, status: 201
  });
  repoId = repository.id;
  const repo = '/repositories/' + repoId;
  const wav = Buffer.alloc(44 + 8000);
  wav.write('RIFF');
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(8000, 24);
  wav.writeUInt32LE(16000, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(8000, 40);
  const form = new FormData();
  form.append('files', new Blob([wav], { type: 'audio/wav' }), 'mix.wav');
  await request(repo + '/push', { method: 'POST', body: form });
  await request(repo);
  const { commit } = await request(repo + '/commits', {
    method: 'POST', body: { message: 'Save mix' }, status: 201
  });
  const file = commit.projectState[0];
  const pull = repo + '/pull?commitId=' + commit.id + '&fileId=' + file.id;
  assert.deepEqual(await request(pull, { bytes: true }), wav);
  await request(pull, { guest: true, status: 403 });
  const { track } = await request(repo + '/publish', {
    method: 'POST', body: { title: 'Smoke mix', sourceCommitId: commit.id, audioFileId: file.id }, status: 201
  });
  const trackPath = '/tracks/' + track.id;
  await request(trackPath + '/like', { method: 'POST', body: {} });
  await request(trackPath + '/comments', { method: 'POST', body: { text: 'Smoke comment' }, status: 201 });
  await stop();
  await start();
  assert.equal((await request('/users/me')).user.id, userId);
  assert.deepEqual(await request(pull, { bytes: true }), wav);
  assert.deepEqual(await request(trackPath + '/stream', { guest: true, bytes: true }), wav);
  await request('/auth/logout', { method: 'POST', body: {} });
  await request('/users/me', { status: 401 });
  console.log('Supabase smoke passed: sign-in, private upload, commit, download, guest denial, publishing, playback, social writes, restart and logout.');
} catch (error) {
  console.error('Supabase smoke failed at', stage, error.name, error.code ?? '', error.actual ?? '', error.expected ?? '');
  process.exitCode = 1;
} finally {
  await stop();
  if (repoId) {
    const bucket = admin.storage.from('gitmusic-files');
    const { data, error } = await bucket.list(repoId + '/project');
    const removal = data?.length ? await bucket.remove(data.map(file => repoId + '/project/' + file.name)) : null;
    if (error || removal?.error) {
      console.error('Could not clean up smoke files for repository', repoId);
      process.exitCode = 1;
    }
  }
  if (userId) {
    const { error } = await admin.from('users').delete().eq('id', userId);
    if (error) {
      console.error('Could not clean up smoke user', userId);
      process.exitCode = 1;
    }
  }
}
