'use strict';
const path = require('node:path');
const express = require('express');
const { openDatabase } = require('./db');
const { createSessionMiddleware, csrfGuard, hashPassword, passwordPolicy, rateLimiter } = require('./auth');
const { HttpError } = require('./errors');

function loadConfig(env = process.env) {
  const secret = env.SESSION_SECRET || '';
  if (env.NODE_ENV === 'production' && secret.length < 32) throw new Error('SESSION_SECRET doit faire au moins 32 caractères en production');
  return {
    port: Number(env.PORT) || 3000,
    databasePath: env.DATABASE_PATH || path.join(__dirname, '..', 'data', 'crm.db'),
    sqliteJournalMode: env.SQLITE_JOURNAL_MODE || 'WAL',
    uploadDir: env.UPLOAD_DIR || path.join(path.dirname(env.DATABASE_PATH || path.join(__dirname, '..', 'data', 'crm.db')), 'uploads'),
    trustProxy: env.TRUST_PROXY === 'true',
    secureCookies: env.TRUST_PROXY === 'true' || env.NODE_ENV === 'production',
    sessionSecret: secret || 'dev-only-secret-change-me-0123456789',
    sessionHours: Number(env.SESSION_HOURS) || 12,
    apiRateLimitPerMinute: Number(env.API_RATE_LIMIT_PER_MINUTE) || 600,
    intakeAllowedOrigins: String(env.INTAKE_ALLOWED_ORIGINS || 'https://xp.subul.uk').split(',').map((s) => s.trim()).filter(Boolean),
    adminEmail: env.ADMIN_EMAIL || '', adminPassword: env.ADMIN_PASSWORD || '', adminName: env.ADMIN_NAME || 'Administrateur',
  };
}

function bootstrapAdmin(db, config, log = console) {
  const count = db.get('SELECT COUNT(*) AS n FROM users').n;
  if (count > 0) return;
  if (config.adminEmail && config.adminPassword) {
    const policy = passwordPolicy(config.adminPassword);
    if (policy) throw new Error('ADMIN_PASSWORD : ' + policy);
    db.run('INSERT INTO users (name, email, password_hash, role) VALUES (?,?,?,?)', config.adminName, config.adminEmail.toLowerCase(), hashPassword(config.adminPassword), 'admin');
    log.info(`[crm] Compte admin initial créé : ${config.adminEmail}`);
  } else {
    log.warn('[crm] Aucun utilisateur : définissez ADMIN_EMAIL/ADMIN_PASSWORD ou lancez "npm run seed".');
  }
}

function createApp(config, { log = console } = {}) {
  const db = openDatabase(config.databasePath, { journalMode: config.sqliteJournalMode });
  bootstrapAdmin(db, config, log);

  const app = express();
  app.disable('x-powered-by');
  if (config.trustProxy) app.set('trust proxy', 1);

  app.use((req, res, next) => {
    res.set('X-Content-Type-Options', 'nosniff');
    res.set('X-Frame-Options', 'DENY');
    res.set('Referrer-Policy', 'same-origin');
    res.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=(), usb=()');
    res.set('Cross-Origin-Opener-Policy', 'same-origin');
    res.set('Cross-Origin-Resource-Policy', 'same-origin');
    res.set('X-Permitted-Cross-Domain-Policies', 'none');
    res.set('Content-Security-Policy', "default-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'");
    if (config.secureCookies) res.set('Strict-Transport-Security', 'max-age=63072000; includeSubDomains; preload');
    next();
  });

  // Limite globale par IP sur l'API (en plus des limites ciblées sur la connexion et l'intake).
  app.use('/api', rateLimiter({ windowMs: 60 * 1000, max: config.apiRateLimitPerMinute }));
  app.use(express.json({ limit: '2mb' }));
  app.use('/api/public', require('./routes/public')(db, config));

  app.use('/api', createSessionMiddleware(db, config), csrfGuard);
  app.use('/api', (req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
  app.use('/api/auth', require('./routes/auth')(db));
  app.use('/api/meta', require('./routes/meta')());
  app.use('/api/users', require('./routes/users')(db));
  app.use('/api/students/:id/documents', require('./routes/documents')(db, config));
  app.use('/api/students', require('./routes/students')(db));
  app.use('/api/subjects', require('./routes/subjects')(db));
  app.use('/api/sessions', require('./routes/sessions')(db));
  app.use('/api/dashboard', require('./routes/dashboard')(db));
  app.use('/api/audit', require('./routes/audit')(db));
  app.use('/api/settings', require('./routes/settings')(db, config));
  app.use('/api', (req, res) => res.status(404).json({ error: 'Route introuvable' }));

  // Fichiers statiques versionnés : l'index référence app.js / styles.css avec un hash de contenu,
  // et n'est jamais mis en cache, pour que chaque déploiement soit visible immédiatement.
  const publicDir = path.join(__dirname, '..', 'public');
  const fs = require('node:fs');
  const crypto = require('node:crypto');
  const assetVersion = crypto.createHash('sha1')
    .update(fs.readFileSync(path.join(publicDir, 'app.js'))).update(fs.readFileSync(path.join(publicDir, 'styles.css')))
    .digest('hex').slice(0, 10);
  const indexHtml = fs.readFileSync(path.join(publicDir, 'index.html'), 'utf8')
    .replace('href="/styles.css"', `href="/styles.css?v=${assetVersion}"`)
    .replace('src="/app.js"', `src="/app.js?v=${assetVersion}"`);
  const sendIndex = (req, res) => { res.set('Cache-Control', 'no-cache'); res.type('html').send(indexHtml); };
  app.get('/', sendIndex);
  app.use(express.static(publicDir, { index: false, maxAge: '7d', etag: true }));
  app.get(/^\/(?!api\/).*/, sendIndex);
  app.locals.assetVersion = assetVersion;

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (err instanceof HttpError) return res.status(err.status).json({ error: err.message, details: err.details });
    if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'JSON invalide' });
    if (err.type === 'entity.too.large') return res.status(413).json({ error: 'Requête trop volumineuse' });
    log.error('[crm] Erreur inattendue', err);
    res.status(500).json({ error: 'Erreur interne' });
  });

  // Purge expired sessions hourly.
  const timer = setInterval(() => db.run('DELETE FROM sessions WHERE expires_at < ?', new Date().toISOString()), 3600 * 1000);
  timer.unref();

  app.locals.db = db;
  app.locals.config = config;
  app.locals.close = () => { clearInterval(timer); db.close(); };
  return app;
}

module.exports = { createApp, loadConfig, bootstrapAdmin };
