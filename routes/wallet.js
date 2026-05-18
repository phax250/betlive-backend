// routes/wallet.js — Dépôts crypto, solde, historique transactions
const express = require('express');
const crypto  = require('crypto');
const router  = express.Router();
const { query, withTransaction } = require('../config/db');
const { authenticate } = require('../middleware/auth');

const COINS_PER_USDT = parseInt(process.env.COINS_PER_USDT) || 100;

// ── GET /wallet/balance — Solde complet ───────────────────────────────────────
router.get('/balance', authenticate, async (req, res) => {
  try {
    const { rows } = await query(
      'SELECT coins, eur_balance FROM users WHERE id=$1',
      [req.user.id]
    );
    res.json(rows[0]);
  } catch (err) {
    res.status(500).json({ error: 'Erreur serveur' });
  }
});

// ── POST /wallet/deposit/crypto/create — Créer une adresse de dépôt ──────────
// Intégration NOWPayments (https://nowpayments.io/)
router.post('/deposit/crypto/create', authenticate, async (req, res) => {
  try {
    const { currency, amount_usd } = req.body;

    const SUPPORTED = ['BTC', 'ETH', 'USDT', 'BNB', 'SOL'];
    if (!SUPPORTED.includes(currency?.toUpperCase()))
      return res.status(400).json({ error: 'Crypto non supportée' });

    if (!amount_usd || amount_usd < 5)
      return res.status(400).json({ error: 'Montant minimum : 5 USD' });

    // Appel API NOWPayments
    const response = await fetch('https://api.nowpayments.io/v1/payment', {
      method: 'POST',
      headers: {
        'x-api-key': process.env.NOWPAYMENTS_API_KEY,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        price_amount:    amount_usd,
        price_currency: 'usd',
        pay_currency:   currency.toLowerCase(),
        ipn_callback_url: `${process.env.FRONTEND_URL}/api/wallet/webhook/nowpayments`,
        order_id:       `${req.user.id}-${Date.now()}`,
        order_description: `BetLive deposit - ${req.user.username}`,
      }),
    });

    if (!response.ok) {
      const err = await response.json();
      console.error('NOWPayments error:', err);
      return res.status(502).json({ error: 'Erreur service paiement' });
    }

    const payment = await response.json();

    // Enregistrer la transaction en attente
    await query(`
      INSERT INTO transactions
        (user_id, type, crypto_currency, crypto_amount, crypto_address, status, description)
      VALUES ($1,'deposit_crypto',$2,$3,$4,'pending',$5)
    `, [
      req.user.id,
      currency.toUpperCase(),
      payment.pay_amount,
      payment.pay_address,
      `Dépôt ${currency.toUpperCase()} via NOWPayments`,
    ]);

    res.json({
      paymentId:   payment.payment_id,
      address:     payment.pay_address,
      amount:      payment.pay_amount,
      currency:    payment.pay_currency,
      expiresAt:   payment.expiration_estimate_date,
      coinsToGet:  Math.round(amount_usd * COINS_PER_USDT),
    });
  } catch (err) {
    console.error('Crypto deposit error:', err);
    res.status(500).json({ error: 'Erreur serveur' });
  }
});

// ── POST /wallet/webhook/nowpayments — IPN callback ───────────────────────────
// NOWPayments envoie une notification quand le paiement est confirmé
router.post('/webhook/nowpayments', express.raw({ type: 'application/json' }), async (req, res) => {
  try {
    // Vérifier la signature HMAC
    const signature = req.headers['x-nowpayments-sig'];
    const expected  = crypto
      .createHmac('sha512', process.env.NOWPAYMENTS_IPN_SECRET)
      .update(JSON.stringify(JSON.parse(req.body), Object.keys(JSON.parse(req.body)).sort()))
      .digest('hex');

    if (signature !== expected) {
      console.warn('⚠️  Webhook signature invalide');
      return res.status(401).send('Unauthorized');
    }

    const data = JSON.parse(req.body);
    console.log('💰 NOWPayments IPN:', data.payment_status, data.order_id);

    if (data.payment_status === 'finished' || data.payment_status === 'confirmed') {
      const [userId] = data.order_id.split('-');
      const amountUsd   = parseFloat(data.price_amount);
      const coinsToAdd  = Math.round(amountUsd * COINS_PER_USDT);

      await withTransaction(async (client) => {
        // Vérifier que cette transaction n'a pas déjà été traitée
        const { rows: existing } = await client.query(
          "SELECT id FROM transactions WHERE crypto_tx_hash=$1 AND status='confirmed'",
          [data.payment_id]
        );
        if (existing.length > 0) return; // Déjà traité (idempotence)

        // Créditer les coins
        await client.query(
          'UPDATE users SET coins=coins+$1, eur_balance=eur_balance+$2 WHERE id=$3',
          [coinsToAdd, amountUsd, userId]
        );

        // Confirmer la transaction
        await client.query(`
          UPDATE transactions SET
            status='confirmed', confirmed_at=NOW(),
            amount_coins=$1, amount_eur=$2, crypto_tx_hash=$3
          WHERE user_id=$4 AND crypto_address=$5 AND status='pending'
        `, [coinsToAdd, amountUsd, data.payment_id, userId, data.pay_address]);

        console.log(`✅ Crédité : ${coinsToAdd} coins → user ${userId}`);
      });
    }

    res.status(200).send('OK');
  } catch (err) {
    console.error('Webhook error:', err);
    res.status(500).send('Error');
  }
});

// ── GET /wallet/transactions — Historique des transactions ────────────────────
router.get('/transactions', authenticate, async (req, res) => {
  try {
    const page   = Math.max(1, parseInt(req.query.page) || 1);
    const limit  = Math.min(50, parseInt(req.query.limit) || 20);
    const offset = (page - 1) * limit;

    const { rows } = await query(`
      SELECT id, type, amount_coins, amount_eur, crypto_currency, crypto_amount,
             status, description, created_at, confirmed_at
      FROM transactions
      WHERE user_id=$1
      ORDER BY created_at DESC
      LIMIT $2 OFFSET $3
    `, [req.user.id, limit, offset]);

    res.json(rows);
  } catch (err) {
    res.status(500).json({ error: 'Erreur serveur' });
  }
});

// ── POST /wallet/withdraw/request — Demande de retrait ───────────────────────
router.post('/withdraw/request', authenticate, async (req, res) => {
  try {
    const { currency, address, amount_coins } = req.body;
    const minCoins = parseInt(process.env.MIN_WITHDRAWAL_EUR || 10) * COINS_PER_USDT;

    if (!currency || !address || !amount_coins)
      return res.status(400).json({ error: 'Paramètres manquants' });
    if (amount_coins < minCoins)
      return res.status(400).json({ error: `Retrait minimum : ${minCoins} coins` });

    await withTransaction(async (client) => {
      const { rows } = await client.query(
        'SELECT coins, kyc_status FROM users WHERE id=$1 FOR UPDATE',
        [req.user.id]
      );
      if (!rows[0] || rows[0].coins < amount_coins)
        throw { status: 400, message: 'Solde insuffisant' };
      if (rows[0].kyc_status !== 'approved')
        throw { status: 403, message: 'KYC requis pour les retraits' };

      await client.query('UPDATE users SET coins=coins-$1 WHERE id=$2', [amount_coins, req.user.id]);

      await client.query(`
        INSERT INTO transactions
          (user_id, type, amount_coins, crypto_currency, crypto_address, status, description)
        VALUES ($1,'withdrawal_crypto',$2,$3,$4,'pending','Demande de retrait')
      `, [req.user.id, amount_coins, currency, address]);
    }).catch(err => {
      if (err.status) return res.status(err.status).json({ error: err.message });
      throw err;
    });

    res.json({ message: 'Demande de retrait enregistrée. Traitement sous 24-48h.' });
  } catch (err) {
    console.error('Withdrawal error:', err);
    res.status(500).json({ error: 'Erreur serveur' });
  }
});

module.exports = router;
