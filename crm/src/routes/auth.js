'use strict';
const express = require('express');
const { validate } = require('../validate');
const { verifyPassword, hashPassword, passwordPolicy, requireAuth, rateLimiter, DUMMY_HASH } = require('../auth');
const { HttpError } = require('../errors');
const { badRequest, unauthorized } = require('../errors');
const { audit } = require('../audit');
const { now } = require('../db');

const LOCK_WINDOW_MS = 15 * 60 * 1000;
const LOCK_THRESHOLD = 8;

module.exports = function authRoutes(db) {
  const r = express.Router();
  const loginLimiter = rateLimiter({ windowMs: 15 * 60 * 1000, max: 10, keyFn: (req) => req.ip + '|' + String(req.body?.email || '').toLowerCase() });

  r.post('/login', loginLimiter, (req, res) => {
    const { email, password } = validate(req.body, {
      email: { type: 'email', required: true },
      password: { type: 'string', required: true, max: 200 },
    });
    // Verrouillage temporaire par compte (indépendant de l'IP) : 8 échecs en 15 minutes.
    const since = new Date(Date.now() - LOCK_WINDOW_MS).toISOString();
    const failures = db.get("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'login.failed' AND created_at >= ? AND details = ?", since, JSON.stringify({ email })).n;
    if (failures >= LOCK_THRESHOLD) {
      db.run('INSERT INTO audit_log (user_id, action, entity, details, ip) VALUES (?,?,?,?,?)', null, 'login.locked', 'user', JSON.stringify({ email }), req.ip || null);
      throw new HttpError(429, 'Compte temporairement verrouillé après plusieurs échecs. Réessayez dans 15 minutes.');
    }
    const user = db.get('SELECT * FROM users WHERE email = ?', email);
    // Toujours vérifier un hash (factice si l'email est inconnu) : temps de réponse comparable.
    const passwordOk = verifyPassword(password, user ? user.password_hash : DUMMY_HASH);
    const ok = user && user.active && passwordOk;
    if (!ok) {
      db.run('INSERT INTO audit_log (user_id, action, entity, details, ip) VALUES (?,?,?,?,?)',
        user ? user.id : null, 'login.failed', 'user', JSON.stringify({ email }), req.ip || null);
      throw unauthorized('Email ou mot de passe incorrect');
    }
    db.run('UPDATE users SET last_login_at = ? WHERE id = ?', now(), user.id);
    res.setSession(user.id);
    req.user = { id: user.id };
    audit(db, req, 'login.success', 'user', user.id);
    res.json({ user: publicUser(user) });
  });

  r.post('/logout', (req, res) => {
    if (req.user) audit(db, req, 'logout', 'user', req.user.id);
    res.clearSession();
    res.json({ ok: true });
  });

  r.get('/me', requireAuth, (req, res) => {
    res.json({ user: req.user });
  });

  r.post('/password', requireAuth, (req, res) => {
    const { current_password, new_password } = validate(req.body, {
      current_password: { type: 'string', required: true, max: 200 },
      new_password: { type: 'string', required: true, max: 200 },
    });
    const user = db.get('SELECT * FROM users WHERE id = ?', req.user.id);
    if (!verifyPassword(current_password, user.password_hash)) throw badRequest('Mot de passe actuel incorrect', { current_password: 'Incorrect' });
    const policy = passwordPolicy(new_password);
    if (policy) throw badRequest(policy, { new_password: policy });
    db.run('UPDATE users SET password_hash = ? WHERE id = ?', hashPassword(new_password), user.id);
    // Revoke every other session of this user.
    db.run('DELETE FROM sessions WHERE user_id = ? AND id <> ?', user.id, req.sessionId);
    audit(db, req, 'password.changed', 'user', user.id);
    res.json({ ok: true });
  });

  return r;
};

function publicUser(u) {
  return { id: u.id, name: u.name, email: u.email, role: u.role, whatsapp: u.whatsapp, company: u.company };
}
module.exports.publicUser = publicUser;
