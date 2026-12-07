# Connecting GitMusic

PR #10 is merged into main. The additional reliability changes are prepared on `maintenance/non-supabase-fixes` for review. Angular runs at http://localhost:4200 and Express at http://localhost:8000. See the root setup instructions to start both.

## Frontend

The API is in backend/src/app.js. Angular now uses gitmusic.api.ts for HTTP transport and gitmusic.store.ts to map API fields into the existing UI models. app.ts coordinates forms, busy/error banners and the audio player. The existing design and CSS are retained. Demo repositories, fake login and fake downloads are removed; a fresh server starts empty. Existing data files are not deleted or overwritten during setup.

Send JSON with Content-Type: application/json. Register or log in first, then use the returned token in the Authorization header: Bearer <token>. Use the returned user and repository IDs, not the demo IDs. Show the error message returned by the backend if a request fails.

Example login:
```js
const response = await fetch('http://localhost:8000/api/auth/login', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ email, password })
});
const data = await response.json();
// On success, data.token and data.user are returned.
```

### API requests

All paths below start with /api. Routes with :id use the repository ID unless listed under Tracks. Protected requests require a token. Mutations of an existing repository also require its last observed revision in `If-Match`, except read-only merge previews. See the concurrency contract below.

| Method and path | Request fields | Response fields |
| --- | --- | --- |
| GET /health | None | status, authMode |
| POST /auth/register | username, email, password, optional profileDescription | token, user, message |
| POST /auth/login | email, password | token, user, message |
| POST /auth/logout | None | message; revokes the local token |
| GET /users/me | None | user |
| PATCH /users/me | username, profileDescription | user, message |
| GET /users | None | users |
| GET /repositories | None | repositories |
| POST /repositories | name, description, visibility, optional dawFormat, bpm, musicalKey | repository, message |
| GET /repositories/:id | None | repository, role |
| POST /repositories/:id/collaborators | identifier (username or email), role (editor/viewer) | collaborators, message |
| PATCH /repositories/:id/collaborators/:userId | role (editor/viewer); owner only | collaborators, message |
| DELETE /repositories/:id/collaborators/:userId | None; owner only; cannot remove owner or author of pending work | collaborators, message |
| POST /repositories/:id/plugins | name, version, manufacturer, type | plugins, message |
| PUT /repositories/:id/plugins/:pluginId | Fields to update | plugins, message |
| DELETE /repositories/:id/plugins/:pluginId | None; owner/editor only | plugins, message |
| POST /repositories/:id/push | multipart files, optional folder and category | stagedFiles, message |
| POST /repositories/:id/commits | message, optional active branchName and fileIds | commit, repository, message |
| POST /repositories/:id/restore/:commitId | None | repository, message |
| GET /repositories/:id/compare?base=ID&head=ID | Two commit IDs | baseCommit, headCommit, diff, pluginDiff (null for legacy unknown history) |
| POST /repositories/:id/branches | name, optional sourceCommitId | repository, message |
| POST /repositories/:id/checkout | branchName | repository, message |
| POST /repositories/:id/merge | sourceBranchName, destinationBranchName, preview; confirmation also previewToken and acceptConflicts when needed | Preview: incomingChanges, removedFiles, pluginChanges, removedPlugins, conflicts, previewToken; confirmation: repository, message |
| GET /repositories/:id/pull?commitId=ID | Optional commit ID | Existing JSON manifest (compatible) |
| GET /repositories/:id/pull?commitId=ID&format=zip | Optional commit ID; defaults to active branch head | ZIP with actual bytes and manifest |
| GET /repositories/:id/pull?fileId=ID&commitId=ID | File ID in selected snapshot; optional commit ID | Individual file bytes |
| POST /repositories/:id/publish | title, description, genre, bpm, sourceCommitId, optional audioFileId | track, message |

Commit history, branches, plugins and collaborators are included in the repository response. Use that response to refresh the UI after changes.

### Tracks

| Method and path | Request fields | Response fields |
| --- | --- | --- |
| GET /tracks | None | tracks |
| GET /tracks/:id/stream | None | Audio response |
| POST /tracks/:id/like | None | liked, likesCount, track |
| POST /tracks/:id/comments | text | comment, track, message |

The track audioUrl is relative to the API server. Add http://localhost:8000 before using it in the audio player.

### Uploading

Use a file input and FormData, appending each actual File under the name files. Do not set Content-Type yourself for multipart uploads. Send the Authorization header. The server stages the files; a separate commit request saves a version. The browser requests `format=zip` for saved-project downloads and `fileId` for individual bytes. `workingTree=true` selects current uploaded files for individual downloads. Omit both parameters to retain the original JSON manifest response. An invalid explicit commit ID now returns 404 instead of silently falling back. Missing historical bytes return 404 instead of a fabricated download.

`stagedFiles` is the backend's existing complete working file list, including unchanged files. The UI marks entries changed from the active head as staged. Its checkboxes select `fileIds` for the next commit; omitted paths keep their previous committed versions. Unselected uploaded changes remain in the working list for later commits. The checkboxes survive ordinary refreshes for unchanged uploaded IDs, but a full browser reload recalculates them from file checksums. Omitting `fileIds` retains the older full-snapshot commit behavior. Invalid explicit selections return 400. An empty fileIds array is allowed for a plugin-only commit; a commit with no selected file or plugin changes returns 400. Commits must target the checked-out branch.

Uploads now include category and version metadata without changing older fields. Authorization runs before Multer writes bytes. Invalid batches are removed together, and upload/JSON errors return a JSON `error`. Folder paths are normalized to relative safe segments. Branch creation, checkout and merging return 409 while uncommitted uploaded changes exist, preventing accidental loss. Restore explicitly replaces the working state as requested by the user.

Publishing still returns the same track shape, with additive audioFileName and musicalKey fields. A specified sourceCommitId must exist; the optional audioFileId selects an audio file in that snapshot. Missing uploaded audio now returns 400. Public track lists omit internal storage filenames. Streaming sends actual saved audio with its MIME type and supports Express file range handling; missing bytes return 404. Synthesized demo playback was removed. Registration validates an email and nonblank username; profile edits update collaborator display names. Logout invalidates persisted local sessions. These changes do not introduce Supabase database access.

## Revision and merge contract (maintenance branch)

Every repository has an additive numeric `revision` (older JSON defaults to 0) and a `pendingOwnerId` (null if clean). Read the repository, then send `If-Match: 7` when its revision is 7. Existing-resource POST/PUT/PATCH/DELETE routes require that header; repository creation, profile/auth/social routes and merge previews do not. Successful repository writes increment the revision in the same atomic JSON save as the change. Missing headers return 428; stale headers return 409. Angular supplies this header automatically. Uploads check it before and after multipart parsing, cleaning up a losing concurrent upload. Older API scripts were updated to the new precondition.

When files or plugins differ from the active head, only the pending author may edit the working state, commit it or discard it via an explicit restore. Other editors receive 423. Owners may still manage collaborators, but cannot remove/demote an author who has unsaved work. Removed users immediately lose private-repository access and mutation rights. The owner itself cannot be removed. The shared working tree remains intentionally simple; there is no per-user checkout or automatic takeover of abandoned pending work.

A merge preview is read-only and returns a token covering repository revision, both heads and the computed result. Confirmation requires that token as well as the current If-Match revision. Any intervening repository write invalidates the preview. Both-changed conflicts include a path/name, source/destination summaries and deletion indicators. Confirming conflicts requires `acceptConflicts: true`; without it, the server returns 409. Angular disables confirmation until the user reviews and checks approval. The merge finds a common ancestor, preserves destination-only edits, applies source-only edits/deletions and uses explicitly approved source values only where both branches conflict. This is whole-file/whole-plugin selection, never audio mixing.

New commits, restores and merges have additive `pluginState` arrays. Plugin-only changes can be committed. Checkout/restore uses that saved plugin state; compare returns additive pluginDiff; ZIP/JSON manifests use the selected commit's plugins. This treats plugin information as part of the saved project state described in the requirements. No historical values are invented for old commits: missing pluginState is unknown, the UI labels it, restore retains current plugins with a warning, and manifests expose `pluginSnapshotAvailable: false`. A legacy working baseline is captured only when needed to track new plugin edits. The next new commit has a complete snapshot.

Text payloads are type/length checked, BPM is constrained to 1–400, roles and visibility are validated, blank profile names are rejected, and unsupported upload categories/batches fail with JSON errors. No-op commits are rejected. Browser uploads are checked for count and byte limits before transmission. A failed refresh after a successful write reports that the write was saved; it does not pretend the write failed. Offline logout clears private browser state and explicitly warns that the server token could not be revoked. Cross-tab token changes reload account context, and late refreshes from a prior session are ignored.

## Public frontend configuration

Angular development replaces `src/environments/environment.ts` with `environment.development.ts` (localhost:8000 by default). Production's empty base URL uses same-origin `/api`; route it to Express using a reverse proxy, or configure a public API origin before building. Relative stream URLs use that same configured origin. These values are public build-time configuration, not secrets or Supabase keys. The backend FRONTEND_URL must match the browser origin. No database or Auth configuration was changed.

## Database

The Express backend uses backend/src/store.js. Its current data object has users, sessions, repositories and publishedTracks. Repositories contain collaborators, plugins, branches, stagedFiles and commits (each commit has projectState). Uploaded bytes live in backend/uploads. These are local, not shared between computers.

The database teammate needs to provide the Supabase schema/migrations, the database access functions or agreed table/column mapping, and the setup steps. Coordinate user IDs, repository IDs, relationships, commit snapshots, file storage paths and permissions before replacing local storage. Keep the API response shape stable so frontend work can continue independently.

SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY are used for optional Supabase Auth. DATABASE_URL is currently unused. Setting these variables alone does not migrate project data to PostgreSQL. The current auth implementation also has a local fallback; agree on a single authentication source and user ID mapping before switching to Supabase. Never commit private keys or share them in the group chat.

## Integration checks

Run `npm ci` in backend and start the API with `npm run dev`. From backend, run `node tests/api-check.js` against a disposable local server with no Supabase credentials. The script creates test users, a private repository, uploads and commits; do not run it against shared or real data.

The older script still checks its original manifest contract. New `npm test` in backend creates isolated temporary directories, launches a real API process, checks operations and restarts that process before checking persisted sessions, profiles, repository versions, downloaded bytes, audio and social data. It does not import `.env` or write development records. Frontend tests run with `npm test -- --watch=false` and production bundles with `npm run build`.

### Initial integration results observed on December 7, 2026

- Node v24.18.0; npm 12.0.2. `npm ci` completed for both applications. Backend dependencies were then updated and the lockfile regenerated (Multer 2 and yazl ZIP writer).
- Existing `node tests/api-check.js`: passed all original account, permission, upload, history, manifest, restore, branch and merge checks against the local development server.
- Backend `npm test`: 9 reported tests passed, 0 failed (one parent test and 8 sequential workflow subtests). Includes private access, viewer write denial, editor access, owner role changes, plugin CRUD, upload cleanup, partial commits, invalid selections, prevention of discarding pending uploads, old-version ZIP extraction, exact individual-file bytes, restore, two-parent merge, real audio streaming, likes/comments, process restart and logout revocation.
- Frontend: 3 test files, 7 tests passed, 0 failed. Includes the original Track test, 4 transport tests and 2 store tests covering server IDs, checksum staging, authentication, multipart upload boundaries, server/network errors, binary responses and failed mutations.
- `npm run build`: passed, browser and SSR bundles; initial browser bundle 341.52 kB. Express syntax checks and startup passed. Express has no separate build task.
- Browser testing in Chromium: registration; empty workspace; repository creation; auth after browser refresh; real WAV upload; separate commit; explicit source/audio publication; playback Play/Pause with no console errors; like and comment; ZIP download; plugin add/edit; branch creation; preview/confirm merge; API comparison; restore; profile update; logout; wrong-password error and successful subsequent login. The downloaded ZIP was opened independently and its WAV matched the original byte-for-byte, SHA-256 `3efcae84508fce7c87b5366774aa9cc25b54281a4b5f9301761c270c90b12562`.
- Dependency install audit: final backend and frontend installs reported 0 vulnerabilities. Browser permission combinations were not exhaustively tested; backend tests verify the permission matrix. Supabase and other browser engines were not tested.

## How to explain this during the presentation

1. A form calls an App method. The App sets a loading flag and asks GitMusicStore to perform the operation.
2. GitMusicStore chooses the endpoint and maps the JSON response into the existing frontend fields. For example profileDescription becomes bio and projectState becomes fileSnapshot. The UI does not know how records are stored.
3. GitMusicApi sends an HTTP request to Express on port 8000. Most requests contain JSON. Uploads contain FormData with actual File bytes; the browser supplies the multipart boundary. Requests carry `Authorization: Bearer <token>` after login.
4. Express identifies the user from the token. Its routes check repository ownership or editor/viewer membership before changing data. Hiding a button alone is not security; the server also rejects unauthorized requests.
5. DataStore saves records in a local JSON file using a temporary file and rename. Multer stores each upload under a unique server filename. Commit snapshots retain references to those immutable uploads, so a later upload cannot replace the bytes of an older version.
6. After a successful write the store reloads API records and Angular signals update the view. Failures show the server's error and preserve form input. localStorage stores only the session token and selected repository ID; the server remains the source of project data.
7. Pull requests return a Blob. The browser saves either the ZIP or an individual file. Playback uses the public stream URL for the selected published version. Likes/comments are authenticated writes and persist on the server.
8. When Supabase is ready, replace backend persistence and file access behind these endpoints. Keep the response fields stable so the Angular UI continues to work.

## Database teammate handoff

The database teammate must provide the following before the local store can be replaced:

| Deliverable | Records/behavior to preserve |
| --- | --- |
| Versioned SQL migrations and setup instructions | Users/profiles, repositories (including DAW/BPM/key, revision and pendingOwnerId), collaborators and roles, plugins, branches, commits, immutable file versions and commit-file relationships, publications, likes and comments |
| Relationships and constraints | Owner/user IDs; unique membership and likes; parent plus optional second-parent commit; branch head; pluginState per commit; publication source commit and audio file; valid repository membership |
| Agreed Auth mapping | Choose Supabase Auth as the single authority; map auth user IDs to profiles and existing local IDs if migrating; handle confirmation, access-token expiry/refresh and logout. Do not copy local password hashes into application profile tables |
| Storage bucket and access functions | Upload actual bytes to private versioned object paths; preserve checksums, byte sizes, relative project paths, file category/version and MIME type; fetch historical versions; authorize downloads; provide published audio streaming/range support or signed URLs behind stable endpoints |
| Permission rules | Owner manages collaborators; owners/editors mutate; viewers inspect/download; nonmembers cannot access private repositories; public tracks can play while likes/comments require authentication. Enforce in backend and Supabase RLS/storage policies |
| Transaction and migration strategy | Atomically compare/increment revision with each repository write, preserve pending-work ownership, commit snapshots/pluginState/branch heads, persist social actions, avoid concurrent overwrite, and migrate local JSON plus uploaded bytes together if existing data must survive |
| Verification | Run the same API contract/permission/download tests against a disposable Supabase setup; provide environment-variable names and setup steps without committing secret values |

The current DataStore exposes a synchronous in-memory object plus save(). A database adapter will need asynchronous queries/transactions in Express; setting DATABASE_URL alone will not work. Keep that refactor in the backend and preserve existing response envelopes (`repository`, `user`, `track`, `message`, `error`). The integration branch deliberately does not create tables, buckets, RLS policies or database credentials.

## Remaining limits

- Local JSON/files belong to one machine and support one Express writer process. There is no shared hosting, database transaction layer or real-time synchronization yet.
- activeBranch and working files remain shared per repository, not per collaborator. Revision checks, pending-work ownership and preview tokens prevent stale/foreign overwrites. A pending author must return to save or restore their work; there is no automatic owner takeover. The merge is a simple three-way whole-file/plugin merge with explicit source conflict approval, not a DAW renderer or audio mixer.
- New snapshots version files and plugins. Older commits without pluginState have unknown plugin history and are labelled accordingly. Repository description/BPM/key metadata is still current rather than versioned.
- Old demo metadata already present on a user's disk may lack real file bytes; those entries correctly return an error for download/playback. Fresh installations contain no demo data.
- Email is read-only in the profile UI because PATCH /users/me currently supports username and description only. Collaborators can be added, roles changed and non-owner membership removed. Email editing remains outside the existing profile API.
- Downloads are explicit browser downloads, not automatic folder synchronization. Playback depends on browser codec support; GitMusic does not render native DAW files. The upload allowlist/100 MB limit are existing local defaults pending a team decision.
- Local session tokens persist until sign-out and are intended for this local project demonstration. The existing optional Supabase Auth fallback is unchanged and unverified; use unset Supabase variables until the database/Auth handoff is agreed.
- Browser checkbox selection resets after a full page reload; normal workspace refresh preserves deliberate unstage choices. Uploaded bytes and committed data persist. Browser E2E was performed interactively, not installed as a CI browser suite.


## Maintenance verification (December 7, 2026)

The maintenance suite covers revision preconditions, pending ownership, collaborator removal/revocation, plugin-only snapshots and historical manifests, stale/conflicting merges, malformed payloads and loading legacy JSON. The original workflow suite still launches/restarts a real backend process. Frontend tests add same-origin configuration, revision headers, offline logout, saved-write/reload failure, expired authentication, late-session responses and staging-selection preservation. Browser checks use separate local test storage; development user records are not migrated or overwritten. CI now runs on pushes to main and the maintenance branch as well as PRs to main. Final execution results are recorded in the PR/handoff report; the earlier integration results above remain historical evidence, not a claim that Supabase or every browser engine was tested.

Local verification: backend `npm test` reported 19 passed, 0 failed (two parent workflow tests, sixteen workflow subtests and one pure merge test). This includes a real pair of overlapping uploads: one succeeded, the stale request returned 409 and its bytes were cleaned up. Frontend reported 3 files / 13 tests passed, 0 failed; browser and SSR production build passed. The revision-aware original `node tests/api-check.js` also passed against the final restarted test server. JavaScript syntax/startup checks passed.

Chromium checks verified plugin-only commits/history, checkout and restoration of plugin versions, plugin comparison, a stale merge rejected after a second tab changed the repository, explicit source/destination conflict approval, actual multipart upload with revisions and a cleared file input, owner collaborator removal, another editor blocked by pending work, lock release after commit, new-account public visibility/read-only access, cross-tab sign-out, offline logout with empty private fields, and persistence after browser/backend restarts. The default development data directories were restored after browser testing; the separate test records were not copied into them.

## Guest browsing and compact navigation (December 7, 2026)

Continue as guest stores only a `gitmusic_guest_mode` preference in localStorage, never a user or token. Guests load existing public repositories and published tracks. Reload keeps guest mode; sign-in clears the preference. Protected actions show the existing account dialog without changing the tab, selected public repository, search or comment drafts. Users retry the action after signing in; actions are not silently replayed. Sign-out clears private state, and continuing as guest reloads public content.

API change: `GET /api/repositories/:id/pull` permits anonymous public repository access, matching detail/compare/file-download permissions. Private pulls still require membership and return 403 otherwise. Manifest/ZIP responses are unchanged. All mutation/profile endpoints remain authenticated, with existing owner/editor checks. Supabase adapters must preserve this public-read/private-member distinction. No database, storage or Auth configuration changes are included.

The header keeps branding and Explore/Repositories on the left and account controls on the right. Below 640 px a labelled navigation button opens the menu. Escape closes it and returns focus; section selection and outside clicks also close it. Narrow repository grids and track cards fit the viewport while file tables scroll internally.

Demo: follow the README to start both apps. Choose Continue as guest, play a published track, inspect a public repository and download a version. Try Like, Post or Create Repository to see the sign-in prompt. Continue as guest retains drafts; alternatively sign in and retry. Reload to verify guest persistence, and sign out/continue as guest to verify public data reloads. An owner's private repository must not appear to guests.

This branch is stacked on unmerged maintenance work so those fixes remain intact without merging PR #11. Review against `maintenance/non-supabase-fixes`; merging requires owner approval. The existing public demo build stays unchanged pending approval. Production verification builds use a separate output directory to avoid overwriting its assets.

Verification actually run: backend `npm test` 21 passed / 0 failed; frontend `npm test -- --watch=false` 4 files, 18 passed / 0 failed. The original API-check script passed against disposable preview storage (only its localhost target was changed in a temporary copy). Browser and SSR production build passed using `npm run build -- --output-path ../../guest-preview-dist`; Angular reports a 13.81 kB component stylesheet against the 12 kB warning budget, below the 16 kB error budget. Chromium checks covered guest persistence, real WAV playback/download, public-only listing, protected-action prompts/draft retention, sign-in, far-right profile, sign-out/public reload, and 390 px navigation including Escape/focus and no horizontal page overflow. Backend tests cover forbidden private reads/writes and process restart persistence. Other browser engines and Supabase were not tested. Public demo health remained OK; no demo deployment was performed.
