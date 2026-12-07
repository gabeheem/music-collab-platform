import { createClient } from '@supabase/supabase-js';

const BUCKET_NAME = 'gitmusic-files';

function mapUser(row) {
  if (!row) return null;
  return {
    id: row.id,
    username: row.username,
    email: row.email,
    passwordHash: row.password_hash ?? '',
    dateJoined: row.date_joined,
    profileDescription: row.profile_description ?? ''
  };
}

function mapFile(row) {
  return {
    id: row.id,
    name: row.name,
    category: row.category,
    version: row.version,
    type: row.type,
    size: Number(row.size ?? 0),
    location: row.location,
    storageFilename: row.storage_filename ?? null,
    storagePath: row.storage_path ?? null,
    uploadDate: row.upload_date,
    checksum: row.checksum
  };
}

export class SupabaseStore {
  constructor(supabaseUrl, serviceRoleKey) {
    this.client = createClient(supabaseUrl, serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false }
    });
    this.bucket = BUCKET_NAME;
  }

  async deleteSession(token) {
    const { error } = await this.client.from('sessions').delete().eq('token', token);
    if (error) throw error;
  }

  async saveRepository(repo) {
    const { error } = await this.client.from('repositories')
      .update({ revision: repo.revision, pending_owner_id: repo.pendingOwnerId ?? null })
      .eq('id', repo.id);
    if (error) throw error;
  }

  async updateCollaboratorRole(repoId, userId, role) {
    const { error } = await this.client.from('collaborators').update({ role })
      .eq('repository_id', repoId).eq('user_id', userId);
    if (error) throw error;
  }

  async removeCollaborator(repoId, userId) {
    const { error } = await this.client.from('collaborators').delete()
      .eq('repository_id', repoId).eq('user_id', userId);
    if (error) throw error;
  }

  async deletePlugin(repoId, pluginId) {
    const { error } = await this.client.from('plugins').delete()
      .eq('repository_id', repoId).eq('id', pluginId);
    if (error) throw error;
    return (await this.getRepositoryById(repoId)).plugins;
  }

  async replacePlugins(repoId, plugins) {
    const { data: existing, error } = await this.client.from('plugins')
      .select('id').eq('repository_id', repoId);
    if (error) throw error;
    if (plugins.length) {
      const { error: writeError } = await this.client.from('plugins').upsert(
        plugins.map(({ id, name, version, manufacturer, type }) =>
          ({ id, repository_id: repoId, name, version, manufacturer, type }))
      );
      if (writeError) throw writeError;
    }
    const removed = existing.filter(row => !plugins.some(plugin => plugin.id === row.id));
    if (removed.length) {
      const { error: deleteError } = await this.client.from('plugins').delete()
        .eq('repository_id', repoId).in('id', removed.map(row => row.id));
      if (deleteError) throw deleteError;
    }
  }

  async findUserByEmail(email) {
    const { data, error } = await this.client
      .from('users')
      .select('*')
      .ilike('email', email.trim())
      .maybeSingle();
    if (error) throw error;
    return mapUser(data);
  }

  async findUserByUsernameOrEmail(identifier) {
    const clean = String(identifier).trim();
    const { data, error } = await this.client
      .from('users')
      .select('*')
      .or(`username.ilike.${clean},email.ilike.${clean}`)
      .maybeSingle();
    if (error) throw error;
    return mapUser(data);
  }

  async findUserById(id) {
    const { data, error } = await this.client
      .from('users')
      .select('*')
      .eq('id', id)
      .maybeSingle();
    if (error) throw error;
    return mapUser(data);
  }

  async usernameOrEmailExists(username, email) {
    const { data, error } = await this.client
      .from('users')
      .select('id')
      .or(`username.ilike.${username.trim()},email.ilike.${email.trim()}`)
      .limit(1);
    if (error) throw error;
    return (data ?? []).length > 0;
  }

  async usernameTakenByOther(username, currentUserId) {
    const { data, error } = await this.client
      .from('users')
      .select('id')
      .ilike('username', username.trim())
      .neq('id', currentUserId)
      .limit(1);
    if (error) throw error;
    return (data ?? []).length > 0;
  }

  async listUsers() {
    const { data, error } = await this.client
      .from('users')
      .select('*')
      .order('date_joined', { ascending: true });
    if (error) throw error;
    return (data ?? []).map(mapUser);
  }

  async createUser(user) {
    const { data, error } = await this.client
      .from('users')
      .insert({
        id: user.id,
        username: user.username,
        email: user.email,
        password_hash: user.passwordHash ?? '',
        date_joined: user.dateJoined,
        profile_description: user.profileDescription ?? ''
      })
      .select('*')
      .single();
    if (error) throw error;
    return mapUser(data);
  }

  async updateUser(userId, fields) {
    const payload = {};
    if (typeof fields.username === 'string') payload.username = fields.username;
    if (typeof fields.profileDescription === 'string') {
      payload.profile_description = fields.profileDescription;
    }
    const { data, error } = await this.client
      .from('users')
      .update(payload)
      .eq('id', userId)
      .select('*')
      .single();
    if (error) throw error;
    return mapUser(data);
  }

  async createSession(token, userId) {
    const { error } = await this.client
      .from('sessions')
      .insert({ token, user_id: userId });
    if (error) throw error;
  }

  async getUserBySessionToken(token) {
    if (!token) return null;
    const { data: session, error: sessionErr } = await this.client
      .from('sessions')
      .select('user_id')
      .eq('token', token)
      .maybeSingle();
    if (sessionErr) throw sessionErr;
    if (!session?.user_id) return null;
    return this.findUserById(session.user_id);
  }

  async hydrateRepository(repoRow) {
    if (!repoRow) return null;
    const repoId = repoRow.id;

    const [collabsRes, pluginsRes, branchesRes, commitsRes, filesRes] = await Promise.all([
      this.client
        .from('collaborators')
        .select('*, users(username)')
        .eq('repository_id', repoId)
        .order('date_added', { ascending: true }),
      this.client
        .from('plugins')
        .select('*')
        .eq('repository_id', repoId),
      this.client
        .from('branches')
        .select('*')
        .eq('repository_id', repoId)
        .order('creation_date', { ascending: true }),
      this.client
        .from('commits')
        .select('*')
        .eq('repository_id', repoId)
        .order('date', { ascending: false }),
      this.client
        .from('repository_files')
        .select('*')
        .eq('repository_id', repoId)
        .order('upload_date', { ascending: true })
    ]);

    for (const res of [collabsRes, pluginsRes, branchesRes, commitsRes, filesRes]) {
      if (res.error) throw res.error;
    }

    const rawFiles = filesRes.data ?? [];
    const staged = rawFiles.filter((r) => r.commit_id === null).map(mapFile);
    const filesByCommit = new Map();
    for (const r of rawFiles) {
      if (r.commit_id) {
        const list = filesByCommit.get(r.commit_id) ?? [];
        list.push(mapFile(r));
        filesByCommit.set(r.commit_id, list);
      }
    }

    return {
      id: repoRow.id,
      name: repoRow.name,
      description: repoRow.description ?? '',
      ownerId: repoRow.owner_id,
      creationDate: repoRow.creation_date,
      visibility: repoRow.visibility,
      activeBranch: repoRow.active_branch,
      revision: repoRow.revision,
      pendingOwnerId: repoRow.pending_owner_id,
      stagedFiles: staged,
      collaborators: (collabsRes.data ?? []).map((c) => ({
        userId: c.user_id,
        username: c.users?.username ?? '',
        role: c.role,
        dateAdded: c.date_added
      })),
      plugins: (pluginsRes.data ?? []).map((p) => ({
        id: p.id,
        name: p.name,
        version: p.version ?? '',
        manufacturer: p.manufacturer ?? '',
        type: p.type
      })),
      branches: (branchesRes.data ?? []).map((b) => ({
        id: b.id,
        name: b.name,
        creatorId: b.creator_id,
        creationDate: b.creation_date,
        latestCommitId: b.latest_commit_id
      })),
      commits: (commitsRes.data ?? []).map((c) => ({
        id: c.id,
        branch: c.branch,
        message: c.message,
        authorId: c.author_id,
        authorName: c.author_name,
        date: c.date,
        previousCommitId: c.previous_commit_id,
        secondParentCommitId: c.second_parent_commit_id,
        pluginState: c.plugin_state ?? undefined,
        projectState: c.project_state?.length ? c.project_state : filesByCommit.get(c.id) ?? []
      }))
    };
  }

  async listRepositoriesForUser(userId) {
    const { data, error } = await this.client
      .from('repositories')
      .select('*')
      .order('creation_date', { ascending: false });
    if (error) throw error;

    const hydrated = await Promise.all((data ?? []).map((r) => this.hydrateRepository(r)));
    return hydrated.filter((repo) => {
      if (repo.visibility === 'public') return true;
      if (!userId) return false;
      return (
        repo.ownerId === userId ||
        repo.collaborators.some((c) => c.userId === userId)
      );
    });
  }

  async getRepositoryById(repoId) {
    const { data, error } = await this.client
      .from('repositories')
      .select('*')
      .eq('id', repoId)
      .maybeSingle();
    if (error) throw error;
    return this.hydrateRepository(data);
  }

  async createRepository({ repoId, name, description, ownerId, ownerUsername, now, branchId, initialCommitId, visibility }) {
    const { error: repoErr } = await this.client.from('repositories').insert({
      id: repoId,
      name,
      description,
      owner_id: ownerId,
      creation_date: now,
      visibility,
      active_branch: 'main'
    });
    if (repoErr) throw repoErr;

    const { error: collabErr } = await this.client.from('collaborators').insert({
      id: `col-${repoId}`,
      repository_id: repoId,
      user_id: ownerId,
      role: 'owner',
      date_added: now
    });
    if (collabErr) throw collabErr;

    const { error: commitErr } = await this.client.from('commits').insert({
      id: initialCommitId,
      repository_id: repoId,
      branch: 'main',
      message: 'Initialize repository',
      author_id: ownerId,
      author_name: ownerUsername,
      date: now,
      previous_commit_id: null,
      second_parent_commit_id: null
    });
    if (commitErr) throw commitErr;

    const { error: branchErr } = await this.client.from('branches').insert({
      id: branchId,
      repository_id: repoId,
      name: 'main',
      creator_id: ownerId,
      creation_date: now,
      latest_commit_id: initialCommitId
    });
    if (branchErr) throw branchErr;

    return this.getRepositoryById(repoId);
  }

  async addCollaborator(repoId, { id, userId, role, dateAdded }) {
    const { error } = await this.client.from('collaborators').insert({
      id,
      repository_id: repoId,
      user_id: userId,
      role,
      date_added: dateAdded
    });
    if (error) throw error;
    const repo = await this.getRepositoryById(repoId);
    return repo.collaborators;
  }

  async addPlugin(repoId, plugin) {
    const { error } = await this.client.from('plugins').insert({
      id: plugin.id,
      repository_id: repoId,
      name: plugin.name,
      version: plugin.version,
      manufacturer: plugin.manufacturer,
      type: plugin.type
    });
    if (error) throw error;
    const repo = await this.getRepositoryById(repoId);
    return repo.plugins;
  }

  async updatePlugin(repoId, pluginId, updates) {
    const payload = {};
    if (updates.name !== undefined) payload.name = updates.name;
    if (updates.version !== undefined) payload.version = updates.version;
    if (updates.manufacturer !== undefined) payload.manufacturer = updates.manufacturer;
    if (updates.type !== undefined) payload.type = updates.type;

    const { error } = await this.client
      .from('plugins')
      .update(payload)
      .eq('id', pluginId)
      .eq('repository_id', repoId);
    if (error) throw error;
    const repo = await this.getRepositoryById(repoId);
    return repo.plugins;
  }

  async uploadToBucket(storagePath, buffer, contentType = 'application/octet-stream') {
    const { error } = await this.client.storage
      .from(this.bucket)
      .upload(storagePath, buffer, { contentType, upsert: true });
    if (error) throw error;
  }

  async downloadFromBucket(storagePath) {
    const { data, error } = await this.client.storage
      .from(this.bucket)
      .download(storagePath);
    if (error) throw error;
    const arrayBuffer = await data.arrayBuffer();
    return Buffer.from(arrayBuffer);
  }

  async upsertStagedFile(repoId, fileEntry) {
    const { data: existing, error: findErr } = await this.client
      .from('repository_files')
      .select('id')
      .eq('repository_id', repoId)
      .is('commit_id', null)
      .eq('location', fileEntry.location)
      .maybeSingle();
    if (findErr) throw findErr;

    const row = {
      id: existing?.id ?? fileEntry.id,
      repository_id: repoId,
      commit_id: null,
      name: fileEntry.name,
      category: fileEntry.category,
      version: fileEntry.version,
      type: fileEntry.type,
      size: fileEntry.size,
      location: fileEntry.location,
      storage_filename: fileEntry.storageFilename ?? null,
      storage_path: fileEntry.storagePath ?? null,
      upload_date: fileEntry.uploadDate,
      checksum: fileEntry.checksum
    };

    const { error } = existing
      ? await this.client.from('repository_files').update(row).eq('id', existing.id)
      : await this.client.from('repository_files').insert(row);
    if (error) throw error;

    const repo = await this.getRepositoryById(repoId);
    return repo.stagedFiles;
  }

  async createCommitFromStaged(repoId, branchName, commitMeta, stagedFiles) {
    const { error: commitErr } = await this.client.from('commits').insert({
      id: commitMeta.id,
      repository_id: repoId,
      branch: branchName,
      message: commitMeta.message,
      author_id: commitMeta.authorId,
      author_name: commitMeta.authorName,
      date: commitMeta.date,
      previous_commit_id: commitMeta.previousCommitId,
      second_parent_commit_id: commitMeta.secondParentCommitId,
      plugin_state: commitMeta.pluginState ?? [],
      project_state: stagedFiles
    });
    if (commitErr) throw commitErr;

    if (stagedFiles.length > 0) {
      const snapshotRows = stagedFiles.map((f, idx) => ({
        id: `${commitMeta.id}-f${idx}-${crypto.randomUUID().slice(0, 6)}`,
        repository_id: repoId,
        commit_id: commitMeta.id,
        name: f.name,
        category: f.category,
        version: f.version,
        type: f.type,
        size: f.size,
        location: f.location,
        storage_filename: f.storageFilename ?? null,
        storage_path: f.storagePath ?? null,
        upload_date: f.uploadDate,
        checksum: f.checksum
      }));
      const { error: snapErr } = await this.client.from('repository_files').insert(snapshotRows);
      if (snapErr) throw snapErr;
    }

    const { error: branchErr } = await this.client
      .from('branches')
      .update({ latest_commit_id: commitMeta.id })
      .eq('repository_id', repoId)
      .eq('name', branchName);
    if (branchErr) throw branchErr;

    return this.getRepositoryById(repoId);
  }

  async replaceStagedWithSnapshot(repoId, files) {
    const { error: delErr } = await this.client
      .from('repository_files')
      .delete()
      .eq('repository_id', repoId)
      .is('commit_id', null);
    if (delErr) throw delErr;

    if (files.length > 0) {
      const rows = files.map((f, idx) => ({
        id: `stg-${Date.now()}-${idx}-${crypto.randomUUID().slice(0, 6)}`,
        repository_id: repoId,
        commit_id: null,
        name: f.name,
        category: f.category,
        version: f.version,
        type: f.type,
        size: f.size,
        location: f.location,
        storage_filename: f.storageFilename ?? null,
        storage_path: f.storagePath ?? null,
        upload_date: f.uploadDate,
        checksum: f.checksum
      }));
      const { error: insErr } = await this.client.from('repository_files').insert(rows);
      if (insErr) throw insErr;
    }
  }

  async createBranch(repoId, { id, name, creatorId, creationDate, latestCommitId }, snapshotFiles) {
    const { error: brErr } = await this.client.from('branches').insert({
      id,
      repository_id: repoId,
      name,
      creator_id: creatorId,
      creation_date: creationDate,
      latest_commit_id: latestCommitId
    });
    if (brErr) throw brErr;

    const { error: repoErr } = await this.client
      .from('repositories')
      .update({ active_branch: name })
      .eq('id', repoId);
    if (repoErr) throw repoErr;

    await this.replaceStagedWithSnapshot(repoId, snapshotFiles);
    return this.getRepositoryById(repoId);
  }

  async checkoutBranch(repoId, branchName, snapshotFiles) {
    const { error } = await this.client
      .from('repositories')
      .update({ active_branch: branchName })
      .eq('id', repoId);
    if (error) throw error;

    await this.replaceStagedWithSnapshot(repoId, snapshotFiles);
    return this.getRepositoryById(repoId);
  }

  async listTracks() {
    const { data: tracks, error } = await this.client
      .from('published_tracks')
      .select('*')
      .order('publication_date', { ascending: false });
    if (error) throw error;

    const { data: likes, error: likesErr } = await this.client.from('track_likes').select('*');
    if (likesErr) throw likesErr;

    const { data: comments, error: commentsErr } = await this.client
      .from('track_comments')
      .select('*')
      .order('date', { ascending: true });
    if (commentsErr) throw commentsErr;

    return (tracks ?? []).map((t) => ({
      id: t.id,
      repositoryId: t.repository_id,
      repositoryName: t.repository_name,
      title: t.title,
      artistId: t.artist_id,
      artistName: t.artist_name,
      description: t.description ?? '',
      genre: t.genre,
      bpm: t.bpm,
      audioUrl: t.audio_url,
      audioFileName: t.audio_file_name ?? null,
      musicalKey: t.musical_key ?? '',
      storageFilename: t.storage_filename ?? null,
      storagePath: t.storage_path ?? null,
      sourceCommitId: t.source_commit_id,
      publicationDate: t.publication_date,
      likes: (likes ?? []).filter((l) => l.track_id === t.id).map((l) => l.user_id),
      comments: (comments ?? [])
        .filter((c) => c.track_id === t.id)
        .map((c) => ({
          id: c.id,
          userId: c.user_id,
          username: c.username,
          text: c.text,
          date: c.date
        }))
    }));
  }

  async getTrackById(trackId) {
    const tracks = await this.listTracks();
    return tracks.find((t) => t.id === trackId) ?? null;
  }

  async publishTrack(track) {
    const { error } = await this.client.from('published_tracks').insert({
      id: track.id,
      repository_id: track.repositoryId,
      repository_name: track.repositoryName,
      title: track.title,
      artist_id: track.artistId,
      artist_name: track.artistName,
      description: track.description,
      genre: track.genre,
      bpm: track.bpm,
      musical_key: track.musicalKey ?? '',
      audio_url: track.audioUrl,
      storage_filename: track.storageFilename ?? null,
      storage_path: track.storagePath ?? null,
      audio_file_name: track.audioFileName ?? null,
      source_commit_id: track.sourceCommitId,
      publication_date: track.publicationDate
    });
    if (error) throw error;
    return this.getTrackById(track.id);
  }

  async toggleTrackLike(trackId, userId) {
    const { data: existing, error: findErr } = await this.client
      .from('track_likes')
      .select('track_id')
      .eq('track_id', trackId)
      .eq('user_id', userId)
      .maybeSingle();
    if (findErr) throw findErr;

    let liked;
    if (existing) {
      const { error } = await this.client
        .from('track_likes')
        .delete()
        .eq('track_id', trackId)
        .eq('user_id', userId);
      if (error) throw error;
      liked = false;
    } else {
      const { error } = await this.client
        .from('track_likes')
        .insert({ track_id: trackId, user_id: userId });
      if (error) throw error;
      liked = true;
    }

    const track = await this.getTrackById(trackId);
    return { liked, likesCount: track.likes.length, track };
  }

  async addTrackComment(trackId, comment) {
    const { error } = await this.client.from('track_comments').insert({
      id: comment.id,
      track_id: trackId,
      user_id: comment.userId,
      username: comment.username,
      text: comment.text,
      date: comment.date
    });
    if (error) throw error;
    const track = await this.getTrackById(trackId);
    return { comment, track };
  }
}
