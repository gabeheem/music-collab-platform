# GitMusic project plan

This document summarizes the GitMusic requirements for CIS 375. The deployed application uses Angular, Express, Supabase PostgreSQL, and private Supabase Storage. Express manages authentication and repository permissions. See the [API reference](../architecture/api-connection.md) for implementation details.

## Requirements to track

| Requirement | User workflow |
| --- | --- |
| 1.1-1.3 Accounts | Sign up, sign in, edit own profile |
| 2.1-2.2 Repositories | Create a named project with information; owner adds registered collaborators with access roles |
| 2.3 Files | Authorized collaborators add supported project files |
| 2.4 Plugins | Add, view, update plugin information |
| 3.1-3.3 Commits | Save changes with a message, view history, inspect an old project state |
| 3.4-3.5 Restore and compare | Restore a selected state; show added, removed, and modified files between commits |
| 3.6-3.8 Branches and merge | Branch from an existing state, commit independently, preview and confirm a merge into a destination branch |
| 4.1 Push | Select local changes, validate permissions and files, upload them, show the outcome |
| 4.2 Pull | Check access, download the requested files to the user's device, show the outcome |
| 5.1-5.3 Publication | Publish a selected completed version; browse and play published tracks |
| 6.1-6.2 Social | Registered users can like and comment on published tracks |

Projects can store DAW files, samples, stems, rendered audio, plugin information, and project metadata. The supported file extensions are defined in the backend. Browser playback is available for supported audio.

## Data to preserve

Use the PDF data dictionary as the starting point:

- User: ID, username, email, join date, profile description, and password hash.
- Repository: ID, name, description, owner, creation date, public/private visibility.
- Collaborator: user, repository, role, date added.
- Project file: ID, name, type, size, relative location, upload date.
- Commit: ID, message, author, date, preceding history, saved project state.
- Branch: ID, name, repository, creator, creation date, latest commit.
- Plugin: name, optional version, manufacturer, type, repository association.
- Published track: ID, title, artist, description, genre, audio, publication date, source commit.
- Like: user, track, date.
- Comment: ID, user, track, text, date.

Merge commits can record two parents. The backend hashes passwords and stores application sessions. The deployed release uses Express authentication with Supabase persistence.

## Behavior and quality

Check repository permissions on protected operations and prevent changes to
another user's account. Validate uploads. Persist data across sessions and
server restarts. Give the user clear success/failure feedback. All main features
must be accessible through the GUI. Agree on the supported modern desktop browsers.

The PDF describes push/upload and creating a commit as separate flows. Keep
those meanings distinct: uploading selected changes should not silently create
a commit. Pull means an explicit download; automatic folder synchronization is
not a stated requirement. A ZIP download is an implementation proposal.

Keep historical file versions unchanged. Restore-as-new-commit, private object
storage, branch-head conflict checks, and whole-file merge selection are useful
implementation proposals, not extra requirements stated by the PDF. Document
these decisions when the team adopts them. Never imply automatic audio mixing.
A published track stays associated with its selected source commit.

Use a feature branch and a pull request for changes. Review frontend changes with the frontend owner and coordinate schema changes with the database owner. Keep API contracts and verification steps up to date.
