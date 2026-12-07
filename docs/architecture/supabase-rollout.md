# Supabase rollout

Run `backend/sql/schema.sql` and then `backend/sql/storage_and_policies.sql` in the authorized project's SQL Editor. The first script adds missing columns to earlier GitMusic schemas. The second restricts the tables and private bucket to the backend. Run both before pointing the application at the project.

Set `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` in the backend environment. Leave `SUPABASE_PUBLISHABLE_KEY` unset for Express registration and persistent bearer sessions. Never put a service-role key in Angular or in Git. Use one backend instance for repository writes. The adapter uses multiple requests for operations such as checkout and commit, so an interrupted operation may require recovery.

Run `node --env-file=<path-to-private-env> tests/supabase-smoke.js` from `backend` against the authorized test project. It creates and removes a unique smoke account, its repository and its uploaded objects. Check that `/api/health` reports `storageMode: supabase` and run browser checks with the same test backend.

Render was originally configured to deploy `deploy/render`. Confirm the branch in the service dashboard before cutover. Back up any local JSON and uploads you need to retain. The Supabase adapter reads the target database and bucket rather than importing Render's local data automatically. Review the target catalog and agree on migration or reseeding before enabling Supabase on the live service. Verify public playback, private-file denial, and account persistence at the public URL after deployment.
