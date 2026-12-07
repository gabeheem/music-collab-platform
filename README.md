# GitMusic

A collaborative music platform with project version history and music discovery.

GitMusic combines Angular/TypeScript with Node.js/Express. Supabase is planned; the current backend uses local JSON data and file storage. The Angular frontend now uses the Express API for accounts, repositories, files, version control, publishing and social actions.

See [setup instructions](How%20to%20run%20gitmusic.md) and [project requirements](docs/requirements/project-plan.md).

See [API contracts and presentation notes](docs/architecture/api-connection.md) for implementation details, verification results, limitations and the Supabase handoff.

Repository edits use revision checks and protect another collaborator's pending work. New commits include plugin snapshots. Supabase work remains separate.
