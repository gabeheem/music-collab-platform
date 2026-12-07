import { TestBed } from '@angular/core/testing';
import { vi } from 'vitest';
import { ApiError, GitMusicApi } from './gitmusic.api';
import { GitMusicStore } from './gitmusic.store';

describe('API-backed workspace', () => {
  const user = {
    id: 'server-user',
    username: 'Producer',
    email: 'producer@example.com',
    profileDescription: 'Bio',
    dateJoined: '2026-12-01',
  };
  const original = {
    id: 'old-file',
    name: 'mix.wav',
    location: 'renders/mix.wav',
    size: 1024,
    uploadDate: '2026-12-01',
    checksum: 'old',
    type: 'WAV',
  };
  const changed = { ...original, id: 'new-file', checksum: 'new', version: 2 };
  const repository = {
    id: 'server-repo',
    name: 'Session',
    description: '',
    visibility: 'private',
    ownerId: user.id,
    creationDate: '2026-12-01',
    activeBranch: 'main',
    stagedFiles: [changed],
    collaborators: [
      { userId: user.id, username: user.username, role: 'owner', dateAdded: '2026-12-01' },
    ],
    plugins: [],
    commits: [
      {
        id: 'server-commit',
        branch: 'main',
        message: 'Mix',
        authorName: user.username,
        date: '2026-12-01',
        previousCommitId: null,
        secondParentCommitId: null,
        projectState: [original],
      },
    ],
    branches: [
      {
        name: 'main',
        latestCommitId: 'server-commit',
        creatorId: user.id,
        creationDate: '2026-12-01',
      },
    ],
  };
  const track = {
    id: 'server-track',
    title: 'Mix',
    artistName: user.username,
    genre: 'Electronic',
    bpm: 120,
    repositoryName: repository.name,
    sourceCommitId: 'server-commit',
    audioUrl: '/api/tracks/server-track/stream',
    description: '',
    publicationDate: '2026-12-01',
    likes: [user.id],
    comments: [],
  };
  function setup() {
    localStorage.clear();
    const request = vi.fn(async (path: string) => {
      if (path === '/users/me') return { user };
      if (path === '/repositories') return { repositories: [repository] };
      if (path === '/tracks') return { tracks: [track] };
      return { repository, message: 'Saved' };
    });
    const api = {
      baseUrl: 'http://localhost:8000',
      token: 'local-session',
      request,
      setToken: vi.fn((token: string) => {
        api.token = token;
      }),
    };
    TestBed.configureTestingModule({ providers: [{ provide: GitMusicApi, useValue: api }] });
    return { store: TestBed.inject(GitMusicStore), request, api };
  }

  it('starts empty and loads real IDs, file changes, authenticated likes and stream URLs', async () => {
    const { store } = setup();
    expect(store.state.repositories).toEqual([]);
    expect(store.state.user.authenticated).toBe(false);
    await store.initialize();
    expect(store.state.user.id).toBe(user.id);
    expect(store.getSelectedRepository().id).toBe(repository.id);
    expect(store.getSelectedRepository().files[0].staged).toBe(true);
    expect(store.getSelectedRepository().commits[0].fileSnapshot[0].id).toBe(original.id);
    expect(store.state.publishedTracks[0].likedByMe).toBe(true);
    expect(store.state.publishedTracks[0].audioUrl).toBe(
      'http://localhost:8000/api/tracks/server-track/stream',
    );
  });

  it('previews the working file by its server ID using the existing binary download endpoint', async () => {
    const { store, request } = setup();
    await store.readRepositoryFile(repository.id, changed.id);
    expect(request).toHaveBeenCalledWith(
      '/repositories/server-repo/pull?fileId=new-file&workingTree=true', 'GET', undefined, true,
    );
  });

  it('submits selected server file IDs and does not invent success on errors', async () => {
    const { store, request } = setup();
    await store.initialize();
    await store.createCommit(repository.id, 'Save actual mix');
    expect(request).toHaveBeenCalledWith(
      '/repositories/server-repo/commits',
      'POST',
      { message: 'Save actual mix', fileIds: ['new-file'] },
      false,
      0,
    );
    request.mockRejectedValueOnce(new Error('Permission denied'));
    await expect(store.addComment(track.id, 'Feedback')).rejects.toThrow('Permission denied');
    expect(store.state.publishedTracks[0].comments).toEqual([]);
    store.toggleStageFile(repository.id, changed.id);
    expect(() => store.createCommit(repository.id, 'Unstaged')).toThrow('Stage at least one');
  });

  it('clears private state on offline logout and does not claim server revocation', async () => {
    const { store, request, api } = setup();
    await store.initialize();
    request.mockRejectedValueOnce(new Error('Offline'));
    const result = await store.logout();
    expect(api.token).toBe('');
    expect(store.state.repositories).toEqual([]);
    expect(store.state.publishedTracks).toEqual([]);
    expect(store.state.user.authenticated).toBe(false);
    expect(result.type).toBe('info');
    expect(result.message).toContain('could not be revoked');
  });

  it('reports a successful write with failed reload without repeating it', async () => {
    const { store, request } = setup();
    await store.initialize();
    request
      .mockResolvedValueOnce({ repository, message: 'Comment posted.' })
      .mockRejectedValueOnce(new Error('Reload offline'));
    const result = await store.addComment(track.id, 'Only once');
    expect(result.type).toBe('info');
    expect(result.message).toContain('server saved the change');
    expect(
      request.mock.calls.filter(([path]) => path === '/tracks/server-track/comments'),
    ).toHaveLength(1);
  });

  it('reloads revoked repository access and clears all private state on unauthorized writes', async () => {
    const { store, request } = setup();
    await store.initialize();
    request.mockRejectedValueOnce(new ApiError('Refresh this repository', 409));
    await expect(store.addComment(track.id, 'Rejected')).rejects.toThrow('Refresh this repository');
    expect(request.mock.calls.filter(([path]) => path === '/repositories').length).toBeGreaterThan(
      1,
    );
    request.mockRejectedValueOnce(new ApiError('Sign in', 401));
    await expect(store.addComment(track.id, 'Unauthorized')).rejects.toThrow('Sign in');
    expect(store.state.repositories).toEqual([]);
    expect(store.state.user.authenticated).toBe(false);
  });

  it('ignores a refresh that completes after logout', async () => {
    const { store, request } = setup();
    await store.initialize();
    let release!: () => void;
    const wait = new Promise<void>((resolve) => {
      release = resolve;
    });
    request.mockImplementation(async (path) => {
      await wait;
      return path === '/repositories' ? { repositories: [repository] } : { tracks: [track] };
    });
    const pending = store.refresh();
    store.clearSession();
    release();
    await pending;
    expect(store.state.repositories).toEqual([]);
    expect(store.state.publishedTracks).toEqual([]);
  });

  it('keeps a deliberate unstage selection when the same uploaded file is refreshed', async () => {
    const { store } = setup();
    await store.initialize();
    store.toggleStageFile(repository.id, changed.id);
    await store.refresh();
    expect(store.getSelectedRepository().files[0].staged).toBe(false);
  });
});
