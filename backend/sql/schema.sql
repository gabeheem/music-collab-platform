-- GitMusic Supabase PostgreSQL Schema
-- Run storage_and_policies.sql after this script.

begin;

-- 1. USERS
create table if not exists public.users (
  id text primary key,
  username text not null unique,
  email text not null unique,
  password_hash text not null default '',
  date_joined timestamptz not null default now(),
  profile_description text not null default ''
);

-- 2. SESSIONS (for backend bearer token auth)
create table if not exists public.sessions (
  token text primary key,
  user_id text not null references public.users(id) on delete cascade,
  created_at timestamptz not null default now()
);

-- 3. REPOSITORIES
create table if not exists public.repositories (
  id text primary key,
  name text not null,
  description text not null default '',
  daw_format text not null default '',
  bpm integer not null default 120,
  musical_key text not null default '',
  owner_id text not null references public.users(id) on delete cascade,
  creation_date timestamptz not null default now(),
  last_modified timestamptz not null default now(),
  visibility text not null default 'public' check (visibility in ('public', 'private')),
  active_branch text not null default 'main',
  revision integer not null default 0,
  pending_owner_id text references public.users(id) on delete set null
);

-- 4. BRANCHES
create table if not exists public.branches (
  id text primary key,
  repository_id text not null references public.repositories(id) on delete cascade,
  name text not null,
  creator_id text not null references public.users(id) on delete cascade,
  creation_date timestamptz not null default now(),
  latest_commit_id text,
  unique (repository_id, name)
);

-- 5. COMMITS
create table if not exists public.commits (
  id text primary key,
  repository_id text not null references public.repositories(id) on delete cascade,
  branch text not null,
  message text not null,
  author_id text not null references public.users(id) on delete cascade,
  author_name text not null,
  date timestamptz not null default now(),
  previous_commit_id text,
  second_parent_commit_id text,
  plugin_state jsonb not null default '[]'::jsonb,
  project_state jsonb not null default '[]'::jsonb
);

-- 6. REPOSITORY FILES (staged / working tree & committed file metadata)
create table if not exists public.repository_files (
  id text primary key,
  repository_id text not null references public.repositories(id) on delete cascade,
  commit_id text references public.commits(id) on delete set null,
  category text not null default 'DAW Project',
  version integer not null default 1,
  name text not null,
  type text not null,
  size bigint not null default 0,
  location text not null,
  storage_filename text,
  storage_path text,
  upload_date timestamptz not null default now(),
  checksum text not null
);

-- 7. PLUGINS
create table if not exists public.plugins (
  id text primary key,
  repository_id text not null references public.repositories(id) on delete cascade,
  name text not null,
  version text not null default '',
  manufacturer text not null default '',
  type text not null default 'Audio Effect'
);

-- 8. COLLABORATORS
create table if not exists public.collaborators (
  id text primary key,
  repository_id text not null references public.repositories(id) on delete cascade,
  user_id text not null references public.users(id) on delete cascade,
  role text not null default 'editor' check (role in ('owner', 'editor', 'viewer')),
  date_added timestamptz not null default now(),
  unique (repository_id, user_id)
);

-- 9. PUBLISHED TRACKS
create table if not exists public.published_tracks (
  id text primary key,
  repository_id text not null references public.repositories(id) on delete cascade,
  repository_name text not null,
  title text not null,
  artist_id text not null references public.users(id) on delete cascade,
  artist_name text not null,
  description text not null default '',
  genre text not null default 'Electronic',
  bpm integer not null default 120,
  musical_key text not null default '',
  audio_url text not null,
  storage_filename text,
  storage_path text,
  audio_file_name text,
  source_commit_id text,
  publication_date timestamptz not null default now()
);

-- 10. TRACK LIKES
create table if not exists public.track_likes (
  track_id text not null references public.published_tracks(id) on delete cascade,
  user_id text not null references public.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (track_id, user_id)
);

-- 11. TRACK COMMENTS
create table if not exists public.track_comments (
  id text primary key,
  track_id text not null references public.published_tracks(id) on delete cascade,
  user_id text not null references public.users(id) on delete cascade,
  username text not null,
  text text not null,
  date timestamptz not null default now()
);

-- Helpful indexes for common lookups
-- Upgrade earlier GitMusic installs without resetting data.
alter table public.repositories add column if not exists revision integer not null default 0;
alter table public.repositories add column if not exists pending_owner_id text references public.users(id) on delete set null;
alter table public.commits add column if not exists plugin_state jsonb;
alter table public.commits add column if not exists project_state jsonb not null default '[]'::jsonb;
alter table public.commits alter column plugin_state set default '[]'::jsonb;
alter table public.repository_files add column if not exists category text not null default 'DAW Project';
alter table public.repository_files add column if not exists version integer not null default 1;
alter table public.published_tracks add column if not exists audio_file_name text;
alter table public.published_tracks add column if not exists musical_key text not null default '';

create index if not exists idx_repositories_owner on public.repositories(owner_id);
create index if not exists idx_branches_repo on public.branches(repository_id);
create index if not exists idx_commits_repo on public.commits(repository_id);
create index if not exists idx_repo_files_repo on public.repository_files(repository_id);
create index if not exists idx_plugins_repo on public.plugins(repository_id);
create index if not exists idx_collaborators_repo on public.collaborators(repository_id);
create index if not exists idx_published_tracks_repo on public.published_tracks(repository_id);
create index if not exists idx_track_comments_track on public.track_comments(track_id);

commit;
