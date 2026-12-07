import { TestBed } from '@angular/core/testing';
import { vi, afterEach, beforeEach } from 'vitest';
import { API_BASE_URL, GitMusicApi } from './gitmusic.api';

describe('GitMusic API transport', () => {
  beforeEach(() =>
    TestBed.configureTestingModule({
      providers: [{ provide: API_BASE_URL, useValue: 'http://localhost:8000' }],
    }),
  );
  afterEach(() => {
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  it('restores the token and sends bearer authentication and JSON', async () => {
    localStorage.setItem('gitmusic_token', 'test-session');
    const fetch = vi
      .fn()
      .mockResolvedValue(new Response(JSON.stringify({ user: { id: 'real-id' } })));
    vi.stubGlobal('fetch', fetch);
    const api = TestBed.inject(GitMusicApi);
    await api.request('/users/me', 'PATCH', { username: 'changed' });
    expect(fetch).toHaveBeenCalledWith(
      'http://localhost:8000/api/users/me',
      expect.objectContaining({
        headers: { Authorization: 'Bearer test-session', 'Content-Type': 'application/json' },
        body: '{"username":"changed"}',
      }),
    );
  });

  it('sends actual multipart files without overriding the boundary', async () => {
    const fetch = vi.fn().mockResolvedValue(new Response('{}'));
    vi.stubGlobal('fetch', fetch);
    const form = new FormData();
    form.append('files', new File(['audio bytes'], 'mix.wav'));
    await TestBed.inject(GitMusicApi).request('/repositories/real-id/push', 'POST', form);
    expect(fetch.mock.calls[0][1].body).toBe(form);
    expect(fetch.mock.calls[0][1].headers['Content-Type']).toBeUndefined();
  });

  it('shows server errors and clears invalid saved authentication', async () => {
    const api = TestBed.inject(GitMusicApi);
    api.setToken('expired');
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(new Response('{"error":"Please sign in"}', { status: 401 })),
    );
    await expect(api.request('/users/me')).rejects.toThrow('Please sign in');
    expect(api.token).toBe('');
    expect(localStorage.getItem('gitmusic_token')).toBeNull();
  });

  it('returns file bytes as a Blob and reports connection failures', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('real download')));
    const api = TestBed.inject(GitMusicApi);
    expect(
      await (await api.request<Blob>('/repositories/id/pull', 'GET', undefined, true)).text(),
    ).toBe('real download');
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('offline')));
    await expect(api.request('/repositories')).rejects.toThrow('Cannot reach the API');
  });

  it('supports same-origin deployment and sends revision preconditions', async () => {
    TestBed.overrideProvider(API_BASE_URL, { useValue: '' });
    const fetch = vi.fn().mockResolvedValue(new Response('{}'));
    vi.stubGlobal('fetch', fetch);
    await TestBed.inject(GitMusicApi).request(
      '/repositories/id/checkout',
      'POST',
      { branchName: 'main' },
      false,
      7,
    );
    expect(fetch).toHaveBeenCalledWith(
      '/api/repositories/id/checkout',
      expect.objectContaining({ headers: expect.objectContaining({ 'If-Match': '7' }) }),
    );
  });
});
