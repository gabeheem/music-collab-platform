import express from 'express';
import cors from 'cors';
import multer from 'multer';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ZipFile } from 'yazl';
import { createClient } from '@supabase/supabase-js';
import { hasPendingChanges, headCommit, previewMerge } from './repository-state.js';
import {
  DataStore,
  UPLOADS_DIR,
  ALLOWED_EXTENSIONS,
  hashPassword,
  verifyPassword
} from './store.js';
import { SupabaseStore } from './supabase-store.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export function createApp(frontendUrl = process.env.FRONTEND_URL ?? 'http://localhost:4200') {
  const app = express();
  const supabaseUrl = process.env.SUPABASE_URL;
  const supabaseKey = process.env.SUPABASE_PUBLISHABLE_KEY;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const supabase = supabaseUrl && supabaseKey ? createClient(supabaseUrl, supabaseKey) : null;
  const useSupabaseDb = Boolean(supabaseUrl && serviceRoleKey);
  const dbStore = useSupabaseDb ? new SupabaseStore(supabaseUrl, serviceRoleKey) : null;
  const store = useSupabaseDb ? null : new DataStore();

  const upload = multer({
    storage: useSupabaseDb
      ? multer.memoryStorage()
      : multer.diskStorage({ destination: UPLOADS_DIR }),
    limits: { fileSize: 100 * 1024 * 1024, files: 20, fields: 4, parts: 24 }
  });

  app.disable('x-powered-by');
  app.use(cors({
    origin: frontendUrl,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'],
    allowedHeaders: ['Authorization', 'Content-Type', 'If-Match'],
  }));
  app.use(express.json({ limit: '10mb' }));

  async function authenticate(req, _res, next) {
    const authHeader = req.headers.authorization ?? '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : null;
    if (!token) {
      req.user = null;
      return next();
    }

    try {
      if (useSupabaseDb) {
        const sessionUser = await dbStore.getUserBySessionToken(token);
        if (sessionUser) {
          req.user = sessionUser;
          return next();
        }
      } else {
        const localUserId = store.data.sessions[token];
        if (localUserId) {
          req.user = store.data.users.find((u) => u.id === localUserId) ?? null;
          return next();
        }
      }

      if (supabase) {
        const { data, error } = await supabase.auth.getUser(token);
        if (!error && data?.user) {
          let user = useSupabaseDb
            ? await dbStore.findUserByEmail(data.user.email)
            : store.data.users.find((u) => u.email === data.user.email);

          if (!user) {
            const newUser = {
              id: data.user.id,
              username: data.user.user_metadata?.username || data.user.email.split('@')[0],
              email: data.user.email.toLowerCase(),
              passwordHash: '',
              dateJoined: new Date().toISOString(),
              profileDescription: ''
            };
            if (useSupabaseDb) {
              user = await dbStore.createUser(user);
            } else {
              store.data.users.push(newUser);
              store.save();
              user = newUser;
            }
          }
          req.user = user;
          return next();
        }
      }

      req.user = null;
    } catch {
      req.user = null;
    }
    next();
  }

  function requireAuth(req, res, next) {
    if (!req.user) {
      return res.status(401).json({ error: 'Authentication required. Please sign in.' });
    }
    next();
  }

  function getRepoRole(repo, userId) {
    if (!userId) return null;
    if (repo.ownerId === userId) return 'owner';
    const collab = repo.collaborators.find((c) => c.userId === userId);
    return collab ? collab.role : null;
  }

  const hasUncommittedFiles = hasPendingChanges;
  const repositoryResponse = (repo) => ({
    ...repo,
    revision: repo.revision || 0,
    pendingOwnerId: hasPendingChanges(repo) ? repo.pendingOwnerId || repo.ownerId : null
  });

  function sanitizeUser(u) {
    return {
      id: u.id,
      username: u.username,
      email: u.email,
      dateJoined: u.dateJoined,
      profileDescription: u.profileDescription
    };
  }

  async function findRepo(repoId) {
    return useSupabaseDb
      ? await dbStore.getRepositoryById(repoId)
      : store.data.repositories.find((r) => r.id === repoId);
  }

  async function persistRepo(repo, req) {
    repo.revision = (repo.revision || 0) + 1;
    if (req.repositoryWorkingOperation) {
      repo.pendingOwnerId = hasPendingChanges(repo) ? req.user.id : null;
    }
    if (useSupabaseDb && typeof dbStore.saveRepository === 'function') {
      await dbStore.saveRepository(repo);
    } else if (!useSupabaseDb) {
      store.save();
    }
  }

  function checkRevision(req, res, repo) {
    const expected = req.get('If-Match');
    if (expected === undefined) {
      res.status(428).json({
        error: 'This client is out of date. Reload the application before changing a repository.'
      });
      return false;
    }
    if (expected !== String(repo.revision || 0)) {
      res.status(409).json({
        error: 'This repository changed in another session. Refresh it and retry your changes.'
      });
      return false;
    }
    return true;
  }

  app.use(authenticate);

  // One backend instance owns writes. Hold the lock through the upload and save.
  const repositoryWrites = new Set();
  app.use('/api/repositories/:id', (req, res, next) => {
    if (!useSupabaseDb || !['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)
        || (req.path === '/merge' && req.body?.preview === true)) return next();
    const id = req.params.id;
    if (repositoryWrites.has(id)) {
      return res.status(409).json({ error: 'Another change is saving. Refresh and try again.' });
    }
    repositoryWrites.add(id);
    const release = () => repositoryWrites.delete(id);
    res.once('finish', release);
    res.once('close', () => { if (!res.writableFinished) release(); });
    next();
  });

  // Repository revisions reject stale tabs; pending work belongs to its author.
  app.use('/api/repositories/:id', async (req, res, next) => {
    if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) return next();
    try {
      const repo = await findRepo(req.params.id);
      if (!repo) return next();
      if (!req.user) {
        return res.status(401).json({ error: 'Authentication required. Please sign in.' });
      }
      const role = getRepoRole(repo, req.user.id);
      if (!role || role === 'viewer') {
        return res.status(403).json({ error: 'Editor or owner permissions required.' });
      }
      const preview = req.path === '/merge' && req.body?.preview === true;
      if (preview) return next();
      if (!checkRevision(req, res, repo)) return;

      const workingOperation = !req.path.startsWith('/collaborators') && req.path !== '/publish';
      if (
        workingOperation &&
        hasPendingChanges(repo) &&
        (repo.pendingOwnerId || repo.ownerId) !== req.user.id
      ) {
        return res.status(423).json({
          error:
            'Another collaborator has pending changes. They must commit or restore their work before you can edit this working tree.'
        });
      }
      if (
        req.path.startsWith('/plugins') &&
        headCommit(repo)?.pluginState === undefined &&
        repo.pluginBaseline === undefined
      ) {
        repo.pluginBaseline = structuredClone(repo.plugins);
      }
      req.repositoryWorkingOperation = workingOperation;
      next();
    } catch (err) {
      res.status(500).json({ error: err.message || 'Failed to validate repository state.' });
    }
  });

  // Validate request types at the boundary so malformed input returns 400, not 500.
  app.use((req, res, next) => {
    if (!['POST', 'PUT', 'PATCH'].includes(req.method) || req.is('multipart/form-data')) return next();
    if (req.body === undefined) req.body = {};
    if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
      return res.status(400).json({ error: 'A JSON object is required.' });
    }
    const stringFields = [
      'username',
      'email',
      'password',
      'profileDescription',
      'name',
      'description',
      'visibility',
      'dawFormat',
      'musicalKey',
      'identifier',
      'role',
      'version',
      'manufacturer',
      'type',
      'message',
      'branchName',
      'sourceCommitId',
      'sourceBranchName',
      'destinationBranchName',
      'title',
      'genre',
      'audioFileId',
      'text',
      'previewToken'
    ];
    if (
      stringFields.some(
        (field) =>
          req.body[field] !== undefined &&
          (typeof req.body[field] !== 'string' ||
            req.body[field].length >
              (['description', 'profileDescription', 'text', 'message'].includes(field)
                ? 5000
                : 200))
      )
    ) {
      return res
        .status(400)
        .json({ error: 'Text fields must contain strings within the allowed length.' });
    }
    for (const field of ['preview', 'acceptConflicts']) {
      if (req.body[field] !== undefined && typeof req.body[field] !== 'boolean') {
        return res.status(400).json({ error: `${field} must be a boolean.` });
      }
    }
    if (
      req.body.bpm !== undefined &&
      (!Number.isFinite(Number(req.body.bpm)) ||
        Number(req.body.bpm) < 1 ||
        Number(req.body.bpm) > 400)
    ) {
      return res.status(400).json({ error: 'BPM must be between 1 and 400.' });
    }
    if (req.body.visibility !== undefined && !['public', 'private'].includes(req.body.visibility)) {
      return res.status(400).json({ error: 'Choose public or private visibility.' });
    }
    if (req.body.role !== undefined && !['editor', 'viewer'].includes(req.body.role)) {
      return res.status(400).json({ error: 'Choose editor or viewer.' });
    }
    next();
  });

  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok', authMode: supabase ? 'supabase' : 'local-persistent', storageMode: useSupabaseDb ? 'supabase' : 'local' });
  });

  // --- FR 1.1 - 1.3: Account & Profile Management ---
  app.post('/api/auth/register', async (req, res) => {
    const { username, email, password, profileDescription = '' } = req.body ?? {};
    if (
      typeof username !== 'string' ||
      !username.trim() ||
      typeof email !== 'string' ||
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim()) ||
      typeof password !== 'string' ||
      password.length < 6
    ) {
      return res.status(400).json({
        error: 'Username, valid email, and password (min 6 chars) are required.'
      });
    }

    try {
      const exists = useSupabaseDb
        ? await dbStore.usernameOrEmailExists(username, email)
        : store.data.users.some(
            (u) =>
              u.email.toLowerCase() === email.trim().toLowerCase() ||
              u.username.toLowerCase() === username.trim().toLowerCase()
          );
      if (exists) {
        return res
          .status(409)
          .json({ error: 'An account with that username or email already exists.' });
      }

      if (supabase) {
        const { error } = await supabase.auth.signUp({
          email,
          password,
          options: { data: { username } }
        });
        if (error) return res.status(400).json({ error: error.message });
      }

      const newUser = {
        id: `usr-${crypto.randomUUID().slice(0, 8)}`,
        username: username.trim(),
        email: email.trim().toLowerCase(),
        passwordHash: hashPassword(password),
        dateJoined: new Date().toISOString(),
        profileDescription: profileDescription.trim()
      };
      const token = crypto.randomBytes(24).toString('hex');

      if (useSupabaseDb) {
        await dbStore.createUser(newUser);
        await dbStore.createSession(token, newUser.id);
      } else {
        store.data.users.push(newUser);
        store.data.sessions[token] = newUser.id;
        store.save();
      }

      res.status(201).json({
        message: 'Account created successfully.',
        token,
        user: sanitizeUser(newUser)
      });
    } catch (err) {
      res.status(500).json({ error: err.message || 'Failed to register account.' });
    }
  });

  app.post('/api/auth/login', async (req, res) => {
    const { email, password } = req.body ?? {};
    if (typeof email !== 'string' || typeof password !== 'string' || !email.trim() || !password) {
      return res.status(400).json({ error: 'Email and password are required.' });
    }

    try {
      if (supabase) {
        const { data, error } = await supabase.auth.signInWithPassword({ email, password });
        if (!error && data?.session) {
          let user = useSupabaseDb
            ? await dbStore.findUserByEmail(email)
            : store.data.users.find((u) => u.email === email.toLowerCase());

          if (!user) {
            user = {
              id: data.user.id,
              username: data.user.user_metadata?.username || email.split('@')[0],
              email: email.toLowerCase(),
              passwordHash: '',
              dateJoined: new Date().toISOString(),
              profileDescription: ''
            };
            if (useSupabaseDb) {
              user = await dbStore.createUser(newUser);
            } else {
              store.data.users.push(user);
              store.save();
            }
          }
          return res.json({
            message: 'Signed in via Supabase Auth.',
            token: data.session.access_token,
            user: sanitizeUser(user)
          });
        }
      }

      const user = useSupabaseDb
        ? await dbStore.findUserByEmail(email)
        : store.data.users.find((u) => u.email.toLowerCase() === email.trim().toLowerCase());

      if (!user || !user.passwordHash || !verifyPassword(password, user.passwordHash)) {
        return res.status(401).json({ error: 'Invalid email or password.' });
      }

      const token = crypto.randomBytes(24).toString('hex');
      if (useSupabaseDb) {
        await dbStore.createSession(token, user.id);
      } else {
        store.data.sessions[token] = user.id;
        store.save();
      }

      res.json({ message: 'Signed in successfully.', token, user: sanitizeUser(user) });
    } catch (err) {
      res.status(500).json({ error: err.message || 'Failed to sign in.' });
    }
  });

  app.post('/api/auth/logout', requireAuth, async (req, res) => {
    try {
      const token = req.headers.authorization.slice(7).trim();
      if (useSupabaseDb && typeof dbStore.deleteSession === 'function') {
        await dbStore.deleteSession(token);
      } else if (!useSupabaseDb) {
        delete store.data.sessions[token];
        store.save();
      }
      res.json({ message: 'Signed out.' });
    } catch (err) {
      res.status(500).json({ error: err.message || 'Failed to sign out.' });
    }
  });

  app.get('/api/users/me', requireAuth, (req, res) => {
    res.json({ user: sanitizeUser(req.user) });
  });

  app.patch('/api/users/me', requireAuth, async (req, res) => {
    const { username, profileDescription } = req.body ?? {};
    if (username !== undefined && !username.trim()) {
      return res.status(400).json({ error: 'Username cannot be blank.' });
    }
    try {
      let nextUsername = req.user.username;
      let nextBio = req.user.profileDescription;

      if (username && username.trim()) {
        const taken = useSupabaseDb
          ? await dbStore.usernameTakenByOther(username.trim(), req.user.id)
          : store.data.users.some(
              (u) =>
                u.id !== req.user.id &&
                u.username.toLowerCase() === username.trim().toLowerCase()
            );
        if (taken) return res.status(409).json({ error: 'Username is already taken.' });
        nextUsername = username.trim();
      }

      if (typeof profileDescription === 'string') {
        nextBio = profileDescription.trim();
      }

      if (useSupabaseDb) {
        req.user = await dbStore.updateUser(req.user.id, {
          username: nextUsername,
          profileDescription: nextBio
        });
      } else {
        req.user.username = nextUsername;
        req.user.profileDescription = nextBio;
        for (const repo of store.data.repositories) {
          for (const collaborator of repo.collaborators) {
            if (collaborator.userId === req.user.id) collaborator.username = req.user.username;
          }
        }
        store.save();
      }

      res.json({ message: 'Profile updated.', user: sanitizeUser(req.user) });
    } catch (err) {
      res.status(500).json({ error: err.message || 'Failed to update profile.' });
    }
  });

  app.get('/api/users', requireAuth, async (_req, res) => {
    try {
      const users = useSupabaseDb ? await dbStore.listUsers() : store.data.users;
      res.json({ users: users.map(sanitizeUser) });
    } catch (err) {
      res.status(500).json({ error: err.message || 'Failed to fetch users.' });
    }
  });

  // --- FR 2.1 - 2.4: Repositories, Collaborators, Files & Plugins ---
  app.get('/api/repositories', async (req, res) => {
    try {
      const allRepos = useSupabaseDb
        ? await dbStore.listRepositoriesForUser(req.user?.id)
        : store.data.repositories;
      const visible = allRepos.filter((repo) => {
        if (repo.visibility === 'public') return true;
        return req.user && Boolean(getRepoRole(repo, req.user.id));
      });
      res.json({ repositories: visible.map(repositoryResponse) });
    } catch (err) {
      res.status(500).json({ error: err.message || 'Failed to load repositories.' });
    }
  });

  app.post('/api/repositories', requireAuth, async (req, res) => {
    const { name, description = '', visibility = 'public' } = req.body ?? {};
    if (!name || !name.trim()) {
      return res.status(400).json({ error: 'Repository name is required.' });
    }
    const repoId = `repo-${crypto.randomUUID().slice(0, 8)}`;
    const initialCommitId = `cmt-${crypto.randomUUID().slice(0, 7)}`;
    const branchId = `br-${crypto.randomUUID().slice(0, 6)}`;
    const now = new Date().toISOString();
    const slug = name.trim().toLowerCase().replace(/\s+/g, '-');
    const vis = visibility === 'private' ? 'private' : 'public';

    try {
      if (useSupabaseDb) {
        const created = await dbStore.createRepository({
          repoId,
          name: slug,
          description: description.trim(),
          dawFormat: String(req.body.dawFormat || ''),
          bpm: Number(req.body.bpm) || 120,
          musicalKey: String(req.body.musicalKey || ''),
          ownerId: req.user.id,
          ownerUsername: req.user.username,
          now,
          branchId,
          initialCommitId,
          visibility: vis
        });
        return res
          .status(201)
          .json({ message: 'Repository created.', repository: repositoryResponse(created) });
      }

      const newRepo = {
        id: repoId,
        name: slug,
        description: description.trim(),
        dawFormat: String(req.body.dawFormat || ''),
        bpm: Number(req.body.bpm) || 120,
        musicalKey: String(req.body.musicalKey || ''),
        ownerId: req.user.id,
        creationDate: now,
        visibility: vis,
        revision: 0,
        pendingOwnerId: null,
        activeBranch: 'main',
        stagedFiles: [],
        collaborators: [
          { userId: req.user.id, username: req.user.username, role: 'owner', dateAdded: now }
        ],
        plugins: [],
        branches: [
          {
            id: branchId,
            name: 'main',
            creatorId: req.user.id,
            creationDate: now,
            latestCommitId: initialCommitId
          }
        ],
        commits: [
          {
            id: initialCommitId,
            branch: 'main',
            message: 'Initialize repository',
            authorId: req.user.id,
            authorName: req.user.username,
            date: now,
            previousCommitId: null,
            secondParentCommitId: null,
            pluginState: [],
            projectState: []
          }
        ]
      };

      store.data.repositories.unshift(newRepo);
      store.save();
      res
        .status(201)
        .json({ message: 'Repository created.', repository: repositoryResponse(newRepo) });
    } catch (err) {
      res.status(500).json({ error: err.message || 'Failed to create repository.' });
    }
  });

  app.get('/api/repositories/:id', async (req, res) => {
    try {
      const repo = await findRepo(req.params.id);
      if (!repo) return res.status(404).json({ error: 'Repository not found.' });
      const role = req.user ? getRepoRole(repo, req.user.id) : null;
      if (repo.visibility === 'private' && !role) {
        return res.status(403).json({ error: 'Access denied to private repository.' });
      }
      res.json({ repository: repositoryResponse(repo), role });
    } catch (err) {
      res.status(500).json({ error: err.message || 'Failed to fetch repository.' });
    }
  });

  // FR 2.2: Add Collaborator (Owner only)
  app.post('/api/repositories/:id/collaborators', requireAuth, async (req, res) => {
    try {
      const repo = await findRepo(req.params.id);
      if (!repo) return res.status(404).json({ error: 'Repository not found.' });
      if (repo.ownerId !== req.user.id) {
        return res
          .status(403)
          .json({ error: 'Only the repository owner can add collaborators.' });
      }

      const { identifier, role = 'editor' } = req.body ?? {};
      const target = useSupabaseDb
        ? await dbStore.findUserByUsernameOrEmail(identifier)
        : store.data.users.find(
            (u) =>
              u.username.toLowerCase() === String(identifier).trim().toLowerCase() ||
              u.email.toLowerCase() === String(identifier).trim().toLowerCase()
          );
      if (!target) {
        return res.status(404).json({ error: 'Registered user not found.' });
      }
      if (repo.collaborators.some((c) => c.userId === target.id)) {
        return res
          .status(409)
          .json({ error: 'User is already a collaborator on this repository.' });
      }

      const nextRole = role === 'viewer' ? 'viewer' : 'editor';
      const dateAdded = new Date().toISOString();

      if (useSupabaseDb) {
        const collaborators = await dbStore.addCollaborator(repo.id, {
          id: `col-${crypto.randomUUID().slice(0, 8)}`,
          userId: target.id,
          role: nextRole,
          dateAdded
        });
        await persistRepo(repo, req);
        return res
          .status(201)
          .json({ message: `Added ${target.username} as ${nextRole}.`, collaborators });
      }

      repo.collaborators.push({
        userId: target.id,
        username: target.username,
        role: nextRole,
        dateAdded
      });
      await persistRepo(repo, req);
      res
        .status(201)
        .json({ message: `Added ${target.username} as ${nextRole}.`, collaborators: repo.collaborators });
    } catch (err) {
      res.status(500).json({ error: err.message || 'Failed to add collaborator.' });
    }
  });

  app.patch('/api/repositories/:id/collaborators/:userId', requireAuth, async (req, res) => {
    try {
      const repo = await findRepo(req.params.id);
      if (!repo) return res.status(404).json({ error: 'Repository not found.' });
      if (repo.ownerId !== req.user.id) {
        return res.status(403).json({ error: 'Only the owner can change roles.' });
      }
      const collaborator = repo.collaborators.find((c) => c.userId === req.params.userId);
      if (!collaborator) return res.status(404).json({ error: 'Collaborator not found.' });
      if (
        collaborator.userId === repo.ownerId ||
        !['editor', 'viewer'].includes(req.body.role)
      ) {
        return res
          .status(400)
          .json({ error: 'Choose editor or viewer for a non-owner collaborator.' });
      }
      if (
        hasPendingChanges(repo) &&
        (repo.pendingOwnerId || repo.ownerId) === collaborator.userId &&
        req.body.role === 'viewer'
      ) {
        return res.status(409).json({
          error:
            'This collaborator must commit or restore their pending work before being made a viewer.'
        });
      }

      collaborator.role = req.body.role;
      if (useSupabaseDb && typeof dbStore.updateCollaboratorRole === 'function') {
        await dbStore.updateCollaboratorRole(repo.id, req.params.userId, req.body.role);
      }
      await persistRepo(repo, req);
      res.json({ message: 'Collaborator role updated.', collaborators: repo.collaborators });
    } catch (err) {
      res.status(500).json({ error: err.message || 'Failed to update collaborator role.' });
    }
  });

  app.delete('/api/repositories/:id/collaborators/:userId', requireAuth, async (req, res) => {
    try {
      const repo = await findRepo(req.params.id);
      if (!repo) return res.status(404).json({ error: 'Repository not found.' });
      if (repo.ownerId !== req.user.id) {
        return res.status(403).json({ error: 'Only the owner can remove collaborators.' });
      }
      if (req.params.userId === repo.ownerId) {
        return res.status(400).json({ error: 'The repository owner cannot be removed.' });
      }
      if (!repo.collaborators.some((c) => c.userId === req.params.userId)) {
        return res.status(404).json({ error: 'Collaborator not found.' });
      }
      if (
        hasPendingChanges(repo) &&
        (repo.pendingOwnerId || repo.ownerId) === req.params.userId
      ) {
        return res.status(409).json({
          error: 'This collaborator must commit or restore their pending work before removal.'
        });
      }

      repo.collaborators = repo.collaborators.filter((c) => c.userId !== req.params.userId);
      if (useSupabaseDb && typeof dbStore.removeCollaborator === 'function') {
        await dbStore.removeCollaborator(repo.id, req.params.userId);
      }
      await persistRepo(repo, req);
      res.json({ message: 'Collaborator removed.', collaborators: repo.collaborators });
    } catch (err) {
      res.status(500).json({ error: err.message || 'Failed to remove collaborator.' });
    }
  });

  // FR 2.4: Add / Update / Remove Plugin Information
  app.post('/api/repositories/:id/plugins', requireAuth, async (req, res) => {
    try {
      const repo = await findRepo(req.params.id);
      if (!repo) return res.status(404).json({ error: 'Repository not found.' });
      const role = getRepoRole(repo, req.user.id);
      if (!role || role === 'viewer') {
        return res
          .status(403)
          .json({ error: 'Editor or owner permissions required to modify plugins.' });
      }

      const { name, version = '', manufacturer = '', type = 'Audio Effect' } = req.body ?? {};
      if (!name || !name.trim()) {
        return res.status(400).json({ error: 'Plugin name is required.' });
      }

      const plugin = {
        id: `plg-${crypto.randomUUID().slice(0, 6)}`,
        name: name.trim(),
        version: version.trim(),
        manufacturer: manufacturer.trim(),
        type
      };

      if (useSupabaseDb) {
        const plugins = await dbStore.addPlugin(repo.id, plugin);
        repo.plugins = plugins;
        await persistRepo(repo, req);
        return res.status(201).json({ message: 'Plugin added.', plugins });
      }

      repo.plugins.push(plugin);
      await persistRepo(repo, req);
      res.status(201).json({ message: 'Plugin added.', plugins: repo.plugins });
    } catch (err) {
      res.status(500).json({ error: err.message || 'Failed to add plugin.' });
    }
  });

  app.put('/api/repositories/:id/plugins/:pluginId', requireAuth, async (req, res) => {
    try {
      const repo = await findRepo(req.params.id);
      if (!repo) return res.status(404).json({ error: 'Repository not found.' });
      const role = getRepoRole(repo, req.user.id);
      if (!role || role === 'viewer') {
        return res.status(403).json({ error: 'Editor or owner permissions required.' });
      }

      const plugin = repo.plugins.find((p) => p.id === req.params.pluginId);
      if (!plugin) return res.status(404).json({ error: 'Plugin not found.' });

      const { name, version, manufacturer, type } = req.body ?? {};
      if (useSupabaseDb) {
        const plugins = await dbStore.updatePlugin(repo.id, req.params.pluginId, {
          name: name ? name.trim() : undefined,
          version: typeof version === 'string' ? version.trim() : undefined,
          manufacturer: typeof manufacturer === 'string' ? manufacturer.trim() : undefined,
          type: type || undefined
        });
        repo.plugins = plugins;
        await persistRepo(repo, req);
        return res.json({ message: 'Plugin updated.', plugins });
      }

      if (name) plugin.name = name.trim();
      if (typeof version === 'string') plugin.version = version.trim();
      if (typeof manufacturer === 'string') plugin.manufacturer = manufacturer.trim();
      if (type) plugin.type = type;
      await persistRepo(repo, req);
      res.json({ message: 'Plugin updated.', plugins: repo.plugins });
    } catch (err) {
      res.status(500).json({ error: err.message || 'Failed to update plugin.' });
    }
  });

  app.delete('/api/repositories/:id/plugins/:pluginId', requireAuth, async (req, res) => {
    try {
      const repo = await findRepo(req.params.id);
      if (!repo) return res.status(404).json({ error: 'Repository not found.' });
      if (!['owner', 'editor'].includes(getRepoRole(repo, req.user.id))) {
        return res.status(403).json({ error: 'Editor or owner permissions required.' });
      }
      if (!repo.plugins.some((p) => p.id === req.params.pluginId)) {
        return res.status(404).json({ error: 'Plugin not found.' });
      }

      if (useSupabaseDb && typeof dbStore.deletePlugin === 'function') {
        const plugins = await dbStore.deletePlugin(repo.id, req.params.pluginId);
        repo.plugins = plugins;
        await persistRepo(repo, req);
        return res.json({ message: 'Plugin removed.', plugins });
      }

      repo.plugins = repo.plugins.filter((p) => p.id !== req.params.pluginId);
      await persistRepo(repo, req);
      res.json({ message: 'Plugin removed.', plugins: repo.plugins });
    } catch (err) {
      res.status(500).json({ error: err.message || 'Failed to remove plugin.' });
    }
  });

  // --- FR 2.3 & FR 4.1: Push / Upload Project Files (Does NOT silently create a commit) ---
  app.post(
    '/api/repositories/:id/push',
    requireAuth,
    async (req, res, next) => {
      try {
        const repo = await findRepo(req.params.id);
        if (!repo) return res.status(404).json({ error: 'Repository not found.' });
        if (!['owner', 'editor'].includes(getRepoRole(repo, req.user.id))) {
          return res
            .status(403)
            .json({ error: 'You do not have permission to push files to this repository.' });
        }
        next();
      } catch (err) {
        res.status(500).json({ error: err.message || 'Failed to check push permissions.' });
      }
    },
    upload.array('files', 20),
    async (req, res) => {
      const cleanupUploaded = () => {
        for (const file of req.files || []) {
          if (file.path && fs.existsSync(file.path)) fs.unlinkSync(file.path);
        }
      };

      try {
        const repo = await findRepo(req.params.id);
        if (!repo) {
          cleanupUploaded();
          return res.status(404).json({ error: 'Repository not found.' });
        }
        const role = getRepoRole(repo, req.user.id);
        if (!role || role === 'viewer') {
          cleanupUploaded();
          return res
            .status(403)
            .json({ error: 'You do not have permission to push files to this repository.' });
        }

        const uploaded = req.files ?? [];
        if (req.get('If-Match') !== String(repo.revision || 0)) {
          cleanupUploaded();
          return res
            .status(409)
            .json({ error: 'The repository changed during upload. Refresh and upload again.' });
        }
        if (
          req.body.category !== undefined &&
          !['DAW Project', 'Stem', 'Sample', 'Render'].includes(req.body.category)
        ) {
          cleanupUploaded();
          return res.status(400).json({ error: 'Choose a supported file category.' });
        }

        const relativeFolder =
          String(req.body?.folder || 'project')
            .split('/')
            .map((segment) => segment.replace(/[^a-zA-Z0-9_-]/g, ''))
            .filter(Boolean)
            .join('/') || 'project';

        if (uploaded.length === 0) {
          return res.status(400).json({
            error: 'Select at least one supported audio or DAW project file to push.'
          });
        }

        for (const file of uploaded) {
          const ext = path.extname(file.originalname).toLowerCase();
          if (!ALLOWED_EXTENSIONS.has(ext) || file.size === 0) {
            cleanupUploaded();
            return res.status(400).json({
              error: `Empty file or unsupported file format "${ext}". Supported formats: ${Array.from(ALLOWED_EXTENSIONS).join(', ')}`
            });
          }
        }

        const now = new Date().toISOString();
        for (const file of uploaded) {
          const ext = path
            .extname(file.originalname)
            .toLowerCase()
            .replace('.', '')
            .toUpperCase();
          const fileBuffer = useSupabaseDb ? file.buffer : fs.readFileSync(file.path);
          const checksum = crypto
            .createHash('sha256')
            .update(fileBuffer)
            .digest('hex')
            .slice(0, 16);
          const relLocation = `${relativeFolder}/${file.originalname}`;

          let storagePath = null;
          if (useSupabaseDb) {
            storagePath = `${repo.id}/${relativeFolder}/${crypto.randomUUID()}-${file.originalname}`;
            await dbStore.uploadToBucket(storagePath, fileBuffer, file.mimetype);
          }

          const entry = {
            id: `file-${crypto.randomUUID().slice(0, 8)}`,
            category: req.body.category || 'DAW Project',
            version: (repo.stagedFiles.find((f) => f.location === relLocation)?.version || 0) + 1,
            name: file.originalname,
            type: ext,
            size: file.size,
            location: relLocation,
            storageFilename: useSupabaseDb ? null : file.filename,
            storagePath,
            uploadDate: now,
            checksum
          };

          if (useSupabaseDb) {
            repo.stagedFiles = await dbStore.upsertStagedFile(repo.id, entry);
          } else {
            const existingIdx = repo.stagedFiles.findIndex((f) => f.location === relLocation);
            if (existingIdx >= 0) {
              repo.stagedFiles[existingIdx] = entry;
            } else {
              repo.stagedFiles.push(entry);
            }
          }
        }

        await persistRepo(repo, req);
        const updatedRepo = useSupabaseDb ? await findRepo(repo.id) : repo;

        res.json({
          message: `Push succeeded: ${uploaded.length} file(s) staged on branch "${repo.activeBranch}". Create a commit to record a permanent version.`,
          stagedFiles: updatedRepo.stagedFiles
        });
      } catch (err) {
        cleanupUploaded();
        res.status(500).json({ error: err.message || 'Failed to push files.' });
      }
    }
  );

  // --- FR 3.1 - 3.8: Commits, Restore, Compare, Branches & Merge ---
  app.post('/api/repositories/:id/commits', requireAuth, async (req, res) => {
    try {
      const repo = await findRepo(req.params.id);
      if (!repo) return res.status(404).json({ error: 'Repository not found.' });
      const role = getRepoRole(repo, req.user.id);
      if (!role || role === 'viewer') {
        return res
          .status(403)
          .json({ error: 'Editor or owner permissions required to commit.' });
      }

      const { message, branchName } = req.body ?? {};
      if (!message || !message.trim()) {
        return res.status(400).json({ error: 'Commit message is required.' });
      }

      const targetBranchName = branchName || repo.activeBranch || 'main';
      const branch = repo.branches.find((b) => b.name === targetBranchName);
      if (!branch) return res.status(404).json({ error: 'Target branch not found.' });
      if (branch.name !== repo.activeBranch) {
        return res
          .status(409)
          .json({ error: 'Check out the target branch before committing.' });
      }

      const fileIds = req.body.fileIds;
      if (
        fileIds !== undefined &&
        (!Array.isArray(fileIds) ||
          fileIds.some((id) => !repo.stagedFiles.some((f) => f.id === id)))
      ) {
        return res.status(400).json({ error: 'Select valid staged file IDs to commit.' });
      }

      const headFiles =
        repo.commits.find((c) => c.id === branch.latestCommitId)?.projectState || [];
      const selectedFiles = fileIds
        ? repo.stagedFiles.filter((f) => fileIds.includes(f.id))
        : repo.stagedFiles;
      const projectState = fileIds
        ? [
            ...headFiles.filter(
              (f) => !selectedFiles.some((selected) => selected.location === f.location)
            ),
            ...selectedFiles
          ]
        : selectedFiles;

      const pluginBaseline = headCommit(repo)?.pluginState ?? repo.pluginBaseline;
      const pluginValue = (items) =>
        JSON.stringify([...items].sort((a, b) => a.id.localeCompare(b.id)));
      const pluginsChanged =
        pluginBaseline !== undefined && pluginValue(pluginBaseline) !== pluginValue(repo.plugins);

      if (
        JSON.stringify(projectState.map((f) => [f.location, f.checksum]).sort()) ===
          JSON.stringify(headFiles.map((f) => [f.location, f.checksum]).sort()) &&
        !pluginsChanged
      ) {
        return res
          .status(400)
          .json({ error: 'There are no selected file or plugin changes to commit.' });
      }

      const newCommit = {
        id: `cmt-${crypto.randomUUID().slice(0, 7)}`,
        branch: branch.name,
        message: message.trim(),
        authorId: req.user.id,
        authorName: req.user.username,
        date: new Date().toISOString(),
        previousCommitId: branch.latestCommitId,
        secondParentCommitId: null,
        pluginState: structuredClone(repo.plugins),
        projectState: JSON.parse(JSON.stringify(projectState))
      };

      if (useSupabaseDb) {
        const updatedRepo = await dbStore.createCommitFromStaged(
          repo.id,
          branch.name,
          newCommit,
          newCommit.projectState
        );
        await persistRepo(updatedRepo, req);
        return res.status(201).json({
          message: `Committed changes (${newCommit.id}) to ${branch.name}.`,
          commit: newCommit,
          repository: repositoryResponse(updatedRepo)
        });
      }

      repo.commits.unshift(newCommit);
      branch.latestCommitId = newCommit.id;
      await persistRepo(repo, req);

      res.status(201).json({
        message: `Committed changes (${newCommit.id}) to ${branch.name}.`,
        commit: newCommit,
        repository: repositoryResponse(repo)
      });
    } catch (err) {
      res.status(500).json({ error: err.message || 'Failed to create commit.' });
    }
  });

  // FR 3.4: Restore Previous Commit (records a new restoration commit preserving history)
  app.post('/api/repositories/:id/restore/:commitId', requireAuth, async (req, res) => {
    try {
      const repo = await findRepo(req.params.id);
      if (!repo) return res.status(404).json({ error: 'Repository not found.' });
      const role = getRepoRole(repo, req.user.id);
      if (!role || role === 'viewer') {
        return res
          .status(403)
          .json({ error: 'Editor or owner permissions required to restore commits.' });
      }

      const targetCommit = repo.commits.find((c) => c.id === req.params.commitId);
      if (!targetCommit) return res.status(404).json({ error: 'Commit not found.' });

      const branch = repo.branches.find((b) => b.name === repo.activeBranch) ?? repo.branches[0];
      const restoredFiles = JSON.parse(JSON.stringify(targetCommit.projectState));
      const restoredPlugins = structuredClone(targetCommit.pluginState || repo.plugins);
      const restoreCommit = {
        id: `cmt-${crypto.randomUUID().slice(0, 7)}`,
        branch: branch.name,
        message: `Restore project state from ${targetCommit.id} ("${targetCommit.message}")`,
        authorId: req.user.id,
        authorName: req.user.username,
        date: new Date().toISOString(),
        previousCommitId: branch.latestCommitId,
        secondParentCommitId: null,
        pluginState: restoredPlugins,
        projectState: restoredFiles
      };

      const note =
        targetCommit.pluginState === undefined
          ? ' Legacy commit has no plugin snapshot; current plugin information was retained.'
          : '';

      if (useSupabaseDb) {
        await dbStore.replaceStagedWithSnapshot(repo.id, restoredFiles);
        await dbStore.replacePlugins(repo.id, restoredPlugins);
        const updatedRepo = await dbStore.createCommitFromStaged(
          repo.id,
          branch.name,
          restoreCommit,
          restoredFiles
        );
        await persistRepo(updatedRepo, req);
        return res.json({
          message: `Restored repository to commit ${targetCommit.id}.${note}`,
          repository: repositoryResponse(updatedRepo)
        });
      }

      repo.stagedFiles = restoredFiles;
      repo.plugins = restoredPlugins;
      repo.commits.unshift(restoreCommit);
      branch.latestCommitId = restoreCommit.id;
      await persistRepo(repo, req);

      res.json({
        message: `Restored repository to commit ${targetCommit.id}.${note}`,
        repository: repositoryResponse(repo)
      });
    } catch (err) {
      res.status(500).json({ error: err.message || 'Failed to restore commit.' });
    }
  });

  // FR 3.5: Compare Two Commits
  app.get('/api/repositories/:id/compare', async (req, res) => {
    try {
      const repo = await findRepo(req.params.id);
      if (!repo) return res.status(404).json({ error: 'Repository not found.' });
      const role = req.user ? getRepoRole(repo, req.user.id) : null;
      if (repo.visibility === 'private' && !role) {
        return res.status(403).json({ error: 'Access denied to private repository.' });
      }

      const { base, head } = req.query;
      const baseCommit = repo.commits.find((c) => c.id === base);
      const headCommit = repo.commits.find((c) => c.id === head);
      if (!baseCommit || !headCommit) {
        return res.status(400).json({ error: 'Both base and head commit IDs are required.' });
      }

      const baseMap = new Map(baseCommit.projectState.map((f) => [f.location, f]));
      const headMap = new Map(headCommit.projectState.map((f) => [f.location, f]));

      const added = [];
      const removed = [];
      const modified = [];

      for (const [loc, file] of headMap.entries()) {
        if (!baseMap.has(loc)) {
          added.push(file);
        } else if (
          baseMap.get(loc).checksum !== file.checksum ||
          baseMap.get(loc).size !== file.size
        ) {
          modified.push({ before: baseMap.get(loc), after: file });
        }
      }
      for (const [loc, file] of baseMap.entries()) {
        if (!headMap.has(loc)) {
          removed.push(file);
        }
      }

      let pluginDiff = null;
      if (baseCommit.pluginState !== undefined && headCommit.pluginState !== undefined) {
        const before = new Map(baseCommit.pluginState.map((plugin) => [plugin.id, plugin]));
        const after = new Map(headCommit.pluginState.map((plugin) => [plugin.id, plugin]));
        pluginDiff = {
          added: headCommit.pluginState.filter((plugin) => !before.has(plugin.id)),
          removed: baseCommit.pluginState.filter((plugin) => !after.has(plugin.id)),
          modified: headCommit.pluginState
            .filter(
              (plugin) =>
                before.has(plugin.id) &&
                JSON.stringify(before.get(plugin.id)) !== JSON.stringify(plugin)
            )
            .map((plugin) => ({ before: before.get(plugin.id), after: plugin }))
        };
      }

      res.json({ baseCommit, headCommit, diff: { added, removed, modified }, pluginDiff });
    } catch (err) {
      res.status(500).json({ error: err.message || 'Failed to compare commits.' });
    }
  });

  // FR 3.6 & 3.7: Create & Switch Branch
  app.post('/api/repositories/:id/branches', requireAuth, async (req, res) => {
    try {
      const repo = await findRepo(req.params.id);
      if (!repo) return res.status(404).json({ error: 'Repository not found.' });
      const role = getRepoRole(repo, req.user.id);
      if (!role || role === 'viewer') {
        return res
          .status(403)
          .json({ error: 'Editor or owner permissions required to create branches.' });
      }
      if (hasUncommittedFiles(repo)) {
        return res.status(409).json({
          error:
            'Commit uploaded changes before changing branches or merging. Restore a saved version to discard them explicitly.'
        });
      }

      const { name, sourceCommitId } = req.body ?? {};
      if (!name || !name.trim()) {
        return res.status(400).json({ error: 'Branch name is required.' });
      }
      const cleanName = name.trim().replace(/\s+/g, '-');
      if (repo.branches.some((b) => b.name === cleanName)) {
        return res.status(409).json({ error: 'Branch already exists.' });
      }

      const currentBranch = repo.branches.find((b) => b.name === repo.activeBranch);
      const startCommitId =
        sourceCommitId || currentBranch?.latestCommitId || repo.commits[0]?.id || null;
      const startCommit = repo.commits.find((c) => c.id === startCommitId);
      if (!startCommit) {
        return res.status(404).json({ error: 'Source commit not found.' });
      }

      const now = new Date().toISOString();
      const snapshot = JSON.parse(JSON.stringify(startCommit.projectState));

      if (useSupabaseDb) {
        if (startCommit.pluginState) await dbStore.replacePlugins(repo.id, startCommit.pluginState);
        const updatedRepo = await dbStore.createBranch(
          repo.id,
          {
            id: `br-${crypto.randomUUID().slice(0, 6)}`,
            name: cleanName,
            creatorId: req.user.id,
            creationDate: now,
            latestCommitId: startCommitId
          },
          snapshot
        );
        await persistRepo(updatedRepo, req);
        return res.status(201).json({
          message: `Branch "${cleanName}" created and checked out.`,
          repository: repositoryResponse(updatedRepo)
        });
      }

      const newBranch = {
        id: `br-${crypto.randomUUID().slice(0, 6)}`,
        name: cleanName,
        creatorId: req.user.id,
        creationDate: now,
        latestCommitId: startCommitId
      };
      repo.branches.push(newBranch);
      repo.activeBranch = cleanName;
      repo.stagedFiles = snapshot;
      repo.plugins = structuredClone(startCommit.pluginState || repo.plugins);
      if (startCommit.pluginState === undefined) {
        repo.pluginBaseline = structuredClone(repo.plugins);
      }
      await persistRepo(repo, req);

      res.status(201).json({
        message: `Branch "${cleanName}" created and checked out.`,
        repository: repositoryResponse(repo)
      });
    } catch (err) {
      res.status(500).json({ error: err.message || 'Failed to create branch.' });
    }
  });

  app.post('/api/repositories/:id/checkout', requireAuth, async (req, res) => {
    try {
      const repo = await findRepo(req.params.id);
      if (!repo) return res.status(404).json({ error: 'Repository not found.' });
      const role = getRepoRole(repo, req.user.id);
      if (!role || role === 'viewer') {
        return res
          .status(403)
          .json({ error: 'Editor or owner permissions required to switch branches.' });
      }
      if (hasUncommittedFiles(repo)) {
        return res.status(409).json({
          error:
            'Commit uploaded changes before changing branches or merging. Restore a saved version to discard them explicitly.'
        });
      }

      const { branchName } = req.body ?? {};
      const branch = repo.branches.find((b) => b.name === branchName);
      if (!branch) return res.status(404).json({ error: 'Branch not found.' });

      const headCommit = repo.commits.find((c) => c.id === branch.latestCommitId);
      const snapshot = headCommit ? JSON.parse(JSON.stringify(headCommit.projectState)) : [];

      if (useSupabaseDb) {
        if (headCommit?.pluginState) await dbStore.replacePlugins(repo.id, headCommit.pluginState);
        const updatedRepo = await dbStore.checkoutBranch(repo.id, branch.name, snapshot);
        await persistRepo(updatedRepo, req);
        return res.json({
          message: `Switched to branch "${branch.name}".`,
          repository: repositoryResponse(updatedRepo)
        });
      }

      repo.activeBranch = branch.name;
      repo.stagedFiles = snapshot;
      repo.plugins = structuredClone(headCommit?.pluginState || repo.plugins);
      if (headCommit?.pluginState === undefined) {
        repo.pluginBaseline = structuredClone(repo.plugins);
      }
      await persistRepo(repo, req);
      res.json({
        message: `Switched to branch "${branch.name}".`,
        repository: repositoryResponse(repo)
      });
    } catch (err) {
      res.status(500).json({ error: err.message || 'Failed to switch branch.' });
    }
  });

  // FR 3.8: Preview & Execute Branch Merge
  app.post('/api/repositories/:id/merge', requireAuth, async (req, res) => {
    try {
      const repo = await findRepo(req.params.id);
      if (!repo) return res.status(404).json({ error: 'Repository not found.' });
      const role = getRepoRole(repo, req.user.id);
      if (!role || role === 'viewer') {
        return res
          .status(403)
          .json({ error: 'Editor or owner permissions required to merge branches.' });
      }

      const { sourceBranchName, destinationBranchName, preview = false } = req.body ?? {};
      if (hasUncommittedFiles(repo)) {
        return res.status(409).json({
          error: 'Commit uploaded changes before changing branches or merging. Restore a saved version to discard them explicitly.'
        });
      }
      const sourceBranch = repo.branches.find((b) => b.name === sourceBranchName);
      const destBranch = repo.branches.find((b) => b.name === destinationBranchName);
      if (!sourceBranch || !destBranch || sourceBranch.name === destBranch.name) {
        return res.status(400).json({ error: 'Select two distinct valid branches to merge.' });
      }

      const plan = previewMerge(repo, sourceBranchName, destinationBranchName);
      if (preview) {
        const { projectState, pluginState, ...details } = plan;
        return res.json({
          preview: true,
          sourceBranch: sourceBranch.name,
          destinationBranch: destBranch.name,
          ...details
        });
      }

      if (!req.body.previewToken || req.body.previewToken !== plan.previewToken) {
        return res.status(409).json({
          error: 'Merge preview is missing or stale. Preview these branches again before confirming.'
        });
      }
      if (plan.conflicts.length && req.body.acceptConflicts !== true) {
        return res.status(409).json({
          error: 'Review the conflicts and explicitly accept source versions before merging.'
        });
      }

      const mergedFiles = plan.projectState;
      const mergeCommit = {
        id: `cmt-${crypto.randomUUID().slice(0, 7)}`,
        branch: destBranch.name,
        message: `Merge branch '${sourceBranch.name}' into '${destBranch.name}'`,
        authorId: req.user.id,
        authorName: req.user.username,
        date: new Date().toISOString(),
        previousCommitId: destBranch.latestCommitId,
        secondParentCommitId: sourceBranch.latestCommitId,
        pluginState: plan.pluginState,
        projectState: mergedFiles
      };

      if (useSupabaseDb) {
        await dbStore.replacePlugins(repo.id, mergeCommit.pluginState);
        await dbStore.checkoutBranch(repo.id, destBranch.name, mergedFiles);
        const updatedRepo = await dbStore.createCommitFromStaged(
          repo.id,
          destBranch.name,
          mergeCommit,
          mergedFiles
        );
        await persistRepo(updatedRepo, req);
        return res.json({
          message: `Merged "${sourceBranch.name}" into "${destBranch.name}" (${mergeCommit.id}).`,
          repository: repositoryResponse(updatedRepo)
        });
      }

      repo.commits.unshift(mergeCommit);
      destBranch.latestCommitId = mergeCommit.id;
      repo.activeBranch = destBranch.name;
      repo.stagedFiles = JSON.parse(JSON.stringify(mergedFiles));
      repo.plugins = structuredClone(plan.pluginState);
      await persistRepo(repo, req);

      res.json({
        message: `Merged "${sourceBranch.name}" into "${destBranch.name}" (${mergeCommit.id}).`,
        repository: repositoryResponse(repo)
      });
    } catch (err) {
      res.status(500).json({ error: err.message || 'Failed to merge branches.' });
    }
  });

  // FR 4.2: Pull Project (Download manifest & files bundle)
  app.get('/api/repositories/:id/pull', async (req, res) => {
    try {
      const repo = await findRepo(req.params.id);
      if (!repo) return res.status(404).json({ error: 'Repository not found.' });
      const role = getRepoRole(repo, req.user?.id);
      if (repo.visibility === 'private' && !role) {
        return res.status(403).json({ error: 'Access denied to pull private repository.' });
      }

      const commitId = req.query.commitId;
      const commit = commitId
        ? repo.commits.find((c) => c.id === commitId)
        : repo.commits.find(
            (c) => c.id === repo.branches.find((b) => b.name === repo.activeBranch)?.latestCommitId
          );

      if (commitId && !commit) return res.status(404).json({ error: 'Commit not found.' });

      const files =
        req.query.workingTree === 'true'
          ? repo.stagedFiles
          : commit
            ? commit.projectState
            : repo.stagedFiles;
      const plugins =
        req.query.workingTree === 'true'
          ? repo.plugins
          : commit?.pluginState || repo.plugins;
      const selected = req.query.fileId
        ? files.filter((f) => f.id === req.query.fileId)
        : files;

      if (req.query.fileId && !selected.length) {
        return res.status(404).json({ error: 'File not found in this version.' });
      }

      if (req.query.format === 'zip' || req.query.fileId) {
        if (!selected.length) {
          return res.status(400).json({ error: 'This version has no files to download.' });
        }

        if (useSupabaseDb) {
          if (selected.some((f) => !f.storagePath)) {
            return res.status(404).json({
              error: 'File bytes are unavailable. Legacy demo entries must be replaced with real uploads.'
            });
          }
          if (req.query.fileId) {
            const buf = await dbStore.downloadFromBucket(selected[0].storagePath);
            res.attachment(selected[0].name);
            return res.send(buf);
          }

          res.attachment(
            `${repo.name.replace(/[^a-zA-Z0-9_-]/g, '_')}-${commit?.id ?? 'working-tree'}.zip`
          );
          const archive = new ZipFile();
          archive.on('error', (error) => res.destroy(error));
          archive.outputStream.pipe(res);
          for (const file of selected) {
            const buf = await dbStore.downloadFromBucket(file.storagePath);
            archive.addBuffer(buf, file.location);
          }
          archive.addBuffer(
            Buffer.from(
              JSON.stringify(
                {
                  repository: repo.name,
                  commitId: commit?.id ?? 'working-tree',
                  plugins,
                  pluginSnapshotAvailable: commit?.pluginState !== undefined,
                  files
                },
                null,
                2
              )
            ),
            'gitmusic-manifest.json'
          );
          archive.end();
          return;
        }

        if (
          selected.some(
            (f) =>
              !f.storageFilename ||
              !fs.existsSync(path.join(UPLOADS_DIR, path.basename(f.storageFilename)))
          )
        ) {
          return res.status(404).json({
            error: 'File bytes are unavailable. Legacy demo entries must be replaced with real uploads.'
          });
        }
        if (req.query.fileId) {
          return res.download(
            path.join(UPLOADS_DIR, path.basename(selected[0].storageFilename)),
            selected[0].name
          );
        }

        res.attachment(
          `${repo.name.replace(/[^a-zA-Z0-9_-]/g, '_')}-${commit?.id ?? 'working-tree'}.zip`
        );
        const archive = new ZipFile();
        archive.on('error', (error) => res.destroy(error));
        archive.outputStream.pipe(res);
        for (const file of selected) {
          archive.addFile(
            path.join(UPLOADS_DIR, path.basename(file.storageFilename)),
            file.location
          );
        }
        archive.addBuffer(
          Buffer.from(
            JSON.stringify(
              {
                repository: repo.name,
                commitId: commit?.id ?? 'working-tree',
                plugins,
                pluginSnapshotAvailable: commit?.pluginState !== undefined,
                files
              },
              null,
              2
            )
          ),
          'gitmusic-manifest.json'
        );
        archive.end();
        return;
      }

      const bundle = {
        repository: repo.name,
        branch: repo.activeBranch,
        commitId: commit?.id ?? 'working-tree',
        pulledAt: new Date().toISOString(),
        plugins,
        pluginSnapshotAvailable: commit?.pluginState !== undefined,
        files
      };

      res.attachment(
        `${repo.name.replace(/[^a-zA-Z0-9_-]/g, '_')}-${bundle.commitId}-bundle.json`
      );
      res.json(bundle);
    } catch (err) {
      res.status(500).json({ error: err.message || 'Failed to pull repository.' });
    }
  });

  // --- FR 5.1 - 6.2: Publishing, Discovery, Playback, Likes & Comments ---
  app.get('/api/tracks', async (_req, res) => {
    try {
      const tracks = useSupabaseDb
        ? await dbStore.listTracks()
        : store.data.publishedTracks.map(({ storageFilename, ...track }) => track);
      res.json({ tracks });
    } catch (err) {
      res.status(500).json({ error: err.message || 'Failed to load tracks.' });
    }
  });

  app.post('/api/repositories/:id/publish', requireAuth, async (req, res) => {
    try {
      const repo = await findRepo(req.params.id);
      if (!repo) return res.status(404).json({ error: 'Repository not found.' });
      const role = getRepoRole(repo, req.user.id);
      if (!role || role === 'viewer') {
        return res
          .status(403)
          .json({ error: 'Only repository owners or editors can publish tracks.' });
      }

      const {
        title,
        description = '',
        genre = 'Electronic',
        bpm = 120,
        sourceCommitId
      } = req.body ?? {};
      if (!title || !title.trim()) {
        return res.status(400).json({ error: 'Track title is required.' });
      }

      const commit = sourceCommitId
        ? repo.commits.find((c) => c.id === sourceCommitId)
        : repo.commits.find(
            (c) => c.id === repo.branches.find((b) => b.name === repo.activeBranch)?.latestCommitId
          );
      if (!commit) {
        return res.status(400).json({ error: 'Select a valid commit version to publish.' });
      }

      const audioFile = commit.projectState.find(
        (f) =>
          ['WAV', 'MP3', 'FLAC', 'OGG', 'AIFF', 'M4A'].includes(f.type) &&
          (!req.body.audioFileId || f.id === req.body.audioFileId)
      );

      if (useSupabaseDb) {
        if (!audioFile?.storagePath) {
          return res.status(400).json({
            error: 'Select a committed audio file with uploaded bytes before publishing.'
          });
        }
      } else if (
        !audioFile?.storageFilename ||
        !fs.existsSync(path.join(UPLOADS_DIR, audioFile.storageFilename))
      ) {
        return res.status(400).json({
          error: 'Select a committed audio file with uploaded bytes before publishing.'
        });
      }

      const trackId = `trk-${crypto.randomUUID().slice(0, 6)}`;
      const track = {
        id: trackId,
        repositoryId: repo.id,
        repositoryName: repo.name,
        title: title.trim(),
        artistId: req.user.id,
        artistName: req.user.username,
        description: description.trim() || repo.description,
        genre: genre.trim(),
        bpm: Number(bpm) || 120,
        audioUrl: `/api/tracks/${trackId}/stream`,
        storageFilename: audioFile?.storageFilename ?? null,
        storagePath: audioFile?.storagePath ?? null,
        audioFileName: audioFile.name,
        musicalKey: repo.musicalKey || '',
        sourceCommitId: commit.id,
        publicationDate: new Date().toISOString(),
        likes: [],
        comments: []
      };

      if (useSupabaseDb) {
        const savedTrack = await dbStore.publishTrack(track);
        await persistRepo(repo, req);
        return res
          .status(201)
          .json({ message: `Published "${track.title}" to Explore.`, track: savedTrack });
      }

      store.data.publishedTracks.unshift(track);
      await persistRepo(repo, req);
      res.status(201).json({ message: `Published "${track.title}" to Explore.`, track });
    } catch (err) {
      res.status(500).json({ error: err.message || 'Failed to publish track.' });
    }
  });

  // Stream the immutable uploaded audio associated with this publication.
  app.get('/api/tracks/:id/stream', async (req, res) => {
    try {
      const track = useSupabaseDb
        ? await dbStore.getTrackById(req.params.id)
        : store.data.publishedTracks.find((t) => t.id === req.params.id);
      if (!track) return res.status(404).json({ error: 'Track not found.' });

      if (useSupabaseDb && track.storagePath) {
        const fileBuffer = await dbStore.downloadFromBucket(track.storagePath);
        if (track.audioFileName) {
          res.type(track.audioFileName);
        }
        return res.send(fileBuffer);
      }

      if (track.storageFilename) {
        const filePath = path.join(UPLOADS_DIR, track.storageFilename);
        if (fs.existsSync(filePath)) {
          res.type(track.audioFileName || 'audio.wav');
          return res.sendFile(filePath);
        }
      }

      return res.status(404).json({ error: 'Published audio file is unavailable.' });
    } catch (err) {
      res.status(500).json({ error: err.message || 'Failed to stream track.' });
    }
  });

  // FR 6.1: Like / Unlike Track
  app.post('/api/tracks/:id/like', requireAuth, async (req, res) => {
    try {
      const track = useSupabaseDb
        ? await dbStore.getTrackById(req.params.id)
        : store.data.publishedTracks.find((t) => t.id === req.params.id);
      if (!track) return res.status(404).json({ error: 'Track not found.' });

      if (useSupabaseDb) {
        const result = await dbStore.toggleTrackLike(track.id, req.user.id);
        return res.json(result);
      }

      const idx = track.likes.indexOf(req.user.id);
      if (idx >= 0) {
        track.likes.splice(idx, 1);
      } else {
        track.likes.push(req.user.id);
      }
      store.save();
      res.json({ liked: idx < 0, likesCount: track.likes.length, track });
    } catch (err) {
      res.status(500).json({ error: err.message || 'Failed to toggle like.' });
    }
  });

  // FR 6.2: Comment on Track
  app.post('/api/tracks/:id/comments', requireAuth, async (req, res) => {
    try {
      const track = useSupabaseDb
        ? await dbStore.getTrackById(req.params.id)
        : store.data.publishedTracks.find((t) => t.id === req.params.id);
      if (!track) return res.status(404).json({ error: 'Track not found.' });

      const { text } = req.body ?? {};
      if (!text || !text.trim()) {
        return res.status(400).json({ error: 'Comment text cannot be empty.' });
      }

      const comment = {
        id: `com-${crypto.randomUUID().slice(0, 6)}`,
        userId: req.user.id,
        username: req.user.username,
        text: text.trim(),
        date: new Date().toISOString()
      };

      if (useSupabaseDb) {
        const result = await dbStore.addTrackComment(track.id, comment);
        return res.status(201).json({ message: 'Comment posted.', ...result });
      }

      track.comments.push(comment);
      store.save();
      res.status(201).json({ message: 'Comment posted.', comment, track });
    } catch (err) {
      res.status(500).json({ error: err.message || 'Failed to post comment.' });
    }
  });

  app.use((_req, res) => {
    res.status(404).json({ error: 'Route not found' });
  });

  app.use((error, req, res, _next) => {
    for (const file of req.files || []) {
      if (file.path && fs.existsSync(file.path)) fs.unlinkSync(file.path);
    }
    const status =
      error instanceof multer.MulterError || error instanceof SyntaxError ? 400 : 500;
    if (res.headersSent) return res.destroy(error);
    res.status(status).json({
      error: status === 400 ? error.message : 'The server could not complete the request.'
    });
  });

  return app;
}
