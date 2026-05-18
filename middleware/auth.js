// middleware/auth.js — Vérification JWT + contrôle des rôles
const jwt = require('jsonwebtoken');
const { query } = require('../config/db');

// ── Vérifie le token JWT ──────────────────────────────────────────────────────
const authenticate = async (req, res, next) => {
  try {
    const authHeader = req.headers['authorization'];
    const token = authHeader && authHeader.split(' ')[1]; // Bearer TOKEN

    if (!token) {
      return res.status(401).json({ error: 'Token manquant' });
    }

    const decoded = jwt.verify(token, process.env.JWT_SECRET);

    // Vérifie que l'utilisateur existe et n'est pas banni
    const { rows } = await query(
      'SELECT id, username, email, role, coins, is_banned, self_excluded_until FROM users WHERE id = $1',
      [decoded.userId]
    );

    if (!rows[0]) return res.status(401).json({ error: 'Utilisateur introuvable' });
    if (rows[0].is_banned) return res.status(403).json({ error: 'Compte suspendu', reason: rows[0].ban_reason });
    if (rows[0].self_excluded_until && new Date(rows[0].self_excluded_until) > new Date()) {
      return res.status(403).json({ error: 'Auto-exclusion active jusqu\'au ' + rows[0].self_excluded_until });
    }

    req.user = rows[0];
    next();
  } catch (err) {
    if (err.name === 'TokenExpiredError') return res.status(401).json({ error: 'Token expiré' });
    return res.status(403).json({ error: 'Token invalide' });
  }
};

// ── Exige le rôle admin ───────────────────────────────────────────────────────
const requireAdmin = (req, res, next) => {
  if (req.user?.role !== 'admin') {
    return res.status(403).json({ error: 'Accès réservé aux administrateurs' });
  }
  next();
};

// ── Génère access + refresh tokens ───────────────────────────────────────────
const generateTokens = (userId, role) => {
  const accessToken = jwt.sign(
    { userId, role },
    process.env.JWT_SECRET,
    { expiresIn: process.env.JWT_EXPIRES_IN || '15m' }
  );
  const refreshToken = jwt.sign(
    { userId },
    process.env.REFRESH_TOKEN_SECRET,
    { expiresIn: process.env.REFRESH_TOKEN_EXPIRES_IN || '30d' }
  );
  return { accessToken, refreshToken };
};

module.exports = { authenticate, requireAdmin, generateTokens };
