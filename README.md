# GitMusic

A CIS 375 Software Engineering project for collaborating on music files and sharing published mixes.

[Open the live demo](https://gitmusic.onrender.com/). Choose **Continue as guest** to browse public repositories and play tracks. Create an account to start a project or collaborate.

## Features

- Public and private repositories with owner, editor, and viewer roles.
- Upload and preview stems or full mixes, save commits, compare versions, restore files, and review branch merges.
- Publish audio from a saved commit. Explore shows the latest published version of each project and supports likes and comments.

## Architecture and setup

Angular sends HTTP requests to the Node.js/Express API. Express manages sessions and repository permissions. The Render deployment stores structured records in Supabase PostgreSQL and project files in a private Supabase Storage bucket. Local development can run with JSON and disk storage.

- [Run GitMusic locally and run the tests](How%20to%20run%20gitmusic.md)
- [API reference](docs/architecture/api-connection.md)
- [Supabase and deployment setup](docs/architecture/supabase-rollout.md)
- [Project requirements](docs/requirements/project-plan.md)

Team: Daniel Caro, Jack Henson, Gabriel Ibrahim, Ramzi Lahbib, and Robert Papalas.
