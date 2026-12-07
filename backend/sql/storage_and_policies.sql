-- GitMusic Supabase Storage Bucket & Policies
-- Run after schema.sql in the Supabase SQL Editor
begin;

-- Express is the only client of these application tables.
do $$
declare table_name text;
begin
  foreach table_name in array array['users', 'sessions', 'repositories',
    'branches', 'commits', 'repository_files', 'plugins', 'collaborators',
    'published_tracks', 'track_likes', 'track_comments']
  loop
    execute format('alter table public.%I enable row level security', table_name);
    execute format('revoke all on public.%I from public, anon, authenticated', table_name);
    execute format('grant select, insert, update, delete on public.%I to service_role', table_name);
  end loop;
end $$;

-- 1. Create or update the gitmusic-files bucket
insert into storage.buckets (id, name, public)
values ('gitmusic-files', 'gitmusic-files', false)
on conflict (id) do update
set public = excluded.public;

-- 2. Storage object policies for gitmusic-files
drop policy if exists "Public read access for gitmusic-files" on storage.objects;

drop policy if exists "Authenticated upload access for gitmusic-files" on storage.objects;

drop policy if exists "Authenticated update access for gitmusic-files" on storage.objects;

drop policy if exists "Authenticated delete access for gitmusic-files" on storage.objects;

-- Also restrict any broader policies already present on storage.objects.
drop policy if exists "GitMusic objects are backend only" on storage.objects;
create policy "GitMusic objects are backend only"
on storage.objects as restrictive for all to anon, authenticated
using (bucket_id <> 'gitmusic-files')
with check (bucket_id <> 'gitmusic-files');

commit;
