-- GitMusic Supabase Storage Bucket & Policies
-- Run after schema.sql in the Supabase SQL Editor

-- 1. Create or update the gitmusic-files bucket
insert into storage.buckets (id, name, public)
values ('gitmusic-files', 'gitmusic-files', true)
on conflict (id) do update
set public = excluded.public;

-- 2. Storage object policies for gitmusic-files
drop policy if exists "Public read access for gitmusic-files" on storage.objects;
create policy "Public read access for gitmusic-files"
on storage.objects for select
using (bucket_id = 'gitmusic-files');

drop policy if exists "Authenticated upload access for gitmusic-files" on storage.objects;
create policy "Authenticated upload access for gitmusic-files"
on storage.objects for insert
to authenticated
with check (bucket_id = 'gitmusic-files');

drop policy if exists "Authenticated update access for gitmusic-files" on storage.objects;
create policy "Authenticated update access for gitmusic-files"
on storage.objects for update
to authenticated
using (bucket_id = 'gitmusic-files');

drop policy if exists "Authenticated delete access for gitmusic-files" on storage.objects;
create policy "Authenticated delete access for gitmusic-files"
on storage.objects for delete
to authenticated
using (bucket_id = 'gitmusic-files');