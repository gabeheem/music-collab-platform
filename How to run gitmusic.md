# Run GitMusic

Use Node.js 22.22.3 or newer within the 22.x line, or Node.js 24.15.0 or newer within the 24.x line. Both the frontend and backend use Node.js.

From the project folder, open two terminals.

## Backend

```powershell
cd backend
npm ci
Copy-Item .env.example .env
npm run dev
```

Only copy the example if you do not already have a `.env`. Set `FRONTEND_URL=http://localhost:4200` in your existing `.env` if needed. On Mac or Linux use `cp` instead of `Copy-Item`.

Check http://localhost:8000/api/health.

## Frontend

```powershell
cd frontend
npm ci
npm start
```

Open http://localhost:4200. Register your own account in the sign-in dialog. A new installation starts empty; there are no demo credentials. Leave SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY unset for the current local authentication/storage mode. No external API keys are required.

## API address and collaboration

Development uses frontend/src/environments/environment.development.ts. Production uses environment.ts; its default empty apiBaseUrl means the same origin. Route /api to Express using your hosting reverse proxy, or set a public API origin there before building. Keep FRONTEND_URL on the backend aligned with the browser origin. Never put private values in Angular files. No Supabase configuration is required for these fixes.

Working files are shared per repository. The first author with uncommitted files or plugins owns that pending work until they commit or explicitly restore. Other editors can read/download but cannot replace it. Refresh Workspace reloads the latest revision. A stale tab gets a clear conflict message instead of overwriting newer work. Coordinate access with the pending author; this is not a separate working tree for every collaborator.

## Demonstration

1. Register an owner account, open Repositories, and create a private project. The DAW, BPM and key fields are saved by the API.
2. Select actual files (a short WAV and a DAW project or notes.txt), then Push File. Uploading does not create a commit. Changed files are checked for inclusion in the next commit; uncheck any you want to save later.
3. Enter a commit message and Create Commit. Upload a changed file and create a second commit. View history, compare the two commits, and download either saved version using Pull saved version and Pull All. Each ZIP includes file bytes and a manifest. Download File retrieves the current uploaded file.
4. Create a branch from the active head or a selected saved commit, commit changes there, preview a merge into main, and confirm. The merge preserves independent changes and previews file/plugin conflicts. Conflicts require explicit approval of the source version, including source deletions. If another tab changes the repository, preview again. This does not mix audio. Commit pending uploads before changing branches. Restore as New Commit deliberately replaces the working files with a selected snapshot and preserves history.
5. Add a plugin, edit its version, and create a commit (even without file changes) to save its snapshot. Register a second account in another browser session, then sign in as the owner and add that registered username/email as Viewer or Editor. The owner can change a collaborator's role or remove them with confirmation. A collaborator must save or restore pending work before removal/demotion. Viewers can inspect/download but cannot modify the repository.
6. Publish Version: explicitly select a commit containing real audio, choose its Rendered Audio File, enter a title, and publish. In Explore, play the track, like it, and post a comment. A DAW project alone cannot be played or published as audio.
7. Edit your profile. Refresh the browser, stop/restart Express, and verify the saved project and profile still load. Sign Out revokes the local session. Sign back in with your registered email and password.

## Verification commands

```powershell
cd backend
npm test
```

This isolated suite starts and restarts its own API process in temporary storage. It does not use `.env` or touch your development data. The older `npm run test:api` requires a disposable server running on port 8000 and creates test records there.

```powershell
cd frontend
npm test -- --watch=false
npm run build
```

Express is plain JavaScript and has no compilation step; `node --check src/app.js` and `node --check src/store.js` check syntax. `npm start` starts it without file watching. The frontend production build includes browser and SSR bundles.

Data is stored in backend/data/gitmusic-db.json; uploaded bytes are in backend/uploads. Both directories are ignored by Git. Back up both together. Browser localStorage holds the session token and selected repository ID, not project records or passwords. Uploads allow up to 20 files per request, 100 MB per file, using the existing extension allowlist in backend/src/store.js. Playback support depends on the browser's audio codecs.

See docs/architecture/api-connection.md for API changes, limitations and presentation notes.
