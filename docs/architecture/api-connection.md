# GitMusic API

The Angular client sends requests to the Express API under `/api`. The Render deployment serves both from the same origin. Local development runs Angular on port 4200 and Express on port 8000. See the [run guide](../../How%20to%20run%20gitmusic.md).

## Authentication and access

Registration and login return an application session token. Send it as `Authorization: Bearer <token>` on authenticated requests. Express manages sessions and password hashes. Public repositories, their downloads, and published track playback are available to guests. Private repositories require membership. Owners manage members, owners and editors can modify repository content, and viewers can read and download. Publishing, liking and commenting require sign-in.

## Endpoints

Routes under Repositories use a repository ID. Routes under Tracks use a track ID. Errors return an `error` message.

| Method and path | Request fields | Response fields |
| --- | --- | --- |
| GET /health | None | status, authMode, storageMode |
| POST /auth/register | username, email, password, optional profileDescription | token, user, message |
| POST /auth/login | email, password | token, user, message |
| POST /auth/logout | None | message; revokes the application session |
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

## Files and versions

- Upload with multipart `FormData` containing files under `files`. The browser sets the multipart content type. GitMusic allows up to 20 files per request and 100 MB per file.
- Uploads update the working files. A separate commit saves a snapshot. When a commit specifies `fileIds`, unselected paths retain their previous committed versions. Plugin-only commits are supported.
- A pull without `format` or `fileId` returns a JSON manifest. `format=zip` returns saved files and a manifest. `fileId` returns individual bytes, and `workingTree=true` selects the uploaded version shown in Repository Files. Audio previews use this same authorized download.
- Restore creates a new commit. Branch merges compare whole files and plugin entries. Saved plugin snapshots are included when available.
- A publication points to a saved commit and an uploaded audio file. Explore shows one published version per repository. Published playback uses `/api/tracks/:id/stream`. Browser codec support applies.

## Concurrent edits

Send the latest repository revision as `If-Match` for changes to an existing repository. A missing revision returns 428 and a stale revision returns 409. Read-only merge previews need no revision header. A merge confirmation requires the preview token and, for conflicts, `acceptConflicts: true`.

Working files and the active branch are shared. Pending work belongs to its author until committed or explicitly restored. An edit blocked by another collaborator's pending work returns 423. The Supabase deployment uses one Express instance for repository writes. Operations that span multiple database and storage requests may require recovery if interrupted.

## Storage and verification

Local development uses JSON and disk storage. The live deployment uses Supabase PostgreSQL and private object storage through the Express adapter. See [Supabase setup](supabase-rollout.md) for configuration and the smoke test. GitHub Actions runs the local API suite, frontend tests, and production build.
