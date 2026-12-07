# Backend

Node.js and Express API for GitMusic. Use Node.js 22.22.3+ (22.x) or 24.15.0+ (24.x), matching the Angular requirements.

Follow [the setup instructions](../How%20to%20run%20gitmusic.md). The backend uses port 8000 and allows Angular at http://localhost:4200 by default.

The API handles accounts, repositories, collaborators, uploads, commits, branches and music publishing. Local development uses JSON and disk storage by default. The deployed service uses Supabase PostgreSQL and a private file bucket. See the [Supabase setup](../docs/architecture/supabase-rollout.md).

Keep `.env`, `data/`, `uploads/` and `node_modules/` out of GitHub.

Run `npm test` for an isolated API suite that checks permissions, real bytes, version history, audio, social actions and persistence across a backend process restart. Fresh storage starts empty. GITMUSIC_DATA_DIR and GITMUSIC_UPLOADS_DIR can override local directories for disposable tests. Use only one backend process per storage directory.

Existing repository mutations require `If-Match` with the last observed revision. Merge confirmation also requires the preview token and explicit approval if there are conflicts. See the [API reference](../docs/architecture/api-connection.md).
