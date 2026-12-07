export type ActiveTab = 'explore' | 'repositories' | 'public-repository' | 'profile';

export type RepoSubTab =
  | 'files'
  | 'commits'
  | 'compare-restore'
  | 'branches-merge'
  | 'plugins'
  | 'collaborators'
  | 'publish';

export interface UserProfile {
  id: string;
  username: string;
  email: string;
  bio: string;
  joinedDate: string;
  authenticated: boolean;
}

export interface ProjectFileEntry {
  id: string;
  name: string;
  category: 'DAW Project' | 'Sample' | 'Stem' | 'Render';
  relativePath: string;
  sizeLabel: string;
  version: number;
  uploadedAt: string;
  staged: boolean;
}

export interface PluginEntry {
  id: string;
  name: string;
  version: string;
  manufacturer: string;
  pluginType: 'Synth / Instrument' | 'Compressor / Dynamics' | 'EQ / Filter' | 'Reverb / Delay';
}

export interface CollaboratorEntry {
  id: string;
  username: string;
  role: 'Owner' | 'Editor' | 'Viewer';
  addedAt: string;
}

export interface CommitEntry {
  pluginSnapshot?: PluginEntry[];
  id: string;
  shortHash: string;
  branchName: string;
  message: string;
  author: string;
  createdAt: string;
  parentIds: string[];
  fileSnapshot: Array<{
    id: string;
    name: string;
    category: string;
    sizeLabel: string;
    version: number;
  }>;
}

export interface BranchEntry {
  name: string;
  headCommitId: string;
  createdFrom: string;
  creator: string;
  createdAt: string;
}

export interface MusicRepository {
  revision: number;
  pendingOwnerId?: string | null;
  pluginsChanged: boolean;
  id: string;
  name: string;
  dawFormat: string;
  bpm: number;
  musicalKey: string;
  visibility: 'public' | 'private';
  description: string;
  owner: string;
  createdAt: string;
  activeBranch: string;
  files: ProjectFileEntry[];
  plugins: PluginEntry[];
  collaborators: CollaboratorEntry[];
  commits: CommitEntry[];
  branches: BranchEntry[];
}

export interface TrackComment {
  id: string;
  author: string;
  text: string;
  createdAt: string;
}

export interface PublishedTrack {
  id: string;
  title: string;
  artist: string;
  genre: string;
  bpm: number;
  musicalKey: string;
  repoName: string;
  repositoryId: string;
  sourceCommitHash: string;
  audioFileName: string;
  audioUrl: string;
  durationSec: number;
  description: string;
  publishedAt: string;
  likes: number;
  likedByMe: boolean;
  comments: TrackComment[];
}

export interface FeedbackBanner {
  type: 'success' | 'error' | 'info';
  message: string;
}
