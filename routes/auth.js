// routes/auth.js — Inscription / Connexion / Refresh / Logout
const express  = require('express');
const bcrypt   = require('bcryptjs');
const router   = express.Router();
const { query, withTransaction } = require('../config/db');
const { generateTokens, authenticate } = require('../middleware/auth');

// Validation simple
const isValidEmail    = (e) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e);
const isValidUsername = (u) => /^[a-zA-Z0-9_]{3,32}$/.test(u);

// ── POST /auth/register ───────────────────────────────────────────────────────
router.post('/register', async (req, res) => {
  try {
    const { username, email, password, lang = 'fr' } = req.body;

    // Validations
    if (!username || !email || !password)
      return res.status(400).json({ error: 'Tous les champs sont requis' });
    if (!isValidUsername(username))
      return res.status(400).json({ error: 'Pseudo invalide (3-32 chars, lettres/chiffres/_)' });
    if (!isValidEmail(email))
      return res.status(400).json({ error: 'Email invalide' });
    if (password.length < 8)
      return res.status(400).json({ error: 'Mot de passe minimum 8 caractères' });

    // Vérifier doublon
    const { rows: existing } = await query(
      'SELECT id FROM users WHERE email=$1 OR username=$2',
      [email.toLowerCase(), username]
    );
    if (existing.length > 0)
      return res.status(409).json({ error: 'Email ou pseudo déjà utilisé' });

    // Hasher le mot de passe
    const passwordHash = await bcrypt.hash(password, 12);
    const bonusCoins   = parseInt(process.env.SIGNUP_BONUS_COINS) || 5000;

    const { rows } = await withTransaction(async (client) => {
      // Créer l'utilisateur
      const { rows: newUser } = await client.query(`
        INSERT INTO users (username, email, password_hash, lang, coins)
        VALUES ($1, $2, $3, $4, $5)
        RETURNING id, username, email, role, coins, lang
      `, [username, email.toLowerCase(), passwordHash, lang, bonusCoins]);

      // Initialiser le leaderboard
      await client.query(
        'INSERT INTO leaderboard (user_id) VALUES ($1)',
        [newUser[0].id]
      );

      // Transaction bonus
      await client.query(`
        INSERT INTO transactions (user_id, type, amount_coins, status, description)
        VALUES ($1, 'bonus', $2, 'confirmed', 'Bonus inscription')
      `, [newUser[0].id, bonusCoins]);

      return newUser;
    });

    const user = rows[0];
    const { accessToken, refreshToken } = generateTokens(user.id, user.role);

    // Sauvegarder refresh token
    await query(`
      INSERT INTO sessions (user_id, refresh_token, ip_address, user_agent, expires_at)
      VALUES ($1, $2, $3, $4, NOW() + INTERVAL '30 days')
    `, [user.id, refreshToken, req.ip, req.headers['user-agent']]);

    res.status(201).json({
      message: 'Compte créé avec succès !',
      user: { id:user.id, username:user.username, email:user.email, role:user.role, coins:user.coins, lang:user.lang },
      accessToken,
      refreshToken,
    });
  } catch (err) {
    console.error('Register error:', err);
    res.status(500).json({ error: 'Erreur serveur' });
  }
});

// ── POST /auth/login ──────────────────────────────────────────────────────────
router.post('/login', async (req, res) => {
  try {
    const { email, password } = req.body;
    if (!email || !password)
      return res.status(400).json({ error: 'Email et mot de passe requis' });

    const { rows } = await query(
      'SELECT * FROM users WHERE email=$1',
      [email.toLowerCase()]
    );
    const user = rows[0];

    if (!user) return res.status(401).json({ error: 'Identifiants invalides' });
    if (user.is_banned) return res.status(403).json({ error: 'Compte suspendu' });

    const match = await bcrypt.compare(password, user.password_hash);
    if (!match) return res.status(401).json({ error: 'Identifiants invalides' });

    const { accessToken, refreshToken } = generateTokens(user.id, user.role);

    // Mettre à jour last_login et refresh token
    await query('UPDATE users SET last_login_at=NOW() WHERE id=$1', [user.id]);
    await query(`
      INSERT INTO sessions (user_id, refresh_token, ip_address, user_agent, expires_at)
      VALUES ($1,$2,$3,$4, NOW() + INTERVAL '30 days')
    `, [user.id, refreshToken, req.ip, req.headers['user-agent']]);

    res.json({
      user: { id:user.id, username:user.username, email:user.email, role:user.role, coins:user.coins, eur_balance:user.eur_balance, lang:user.lang },
      accessToken,
      refreshToken,
    });
  } catch (err) {
    console.error('Login error:', err);
    res.status(500).json({ error: 'Erreur serveur' });
  }
});

// ── POST /auth/refresh ────────────────────────────────────────────────────────
router.post('/refresh', async (req, res) => {
  try {
    const { refreshToken } = req.body;
    if (!refreshToken) return res.status(401).json({ error: 'Refresh token manquant' });

    const jwt = require('jsonwebtoken');
    const decoded = jwt.verify(refreshToken, process.env.REFRESH_TOKEN_SECRET);

    // Vérifier en base
    const { rows } = await query(
      'SELECT s.*, u.role FROM sessions s JOIN users u ON s.user_id=u.id WHERE s.refresh_token=$1 AND s.expires_at > NOW()',
      [refreshToken]
    );
    if (!rows[0]) return res.status(401).json({ error: 'Session expirée, reconnectez-vous' });

    const newTokens = generateTokens(decoded.userId, rows[0].role);

    // Rotation du refresh token
    await query('UPDATE sessions SET refresh_token=$1 WHERE refresh_token=$2', [newTokens.refreshToken, refreshToken]);

    res.json(newTokens);
  } catch (err) {
    res.status(401).json({ error: 'Token invalide' });
  }
});

// ── POST /auth/logout ─────────────────────────────────────────────────────────
router.post('/logout', authenticate, async (req, res) => {
  try {
    const { refreshToken } = req.body;
    if (refreshToken) {
      await query('DELETE FROM sessions WHERE refresh_token=$1', [refreshToken]);
    }
    res.json({ message: 'Déconnecté avec succès' });
  } catch (err) {
    res.status(500).json({ error: 'Erreur serveur' });
  }
});

// ── GET /auth/me ──────────────────────────────────────────────────────────────
router.get('/me', authenticate, async (req, res) => {
  const { rows } = await query(
    'SELECT id, username, email, role, coins, eur_balance, lang, kyc_status, created_at FROM users WHERE id=$1',
    [req.user.id]
  );
  res.json(rows[0]);
});

module.exports = router;
