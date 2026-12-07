import { Injectable, inject, signal } from '@angular/core';
import { ApiError, GitMusicApi } from './gitmusic.api';
import {
  FeedbackBanner,
  MusicRepository,
  PublishedTrack,
  UserProfile,
  PluginEntry,
  ProjectFileEntry,
  CollaboratorEntry,
} from './gitmusic.models';

interface ApiFile {
  id: string;
  name: string;
  location: string;
  size: number;
  uploadDate: string;
  checksum: string;
  category?: ProjectFileEntry['category'];
  version?: number;
  type: string;
}
interface ApiCommit {
  id: string;
  branch: string;
  message: string;
  authorName: string;
  date: string;
  previousCommitId: string;
  secondParentCommitId: string;
  pluginState?: {
    id: string;
    name: string;
    version: string;
    manufacturer: string;
    type: PluginEntry['pluginType'];
  }[];
  projectState: ApiFile[];
}
interface ApiRepository {
  revision?: number;
  pendingOwnerId?: string | null;
  pluginBaseline?: ApiCommit['pluginState'];
  id: string;
  name: string;
  description: string;
  visibility: 'public' | 'private';
  ownerId: string;
  creationDate: string;
  activeBranch: string;
  dawFormat?: string;
  bpm?: number;
  musicalKey?: string;
  stagedFiles: ApiFile[];
  collaborators: { userId: string; username: string; role: string; dateAdded: string }[];
  plugins: {
    id: string;
    name: string;
    version: string;
    manufacturer: string;
    type: PluginEntry['pluginType'];
  }[];
  commits: ApiCommit[];
  branches: { name: string; latestCommitId: string; creatorId: string; creationDate: string }[];
}
interface ApiUser {
  id: string;
  username: string;
  email: string;
  profileDescription: string;
  dateJoined: string;
}
interface ApiTrack {
  id: string;
  repositoryId: string;
  title: string;
  artistName: string;
  genre: string;
  bpm: number;
  musicalKey?: string;
  repositoryName: string;
  sourceCommitId: string;
  audioFileName?: string;
  audioUrl: string;
  description: string;
  publicationDate: string;
  likes: string[];
  comments: { id: string; username: string; text: string; date: string }[];
}
const signedOut = (): UserProfile => ({
  id: '',
  username: '',
  email: '',
  bio: '',
  joinedDate: '',
  authenticated: false,
});
export const emptyRepository: MusicRepository = {
  revision: 0,
  pluginsChanged: false,
  id: '',
  name: '',
  description: '',
  dawFormat: '',
  bpm: 0,
  musicalKey: '',
  visibility: 'public',
  owner: '',
  createdAt: '',
  activeBranch: 'main',
  files: [],
  collaborators: [],
  plugins: [],
  commits: [],
  branches: [],
};

@Injectable({ providedIn: 'root' })
export class GitMusicStore {
  readonly api = inject(GitMusicApi);
  private readonly value = signal({
    user: signedOut(),
    repositories: [] as MusicRepository[],
    publishedTracks: [] as PublishedTrack[],
    selectedRepoId: '',
  });
  get state() {
    return this.value();
  }
  private update(patch: Partial<ReturnType<typeof this.value>>) {
    this.value.update((s) => ({ ...s, ...patch }));
  }
  private user(user: ApiUser) {
    this.update({
      user: {
        id: user.id,
        username: user.username,
        email: user.email,
        bio: user.profileDescription,
        joinedDate: user.dateJoined,
        authenticated: true,
      },
    });
  }
  private file(f: ApiFile, staged = false): ProjectFileEntry {
    return {
      id: f.id,
      name: f.name,
      relativePath: f.location,
      sizeLabel: `${(f.size / 1024 / 1024).toFixed(2)} MB`,
      category: f.category || 'DAW Project',
      version: f.version || 1,
      uploadedAt: f.uploadDate,
      staged,
    };
  }
  private repository(r: ApiRepository): MusicRepository {
    const head = r.commits.find(
      (c) => c.id === r.branches.find((b) => b.name === r.activeBranch)?.latestCommitId,
    );
    const baseline = head?.pluginState ?? r.pluginBaseline;
    const pluginValue = (items: NonNullable<ApiCommit['pluginState']>) =>
      JSON.stringify([...items].sort((a, b) => a.id.localeCompare(b.id)));
    return {
      revision: r.revision || 0,
      pendingOwnerId: r.pendingOwnerId,
      pluginsChanged: baseline !== undefined && pluginValue(baseline) !== pluginValue(r.plugins),
      id: r.id,
      name: r.name,
      description: r.description,
      dawFormat: r.dawFormat || '',
      bpm: r.bpm || 120,
      musicalKey: r.musicalKey || '',
      visibility: r.visibility,
      owner: r.collaborators.find((c) => c.userId === r.ownerId)?.username || r.ownerId,
      createdAt: r.creationDate,
      activeBranch: r.activeBranch,
      files: r.stagedFiles.map((f) =>
        this.file(
          f,
          !head?.projectState.some((h) => h.location === f.location && h.checksum === f.checksum) &&
            (this.state.repositories
              .find((repo) => repo.id === r.id)
              ?.files.find((old) => old.id === f.id)?.staged ??
              true),
        ),
      ),
      collaborators: r.collaborators.map((c) => ({
        id: c.userId,
        username: c.username,
        role: (c.role[0].toUpperCase() + c.role.slice(1)) as CollaboratorEntry['role'],
        addedAt: c.dateAdded,
      })),
      plugins: r.plugins.map((p) => ({ ...p, pluginType: p.type })),
      commits: [...r.commits]
        .sort((a, b) => a.date.localeCompare(b.date))
        .map((c) => ({
          id: c.id,
          shortHash: c.id.replace('cmt-', ''),
          branchName: c.branch,
          message: c.message,
          author: c.authorName,
          createdAt: c.date,
          parentIds: [c.previousCommitId, c.secondParentCommitId].filter(Boolean),
          pluginSnapshot: c.pluginState?.map((p) => ({ ...p, pluginType: p.type })),
          fileSnapshot: c.projectState.map((f) => this.file(f)),
        })),
      branches: r.branches.map((b) => ({
        name: b.name,
        headCommitId: b.latestCommitId,
        createdFrom: b.latestCommitId,
        creator: r.collaborators.find((c) => c.userId === b.creatorId)?.username || b.creatorId,
        createdAt: b.creationDate,
      })),
    };
  }
  private track(t: ApiTrack): PublishedTrack {
    return {
      id: t.id,
      title: t.title,
      artist: t.artistName,
      genre: t.genre,
      bpm: t.bpm,
      musicalKey: t.musicalKey || '',
      repoName: t.repositoryName,
      repositoryId: t.repositoryId,
      sourceCommitHash: t.sourceCommitId,
      audioFileName: t.audioFileName || '',
      audioUrl: /^https?:\/\//.test(t.audioUrl) ? t.audioUrl : this.api.baseUrl + t.audioUrl,
      durationSec:
        this.state.publishedTracks.find((existing) => existing.id === t.id)?.durationSec || 0,
      description: t.description,
      publishedAt: t.publicationDate,
      likes: t.likes.length,
      likedByMe: t.likes.includes(this.state.user.id),
      comments: t.comments.map((c) => ({
        id: c.id,
        author: c.username,
        text: c.text,
        createdAt: c.date,
      })),
    };
  }
  async initialize(): Promise<void> {
    if (!this.api.token) this.update({ user: signedOut(), repositories: [], selectedRepoId: '' });
    if (this.api.token) {
      try {
        this.user((await this.api.request<{ user: ApiUser }>('/users/me')).user);
      } catch (error) {
        if (this.api.token) throw error;
        this.update({ user: signedOut() });
      }
    }
    await this.refresh();
  }
  async refresh(): Promise<void> {
    const session = this.api.token;
    const [repos, tracks] = await Promise.all([
      this.api.request<{ repositories: ApiRepository[] }>('/repositories'),
      this.api.request<{ tracks: ApiTrack[] }>('/tracks'),
    ]);
    if (session !== this.api.token) return;
    const repositories = repos.repositories.map((r) => this.repository(r));
    const saved =
      typeof localStorage === 'undefined' ? '' : localStorage.getItem('gitmusic_selected_repo');
    const selected =
      repositories.find((r) => r.id === (this.state.selectedRepoId || saved))?.id ||
      repositories[0]?.id ||
      '';
    this.update({
      repositories,
      publishedTracks: tracks.tracks.map((t) => this.track(t)),
      selectedRepoId: selected,
    });
  }
  getSelectedRepository(): MusicRepository {
    return (
      this.state.repositories.find((r) => r.id === this.state.selectedRepoId) || emptyRepository
    );
  }
  async selectRepository(id: string) {
    const { repository } = await this.api.request<{ repository: ApiRepository }>(
      `/repositories/${id}`,
    );
    const mapped = this.repository(repository);
    this.update({
      selectedRepoId: id,
      repositories: this.state.repositories.map((r) => (r.id === id ? mapped : r)),
    });
    if (typeof localStorage !== 'undefined') localStorage.setItem('gitmusic_selected_repo', id);
  }
  async authenticate(email: string, password: string, username?: string): Promise<FeedbackBanner> {
    const result = await this.api.request<{ token: string; user: ApiUser; message: string }>(
      username === undefined ? '/auth/login' : '/auth/register',
      'POST',
      { email, password, username },
    );
    this.api.setToken(result.token);
    this.user(result.user);
    return this.afterSave(result.message);
  }
  clearSession(): void {
    this.api.setToken('');
    this.update({ user: signedOut(), repositories: [], selectedRepoId: '', publishedTracks: [] });
    if (typeof localStorage !== 'undefined') localStorage.removeItem('gitmusic_selected_repo');
  }
  async logout(): Promise<FeedbackBanner> {
    let revoked = true;
    try {
      await this.api.request('/auth/logout', 'POST');
    } catch {
      revoked = false;
    }
    this.clearSession();
    return revoked
      ? { type: 'success', message: 'Signed out.' }
      : {
          type: 'info',
          message:
            'Signed out on this browser. The server session could not be revoked; sign in and out again when the API is available.',
        };
  }
  async updateUserProfile(username: string, _email: string, bio: string): Promise<FeedbackBanner> {
    const result = await this.api.request<{ user: ApiUser; message: string }>(
      '/users/me',
      'PATCH',
      { username, profileDescription: bio },
    );
    this.user(result.user);
    return this.afterSave(result.message);
  }
  private async afterSave(message: string): Promise<FeedbackBanner> {
    try {
      await this.refresh();
      return { type: 'success', message };
    } catch {
      return {
        type: 'info',
        message: `${message} The server saved the change, but the workspace could not reload. Refresh Workspace before making more changes.`,
      };
    }
  }
  private async mutate(path: string, body?: unknown, method = 'POST'): Promise<FeedbackBanner> {
    const id = path.split('/')[2];
    const revision = this.state.repositories.find((repo) => repo.id === id)?.revision || 0;
    try {
      const result = await this.api.request<{ message: string }>(
        path,
        method,
        body,
        false,
        revision,
      );
      return this.afterSave(result.message);
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) this.clearSession();
      else if (error instanceof ApiError && [403, 409, 423, 428].includes(error.status))
        await this.refresh().catch(() => {});
      throw error;
    }
  }
  async createRepository(input: object): Promise<FeedbackBanner> {
    const result = await this.api.request<{ repository: ApiRepository; message: string }>(
      '/repositories',
      'POST',
      input,
    );
    this.update({ selectedRepoId: result.repository.id });
    return this.afterSave(result.message);
  }
  addOrPushFiles(id: string, files: File[], category: ProjectFileEntry['category']) {
    if (!files.length) throw new Error('Select at least one file to upload.');
    if (files.length > 20 || files.some((file) => file.size === 0 || file.size > 100 * 1024 * 1024))
      throw new Error('Choose up to 20 nonempty files, no larger than 100 MB each.');
    const body = new FormData();
    files.forEach((f) => body.append('files', f));
    body.append(
      'folder',
      { 'DAW Project': 'project', Stem: 'stems', Sample: 'samples', Render: 'renders' }[category],
    );
    body.append('category', category);
    return this.mutate(`/repositories/${id}/push`, body);
  }
  toggleStageFile(id: string, fileId: string) {
    this.update({
      repositories: this.state.repositories.map((r) =>
        r.id === id
          ? { ...r, files: r.files.map((f) => (f.id === fileId ? { ...f, staged: !f.staged } : f)) }
          : r,
      ),
    });
  }
  createCommit(id: string, message: string) {
    const fileIds = this.getSelectedRepository()
      .files.filter((f) => f.staged)
      .map((f) => f.id);
    if (!fileIds.length && !this.getSelectedRepository().pluginsChanged)
      throw new Error(
        'Stage at least one changed file or change plugin information before committing.',
      );
    return this.mutate(`/repositories/${id}/commits`, { message, fileIds });
  }
  restoreCommitAsNewCommit(id: string, commit: string) {
    return this.mutate(`/repositories/${id}/restore/${commit}`, {});
  }
  createBranch(id: string, name: string, sourceCommitId?: string) {
    return this.mutate(`/repositories/${id}/branches`, { name, sourceCommitId });
  }
  switchBranch(id: string, branchName: string) {
    return this.mutate(`/repositories/${id}/checkout`, { branchName });
  }
  mergePreview(id: string, sourceBranchName: string, destinationBranchName: string) {
    return this.api.request<{
      incomingChanges: ApiFile[];
      removedFiles: string[];
      pluginChanges: unknown[];
      removedPlugins: string[];
      conflicts: {
        kind: string;
        path: string;
        sourceDeleted: boolean;
        destinationDeleted: boolean;
        sourceSummary: string;
        destinationSummary: string;
      }[];
      previewToken: string;
      pluginHistoryAvailable: boolean;
    }>(`/repositories/${id}/merge`, 'POST', {
      sourceBranchName,
      destinationBranchName,
      preview: true,
    });
  }
  mergeBranch(
    id: string,
    sourceBranchName: string,
    destinationBranchName: string,
    previewToken: string,
    acceptConflicts: boolean,
  ) {
    return this.mutate(`/repositories/${id}/merge`, {
      sourceBranchName,
      destinationBranchName,
      previewToken,
      acceptConflicts,
    });
  }
  compare(id: string, base: string, head: string) {
    return this.api.request<{
      pluginDiff?: {
        added: PluginEntry[];
        removed: PluginEntry[];
        modified: { before: PluginEntry; after: PluginEntry }[];
      } | null;
      diff: {
        added: ApiFile[];
        removed: ApiFile[];
        modified: { before: ApiFile; after: ApiFile }[];
      };
    }>(
      `/repositories/${id}/compare?base=${encodeURIComponent(base)}&head=${encodeURIComponent(head)}`,
    );
  }
  addPlugin(
    id: string,
    name: string,
    version: string,
    manufacturer: string,
    type: string,
    pluginId?: string,
  ) {
    return this.mutate(
      `/repositories/${id}/plugins${pluginId ? '/' + pluginId : ''}`,
      { name, version, manufacturer, type },
      pluginId ? 'PUT' : 'POST',
    );
  }
  removePlugin(id: string, plugin: string) {
    return this.mutate(`/repositories/${id}/plugins/${plugin}`, undefined, 'DELETE');
  }
  addCollaborator(id: string, identifier: string, role: string) {
    return this.mutate(`/repositories/${id}/collaborators`, {
      identifier,
      role: role.toLowerCase(),
    });
  }
  changeRole(id: string, user: string, role: string) {
    return this.mutate(
      `/repositories/${id}/collaborators/${user}`,
      { role: role.toLowerCase() },
      'PATCH',
    );
  }
  removeCollaborator(id: string, user: string) {
    return this.mutate(`/repositories/${id}/collaborators/${user}`, undefined, 'DELETE');
  }
  publishVersion(
    id: string,
    sourceCommitId: string,
    title: string,
    genre: string,
    audioFileId: string,
    description: string,
  ) {
    return this.mutate(`/repositories/${id}/publish`, {
      sourceCommitId,
      title,
      genre,
      audioFileId,
      description,
      bpm: this.getSelectedRepository().bpm,
    });
  }
  toggleLike(id: string) {
    return this.mutate(`/tracks/${id}/like`, {});
  }
  addComment(id: string, text: string) {
    return this.mutate(`/tracks/${id}/comments`, { text });
  }

  readRepositoryFile(repositoryId: string, fileId: string): Promise<Blob> {
    const query = new URLSearchParams({ fileId, workingTree: 'true' });
    return this.api.request<Blob>(`/repositories/${repositoryId}/pull?${query}`, 'GET', undefined, true);
  }

  async download(id: string, commitId?: string, file?: ProjectFileEntry): Promise<FeedbackBanner> {
    const query = new URLSearchParams({ format: 'zip' });
    if (commitId) query.set('commitId', commitId);
    const blob = file ? await this.readRepositoryFile(id, file.id) : await this.api.request<Blob>(
      `/repositories/${id}/pull?${query}`,
      'GET',
      undefined,
      true,
    );
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = file?.name || `${this.getSelectedRepository().name}-${commitId || 'head'}.zip`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    return { type: 'success', message: 'Download received. Check your browser downloads.' };
  }
}
