import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm, readdir } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { inflateRawSync } from "node:zlib";

// Read actual ZIP contents, rather than accepting a 200 response as a download.
function unzip(buffer) {
  const files = new Map();
  for (let i = 0; i < buffer.length - 46; i++) {
    if (buffer.readUInt32LE(i) !== 0x02014b50) continue;
    const method = buffer.readUInt16LE(i + 10);
    const size = buffer.readUInt32LE(i + 20);
    const length = buffer.readUInt16LE(i + 28);
    const name = buffer.subarray(i + 46, i + 46 + length).toString();
    const offset = buffer.readUInt32LE(i + 42);
    const start =
      offset +
      30 +
      buffer.readUInt16LE(offset + 26) +
      buffer.readUInt16LE(offset + 28);
    const bytes = buffer.subarray(start, start + size);
    files.set(name, method === 8 ? inflateRawSync(bytes) : bytes);
  }
  return files;
}

test("persistent local API integration", async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "gitmusic-test-"));
  let child;
  const port = 18000 + Math.floor(Math.random() * 10000);
  const base = `http://127.0.0.1:${port}/api`;
  async function start() {
    child = spawn(process.execPath, ["src/server.js"], {
      cwd: new URL("..", import.meta.url),
      env: {
        ...process.env,
        PORT: String(port),
        SUPABASE_URL: "",
        SUPABASE_PUBLISHABLE_KEY: "",
        GITMUSIC_DATA_DIR: path.join(directory, "data"),
        GITMUSIC_UPLOADS_DIR: path.join(directory, "uploads"),
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    await new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error("Server startup timed out")),
        10000,
      );
      child.stdout.on("data", (data) => {
        if (data.toString().includes("listening")) {
          clearTimeout(timer);
          resolve();
        }
      });
      child.once("error", reject);
      child.once("exit", (code) => {
        clearTimeout(timer);
        if (code) reject(new Error(`Server exited ${code}`));
      });
    });
  }
  async function stop() {
    const exited = new Promise((resolve) => child.once("exit", resolve));
    child.kill();
    await exited;
  }
  let token = "";
  async function raw(url, method = "GET", body, auth = token) {
    const match = url.match(/^\/repositories\/([^/?]+)/);
    let revision;
    if (match && method !== 'GET') {
      const response = await fetch(base + '/repositories/' + match[1], {headers: auth ? {Authorization: `Bearer ${auth}`} : {}});
      const snapshot = await response.json(); revision = snapshot.repository?.revision || 0;
    }
    return fetch(base + url, {
      method,
      headers: {
        ...(revision !== undefined ? {'If-Match': String(revision)} : {}),
        ...(auth ? { Authorization: `Bearer ${auth}` } : {}),
        ...(body && !(body instanceof FormData)
          ? { "Content-Type": "application/json" }
          : {}),
      },
      body:
        body instanceof FormData
          ? body
          : body === undefined
            ? undefined
            : JSON.stringify(body),
    });
  }
  async function request(
    url,
    method = "GET",
    body,
    status = 200,
    auth = token,
  ) {
    const res = await raw(url, method, body, auth);
    const data = await res.json();
    assert.equal(res.status, status, JSON.stringify(data));
    return data;
  }
  const register = (name) =>
    request(
      "/auth/register",
      "POST",
      {
        username: name,
        email: `${name}@example.com`,
        password: "Integration123!",
      },
      201,
      "",
    );
  let owner, viewer, stranger, repo, first, second, audio;
  async function upload(contents, name = "notes.txt", auth = token) {
    const form = new FormData();
    form.append("files", new Blob([contents]), name);
    return request(repo + "/push", "POST", form, 200, auth);
  }
  try {
    await start();
    await t.test(
      "registration, invalid credentials, profile and private access",
      async () => {
        owner = await register("owner");
        token = owner.token;
        viewer = await register("viewer");
        stranger = await register("stranger");
        await request(
          "/auth/login",
          "POST",
          { email: owner.user.email, password: "wrong" },
          401,
          "",
        );
        await request("/users/me", "PATCH", {
          username: "owner-renamed",
          profileDescription: "Producer",
        });
        const created = await request(
          "/repositories",
          "POST",
          {
            name: "Integration",
            visibility: "private",
            dawFormat: "Ableton",
            bpm: 128,
            musicalKey: "A Minor",
          },
          201,
        );
        assert.equal(created.repository.bpm, 128);
        repo = "/repositories/" + created.repository.id;
        for (const suffix of ["", "/compare?base=x&head=y", "/pull?format=zip"])
          await request(repo + suffix, "GET", undefined, 403, stranger.token);
        await request(
          repo + "/collaborators",
          "POST",
          { identifier: viewer.user.email, role: "viewer" },
          201,
        );
        assert.equal(
          (await request(repo, "GET", undefined, 200, viewer.token)).role,
          "viewer",
        );
      },
    );
    await t.test(
      "viewer denied all repository writes and uploads leave no orphan bytes",
      async () => {
        const before = await readdir(path.join(directory, "uploads"));
        for (const [suffix, method, body] of [
          ["/plugins", "POST", { name: "X" }],
          ["/commits", "POST", { message: "X" }],
          ["/branches", "POST", { name: "X" }],
          ["/checkout", "POST", { branchName: "main" }],
          ["/merge", "POST", {}],
          ["/publish", "POST", { title: "X" }],
          ["/collaborators", "POST", {}],
        ])
          await request(repo + suffix, method, body, 403, viewer.token);
        const form = new FormData();
        form.append("files", new Blob(["denied"]), "denied.txt");
        await request(repo + "/push", "POST", form, 403, viewer.token);
        assert.deepEqual(
          await readdir(path.join(directory, "uploads")),
          before,
        );
      },
    );
    await t.test(
      "plugin CRUD, owner role changes and editor rights",
      async () => {
        let result = await request(
          repo + "/plugins",
          "POST",
          {
            name: "Synth",
            version: "1",
            manufacturer: "Test",
            type: "Instrument",
          },
          201,
        );
        const plugin = result.plugins[0].id;
        result = await request(repo + "/plugins/" + plugin, "PUT", {
          version: "2",
        });
        assert.equal(result.plugins[0].version, "2");
        await request(
          repo + "/plugins/" + plugin,
          "DELETE",
          undefined,
          403,
          viewer.token,
        );
        await request(repo + "/plugins/" + plugin, "DELETE");
        await request(repo + "/collaborators/" + viewer.user.id, "PATCH", {
          role: "editor",
        });
        await request(
          repo + "/plugins",
          "POST",
          { name: "Editor synth" },
          201,
          viewer.token,
        );
        await request(
          repo + "/collaborators/" + owner.user.id,
          "PATCH",
          { role: "viewer" },
          400,
        );
        await request(repo + "/collaborators/" + viewer.user.id, "PATCH", {
          role: "viewer",
        }, 409);
        await request(repo + '/commits', 'POST', {message: 'Editor plugin snapshot', fileIds: []}, 201, viewer.token);
        await request(repo + "/collaborators/" + viewer.user.id, "PATCH", {role: "viewer"});
      },
    );
    await t.test(
      "real uploads, separate partial staging, checksum comparison and immutable old downloads",
      async () => {
        await upload("version one");
        assert.equal((await request(repo)).repository.commits.length, 2);
        first = (
          await request(repo + "/commits", "POST", { message: "First" }, 201)
        ).commit;
        await upload("version two");
        await upload("not selected", "extra.txt");
        const state = (await request(repo)).repository;
        second = (
          await request(
            repo + "/commits",
            "POST",
            {
              message: "Second",
              fileIds: [
                state.stagedFiles.find((f) => f.name === "notes.txt").id,
              ],
            },
            201,
          )
        ).commit;
        assert.equal(second.projectState.length, 1);
        await request(repo + '/commits', 'POST', { message: 'Invalid selection', fileIds: ['missing'] }, 400);
        await request(repo + '/branches', 'POST', { name: 'would-discard-upload' }, 409);
        await request(repo + '/checkout', 'POST', { branchName: 'main' }, 409);
        await request(repo + '/merge', 'POST', { sourceBranchName: 'main', destinationBranchName: 'main', preview: true }, 409);
        await request(repo + '/restore/' + first.id, 'POST', {}, 403, viewer.token);
        const diff = await request(
          repo + `/compare?base=${first.id}&head=${second.id}`,
        );
        assert.equal(diff.diff.modified.length, 1);
        const res = await raw(repo + `/pull?commitId=${first.id}&format=zip`);
        assert.equal(res.status, 200);
        const zip = unzip(Buffer.from(await res.arrayBuffer()));
        assert.equal(zip.get("project/notes.txt").toString(), "version one");
        assert.ok(zip.has("gitmusic-manifest.json"));
        const single = await raw(
          repo +
            `/pull?commitId=${second.id}&fileId=${second.projectState[0].id}`,
        );
        assert.equal(await single.text(), "version two");
        await request(
          repo + "/pull?commitId=missing&format=zip",
          "GET",
          undefined,
          404,
        );
        const form = new FormData();
        form.append("files", new Blob(["valid"]), "valid.txt");
        form.append("files", new Blob(["bad"]), "bad.exe");
        const before = await readdir(path.join(directory, "uploads"));
        await request(repo + "/push", "POST", form, 400);
        assert.deepEqual(
          await readdir(path.join(directory, "uploads")),
          before,
        );
      },
    );
    await t.test("restore, branch checkout and two-parent merge", async () => {
      await request(repo + "/restore/" + first.id, "POST", {});
      await request(
        repo + "/branches",
        "POST",
        { name: "alternate", sourceCommitId: first.id },
        201,
      );
      await upload("branch bytes");
      await request(repo + "/commits", "POST", { message: "Alternate" }, 201);
      const body = {
        sourceBranchName: "alternate",
        destinationBranchName: "main",
      };
      const preview = await request(repo + "/merge", "POST", {
        ...body,
        preview: true,
      });
      assert.equal(preview.incomingChanges.length, 1);
      const result = await request(repo + "/merge", "POST", {...body, previewToken: preview.previewToken, acceptConflicts: true});
      assert.ok(result.repository.commits[0].secondParentCommitId);
      await request(repo + "/checkout", "POST", { branchName: "alternate" });
      await request(repo + "/checkout", "POST", { branchName: "main" });
    });
    await t.test(
      "publishing requires real audio, streams exact bytes, likes and comments persist",
      async () => {
        await request(
          repo + "/publish",
          "POST",
          { title: "No audio", sourceCommitId: first.id },
          400,
        );
        // A valid tiny PCM WAV, not a fabricated successful playback response.
        audio = Buffer.alloc(44 + 8000);
        audio.write("RIFF");
        audio.writeUInt32LE(audio.length - 8, 4);
        audio.write("WAVEfmt ", 8);
        audio.writeUInt32LE(16, 16);
        audio.writeUInt16LE(1, 20);
        audio.writeUInt16LE(1, 22);
        audio.writeUInt32LE(8000, 24);
        audio.writeUInt32LE(16000, 28);
        audio.writeUInt16LE(2, 32);
        audio.writeUInt16LE(16, 34);
        audio.write("data", 36);
        audio.writeUInt32LE(8000, 40);
        await upload(audio, "mix.wav");
        const saved = await request(
          repo + "/commits",
          "POST",
          { message: "Render" },
          201,
        );
        const published = await request(
          repo + "/publish",
          "POST",
          {
            title: "Real mix",
            sourceCommitId: saved.commit.id,
            audioFileId: saved.commit.projectState.find(
              (f) => f.name === "mix.wav",
            ).id,
          },
          201,
        );
        const track = "/tracks/" + published.track.id;
        const stream = await raw(track + "/stream");
        assert.match(stream.headers.get("content-type"), /audio/);
        assert.deepEqual(Buffer.from(await stream.arrayBuffer()), audio);
        assert.equal((await request(track + "/like", "POST", {})).liked, true);
        assert.equal((await request(track + "/like", "POST", {})).liked, false);
        await request(track + "/comments", "POST", { text: "Nice mix" }, 201);
        await request(track + "/comments", "POST", { text: " " }, 400);
        await request(track + "/like", "POST", {}, 401, "");
      },
    );
    await t.test(
      "backend process restart preserves session, profile, repository, bytes and social data",
      async () => {
        await stop();
        await start();
        assert.equal(
          (await request("/users/me")).user.username,
          "owner-renamed",
        );
        assert.ok((await request(repo)).repository.commits.length > 3);
        const file = first.projectState[0];
        assert.equal(
          await (
            await raw(repo + `/pull?commitId=${first.id}&fileId=${file.id}`)
          ).text(),
          "version one",
        );
        const tracks = await request("/tracks");
        assert.equal(tracks.tracks[0].comments[0].text, "Nice mix");
        assert.deepEqual(
          Buffer.from(
            await (
              await raw("/tracks/" + tracks.tracks[0].id + "/stream")
            ).arrayBuffer(),
          ),
          audio,
        );
      },
    );
    await t.test("logout revokes the saved local session", async () => {
      await request("/auth/logout", "POST", {});
      await request("/users/me", "GET", undefined, 401);
      const login = await request(
        "/auth/login",
        "POST",
        { email: owner.user.email, password: "Integration123!" },
        200,
        "",
      );
      assert.ok(login.token);
    });
  } finally {
    if (child && child.exitCode === null) await stop();
    assert.ok(path.resolve(directory).startsWith(path.join(os.tmpdir(), 'gitmusic-test-')));
    await rm(directory, { recursive: true, force: true });
  }
});
