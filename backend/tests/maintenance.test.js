import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, readdir, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { previewMerge } from "../src/repository-state.js";

test("maintenance regression workflows", async (t) => {
  const directory = await mkdtemp(
    path.join(os.tmpdir(), "gitmusic-maintenance-"),
  );
  process.env.GITMUSIC_DATA_DIR = path.join(directory, "data");
  process.env.GITMUSIC_UPLOADS_DIR = path.join(directory, "uploads");
  process.env.SUPABASE_URL = "";
  process.env.SUPABASE_PUBLISHABLE_KEY = "";
  const { createApp } = await import("../src/app.js");
  let server, base;
  async function start() {
    server = createApp().listen(0, "127.0.0.1");
    await new Promise((resolve) => server.once("listening", resolve));
    base = `http://127.0.0.1:${server.address().port}/api`;
  }
  async function stop() {
    await new Promise((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  }
  let owner, editor, viewer;
  async function request(
    url,
    method = "GET",
    body,
    status = 200,
    auth = owner?.token,
    revision = "auto",
  ) {
    const headers = auth ? { Authorization: `Bearer ${auth}` } : {};
    if (method !== "GET" && /^\/repositories\/[^/?]+/.test(url)) {
      const repoPath = url.match(/^\/repositories\/[^/?]+/)[0];
      if (revision === "auto") {
        const response = await fetch(base + repoPath, { headers });
        revision = (await response.json()).repository?.revision || 0;
      }
      if (revision !== null) headers["If-Match"] = String(revision);
    }
    if (body !== undefined && !(body instanceof FormData))
      headers["Content-Type"] = "application/json";
    const response = await fetch(base + url, {
      method,
      headers,
      body:
        body instanceof FormData
          ? body
          : body === undefined
            ? undefined
            : JSON.stringify(body),
    });
    const data = await response.json();
    assert.equal(
      response.status,
      status,
      `${method} ${url}: ${JSON.stringify(data)}`,
    );
    return data;
  }
  const register = (username) =>
    request(
      "/auth/register",
      "POST",
      {
        username,
        email: `${username}@example.com`,
        password: "Maintenance123!",
      },
      201,
      "",
    );
  async function create(name = "Maintenance") {
    const result = await request(
      "/repositories",
      "POST",
      { name, visibility: "private" },
      201,
    );
    const repo = "/repositories/" + result.repository.id;
    await request(
      repo + "/collaborators",
      "POST",
      { identifier: editor.user.username, role: "editor" },
      201,
    );
    await request(
      repo + "/collaborators",
      "POST",
      { identifier: viewer.user.username, role: "viewer" },
      201,
    );
    return repo;
  }
  async function upload(
    repo,
    text,
    name = "notes.txt",
    auth = owner.token,
    revision = "auto",
    status = 200,
  ) {
    const form = new FormData();
    form.append("files", new Blob([text]), name);
    return request(repo + "/push", "POST", form, status, auth, revision);
  }
  const commit = (repo, message, auth = owner.token, fileIds) =>
    request(
      repo + "/commits",
      "POST",
      { message, ...(fileIds === undefined ? {} : { fileIds }) },
      201,
      auth,
    );
  try {
    await start();
    owner = await register("maintenance-owner");
    editor = await register("maintenance-editor");
    viewer = await register("maintenance-viewer");
    await t.test(
      "required revisions and stale tabs cannot mutate or discard current work",
      async () => {
        const repo = await create();
        const old = (await request(repo)).repository.revision;
        await request(
          repo + "/plugins",
          "POST",
          { name: "Missing revision" },
          428,
          owner.token,
          null,
        );
        await upload(repo, "saved work");
        const current = (await request(repo)).repository;
        assert.ok(current.revision > old);
        assert.equal(current.pendingOwnerId, owner.user.id);
        await request(
          repo + "/restore/" + current.commits[0].id,
          "POST",
          {},
          409,
          owner.token,
          old,
        );
        await request(
          repo + "/plugins",
          "POST",
          { name: "Stale plugin" },
          409,
          owner.token,
          old,
        );
        assert.equal(
          (await request(repo)).repository.stagedFiles[0].checksum,
          current.stagedFiles[0].checksum,
        );
        const files = await readdir(process.env.GITMUSIC_UPLOADS_DIR);
        await upload(
          repo,
          "stale overwrite",
          "notes.txt",
          owner.token,
          old,
          409,
        );
        assert.deepEqual(
          await readdir(process.env.GITMUSIC_UPLOADS_DIR),
          files,
        );
        await commit(repo, "Owner work");
        await request(
          repo + "/commits",
          "POST",
          { message: "No changes" },
          400,
        );
      },
    );
    await t.test('overlapping uploads accept one revision and clean up the loser', async () => {
      const repo = await create('Upload race');
      const revision = (await request(repo)).repository.revision;
      const before = await readdir(process.env.GITMUSIC_UPLOADS_DIR);
      const attempts = ['one', 'two'].map(async name => {
        const body = new FormData(); body.append('files', new Blob([name.repeat(10000)]), name + '.txt');
        const response = await fetch(base + repo + '/push', {method:'POST',headers:{Authorization:`Bearer ${owner.token}`,'If-Match':String(revision)},body});
        await response.json(); return response.status;
      });
      assert.deepEqual((await Promise.all(attempts)).sort(), [200,409]);
      assert.equal((await readdir(process.env.GITMUSIC_UPLOADS_DIR)).length, before.length + 1);
      assert.equal((await request(repo)).repository.stagedFiles.length, 1);
    });
    await t.test(
      "pending work is protected from other editors and removal until saved",
      async () => {
        const repo = await create();
        await upload(repo, "editor work", "notes.txt", editor.token);
        const current = (await request(repo)).repository;
        assert.equal(current.pendingOwnerId, editor.user.id);
        await upload(
          repo,
          "owner overwrite",
          "notes.txt",
          owner.token,
          "auto",
          423,
        );
        await request(
          repo + "/restore/" + current.commits[0].id,
          "POST",
          {},
          423,
        );
        await request(
          repo + "/plugins",
          "POST",
          { name: "Owner cannot change pending work" },
          423,
        );
        await request(
          repo + "/collaborators/" + editor.user.id,
          "DELETE",
          undefined,
          409,
        );
        await commit(repo, "Editor save", editor.token);
        await request(repo + "/collaborators/" + editor.user.id, "DELETE");
        await request(repo, "GET", undefined, 403, editor.token);
        await upload(repo, "revoked", "notes.txt", editor.token, "auto", 403);
      },
    );
    await t.test(
      "collaborator removal requires ownership and cannot remove owner",
      async () => {
        const repo = await create();
        await request(
          repo + "/collaborators/" + viewer.user.id,
          "DELETE",
          undefined,
          403,
          editor.token,
        );
        await request(
          repo + "/collaborators/" + owner.user.id,
          "DELETE",
          undefined,
          400,
        );
        await request(repo + "/collaborators/" + viewer.user.id, "DELETE");
        await request(repo, "GET", undefined, 403, viewer.token);
        await request(
          repo + "/collaborators/missing",
          "DELETE",
          undefined,
          404,
        );
      },
    );
    await t.test(
      "plugin-only commits, checkout, restore and manifests preserve snapshots",
      async () => {
        const repo = await create();
        let result = await request(
          repo + "/plugins",
          "POST",
          {
            name: "Synth",
            version: "1",
            manufacturer: "Maker",
            type: "Instrument",
          },
          201,
        );
        const pluginId = result.plugins[0].id;
        const first = (await commit(repo, "Plugin v1", owner.token, [])).commit;
        assert.equal(first.pluginState[0].version, "1");
        await request(repo + "/branches", "POST", { name: "alternate" }, 201);
        await request(repo + "/plugins/" + pluginId, "PUT", { version: "2" });
        const second = (await commit(repo, "Plugin v2", owner.token, []))
          .commit;
        const comparison = await request(
          repo + `/compare?base=${first.id}&head=${second.id}`,
        );
        assert.equal(comparison.pluginDiff.modified[0].before.version, "1");
        assert.equal(comparison.pluginDiff.modified[0].after.version, "2");
        await request(repo + "/checkout", "POST", { branchName: "main" });
        assert.equal((await request(repo)).repository.plugins[0].version, "1");
        await request(repo + "/restore/" + second.id, "POST", {});
        assert.equal((await request(repo)).repository.plugins[0].version, "2");
        const manifest = await request(repo + "/pull?commitId=" + first.id);
        assert.equal(manifest.plugins[0].version, "1");
        assert.equal(manifest.pluginSnapshotAvailable, true);
        await request(repo + "/plugins/" + pluginId, "DELETE");
        const removed = await commit(repo, "Remove synth", owner.token, []);
        assert.deepEqual(removed.commit.pluginState, []);
      },
    );
    await t.test(
      "merge previews identify conflicts, require approval and expire after changes",
      async () => {
        const repo = await create();
        await upload(repo, "base");
        await commit(repo, "Base");
        await request(repo + "/branches", "POST", { name: "alternate" }, 201);
        await upload(repo, "source version");
        await commit(repo, "Source");
        await request(repo + "/checkout", "POST", { branchName: "main" });
        await upload(repo, "destination version");
        await commit(repo, "Destination");
        const merge = {
          sourceBranchName: "alternate",
          destinationBranchName: "main",
        };
        const preview = await request(repo + "/merge", "POST", {
          ...merge,
          preview: true,
        });
        assert.equal(preview.conflicts.length, 1);
        assert.equal(preview.conflicts[0].path, "project/notes.txt");
        await request(repo + "/merge", "POST", merge, 409);
        await request(
          repo + "/merge",
          "POST",
          { ...merge, previewToken: preview.previewToken },
          409,
        );
        await request(repo + "/branches", "POST", { name: "unrelated" }, 201);
        await request(repo + "/checkout", "POST", { branchName: "main" });
        await request(
          repo + "/merge",
          "POST",
          {
            ...merge,
            previewToken: preview.previewToken,
            acceptConflicts: true,
          },
          409,
        );
        const fresh = await request(repo + "/merge", "POST", {
          ...merge,
          preview: true,
        });
        const merged = await request(repo + "/merge", "POST", {
          ...merge,
          previewToken: fresh.previewToken,
          acceptConflicts: true,
        });
        assert.equal(
          merged.repository.commits[0].projectState[0].checksum,
          (await request(repo)).repository.commits.find(
            (c) => c.message === "Source",
          ).projectState[0].checksum,
        );
      },
    );
    await t.test(
      "invalid payloads produce client errors without changing revision",
      async () => {
        const repo = await create();
        const revision = (await request(repo)).repository.revision;
        for (const body of [
          { name: 4 },
          { name: "x", bpm: 0 },
          { name: "x", visibility: "unknown" },
        ])
          await request("/repositories", "POST", body, 400);
        await request(
          "/auth/login",
          "POST",
          { email: 4, password: [] },
          400,
          "",
        );
        await request("/users/me", "PATCH", { username: " " }, 400);
        await request(
          repo + "/plugins",
          "POST",
          { name: { invalid: true } },
          400,
        );
        await request(
          repo + "/collaborators",
          "POST",
          { identifier: editor.user.username, role: "owner" },
          400,
        );
        await request(repo + "/merge", "POST", { preview: "true" }, 400);
        assert.equal((await request(repo)).repository.revision, revision);
      },
    );
    let guestRepository, guestTrack;
    await t.test('guests can inspect public projects, download versions and stream published audio', async () => {
      const created = await request('/repositories','POST',{name:'Guest public project',visibility:'public'},201);
      guestRepository = '/repositories/' + created.repository.id;
      const initial = created.repository.commits[0].id;
      const audio = Buffer.alloc(44 + 16000);
      audio.write('RIFF'); audio.writeUInt32LE(audio.length - 8,4); audio.write('WAVEfmt ',8);
      audio.writeUInt32LE(16,16); audio.writeUInt16LE(1,20); audio.writeUInt16LE(1,22);
      audio.writeUInt32LE(8000,24); audio.writeUInt32LE(16000,28); audio.writeUInt16LE(2,32); audio.writeUInt16LE(16,34);
      audio.write('data',36); audio.writeUInt32LE(16000,40);
      await upload(guestRepository,audio,'guest-mix.wav');
      const saved = (await commit(guestRepository,'Public audio version')).commit;
      const published = await request(guestRepository + '/publish','POST',{title:'Guest audio',sourceCommitId:saved.id},201);
      guestTrack = published.track.id;
      const repositories = await request('/repositories','GET',undefined,200,'');
      assert.ok(repositories.repositories.some(repo=>guestRepository.endsWith(repo.id)));
      assert.ok(repositories.repositories.every(repo=>repo.visibility==='public'));
      assert.equal((await request(guestRepository,'GET',undefined,200,'')).role,null);
      const compared = await request(guestRepository + `/compare?base=${initial}&head=${saved.id}`,'GET',undefined,200,'');
      assert.equal(compared.diff.added.length,1);
      const manifest = await request(guestRepository + '/pull?commitId='+saved.id,'GET',undefined,200,'');
      assert.equal(manifest.files[0].id,saved.projectState[0].id);
      const download = await fetch(base + guestRepository + `/pull?commitId=${saved.id}&fileId=${saved.projectState[0].id}`);
      assert.equal(download.status,200); assert.deepEqual(Buffer.from(await download.arrayBuffer()),audio);
      const zip = await fetch(base + guestRepository + '/pull?format=zip');
      assert.equal(zip.status,200); assert.equal(Buffer.from(await zip.arrayBuffer()).readUInt32LE(0),0x04034b50);
      const stream = await fetch(base + '/tracks/' + guestTrack + '/stream');
      assert.equal(stream.status,200); assert.deepEqual(Buffer.from(await stream.arrayBuffer()),audio);
    });
    await t.test('guest access never grants private reads, profile access or mutations', async () => {
      const privateRepo = await create('Guest access must be denied');
      for (const suffix of ['', '/compare?base=x&head=y','/pull','/pull?format=zip']) await request(privateRepo+suffix,'GET',undefined,403,'');
      await request('/users/me','GET',undefined,401,'');
      await request('/repositories','POST',{name:'Unauthorized'},401,'');
      for (const [suffix,method,body] of [['/plugins','POST',{name:'No'}],['/commits','POST',{message:'No'}],['/branches','POST',{name:'No'}],['/checkout','POST',{branchName:'main'}],['/merge','POST',{preview:true}],['/publish','POST',{title:'No'}],['/collaborators','POST',{identifier:viewer.user.username}],['/collaborators/'+viewer.user.id,'DELETE',undefined]]) await request(guestRepository+suffix,method,body,401,'');
      const before = await readdir(process.env.GITMUSIC_UPLOADS_DIR);
      const form = new FormData(); form.append('files',new Blob(['blocked']),'blocked.txt');
      await request(guestRepository+'/push','POST',form,401,'');
      assert.deepEqual(await readdir(process.env.GITMUSIC_UPLOADS_DIR),before);
      await request('/tracks/'+guestTrack+'/like','POST',{},401,'');
      await request('/tracks/'+guestTrack+'/comments','POST',{text:'No'},401,'');
      const tracks = await request('/tracks','GET',undefined,200,'');
      assert.deepEqual(tracks.tracks.find(track=>track.id===guestTrack).likes,[]);
    });
    await t.test(
      "legacy snapshots keep unknown plugin history explicit after restart",
      async () => {
        const repo = await create("Legacy fixture");
        await upload(repo, "legacy bytes");
        const saved = (await commit(repo, "Legacy snapshot")).commit;
        await stop();
        const dbPath = path.join(
          process.env.GITMUSIC_DATA_DIR,
          "gitmusic-db.json",
        );
        const db = JSON.parse(await readFile(dbPath, "utf8"));
        const fixture = db.repositories.find((r) => repo.endsWith(r.id));
        delete fixture.revision;
        delete fixture.pendingOwnerId;
        for (const c of fixture.commits) delete c.pluginState;
        await writeFile(dbPath, JSON.stringify(db));
        await start();
        assert.equal((await request(repo)).repository.revision, 0);
        await request(
          repo + "/plugins",
          "POST",
          { name: "Current plugin" },
          201,
        );
        const restored = await request(
          repo + "/restore/" + saved.id,
          "POST",
          {},
        );
        assert.match(restored.message, /Legacy commit has no plugin snapshot/);
        assert.equal(restored.repository.plugins[0].name, "Current plugin");
        const manifest = await request(repo + "/pull?commitId=" + saved.id);
        assert.equal(manifest.pluginSnapshotAvailable, false);
      },
    );
  } finally {
    if (server?.listening) await stop();
    assert.ok(
      path
        .resolve(directory)
        .startsWith(path.join(os.tmpdir(), "gitmusic-maintenance-")),
    );
    await rm(directory, { recursive: true, force: true });
  }
});

test("three-way merge preserves destination-only edits and handles deletions and plugin conflicts", () => {
  const file = (location, checksum) => ({
    location,
    checksum,
    size: 1,
    name: location,
  });
  const plugin = (version) => ({
    id: "synth",
    name: "Synth",
    version,
    manufacturer: "Maker",
    type: "Instrument",
  });
  const repo = {
    revision: 1,
    plugins: [],
    branches: [
      { name: "main", latestCommitId: "destination" },
      { name: "alt", latestCommitId: "source" },
    ],
    commits: [
      {
        id: "base",
        projectState: [file("a", "base"), file("deleted", "base")],
        pluginState: [plugin("1")],
      },
      {
        id: "source",
        previousCommitId: "base",
        projectState: [file("a", "base")],
        pluginState: [plugin("2")],
      },
      {
        id: "destination",
        previousCommitId: "base",
        projectState: [
          file("a", "destination"),
          file("deleted", "destination"),
        ],
        pluginState: [plugin("3")],
      },
    ],
  };
  const result = previewMerge(repo, "alt", "main");
  assert.equal(result.pluginHistoryAvailable, true);
  assert.equal(
    result.projectState.find((f) => f.location === "a").checksum,
    "destination",
  );
  assert.ok(!result.projectState.some((f) => f.location === "deleted"));
  assert.ok(
    result.conflicts.some((c) => c.path === "deleted" && c.sourceDeleted),
  );
  assert.ok(result.conflicts.some((c) => c.kind === "plugin"));
  assert.equal(result.pluginState[0].version, "2");
  const aliasRepo = {...repo,branches:[...repo.branches,{name:'alias',latestCommitId:'source'}]};
  assert.notEqual(previewMerge(aliasRepo,'alias','main').previewToken,result.previewToken);
  const legacy = structuredClone(repo); delete legacy.commits.find(commit=>commit.id==='source').pluginState;
  assert.equal(previewMerge(legacy,'alt','main').pluginHistoryAvailable,false);
});
