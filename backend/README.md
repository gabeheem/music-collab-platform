# Backend

Node.js and Express API for GitMusic. Use Node.js 22.22.3+ (22.x) or 24.15.0+ (24.x), matching the Angular requirements.

Follow [the setup instructions](../How%20to%20run%20gitmusic.md). The backend uses port 8000 and allows Angular at http://localhost:4200 by default.

The API includes accounts, repositories, collaborators, uploads, commits, branches and music publishing. It currently uses local JSON data and local uploaded files. The Angular frontend uses these endpoints. Supabase database integration remains planned.

Keep `.env`, `data/`, `uploads/` and `node_modules/` out of GitHub.

Run `npm test` for an isolated API suite that checks permissions, real bytes, version history, audio, social actions and persistence across a backend process restart. Fresh storage starts empty. GITMUSIC_DATA_DIR and GITMUSIC_UPLOADS_DIR can override local directories for disposable tests. Use only one backend process per storage directory.

Existing-repository mutations require `If-Match` containing the last observed repository revision. A merge confirmation also requires its preview token and explicit conflict approval when needed. See the API document before writing another client. These checks and the new plugin snapshots use the same local JSON store; no Supabase code or configuration is added.
