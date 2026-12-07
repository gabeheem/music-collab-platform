import { Injectable, InjectionToken, inject } from '@angular/core';
import { environment } from '../environments/environment';

export const API_BASE_URL = new InjectionToken<string>('GitMusic API URL', {
  providedIn: 'root',
  factory: () => environment.apiBaseUrl.replace(/\/+$/, ''),
});

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

// All transport details live here so storage changes do not affect components.
@Injectable({ providedIn: 'root' })
export class GitMusicApi {
  readonly baseUrl = inject(API_BASE_URL);
  token = typeof localStorage === 'undefined' ? '' : localStorage.getItem('gitmusic_token') || '';

  setToken(token: string): void {
    this.token = token;
    if (typeof localStorage !== 'undefined') {
      if (token) localStorage.setItem('gitmusic_token', token);
      else localStorage.removeItem('gitmusic_token');
    }
  }

  async request<T>(
    path: string,
    method = 'GET',
    body?: unknown,
    binary = false,
    revision?: number,
  ): Promise<T> {
    const headers: Record<string, string> = {};
    if (this.token) headers['Authorization'] = `Bearer ${this.token}`;
    if (revision !== undefined) headers['If-Match'] = String(revision);
    const multipart = body instanceof FormData;
    if (body !== undefined && !multipart) headers['Content-Type'] = 'application/json';
    let response: Response;
    try {
      response = await fetch(`${this.baseUrl}/api${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : multipart ? body : JSON.stringify(body),
        signal: AbortSignal.timeout(multipart || binary ? 120000 : 15000),
      });
    } catch {
      throw new Error(
        'Cannot reach the API. Check the configured API address and that Express is running, then try again.',
      );
    }
    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      if (response.status === 401) this.setToken('');
      throw new ApiError(
        data.error || `Request failed (HTTP ${response.status}).`,
        response.status,
      );
    }
    return (binary ? await response.blob() : await response.json()) as T;
  }
}
