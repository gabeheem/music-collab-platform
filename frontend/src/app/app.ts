import { CommonModule } from '@angular/common';
import { Component, OnDestroy, OnInit, inject } from '@angular/core';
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
import { Track } from './track/track';

@Component({
  selector: 'app-root',
  imports: [CommonModule, FormsModule, Track],
  templateUrl: './app.html',
  styleUrl: './app.css',
})
export class App implements OnInit, OnDestroy {
  private readonly store = inject(GitMusicStore);

  activeTab: ActiveTab = 'explore';
  repoSubTab: RepoSubTab = 'files';
  banner: FeedbackBanner | null = null;

  // Backend health status (FastAPI at http://127.0.0.1:8000/api/health)
  readonly apiBaseUrl = 'http://127.0.0.1:8000';
  backendStatus: 'checking' | 'online' | 'offline' = 'checking';
  backendMessage = 'Checking FastAPI health...';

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
  uploadFileName = '';
  uploadCategory: ProjectFileEntry['category'] = 'Stem';
  uploadSizeMb = 12.5;
  uploadStageNow = true;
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
  loginEmail = '';
  loginPassword = '';
  loginUsername = '';
  loginModalError = '';

  get isLoginModalOpen(): boolean {
  return !this.user.authenticated;
}

fillDemoLogin(): void {
  this.loginUsername = 'username';
  this.loginPassword = 'password';
  this.loginModalError = '';
}

submitStartupLogin(): void {
  const result = this.store.loginWithDemoCredentials(this.loginUsername, this.loginPassword);
  this.banner = result;

  if (result.type === 'success') {
    this.loginModalError = '';
    this.loginPassword = '';
    this.syncProfileForm();
    this.syncRepoSelections(this.store.getSelectedRepository());
  } else {
    this.loginModalError = result.message;
  }
}

  get user() {
    return this.store.state.user;
  }

  get repositories(): MusicRepository[] {
    return this.store.state.repositories;
  }

  get selectedRepo(): MusicRepository {
    const repo = this.store.getSelectedRepository();
    this.syncRepoSelections(repo);
    return repo;
  }

  get publishedTracks(): PublishedTrack[] {
    return this.store.state.publishedTracks;
  }

  get genres(): string[] {
    const set = new Set(this.publishedTracks.map((t) => t.genre));
    return ['All', ...Array.from(set)];
  }

  get filteredTracks(): PublishedTrack[] {
    const q = this.searchQuery.trim().toLowerCase();
    return this.publishedTracks.filter((track) => {
      const matchesGenre = this.selectedGenre === 'All' || track.genre === this.selectedGenre;
      const matchesQuery =
        !q ||
        track.title.toLowerCase().includes(q) ||
        track.artist.toLowerCase().includes(q) ||
        track.repoName.toLowerCase().includes(q) ||
        track.musicalKey.toLowerCase().includes(q);
      return matchesGenre && matchesQuery;
    });
  }

  get stagedFileCount(): number {
    return this.selectedRepo.files.filter((f) => f.staged).length;
  }

  get comparisonRows(): Array<{
    name: string;
    status: 'Added' | 'Removed' | 'Modified' | 'Unchanged';
    detail: string;
  }> {
    const repo = this.selectedRepo;
    const commitA = repo.commits.find((c) => c.id === this.compareCommitAId) ?? repo.commits[0];
    const commitB =
      repo.commits.find((c) => c.id === this.compareCommitBId) ??
      repo.commits[repo.commits.length - 1];

    if (!commitA || !commitB) {
      return [];
    }

    const mapA = new Map(commitA.fileSnapshot.map((item) => [item.name, item]));
    const mapB = new Map(commitB.fileSnapshot.map((item) => [item.name, item]));
    const allNames = Array.from(new Set([...mapA.keys(), ...mapB.keys()]));

    return allNames.map((name) => {
      const a = mapA.get(name);
      const b = mapB.get(name);
      if (!a && b) {
        return { name, status: 'Added', detail: `v${b.version} (${b.sizeLabel})` };
      }
      if (a && !b) {
        return { name, status: 'Removed', detail: `Was v${a.version} (${a.sizeLabel})` };
      }
      if (a && b && (a.version !== b.version || a.sizeLabel !== b.sizeLabel)) {
        return {
          name,
          status: 'Modified',
          detail: `v${a.version} -> v${b.version} (${b.sizeLabel})`,
        };
      }
      return {
        name,
        status: 'Unchanged',
        detail: `v${b?.version ?? a?.version ?? 1} (${b?.sizeLabel ?? a?.sizeLabel ?? ''})`,
      };
    });
  }

  ngOnInit(): void {
    this.syncProfileForm();
    this.syncRepoSelections(this.store.getSelectedRepository());
    void this.checkBackendHealth();
  }

  private audio: HTMLAudioElement | null = null;

ngOnDestroy(): void {
  this.stopPlaybackTimer();
  this.audio?.pause();
  this.audio = null;
}

  setTab(tab: ActiveTab): void {
    this.activeTab = tab;
    if (tab === 'profile') {
      this.syncProfileForm();
    } else if (tab === 'repositories') {
      this.syncRepoSelections(this.store.getSelectedRepository());
    }
  }

  setRepoSubTab(subTab: RepoSubTab): void {
    this.repoSubTab = subTab;
    this.syncRepoSelections(this.store.getSelectedRepository());
  }

  onSelectRepository(repoId: string): void {
    this.store.selectRepository(repoId);
    this.syncRepoSelections(this.store.getSelectedRepository());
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
    if (!this.publishAudioFile.trim()) {
      this.publishAudioFile = `${repo.name}-mix.wav`;
    }
  }

  private syncProfileForm(): void {
    this.profileUsername = this.user.username;
    this.profileEmail = this.user.email;
    this.profileBio = this.user.bio;
    this.loginEmail = this.user.email;
  }

  async checkBackendHealth(): Promise<void> {
    this.backendStatus = 'checking';
    this.backendMessage = 'Checking FastAPI health...';
    try {
      const res = await fetch(`${this.apiBaseUrl}/api/health`);
      if (!res.ok) {
        this.backendStatus = 'offline';
        this.backendMessage = `API responded with HTTP ${res.status}`;
        return;
      }
      const data = (await res.json()) as { status?: string };
      this.backendStatus = 'online';
      this.backendMessage = `FastAPI online (${data.status ?? 'ok'}) at ${this.apiBaseUrl}`;
    } catch {
      this.backendStatus = 'offline';
      this.backendMessage = `FastAPI unreachable at ${this.apiBaseUrl} (start Uvicorn on port 8000)`;
    }
  }

  togglePlay(track: PublishedTrack): void {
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
      }
    });
    this.audio.addEventListener('ended', () => {
      this.playingTrackId = null;
      this.playProgressSec = 0;
      this.stopPlaybackTimer();
    });
    void this.audio.play().catch(() => {
      this.banner = {
        type: 'error',
        message: `Could not play "${track.audioUrl}". Put a valid .mp3 at frontend/public/audio/${track.audioFileName}.`,
      };
    });
  }

  this.playingTrackId = track.id;
  this.playProgressSec = 0;
  this.playTimer = setInterval(() => {
    if (this.audio && !this.audio.paused) {
      this.playProgressSec = Math.floor(this.audio.currentTime);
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
    this.store.toggleLike(trackId);
  }

  submitComment(trackId: string): void {
    const draft = this.commentDrafts[trackId] ?? '';
    this.banner = this.store.addComment(trackId, draft);
    if (this.banner.type === 'success') {
      this.commentDrafts[trackId] = '';
    }
  }

  createRepository(): void {
    this.banner = this.store.createRepository({
      name: this.newRepoName,
      dawFormat: this.newRepoDaw,
      bpm: this.newRepoBpm,
      musicalKey: this.newRepoKey,
      visibility: this.newRepoVisibility,
      description: this.newRepoDescription,
    });
    if (this.banner.type === 'success') {
      this.newRepoName = '';
      this.newRepoDescription = '';
      this.publishTitle = '';
      this.publishAudioFile = '';
      this.syncRepoSelections(this.store.getSelectedRepository());
    }
  }

  pushFiles(): void {
    this.banner = this.store.addOrPushFiles(
      this.selectedRepo.id,
      this.uploadFileName,
      this.uploadCategory,
      this.uploadSizeMb,
      this.uploadStageNow,
    );
    if (this.banner.type === 'success') {
      this.uploadFileName = '';
    }
  }

  pullFileManifest(file?: ProjectFileEntry): void {
    const repo = this.selectedRepo;
    const payload = file
      ? {
          repository: repo.name,
          branch: repo.activeBranch,
          file: file.name,
          version: file.version,
          size: file.sizeLabel,
          path: file.relativePath,
        }
      : {
          repository: repo.name,
          branch: repo.activeBranch,
          files: repo.files.map((f) => ({ name: f.name, version: f.version, size: f.sizeLabel })),
        };

    if (typeof window !== 'undefined' && typeof Blob !== 'undefined' && typeof URL !== 'undefined') {
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = file ? `${file.name}-v${file.version}-manifest.json` : `${repo.name}-${repo.activeBranch}-pull.json`;
      link.click();
      URL.revokeObjectURL(url);
    }

    this.banner = {
      type: 'info',
      message: file
        ? `Pulled manifest/download package for "${file.name}" (v${file.version}) from "${repo.activeBranch}".`
        : `Pulled ${repo.files.length} file entries from branch "${repo.activeBranch}" in "${repo.name}".`,
    };
  }

  toggleStage(fileId: string): void {
    this.store.toggleStageFile(this.selectedRepo.id, fileId);
  }

  commitStagedChanges(): void {
    this.banner = this.store.createCommit(this.selectedRepo.id, this.commitMessage);
    if (this.banner.type === 'success') {
      this.commitMessage = '';
      this.syncRepoSelections(this.store.getSelectedRepository());
    }
  }

  restoreSelectedCommit(): void {
    this.banner = this.store.restoreCommitAsNewCommit(this.selectedRepo.id, this.restoreCommitId);
    if (this.banner.type === 'success') {
      this.syncRepoSelections(this.store.getSelectedRepository());
    }
  }

  createNewBranch(): void {
    this.banner = this.store.createBranch(this.selectedRepo.id, this.newBranchName);
    if (this.banner.type === 'success') {
      this.newBranchName = '';
      this.syncRepoSelections(this.store.getSelectedRepository());
    }
  }

  switchToBranch(branchName: string): void {
    this.banner = this.store.switchBranch(this.selectedRepo.id, branchName);
    this.syncRepoSelections(this.store.getSelectedRepository());
  }

  executeMerge(): void {
    this.banner = this.store.mergeBranch(
      this.selectedRepo.id,
      this.mergeSourceBranch,
      this.mergeTargetBranch,
    );
    if (this.banner.type === 'success') {
      this.syncRepoSelections(this.store.getSelectedRepository());
    }
  }

  addPluginEntry(): void {
    this.banner = this.store.addPlugin(
      this.selectedRepo.id,
      this.pluginName,
      this.pluginVersion,
      this.pluginManufacturer,
      this.pluginType,
    );
    if (this.banner.type === 'success') {
      this.pluginName = '';
      this.pluginVersion = '';
      this.pluginManufacturer = '';
    }
  }

  deletePluginEntry(pluginId: string): void {
    this.store.removePlugin(this.selectedRepo.id, pluginId);
    this.banner = { type: 'info', message: 'Removed plugin entry from repository.' };
  }

  addCollaboratorEntry(): void {
    this.banner = this.store.addCollaborator(
      this.selectedRepo.id,
      this.collaboratorUsername,
      this.collaboratorRole,
    );
    if (this.banner.type === 'success') {
      this.collaboratorUsername = '';
    }
  }

  publishSelectedVersion(): void {
    this.banner = this.store.publishVersion(
      this.selectedRepo.id,
      this.publishCommitId,
      this.publishTitle,
      this.publishGenre,
      this.publishAudioFile,
      this.publishDescription,
    );
    if (this.banner.type === 'success') {
      this.publishDescription = '';
      this.activeTab = 'explore';
    }
  }

  saveProfile(): void {
    this.banner = this.store.updateUserProfile(
      this.profileUsername,
      this.profileEmail,
      this.profileBio,
    );
  }

  toggleAuth(): void {
    this.banner = this.store.toggleSignIn(this.loginEmail, this.loginPassword);
    if (this.banner.type === 'success') {
      this.loginPassword = '';
    }
  }

  resetWorkspace(): void {
    this.banner = this.store.resetDemoState();
    this.syncProfileForm();
    this.syncRepoSelections(this.store.getSelectedRepository());
  }
}