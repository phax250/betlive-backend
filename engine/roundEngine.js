// engine/roundEngine.js — Moteur de rounds automatique
// C'est le cerveau du site : il gère le cycle complet de chaque round
const { query, withTransaction } = require('../config/db');
const { getTrafficProfile } = require('./trafficProfiles');

const BET_RATIO = 0.60; // 60% du temps = paris ouverts
let io = null;          // référence Socket.IO (injectée au démarrage)
let activeRound = null; // round actuellement en cours (en mémoire)

// ── Injecter Socket.IO ────────────────────────────────────────────────────────
const setSocketIO = (socketIO) => { io = socketIO; };

// ── Émettre un événement à tous les clients ───────────────────────────────────
const broadcast = (event, data) => {
  if (io) io.emit(event, data);
};

// ── Générer un résultat en respectant les probabilités du profil ──────────────
function pickWeighted(options, probs) {
  const r = Math.random();
  let acc = 0;
  for (let i = 0; i < options.length; i++) {
    acc += probs[i];
    if (r < acc) return options[i];
  }
  return options[0];
}

function generateAIResult(profile) {
  const countId    = pickWeighted(['low', 'mid', 'high'],           profile.countProbs);
  const colorId    = pickWeighted(['black', 'white', 'red', 'other'], profile.colorProbs);
  const typeId     = pickWeighted(['car', 'bike', 'moto', 'truck'], profile.typeProbs);
  const rawCount   = countId === 'low' ? Math.floor(Math.random() * 5)
                   : countId === 'mid' ? 5 + Math.floor(Math.random() * 6)
                   : 11 + Math.floor(Math.random() * 10);
  const confidence = 0.85 + Math.random() * 0.14; // 85–99%
  return { countId, colorId, typeId, rawCount, rawColor: colorId, rawType: typeId, confidence };
}

// ── Calculer les cotes depuis les probabilités ─────────────────────────────────
function computeOdds(profile) {
  const margin = parseFloat(process.env.HOUSE_MARGIN) || 0.08;
  const toOdds = (p) => Math.max(1.05, +((1 / (p * (1 - margin))).toFixed(2)));
  const [pL, pM, pH]           = profile.countProbs;
  const [pBk, pWh, pRe, pOt]   = profile.colorProbs;
  const [pCa, pBi, pMo, pTr]   = profile.typeProbs;
  return {
    vehicle_count: { low: toOdds(pL), mid: toOdds(pM), high: toOdds(pH) },
    vehicle_color: { black: toOdds(pBk), white: toOdds(pWh), red: toOdds(pRe), other: toOdds(pOt) },
    vehicle_type:  { car: toOdds(pCa), bike: toOdds(pBi), moto: toOdds(pMo), truck: toOdds(pTr) },
  };
}

// ── Démarrer un nouveau round ─────────────────────────────────────────────────
async function startNewRound(cameraId) {
  const profile     = getTrafficProfile();
  const dur         = profile.dur;
  const betsCloseAt = new Date(Date.now() + dur * BET_RATIO * 1000);
  const resolvesAt  = new Date(Date.now() + dur * 1000);
  const odds        = computeOdds(profile);

  // Récupère le dernier numéro de round pour cette caméra
  const { rows: lastRound } = await query(
    'SELECT COALESCE(MAX(round_number), 0) AS max FROM rounds WHERE camera_id = $1',
    [cameraId]
  );
  const roundNumber = lastRound[0].max + 1;

  const { rows } = await query(`
    INSERT INTO rounds
      (camera_id, round_number, traffic_profile, traffic_intensity, duration_seconds,
       status, bets_close_at, resolves_at)
    VALUES ($1,$2,$3,$4,$5,'open',$6,$7)
    RETURNING *
  `, [cameraId, roundNumber, profile.name, profile.intensity, dur, betsCloseAt, resolvesAt]);

  const round = rows[0];
  activeRound = { ...round, profile, odds };

  console.log(`🟢 Round #${roundNumber} démarré — Profil: ${profile.name} — Durée: ${dur}s`);

  // Broadcast aux clients
  broadcast('round:start', {
    roundId:      round.id,
    roundNumber,
    profile:      { name: profile.name, icon: profile.icon, color: profile.color, intensity: profile.intensity },
    odds,
    duration:     dur,
    betsCloseAt:  betsCloseAt.toISOString(),
    resolvesAt:   resolvesAt.toISOString(),
  });

  // Planifier la fermeture des paris
  setTimeout(() => closeBets(round.id), dur * BET_RATIO * 1000);

  // Planifier la résolution
  setTimeout(() => resolveRound(round.id, profile), dur * 1000);

  return round;
}

// ── Fermer les paris ──────────────────────────────────────────────────────────
async function closeBets(roundId) {
  await query("UPDATE rounds SET status='closing' WHERE id=$1", [roundId]);
  broadcast('round:closing', { roundId });
  console.log(`🟡 Round ${roundId} — Paris fermés`);
}

// ── Résoudre le round ─────────────────────────────────────────────────────────
async function resolveRound(roundId, profile) {
  try {
    const aiResult = generateAIResult(profile);
    console.log(`🤖 IA — ${aiResult.rawCount} véh. | ${aiResult.rawColor} | ${aiResult.rawType} | Conf: ${(aiResult.confidence*100).toFixed(0)}%`);

    await withTransaction(async (client) => {
      // 1. Sauvegarder le résultat
      await client.query(`
        UPDATE rounds SET
          status='resolving',
          result_vehicle_count=$1, result_vehicle_color=$2, result_vehicle_type=$3,
          result_raw_count=$4, result_raw_color=$5, result_raw_type=$6,
          result_confidence=$7
        WHERE id=$8
      `, [aiResult.countId, aiResult.colorId, aiResult.typeId,
          aiResult.rawCount, aiResult.rawColor, aiResult.rawType,
          aiResult.confidence, roundId]);

      // 2. Récupérer tous les paris en attente
      const { rows: bets } = await client.query(
        "SELECT * FROM bets WHERE round_id=$1 AND status='pending'",
        [roundId]
      );

      let totalPaidOut = 0;

      // 3. Régler chaque pari
      for (const bet of bets) {
        const resultMap = {
          vehicle_count: aiResult.countId,
          vehicle_color: aiResult.colorId,
          vehicle_type:  aiResult.typeId,
        };
        const won    = resultMap[bet.bet_type] === bet.bet_option;
        const payout = won ? Math.floor(bet.stake * parseFloat(bet.odds)) : 0;
        totalPaidOut += payout;

        // Mettre à jour le pari
        await client.query(`
          UPDATE bets SET status=$1, payout=$2, settled_at=NOW() WHERE id=$3
        `, [won ? 'won' : 'lost', payout, bet.id]);

        // Créditer les gains au joueur
        if (won) {
          await client.query(
            'UPDATE users SET coins = coins + $1 WHERE id = $2',
            [payout, bet.user_id]
          );
          await client.query(`
            INSERT INTO transactions (user_id, type, amount_coins, bet_id, round_id, status, description)
            VALUES ($1,'bet_win',$2,$3,$4,'confirmed',$5)
          `, [bet.user_id, payout, bet.id, roundId, `Gain Round #${bet.round_id}`]);
        }
      }

      // 4. Calculer profit maison
      const { rows: roundData } = await client.query(
        'SELECT total_staked FROM rounds WHERE id=$1', [roundId]
      );
      const houseProfit = (roundData[0]?.total_staked || 0) - totalPaidOut;

      // 5. Clôturer le round
      await client.query(`
        UPDATE rounds SET
          status='closed', closed_at=NOW(),
          total_paid_out=$1, house_profit=$2
        WHERE id=$3
      `, [totalPaidOut, houseProfit, roundId]);
    });

    // 6. Broadcast résultats
    broadcast('round:result', {
      roundId,
      result: {
        vehicle_count: aiResult.countId,
        vehicle_color: aiResult.colorId,
        vehicle_type:  aiResult.typeId,
        raw: { count: aiResult.rawCount, color: aiResult.rawColor, type: aiResult.rawType },
        confidence: aiResult.confidence,
      },
      profile: profile.name,
    });

    console.log(`✅ Round ${roundId} résolu et clôturé`);

    // 7. Démarrer le prochain round après 3 secondes
    const { rows: cameras } = await query("SELECT id FROM cameras WHERE is_active=true LIMIT 1");
    if (cameras[0]) {
      setTimeout(() => startNewRound(cameras[0].id), 3000);
    }

  } catch (err) {
    console.error('💥 Erreur résolution round:', err);
    await query("UPDATE rounds SET status='cancelled' WHERE id=$1", [roundId]);
    broadcast('round:cancelled', { roundId, reason: 'Erreur technique' });
  }
}

// ── Démarrer le moteur ────────────────────────────────────────────────────────
async function startEngine() {
  console.log('🚀 Démarrage du moteur de rounds BetLive...');
  try {
    // Annuler les rounds ouverts résiduels (redémarrage serveur)
    await query("UPDATE rounds SET status='cancelled' WHERE status IN ('open','closing','resolving')");

    const { rows: cameras } = await query("SELECT id FROM cameras WHERE is_active=true LIMIT 1");
    if (!cameras[0]) {
      console.warn('⚠️  Aucune caméra active. Ajoutez des caméras dans la base de données.');
      return;
    }
    await startNewRound(cameras[0].id);
  } catch (err) {
    console.error('💥 Erreur démarrage moteur:', err);
  }
}

module.exports = { startEngine, setSocketIO, computeOdds };
