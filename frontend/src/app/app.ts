import { isPlatformBrowser, CommonModule } from '@angular/common';
import { Component, OnDestroy, OnInit, inject, signal, PLATFORM_ID, HostListener, ViewChild, ElementRef } from '@angular/core';
import { FormsModule } from '@angular/forms';
import {
  ActiveTab,
  CollaboratorEntry,
  FeedbackBanner,
  MusicRepository,
  PluginEntry,
  ProjectFileEntry,
  PublishedTrack,
  RepoSubTab,
} from './gitmusic.models';
import { GitMusicStore } from './gitmusic.store';

@Component({
  selector: 'app-root',
  imports: [CommonModule, FormsModule],
  templateUrl: './app.html',
  styleUrl: './app.css',
})
export class App implements OnInit, OnDestroy {
  readonly store = inject(GitMusicStore);
  private readonly platformId = inject(PLATFORM_ID);
  readonly busy = signal(false);
  private readonly onSessionStorage = (event: StorageEvent) => {
    if (event.key === 'gitmusic_token' && event.newValue !== this.store.api.token)
      window.location.reload();
  };
  guestBrowsing = typeof localStorage !== 'undefined' && localStorage.getItem('gitmusic_guest_mode') === 'true';
  authPromptOpen = false;
  authPromptMessage = '';
  navigationOpen = false;
  @ViewChild('navigationToggle') private navigationToggle?: ElementRef<HTMLButtonElement>;
  private authReturnFocus: HTMLElement | null = null;

  openAuth(register = false, message = ''): void {
    if (typeof document !== 'undefined') this.authReturnFocus = document.activeElement as HTMLElement;
    this.registerMode = register;
    this.loginModalError = '';
    this.authPromptMessage = message;
    this.authPromptOpen = true;
    this.navigationOpen = false;
  }
  continueAsGuest(): void {
    this.creatingRepository = false;
    this.guestBrowsing = true;
    if (typeof localStorage !== 'undefined') localStorage.setItem('gitmusic_guest_mode', 'true');
    this.authPromptOpen = false;
    this.authPromptMessage = '';
    this.loginModalError = '';
    this.loginPassword = '';
    if (this.activeTab === 'profile') this.activeTab = 'explore';
    this.authReturnFocus?.isConnected && this.authReturnFocus.focus();
    // Logout clears private state; load the public workspace again without a session.
    if (!this.repositories.length && !this.publishedTracks.length) {
      void this.perform(async () => { await this.store.refresh(); });
    }
  }
  private requireAccount(message = 'Sign in or create an account to make changes. Your browsing position will be kept.'): boolean {
    if (this.user.authenticated) return true;
    this.openAuth(false, message);
    return false;
  }
  private performProtected(action: () => Promise<FeedbackBanner | void>): void {
    if (this.requireAccount()) void this.perform(action);
  }
  get repositoryWriteDisabled(): boolean { return this.user.authenticated && (!this.canEdit || this.workingTreeLocked); }
  toggleNavigation(): void { this.navigationOpen = !this.navigationOpen; }
  @HostListener('document:keydown.escape', ['$event'])
  closeNavigationOnEscape(event: Event): void {
    if (this.navigationOpen) {
      this.navigationOpen = false;
      this.navigationToggle?.nativeElement.focus();
      event.preventDefault();
    }
  }
  @HostListener('document:click', ['$event'])
  closeNavigationOutside(event: Event): void {
    if (this.navigationOpen && event.target instanceof Element && !event.target.closest('.topbar')) this.navigationOpen = false;
  }
  registerMode = false;
  registerUsername = '';
  uploadFiles: File[] = [];
  editingPluginId = '';
  branchSourceCommitId = '';
  pullCommitId = '';
  mergePreviewText = '';
  private mergePreviewKey = '';
  mergeConflicts: Array<{
    kind: string;
    path: string;
    sourceDeleted: boolean;
    destinationDeleted: boolean;
    sourceSummary: string;
    destinationSummary: string;
  }> = [];
  acceptMergeConflicts = false;
  private mergePreviewToken = '';
  private previewRevision = -1;
  get mergeReady(): boolean {
    return (
      !!this.mergePreviewToken &&
      this.previewRevision === this.selectedRepo.revision &&
      this.mergePreviewKey ===
        [this.selectedRepo.id, this.mergeSourceBranch, this.mergeTargetBranch].join('|') &&
      (!this.mergeConflicts.length || this.acceptMergeConflicts)
    );
  }
  pendingRemovalId = '';
  get workingTreeLocked(): boolean {
    return !!this.selectedRepo.pendingOwnerId && this.selectedRepo.pendingOwnerId !== this.user.id;
  }
  get pendingOwnerName(): string {
    return this.selectedRepo.collaborators.find(user => user.id === this.selectedRepo.pendingOwnerId)?.username || 'another collaborator';
  }
  comparisonRows: Array<{ name: string; status: string; detail: string }> = [];

  async perform(action: () => Promise<FeedbackBanner | void>): Promise<void> {
    if (this.busy()) return;
    const previousRepoId = this.selectedRepo.id;
    this.busy.set(true);
    try {
      const result = await action();
      this.syncRepoSelections(this.store.getSelectedRepository());
      if (result) this.banner = result;
      if (this.previewRevision !== this.selectedRepo.revision) this.mergePreviewToken = '';
    } catch (error) {
      this.banner = {
        type: 'error',
        message: error instanceof Error ? error.message : 'Request failed.',
      };
      this.loginModalError = this.banner.message;
      if (!this.store.api.token && this.user.authenticated) this.store.clearSession();
      if (!this.user.authenticated) this.syncProfileForm();
    } finally {
      if (previousRepoId !== this.selectedRepo.id) {
        this.stopFilePreview();
        this.commitMessage = '';
        this.uploadFiles = [];
        if (this.fileInput) this.fileInput.value = '';
        this.editingPluginId = '';
        this.pluginName = '';
        this.pluginVersion = '';
        this.pluginManufacturer = '';
        this.newBranchName = '';
        this.branchSourceCommitId = '';
        this.pullCommitId = '';
        this.pendingRemovalId = '';
        this.mergePreviewToken = '';
        this.mergePreviewText = '';
        this.mergeConflicts = [];
        this.acceptMergeConflicts = false;
        this.comparisonRows = [];
        this.publishTitle = '';
        this.publishAudioFile = '';
        this.syncRepoSelections(this.selectedRepo);
      }
      this.busy.set(false);
    }
  }
  private fileInput: HTMLInputElement | null = null;
  onFilesSelected(event: Event): void {
    this.fileInput = event.target as HTMLInputElement;
    this.uploadFiles = Array.from((event.target as HTMLInputElement).files || []);
  }
  get canEdit(): boolean {
    return (
      this.user.authenticated &&
      this.selectedRepo.collaborators.some((c) => c.id === this.user.id && c.role !== 'Viewer')
    );
  }
  get isOwner(): boolean {
    return (
      this.user.authenticated &&
      this.selectedRepo.collaborators.some((c) => c.id === this.user.id && c.role === 'Owner')
    );
  }
  get publishAudioFiles() {
    return (
      this.selectedRepo.commits
        .find((c) => c.id === this.publishCommitId)
        ?.fileSnapshot.filter((f) => /\.(wav|mp3|flac|ogg|aiff|m4a)$/i.test(f.name)) || []
    );
  }
  editPlugin(plugin: PluginEntry): void {
    if (!this.requireAccount()) return;
    this.editingPluginId = plugin.id;
    this.pluginName = plugin.name;
    this.pluginVersion = plugin.version;
    this.pluginManufacturer = plugin.manufacturer;
    this.pluginType = plugin.pluginType;
  }
  changeCollaboratorRole(id: string, role: string): void {
    void this.performProtected(() => this.store.changeRole(this.selectedRepo.id, id, role));
  }
  previewMerge(): void {
    void this.performProtected(async () => {
      const data = await this.store.mergePreview(
        this.selectedRepo.id,
        this.mergeSourceBranch,
        this.mergeTargetBranch,
      );
      this.mergePreviewKey = [
        this.selectedRepo.id,
        this.mergeSourceBranch,
        this.mergeTargetBranch,
      ].join('|');
      this.mergeConflicts = data.conflicts;
      this.acceptMergeConflicts = false;
      this.mergePreviewToken = data.previewToken;
      this.previewRevision = this.selectedRepo.revision;
      this.mergePreviewText = data.incomingChanges.length
        ? data.incomingChanges.map((f) => f.location).join(', ')
        : 'No added or modified files.';
      this.mergePreviewText += ` Removed files: ${data.removedFiles.join(', ') || 'none'}. Plugin changes: ${data.pluginChanges.length}; removed plugins: ${data.removedPlugins.length}.`;
      if (data.pluginHistoryAvailable === false) this.mergePreviewText += ' A selected legacy version has no plugin snapshot; current plugin information will be retained.';
      return {
        type: 'info',
        message:
          'Preview ready. Independent changes are preserved. Conflicts require your explicit approval of the source version (including source deletions).',
      };
    });
  }
  compareCommits(): void {
    void this.perform(async () => {
      const { diff, pluginDiff } = await this.store.compare(
        this.selectedRepo.id,
        this.compareCommitAId,
        this.compareCommitBId,
      );
      this.comparisonRows = [
        ...diff.added.map((f) => ({ name: f.location, status: 'Added', detail: f.checksum })),
        ...diff.removed.map((f) => ({ name: f.location, status: 'Removed', detail: f.checksum })),
        ...diff.modified.map((f) => ({
          name: f.after.location,
          status: 'Modified',
          detail: f.before.checksum + ' → ' + f.after.checksum,
        })),
      ];
      if (pluginDiff)
        this.comparisonRows.push(
          ...pluginDiff.added.map((plugin) => ({
            name: `Plugin: ${plugin.name}`,
            status: 'Added',
            detail: plugin.version,
          })),
          ...pluginDiff.removed.map((plugin) => ({
            name: `Plugin: ${plugin.name}`,
            status: 'Removed',
            detail: plugin.version,
          })),
          ...pluginDiff.modified.map((plugin) => ({
            name: `Plugin: ${plugin.after.name}`,
            status: 'Modified',
            detail: `${plugin.before.version} → ${plugin.after.version} (${plugin.after.manufacturer})`,
          })),
        );
      return {
        type: 'info',
        message: this.comparisonRows.length
          ? 'Comparison loaded from the API.'
          : 'These saved versions have identical files.',
      };
    });
  }

  activeTab: ActiveTab = 'explore';
  repoSubTab: RepoSubTab = 'files';
  banner: FeedbackBanner | null = null;

  // Backend health status (Express at http://127.0.0.1:8000/api/health)
  readonly apiBaseUrl = this.store.api.baseUrl;
  private readonly healthChanged = signal(0);
  backendStatus: 'checking' | 'online' | 'offline' = 'checking';
  backendMessage = 'Checking Express health...';

  // Explore state
  searchQuery = '';
  selectedGenre = 'All';
  playingTrackId: string | null = null;
  playProgressSec = 0;
  commentDrafts: Record<string, string> = {};
  private playTimer: ReturnType<typeof setInterval> | null = null;

  // New repository form
  newRepoName = '';
  newRepoDaw = 'Ableton Live 12 (.als)';
  newRepoBpm = 128;
  newRepoKey = 'A Minor';
  newRepoVisibility: 'public' | 'private' = 'public';
  newRepoDescription = '';

  // File upload / push / pull state
  uploadCategory: ProjectFileEntry['category'] = 'Stem';
  commitMessage = '';

  // Commit compare & restore state
  compareCommitAId = '';
  compareCommitBId = '';
  restoreCommitId = '';

  // Branch & merge state
  newBranchName = '';
  mergeSourceBranch = '';
  mergeTargetBranch = 'main';

  // Plugin state
  pluginName = '';
  pluginVersion = '';
  pluginManufacturer = '';
  pluginType: PluginEntry['pluginType'] = 'Synth / Instrument';

  // Collaborator state
  collaboratorUsername = '';
  collaboratorRole: CollaboratorEntry['role'] = 'Editor';

  // Publish state
  publishCommitId = '';
  publishTitle = '';
  publishGenre = 'Synthwave';
  publishAudioFile = '';
  publishDescription = '';

  // Profile & auth state
  profileUsername = '';
  profileEmail = '';
  profileBio = '';
  loginPassword = '';
  loginUsername = '';
  loginModalError = '';

  get isLoginModalOpen(): boolean {
    return !this.user.authenticated && (!this.guestBrowsing || this.authPromptOpen);
  }

  toggleRegistration(): void {
    this.registerMode = !this.registerMode;
    this.loginModalError = '';
  }

  submitStartupLogin(): void {
    void this.perform(async () => {
      const result = await this.store.authenticate(
        this.loginUsername.trim(),
        this.loginPassword,
        this.registerMode ? this.registerUsername.trim() : undefined,
      );
      this.loginModalError = '';
      this.loginPassword = '';
      this.registerMode = false;
      this.authPromptOpen = false; this.authPromptMessage = ''; this.guestBrowsing = false;
      if (typeof localStorage !== 'undefined') localStorage.removeItem('gitmusic_guest_mode');
      this.syncProfileForm();
      this.syncRepoSelections(this.store.getSelectedRepository());
      return result;
    });
  }

  get user() {
    this.healthChanged();
    return this.store.state.user;
  }

  get repositories(): MusicRepository[] {
    return this.store.state.repositories;
  }

  get workspaceRepositories(): MusicRepository[] {
    if (!this.user.authenticated) return [];
    return this.repositories.filter(repo => repo.collaborators.some(member => member.id === this.user.id));
  }

  get showRepositoryWorkspace(): boolean {
    return !this.creatingRepository && (this.activeTab === 'public-repository'
      ? !!this.selectedRepo.id && this.selectedRepo.visibility === 'public'
      : this.workspaceRepositories.some(repo => repo.id === this.selectedRepo.id));
  }

  get selectedRepo(): MusicRepository {
    return this.store.getSelectedRepository();
  }

  get publishedTracks(): PublishedTrack[] {
    return this.store.state.publishedTracks;
  }

  get genres(): string[] {
    const set = new Set([...this.latestPublishedTracks().values()].map(track => track.genre));
    return ['All', ...Array.from(set)];
  }

  private latestPublishedTracks(): Map<string, PublishedTrack> {
    const commitDates = new Map<string, number>();
    for (const repo of this.repositories) {
      if (repo.visibility !== 'public') continue;
      for (const commit of repo.commits) {
        commitDates.set(repo.id + ':' + commit.id, Date.parse(commit.createdAt));
      }
    }
    const versionTime = (track: PublishedTrack) => {
      const commitTime = commitDates.get(track.repositoryId + ':' + track.sourceCommitHash);
      return commitTime !== undefined && Number.isFinite(commitTime) ? commitTime : Date.parse(track.publishedAt);
    };
    const latest = new Map<string, PublishedTrack>();
    for (const track of this.publishedTracks) {
      const current = latest.get(track.repositoryId);
      // Compare saved versions first. A later publication of the same commit wins a tie.
      if (!current || versionTime(track) > versionTime(current) ||
          (versionTime(track) === versionTime(current) && Date.parse(track.publishedAt) > Date.parse(current.publishedAt))) {
        latest.set(track.repositoryId, track);
      }
    }
    return latest;
  }

  get exploreCards(): { id: string; repository: MusicRepository | null; tracks: PublishedTrack[] }[] {
    const query = this.searchQuery.trim().toLowerCase();
    const matches = (...values: string[]) => values.some(value => value.toLowerCase().includes(query));
    const matchesTrack = (track: PublishedTrack) =>
      matches(track.title, track.artist, track.repoName, track.musicalKey);
    const allGenres = this.selectedGenre === 'All';
    const publicRepos = this.repositories.filter(repo => repo.visibility === 'public');
    const publicIds = new Set(publicRepos.map(repo => repo.id));
    const tracksByRepo = this.latestPublishedTracks();
    const matchesGenre = (track: PublishedTrack) => allGenres || track.genre === this.selectedGenre;
    const cards = publicRepos.flatMap(repository => {
      const repositoryMatches = matches(repository.name, repository.description, repository.owner, repository.musicalKey);
      const track = tracksByRepo.get(repository.id);
      const tracks = track && matchesGenre(track) && (repositoryMatches || matchesTrack(track)) ? [track] : [];
      return tracks.length || (allGenres && repositoryMatches)
        ? [{ id: 'repo:' + repository.id, repository, tracks }]
        : [];
    });
    // A published track can be public even when its source repository is private.
    return [
      ...cards,
      ...[...tracksByRepo.values()]
        .filter(track => !publicIds.has(track.repositoryId) && matchesGenre(track) && matchesTrack(track))
        .map(track => ({ id: 'track:' + track.id, repository: null, tracks: [track] })),
    ];
  }

  get stagedFileCount(): number {
    return this.selectedRepo.files.filter((f) => f.staged).length;
  }

  ngOnInit(): void {
    if (!isPlatformBrowser(this.platformId)) return;
    window.addEventListener('storage', this.onSessionStorage);
    void this.perform(async () => {
      await this.store.initialize();
      this.syncProfileForm();
      this.syncRepoSelections(this.store.getSelectedRepository());
    });
    void this.checkBackendHealth();
  }

  private audio: HTMLAudioElement | null = null;
  private previewAudio: HTMLAudioElement | null = null;
  private previewUrl: string | null = null;
  readonly previewFileId = signal('');
  readonly previewLoading = signal(false);

  ngOnDestroy(): void {
    this.stopFilePreview();
    if (isPlatformBrowser(this.platformId))
      window.removeEventListener('storage', this.onSessionStorage);
    this.stopPlaybackTimer();
    this.audio?.pause();
    this.audio = null;
  }

  setTab(tab: ActiveTab): void {
    if (tab === 'profile' && !this.requireAccount('Sign in to view and edit your profile.')) return;
    if (tab !== this.activeTab) this.stopFilePreview();
    this.navigationOpen = false;
    this.activeTab = tab;
    if (tab === 'profile') {
      this.syncProfileForm();
    } else if (tab === 'repositories') {
      this.syncRepoSelections(this.store.getSelectedRepository());
      const workspace = this.workspaceRepositories;
      if (!workspace.some(repo => repo.id === this.selectedRepo.id) && workspace.length) {
        this.onSelectRepository(workspace[0].id);
      }
    }
  }

  setRepoSubTab(subTab: RepoSubTab): void {
    if (subTab !== this.repoSubTab) this.stopFilePreview();
    this.repoSubTab = subTab;
    this.syncRepoSelections(this.store.getSelectedRepository());
  }

  onSelectRepository(repoId: string, fromExplore = false): void {
    void this.perform(async () => {
      await this.store.selectRepository(repoId);
      if (fromExplore) this.activeTab = 'public-repository';
      this.creatingRepository = false;
      this.comparisonRows = [];
      this.mergePreviewText = '';
      this.mergePreviewKey = '';
      this.publishTitle = '';
      this.publishAudioFile = '';
      this.uploadFiles = [];
      this.editingPluginId = '';
      this.pluginName = '';
      this.pluginVersion = '';
      this.pluginManufacturer = '';
      this.commitMessage = '';
      this.newBranchName = '';
      this.branchSourceCommitId = '';
      this.pullCommitId = '';
      this.pendingRemovalId = '';
      this.mergeConflicts = [];
      this.acceptMergeConflicts = false;
      this.mergePreviewToken = '';
      this.syncRepoSelections(this.selectedRepo);
    });
  }

  private syncRepoSelections(repo: MusicRepository): void {
    if (!repo.commits.some((c) => c.id === this.compareCommitAId)) {
      this.compareCommitAId = repo.commits[0]?.id ?? '';
    }
    if (!repo.commits.some((c) => c.id === this.compareCommitBId)) {
      this.compareCommitBId = repo.commits[repo.commits.length - 1]?.id ?? '';
    }
    if (!repo.commits.some((c) => c.id === this.restoreCommitId)) {
      this.restoreCommitId = repo.commits[0]?.id ?? '';
    }
    if (!repo.commits.some((c) => c.id === this.publishCommitId)) {
      this.publishCommitId = repo.commits[repo.commits.length - 1]?.id ?? '';
    }
    if (!repo.branches.some((b) => b.name === this.mergeSourceBranch)) {
      const alt = repo.branches.find((b) => b.name !== repo.activeBranch);
      this.mergeSourceBranch = alt?.name ?? repo.branches[0]?.name ?? 'main';
    }
    if (!repo.branches.some((b) => b.name === this.mergeTargetBranch)) {
      this.mergeTargetBranch = repo.activeBranch || 'main';
    }
    if (!this.publishTitle.trim()) {
      this.publishTitle = `${repo.name} — Session Mix`;
    }
    if (!this.publishAudioFiles.some((f) => f.id === this.publishAudioFile))
      this.publishAudioFile = this.publishAudioFiles[0]?.id || '';
  }

  private syncProfileForm(): void {
    this.profileUsername = this.user.username;
    this.profileEmail = this.user.email;
    this.profileBio = this.user.bio;
  }

  async checkBackendHealth(): Promise<void> {
    this.backendStatus = 'checking';
    this.backendMessage = 'Checking Express health...';
    try {
      const res = await fetch(`${this.apiBaseUrl}/api/health`, {
        signal: AbortSignal.timeout(10000),
      });
      if (!res.ok) {
        this.backendStatus = 'offline';
        this.backendMessage = `API responded with HTTP ${res.status}`;
        return;
      }
      const data = (await res.json()) as { status?: string };
      this.backendStatus = 'online';
      this.backendMessage = `Express online (${data.status ?? 'ok'}) at ${this.apiBaseUrl || (typeof location !== 'undefined' ? location.origin : '/api')}`;
    } catch {
      this.backendStatus = 'offline';
      this.backendMessage = `Express unreachable at ${this.apiBaseUrl} (check the configured API address and start Express)`;
    } finally {
      this.healthChanged.update((n) => n + 1);
    }
  }

  togglePlay(track: PublishedTrack): void {
    this.stopFilePreview();
    if (this.playingTrackId === track.id) {
      this.audio?.pause();
      this.playingTrackId = null;
      this.stopPlaybackTimer();
      return;
    }

    this.stopPlaybackTimer();
    this.audio?.pause();

    if (typeof window !== 'undefined' && typeof Audio !== 'undefined') {
      this.audio = new Audio(track.audioUrl);
      this.audio.addEventListener('loadedmetadata', () => {
        if (this.audio && Number.isFinite(this.audio.duration) && this.audio.duration > 0) {
          track.durationSec = Math.round(this.audio.duration);
          this.healthChanged.update((n) => n + 1);
        }
      });
      this.audio.addEventListener('ended', () => {
        this.playingTrackId = null;
        this.playProgressSec = 0;
        this.stopPlaybackTimer();
        this.healthChanged.update((n) => n + 1);
      });
      void this.audio.play().catch(() => {
        this.playingTrackId = null;
        this.stopPlaybackTimer();
        this.healthChanged.update((n) => n + 1);
        this.banner = {
          type: 'error',
          message: `Could not play ${track.audioFileName}. Check that the uploaded audio is available and supported by your browser.`,
        };
      });
    }

    this.playingTrackId = track.id;
    this.playProgressSec = 0;
    this.playTimer = setInterval(() => {
      if (this.audio && !this.audio.paused) {
        this.playProgressSec = Math.floor(this.audio.currentTime);
        this.healthChanged.update((n) => n + 1);
      }
    }, 500);
  }

  private stopPlaybackTimer(): void {
    if (this.playTimer) {
      clearInterval(this.playTimer);
      this.playTimer = null;
    }
  }

  formatTime(sec: number): string {
    const mins = Math.floor(sec / 60);
    const rem = sec % 60;
    return `${mins}:${rem.toString().padStart(2, '0')}`;
  }

  toggleLike(trackId: string): void {
    void this.performProtected(() => this.store.toggleLike(trackId));
  }

  submitComment(trackId: string): void {
    void this.performProtected(async () => {
      const result = await this.store.addComment(trackId, this.commentDrafts[trackId] || '');
      this.commentDrafts[trackId] = '';
      return result;
    });
  }

  creatingRepository = false;

  startRepositoryCreation(): void {
    if (this.requireAccount('Sign in or create an account to create a repository.')) {
      this.stopFilePreview();
      this.creatingRepository = true;
    }
  }

  createRepository(): void {
    void this.performProtected(async () => {
      const result = await this.store.createRepository({
        name: this.newRepoName,
        dawFormat: this.newRepoDaw,
        bpm: this.newRepoBpm,
        musicalKey: this.newRepoKey,
        visibility: this.newRepoVisibility,
        description: this.newRepoDescription,
      });
      this.newRepoName = '';
      this.newRepoDescription = '';
      this.creatingRepository = false;
      this.repoSubTab = 'files';
      this.publishTitle = '';
      this.syncRepoSelections(this.selectedRepo);
      return result;
    });
  }

  pushFiles(): void {
    void this.performProtected(async () => {
      const result = await this.store.addOrPushFiles(
        this.selectedRepo.id,
        this.uploadFiles,
        this.uploadCategory,
      );
      this.uploadFiles = [];
      if (this.fileInput) this.fileInput.value = '';
      return result;
    });
  }

  pullFileManifest(file?: ProjectFileEntry): void {
    void this.perform(() =>
      this.store.download(
        this.selectedRepo.id,
        file ? undefined : this.pullCommitId || undefined,
        file,
      ),
    );
  }

  canPreviewFile(file: ProjectFileEntry): boolean {
    return /\.(wav|mp3|flac|ogg|aiff|m4a)$/i.test(file.name);
  }

  toggleFilePreview(file: ProjectFileEntry): void {
    if (this.busy()) return;
    const wasSelected = this.previewFileId() === file.id;
    this.stopFilePreview();
    if (wasSelected || !this.canPreviewFile(file)) return;

    this.audio?.pause();
    this.playingTrackId = null;
    this.stopPlaybackTimer();
    const repositoryId = this.selectedRepo.id;
    this.previewFileId.set(file.id);
    this.previewLoading.set(true);
    void this.perform(async (): Promise<FeedbackBanner | void> => {
      try {
        const blob = await this.store.readRepositoryFile(repositoryId, file.id);
        if (this.previewFileId() !== file.id || this.selectedRepo.id !== repositoryId) return;
        this.previewUrl = URL.createObjectURL(blob);
        const audio = new Audio(this.previewUrl);
        this.previewAudio = audio;
        audio.addEventListener('ended', () => {
          if (this.previewAudio === audio) this.stopFilePreview();
        }, { once: true });
        await audio.play();
        if (this.previewAudio === audio) this.previewLoading.set(false);
      } catch (error) {
        if (this.previewFileId() !== file.id) return;
        this.stopFilePreview();
        return {
          type: 'error',
          message: `Could not preview ${file.name}. ${error instanceof Error ? error.message : 'Try downloading the file instead.'}`,
        };
      }
    });
  }

  private stopFilePreview(): void {
    this.previewAudio?.pause();
    this.previewAudio = null;
    if (this.previewUrl) URL.revokeObjectURL(this.previewUrl);
    this.previewUrl = null;
    this.previewFileId.set('');
    this.previewLoading.set(false);
  }

  toggleStage(fileId: string): void {
    if (!this.requireAccount()) return;
    this.store.toggleStageFile(this.selectedRepo.id, fileId);
  }

  commitStagedChanges(): void {
    void this.performProtected(async () => {
      const result = await this.store.createCommit(this.selectedRepo.id, this.commitMessage);
      this.commitMessage = '';
      return result;
    });
  }

  restoreSelectedCommit(): void {
    void this.performProtected(() =>
      this.store.restoreCommitAsNewCommit(this.selectedRepo.id, this.restoreCommitId),
    );
  }

  createNewBranch(): void {
    void this.performProtected(async () => {
      const result = await this.store.createBranch(
        this.selectedRepo.id,
        this.newBranchName,
        this.branchSourceCommitId || undefined,
      );
      this.newBranchName = '';
      return result;
    });
  }

  switchToBranch(branchName: string): void {
    void this.performProtected(() => this.store.switchBranch(this.selectedRepo.id, branchName));
  }

  executeMerge(): void {
    void this.performProtected(async () => {
      if (
        this.mergePreviewKey !==
          [this.selectedRepo.id, this.mergeSourceBranch, this.mergeTargetBranch].join('|') ||
        !this.mergePreviewToken ||
        this.previewRevision !== this.selectedRepo.revision
      )
        throw new Error('Preview the selected branches again before confirming.');
      const result = await this.store.mergeBranch(
        this.selectedRepo.id,
        this.mergeSourceBranch,
        this.mergeTargetBranch,
        this.mergePreviewToken,
        this.acceptMergeConflicts,
      );
      this.mergePreviewKey = '';
      this.mergePreviewText = '';
      return result;
    });
  }

  addPluginEntry(): void {
    void this.performProtected(async () => {
      const result = await this.store.addPlugin(
        this.selectedRepo.id,
        this.pluginName,
        this.pluginVersion,
        this.pluginManufacturer,
        this.pluginType,
        this.editingPluginId || undefined,
      );
      this.editingPluginId = '';
      this.pluginName = '';
      this.pluginVersion = '';
      this.pluginManufacturer = '';
      return result;
    });
  }

  deletePluginEntry(pluginId: string): void {
    void this.performProtected(() => this.store.removePlugin(this.selectedRepo.id, pluginId));
  }

  addCollaboratorEntry(): void {
    void this.performProtected(() =>
      this.store.addCollaborator(
        this.selectedRepo.id,
        this.collaboratorUsername,
        this.collaboratorRole,
      ),
    );
  }

  removeCollaborator(id: string): void {
    void this.performProtected(async () => {
      const result = await this.store.removeCollaborator(this.selectedRepo.id, id);
      this.pendingRemovalId = '';
      return result;
    });
  }
  publishSelectedVersion(): void {
    void this.performProtected(async () => {
      const result = await this.store.publishVersion(
        this.selectedRepo.id,
        this.publishCommitId,
        this.publishTitle,
        this.publishGenre,
        this.publishAudioFile,
        this.publishDescription,
      );
      this.activeTab = 'explore';
      return result;
    });
  }

  saveProfile(): void {
    void this.performProtected(() =>
      this.store.updateUserProfile(this.profileUsername, this.profileEmail, this.profileBio),
    );
  }

  toggleAuth(): void {
    this.stopFilePreview();
    void this.perform(async () => {
      const result = await this.store.logout();
      this.creatingRepository = false;
      this.loginPassword = '';
      this.syncProfileForm();
      return result;
    });
    this.audio?.pause();
    this.playingTrackId = null;
  }

  resetWorkspace(): void {
    void this.perform(async () => {
      await this.store.refresh();
      return { type: 'info', message: 'Workspace refreshed from the server.' };
    });
  }
}
