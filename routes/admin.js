// routes/admin.js — Panel admin (accès restreint)
const express = require('express');
const router  = express.Router();
const { query, withTransaction } = require('../config/db');
const { authenticate, requireAdmin } = require('../middleware/auth');

// Toutes les routes admin nécessitent auth + rôle admin
router.use(authenticate, requireAdmin);

// ── GET /admin/dashboard — Vue d'ensemble ─────────────────────────────────────
router.get('/dashboard', async (req, res) => {
  try {
    const [users, bets, transactions, rounds, revenue] = await Promise.all([
      query('SELECT COUNT(*) AS total, COUNT(*) FILTER (WHERE created_at >= NOW()-INTERVAL\'24h\') AS new_today FROM users'),
      query('SELECT COUNT(*) AS total, COUNT(*) FILTER (WHERE status=\'won\') AS won, COUNT(*) FILTER (WHERE status=\'lost\') AS lost FROM bets'),
      query("SELECT COALESCE(SUM(amount_coins),0) AS total_deposited FROM transactions WHERE type='deposit_crypto' AND status='confirmed'"),
      query("SELECT COUNT(*) AS total, SUM(house_profit) AS total_profit FROM rounds WHERE status='closed'"),
      query("SELECT COALESCE(SUM(house_profit),0) AS today FROM rounds WHERE status='closed' AND closed_at >= CURRENT_DATE"),
    ]);

    res.json({
      users:          { total: users.rows[0].total, newToday: users.rows[0].new_today },
      bets:           bets.rows[0],
      totalDeposited: transactions.rows[0].total_deposited,
      rounds:         rounds.rows[0],
      revenueToday:   revenue.rows[0].today,
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Erreur serveur' });
  }
});

// ── GET /admin/users — Liste des utilisateurs ─────────────────────────────────
router.get('/users', async (req, res) => {
  try {
    const search = req.query.search || '';
    const page   = Math.max(1, parseInt(req.query.page) || 1);
    const limit  = 30;
    const offset = (page - 1) * limit;

    const { rows } = await query(`
      SELECT u.id, u.username, u.email, u.role, u.coins, u.eur_balance,
             u.kyc_status, u.is_banned, u.created_at, u.last_login_at,
             l.total_bets, l.wins, l.win_rate, l.total_won
      FROM users u
      LEFT JOIN leaderboard l ON l.user_id = u.id
      WHERE u.username ILIKE $1 OR u.email ILIKE $1
      ORDER BY u.created_at DESC
      LIMIT $2 OFFSET $3
    `, [`%${search}%`, limit, offset]);

    res.json(rows);
  } catch (err) {
    res.status(500).json({ error: 'Erreur serveur' });
  }
});

// ── POST /admin/users/:id/ban — Bannir un utilisateur ────────────────────────
router.post('/users/:id/ban', async (req, res) => {
  try {
    const { reason } = req.body;
    await query(
      'UPDATE users SET is_banned=true, ban_reason=$1 WHERE id=$2',
      [reason || 'Violation des CGU', req.params.id]
    );
    // Log admin
    await query(
      'INSERT INTO admin_logs (admin_id, action, target_type, target_id, details) VALUES ($1,$2,$3,$4,$5)',
      [req.user.id, 'ban_user', 'user', req.params.id, JSON.stringify({ reason })]
    );
    res.json({ message: 'Utilisateur banni' });
  } catch (err) {
    res.status(500).json({ error: 'Erreur serveur' });
  }
});

// ── POST /admin/users/:id/unban — Débannir ────────────────────────────────────
router.post('/users/:id/unban', async (req, res) => {
  try {
    await query('UPDATE users SET is_banned=false, ban_reason=NULL WHERE id=$1', [req.params.id]);
    await query(
      'INSERT INTO admin_logs (admin_id, action, target_type, target_id) VALUES ($1,$2,$3,$4)',
      [req.user.id, 'unban_user', 'user', req.params.id]
    );
    res.json({ message: 'Utilisateur débanni' });
  } catch (err) {
    res.status(500).json({ error: 'Erreur serveur' });
  }
});

// ── POST /admin/users/:id/credit — Créditer des coins manuellement ───────────
router.post('/users/:id/credit', async (req, res) => {
  try {
    const { coins, reason } = req.body;
    if (!coins || isNaN(parseInt(coins)))
      return res.status(400).json({ error: 'Montant invalide' });

    await withTransaction(async (client) => {
      await client.query('UPDATE users SET coins=coins+$1 WHERE id=$2', [parseInt(coins), req.params.id]);
      await client.query(`
        INSERT INTO transactions (user_id, type, amount_coins, status, description)
        VALUES ($1,'admin_credit',$2,'confirmed',$3)
      `, [req.params.id, parseInt(coins), reason || 'Crédit admin']);
      await client.query(
        'INSERT INTO admin_logs (admin_id, action, target_type, target_id, details) VALUES ($1,$2,$3,$4,$5)',
        [req.user.id, 'credit_coins', 'user', req.params.id, JSON.stringify({ coins, reason })]
      );
    });

    res.json({ message: `${coins} coins crédités avec succès` });
  } catch (err) {
    res.status(500).json({ error: 'Erreur serveur' });
  }
});

// ── POST /admin/users/:id/kyc — Valider KYC ──────────────────────────────────
router.post('/users/:id/kyc', async (req, res) => {
  try {
    const { status } = req.body; // approved | rejected
    if (!['approved', 'rejected'].includes(status))
      return res.status(400).json({ error: 'Statut invalide' });

    await query('UPDATE users SET kyc_status=$1 WHERE id=$2', [status, req.params.id]);
    res.json({ message: `KYC ${status}` });
  } catch (err) {
    res.status(500).json({ error: 'Erreur serveur' });
  }
});

// ── GET /admin/rounds — Historique des rounds ─────────────────────────────────
router.get('/rounds', async (req, res) => {
  try {
    const { rows } = await query(`
      SELECT r.*, c.name AS camera_name,
             COUNT(b.id) AS bet_count
      FROM rounds r
      JOIN cameras c ON r.camera_id = c.id
      LEFT JOIN bets b ON b.round_id = r.id
      GROUP BY r.id, c.name
      ORDER BY r.started_at DESC
      LIMIT 100
    `);
    res.json(rows);
  } catch (err) {
    res.status(500).json({ error: 'Erreur serveur' });
  }
});

// ── POST /admin/rounds/:id/cancel — Annuler un round + rembourser ─────────────
router.post('/rounds/:id/cancel', async (req, res) => {
  try {
    await withTransaction(async (client) => {
      // Vérifier que le round est annulable
      const { rows } = await client.query(
        "SELECT * FROM rounds WHERE id=$1 AND status IN ('open','closing')",
        [req.params.id]
      );
      if (!rows[0]) throw { status: 400, message: 'Round non annulable' };

      // Rembourser tous les paris
      const { rows: bets } = await client.query(
        "SELECT * FROM bets WHERE round_id=$1 AND status='pending'",
        [req.params.id]
      );
      for (const bet of bets) {
        await client.query('UPDATE users SET coins=coins+$1 WHERE id=$2', [bet.stake, bet.user_id]);
        await client.query("UPDATE bets SET status='refunded' WHERE id=$1", [bet.id]);
      }

      await client.query("UPDATE rounds SET status='cancelled', closed_at=NOW() WHERE id=$1", [req.params.id]);
      await client.query(
        'INSERT INTO admin_logs (admin_id, action, target_type, target_id) VALUES ($1,$2,$3,$4)',
        [req.user.id, 'cancel_round', 'round', req.params.id]
      );
    });
    res.json({ message: 'Round annulé et paris remboursés' });
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    res.status(500).json({ error: 'Erreur serveur' });
  }
});

// ── GET /admin/withdrawals — Retraits en attente ──────────────────────────────
router.get('/withdrawals', async (req, res) => {
  try {
    const { rows } = await query(`
      SELECT t.*, u.username, u.email
      FROM transactions t
      JOIN users u ON t.user_id = u.id
      WHERE t.type = 'withdrawal_crypto' AND t.status = 'pending'
      ORDER BY t.created_at ASC
    `);
    res.json(rows);
  } catch (err) {
    res.status(500).json({ error: 'Erreur serveur' });
  }
});

// ── POST /admin/withdrawals/:id/process — Traiter un retrait ─────────────────
router.post('/withdrawals/:id/process', async (req, res) => {
  try {
    const { txHash } = req.body;
    await query(
      "UPDATE transactions SET status='confirmed', confirmed_at=NOW(), crypto_tx_hash=$1 WHERE id=$2",
      [txHash, req.params.id]
    );
    res.json({ message: 'Retrait confirmé' });
  } catch (err) {
    res.status(500).json({ error: 'Erreur serveur' });
  }
});

// ── GET /admin/logs — Journal des actions admin ───────────────────────────────
router.get('/logs', async (req, res) => {
  try {
    const { rows } = await query(`
      SELECT al.*, u.username AS admin_username
      FROM admin_logs al
      JOIN users u ON al.admin_id = u.id
      ORDER BY al.created_at DESC
      LIMIT 200
    `);
    res.json(rows);
  } catch (err) {
    res.status(500).json({ error: 'Erreur serveur' });
  }
});

module.exports = router;
