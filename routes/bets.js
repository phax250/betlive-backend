// routes/bets.js — Gestion des paris
const express = require('express');
const router  = express.Router();
const { query, withTransaction } = require('../config/db');
const { authenticate } = require('../middleware/auth');
const { computeOdds }  = require('../engine/roundEngine');
const { getTrafficProfile } = require('../engine/trafficProfiles');

const VALID_TYPES   = ['vehicle_count', 'vehicle_color', 'vehicle_type'];
const VALID_OPTIONS = {
  vehicle_count: ['low', 'mid', 'high'],
  vehicle_color: ['black', 'white', 'red', 'other'],
  vehicle_type:  ['car', 'bike', 'moto', 'truck'],
};

// ── GET /bets/round/current — Round actif + cotes ─────────────────────────────
router.get('/round/current', async (req, res) => {
  try {
    const { rows } = await query(`
      SELECT r.*, c.name AS camera_name, c.location, c.flag, c.thumb_url
      FROM rounds r
      JOIN cameras c ON r.camera_id = c.id
      WHERE r.status IN ('open', 'closing', 'resolving')
      ORDER BY r.started_at DESC
      LIMIT 1
    `);

    if (!rows[0]) return res.json({ round: null, message: 'Aucun round actif' });

    const round   = rows[0];
    const profile = getTrafficProfile();
    const odds    = computeOdds(profile);
    const now     = Date.now();
    const timeLeft = Math.max(0, Math.floor((new Date(round.resolves_at) - now) / 1000));
    const betTimeLeft = Math.max(0, Math.floor((new Date(round.bets_close_at) - now) / 1000));

    res.json({ round, profile, odds, timeLeft, betTimeLeft });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Erreur serveur' });
  }
});

// ── POST /bets/place — Placer un pari ─────────────────────────────────────────
router.post('/place', authenticate, async (req, res) => {
  try {
    const { roundId, betType, betOption, stake } = req.body;

    // ── Validations ────────────────────────────────────────────
    if (!roundId || !betType || !betOption || !stake)
      return res.status(400).json({ error: 'Paramètres manquants' });

    if (!VALID_TYPES.includes(betType))
      return res.status(400).json({ error: 'Type de pari invalide' });

    if (!VALID_OPTIONS[betType].includes(betOption))
      return res.status(400).json({ error: 'Option de pari invalide' });

    const stakeInt = parseInt(stake);
    const minBet   = parseInt(process.env.MIN_BET_COINS) || 10;
    const maxBet   = parseInt(process.env.MAX_BET_COINS) || 1000000;

    if (isNaN(stakeInt) || stakeInt < minBet)
      return res.status(400).json({ error: `Mise minimum : ${minBet} coins` });
    if (stakeInt > maxBet)
      return res.status(400).json({ error: `Mise maximum : ${maxBet} coins` });

    await withTransaction(async (client) => {
      // 1. Vérifier le round
      const { rows: rounds } = await client.query(
        "SELECT * FROM rounds WHERE id=$1 AND status='open' FOR UPDATE",
        [roundId]
      );
      if (!rounds[0])
        throw { status: 400, message: 'Round fermé ou introuvable' };

      if (new Date(rounds[0].bets_close_at) < new Date())
        throw { status: 400, message: 'Les paris sont fermés pour ce round' };

      // 2. Vérifier le solde (avec verrou)
      const { rows: users } = await client.query(
        'SELECT coins, daily_bet_limit FROM users WHERE id=$1 FOR UPDATE',
        [req.user.id]
      );
      if (!users[0] || users[0].coins < stakeInt)
        throw { status: 400, message: 'Solde insuffisant' };

      // 3. Vérifier limite quotidienne
      if (users[0].daily_bet_limit) {
        const { rows: todayBets } = await client.query(`
          SELECT COALESCE(SUM(stake),0) AS total
          FROM bets WHERE user_id=$1 AND placed_at >= CURRENT_DATE
        `, [req.user.id]);
        if (parseInt(todayBets[0].total) + stakeInt > users[0].daily_bet_limit)
          throw { status: 400, message: 'Limite de mise quotidienne atteinte' };
      }

      // 4. Calculer les cotes actuelles
      const profile = getTrafficProfile();
      const odds    = computeOdds(profile);
      const currentOdds = odds[betType][betOption];
      const potentialWin = Math.floor(stakeInt * currentOdds);

      // 5. Déduire la mise du solde
      await client.query(
        'UPDATE users SET coins = coins - $1 WHERE id = $2',
        [stakeInt, req.user.id]
      );

      // 6. Enregistrer la transaction de mise
      await client.query(`
        INSERT INTO transactions (user_id, type, amount_coins, bet_id, round_id, status, description)
        VALUES ($1,'bet_stake',$2,NULL,$3,'confirmed','Mise pari')
      `, [req.user.id, stakeInt, roundId]);

      // 7. Créer le pari
      const { rows: newBet } = await client.query(`
        INSERT INTO bets (user_id, round_id, bet_type, bet_option, odds, stake, potential_win)
        VALUES ($1,$2,$3,$4,$5,$6,$7)
        RETURNING *
      `, [req.user.id, roundId, betType, betOption, currentOdds, stakeInt, potentialWin]);

      // 8. Mettre à jour le total misé du round
      await client.query(
        'UPDATE rounds SET total_staked = total_staked + $1 WHERE id = $2',
        [stakeInt, roundId]
      );

      return newBet[0];
    }).then(bet => {
      res.status(201).json({
        message: 'Pari placé avec succès !',
        bet,
      });
    }).catch(err => {
      if (err.status) return res.status(err.status).json({ error: err.message });
      throw err;
    });

  } catch (err) {
    console.error('Place bet error:', err);
    res.status(500).json({ error: 'Erreur serveur' });
  }
});

// ── GET /bets/history — Historique des paris ──────────────────────────────────
router.get('/history', authenticate, async (req, res) => {
  try {
    const page  = Math.max(1, parseInt(req.query.page) || 1);
    const limit = Math.min(50, parseInt(req.query.limit) || 20);
    const offset = (page - 1) * limit;

    const { rows } = await query(`
      SELECT
        b.*,
        r.round_number, r.traffic_profile, r.started_at AS round_started,
        r.result_vehicle_count, r.result_vehicle_color, r.result_vehicle_type,
        r.result_raw_count
      FROM bets b
      JOIN rounds r ON b.round_id = r.id
      WHERE b.user_id = $1
      ORDER BY b.placed_at DESC
      LIMIT $2 OFFSET $3
    `, [req.user.id, limit, offset]);

    const { rows: count } = await query(
      'SELECT COUNT(*) FROM bets WHERE user_id=$1', [req.user.id]
    );

    res.json({ bets: rows, total: parseInt(count[0].count), page, limit });
  } catch (err) {
    res.status(500).json({ error: 'Erreur serveur' });
  }
});

// ── GET /bets/stats — Statistiques du joueur ──────────────────────────────────
router.get('/stats', authenticate, async (req, res) => {
  try {
    const { rows } = await query(`
      SELECT
        l.*,
        u.coins, u.eur_balance, u.username
      FROM leaderboard l
      JOIN users u ON l.user_id = u.id
      WHERE l.user_id = $1
    `, [req.user.id]);

    res.json(rows[0] || { total_bets: 0, wins: 0, losses: 0, total_won: 0, win_rate: 0 });
  } catch (err) {
    res.status(500).json({ error: 'Erreur serveur' });
  }
});

// ── GET /bets/leaderboard — Classement mondial ───────────────────────────────
router.get('/leaderboard', async (req, res) => {
  try {
    const { rows } = await query(`
      SELECT
        l.total_won, l.total_bets, l.wins, l.win_rate,
        u.username, u.id,
        ROW_NUMBER() OVER (ORDER BY l.total_won DESC) AS rank
      FROM leaderboard l
      JOIN users u ON l.user_id = u.id
      WHERE l.total_bets > 0
      ORDER BY l.total_won DESC
      LIMIT 50
    `);
    res.json(rows);
  } catch (err) {
    res.status(500).json({ error: 'Erreur serveur' });
  }
});

module.exports = router;
