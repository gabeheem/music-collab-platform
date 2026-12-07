# GitMusic frontend

Angular/TypeScript UI for the Express backend. See [the run guide](../How%20to%20run%20gitmusic.md) and [API contracts](../docs/architecture/api-connection.md).

```powershell
npm ci
npm start
```

Development opens at http://localhost:4200 and calls http://localhost:8000 by default. `src/environments/environment.development.ts` contains the public development API base URL. Angular's development build replaces `environment.ts` with that file.

Production uses `src/environments/environment.ts`. Its default empty base URL sends `/api` requests to the same origin. Configure a reverse proxy to route `/api` to Express, or set `apiBaseUrl` to the public HTTPS API origin before building. These are build-time values: changing a shell `.env` does not change an already built Angular application. Never put keys or private values in these files.

```powershell
npm test -- --watch=false
npm run build
```

The production build emits browser and SSR bundles. There is no installed `ng e2e` suite. Browser workflows are verified interactively; CI runs the unit/store tests and build.

The API service handles tokens, JSON, FormData, revision preconditions and binary downloads. The store maps API responses to the existing UI models. Components do not connect directly to Supabase. Sign-in state is validated on startup; cross-tab sign-in/out refreshes the account context.
