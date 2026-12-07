import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const workspace = process.cwd();
const browser = path.join(workspace, 'frontend', 'dist', 'gitmusic', 'browser');
const index = path.join(browser, 'index.csr.html');
if (!fs.existsSync(index)) throw new Error(`Angular build output was not found at ${index}`);

process.env.GITMUSIC_DATA_DIR ??= path.join(workspace, 'backend', 'data');
process.env.GITMUSIC_UPLOADS_DIR ??= path.join(workspace, 'backend', 'uploads');
const require = createRequire(path.join(workspace, 'backend', 'package.json'));
const express = require('express');
const { createApp } = await import(pathToFileURL(path.join(workspace, 'backend', 'src', 'app.js')).href);
const api = createApp(false);
const app = express();
app.disable('x-powered-by');
app.use((req, res, next) => req.path.startsWith('/api/') ? api(req, res, next) : next());
app.use(express.static(browser, { index: false, dotfiles: 'deny', maxAge: '1h' }));
app.get('/{*path}', (_req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.sendFile(index);
});

const port = Number(process.env.PORT ?? 10000);
app.listen(port, '0.0.0.0', () => console.log(`GitMusic listening on port ${port}`));
