-- ============================================================
--  BETLIVE — Schéma PostgreSQL complet
-- ============================================================

-- Extensions
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";
CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- ─── UTILISATEURS ────────────────────────────────────────────
CREATE TABLE users (
  id            UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  username      VARCHAR(32)  UNIQUE NOT NULL,
  email         VARCHAR(255) UNIQUE NOT NULL,
  password_hash TEXT         NOT NULL,
  role          VARCHAR(16)  NOT NULL DEFAULT 'player',  -- player | admin
  lang          VARCHAR(8)   NOT NULL DEFAULT 'fr',

  -- Wallet
  coins         BIGINT       NOT NULL DEFAULT 5000,       -- monnaie virtuelle
  eur_balance   NUMERIC(12,2)NOT NULL DEFAULT 0,          -- solde réel

  -- KYC
  kyc_status    VARCHAR(16)  NOT NULL DEFAULT 'none',     -- none | pending | approved | rejected
  kyc_doc_url   TEXT,

  -- Sécurité
  refresh_token TEXT,
  last_login_at TIMESTAMPTZ,
  is_banned     BOOLEAN      NOT NULL DEFAULT false,
  ban_reason    TEXT,

  -- Limites jeu responsable
  daily_bet_limit   BIGINT DEFAULT NULL,   -- NULL = pas de limite
  weekly_bet_limit  BIGINT DEFAULT NULL,
  self_excluded_until TIMESTAMPTZ DEFAULT NULL,

  created_at    TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  updated_at    TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

-- ─── CAMÉRAS ─────────────────────────────────────────────────
CREATE TABLE cameras (
  id          UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  name        VARCHAR(128) NOT NULL,
  location    VARCHAR(128) NOT NULL,
  country     VARCHAR(64)  NOT NULL,
  flag        VARCHAR(8),
  stream_url  TEXT         NOT NULL,   -- URL HLS réelle
  thumb_url   TEXT,
  is_active   BOOLEAN      NOT NULL DEFAULT true,
  timezone    VARCHAR(64)  NOT NULL DEFAULT 'Europe/Paris',
  created_at  TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

-- ─── ROUNDS ──────────────────────────────────────────────────
CREATE TABLE rounds (
  id              UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  camera_id       UUID REFERENCES cameras(id),
  round_number    INTEGER      NOT NULL,

  -- Profil trafic IA
  traffic_profile VARCHAR(64)  NOT NULL,   -- "Rush Soir", "Nuit profonde"…
  traffic_intensity NUMERIC(4,3) NOT NULL, -- 0.0 à 1.0
  duration_seconds INTEGER      NOT NULL,  -- durée du round

  -- États
  status          VARCHAR(16)  NOT NULL DEFAULT 'open',
  -- open | closing | resolving | closed | cancelled

  -- Timing
  started_at      TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  bets_close_at   TIMESTAMPTZ  NOT NULL,
  resolves_at     TIMESTAMPTZ  NOT NULL,
  closed_at       TIMESTAMPTZ,

  -- Résultats IA
  result_vehicle_count  VARCHAR(8),   -- low | mid | high
  result_vehicle_color  VARCHAR(8),   -- black | white | red | other
  result_vehicle_type   VARCHAR(8),   -- car | bike | moto | truck
  result_raw_count      INTEGER,
  result_raw_color      VARCHAR(16),
  result_raw_type       VARCHAR(16),
  result_confidence     NUMERIC(4,3), -- confiance IA 0-1

  -- Finance du round
  total_staked    BIGINT       NOT NULL DEFAULT 0,
  total_paid_out  BIGINT       NOT NULL DEFAULT 0,
  house_profit    BIGINT       NOT NULL DEFAULT 0,

  created_at      TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

-- ─── PARIS ───────────────────────────────────────────────────
CREATE TABLE bets (
  id          UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  user_id     UUID REFERENCES users(id) ON DELETE CASCADE,
  round_id    UUID REFERENCES rounds(id),

  bet_type    VARCHAR(32)  NOT NULL,   -- vehicle_count | vehicle_color | vehicle_type
  bet_option  VARCHAR(16)  NOT NULL,   -- low/mid/high | black/white/red/other | car/bike/moto/truck
  odds        NUMERIC(6,2) NOT NULL,
  stake       BIGINT       NOT NULL,   -- en coins
  potential_win BIGINT     NOT NULL,   -- stake * odds

  -- Résultat
  status      VARCHAR(16)  NOT NULL DEFAULT 'pending',  -- pending | won | lost | cancelled | refunded
  payout      BIGINT       NOT NULL DEFAULT 0,

  placed_at   TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  settled_at  TIMESTAMPTZ
);

-- ─── TRANSACTIONS WALLET ─────────────────────────────────────
CREATE TABLE transactions (
  id              UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  user_id         UUID REFERENCES users(id) ON DELETE CASCADE,

  type            VARCHAR(32) NOT NULL,
  -- deposit_crypto | deposit_eur | withdrawal_crypto | withdrawal_eur
  -- bet_stake | bet_win | bet_refund | bonus | admin_credit

  amount_coins    BIGINT,
  amount_eur      NUMERIC(12,2),

  -- Crypto
  crypto_currency VARCHAR(8),    -- BTC | ETH | USDT | BNB | SOL
  crypto_amount   NUMERIC(18,8),
  crypto_address  TEXT,
  crypto_tx_hash  TEXT,
  crypto_confirmations INTEGER DEFAULT 0,

  -- Référence au pari si applicable
  bet_id          UUID REFERENCES bets(id),
  round_id        UUID REFERENCES rounds(id),

  status          VARCHAR(16) NOT NULL DEFAULT 'pending',
  -- pending | confirmed | failed | cancelled

  description     TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  confirmed_at    TIMESTAMPTZ
);

-- ─── SESSIONS AUTH ───────────────────────────────────────────
CREATE TABLE sessions (
  id            UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  user_id       UUID REFERENCES users(id) ON DELETE CASCADE,
  refresh_token TEXT UNIQUE NOT NULL,
  ip_address    INET,
  user_agent    TEXT,
  expires_at    TIMESTAMPTZ NOT NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ─── CLASSEMENT ──────────────────────────────────────────────
CREATE TABLE leaderboard (
  id              UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  user_id         UUID REFERENCES users(id) ON DELETE CASCADE UNIQUE,
  total_won       BIGINT NOT NULL DEFAULT 0,
  total_staked    BIGINT NOT NULL DEFAULT 0,
  total_bets      INTEGER NOT NULL DEFAULT 0,
  wins            INTEGER NOT NULL DEFAULT 0,
  losses          INTEGER NOT NULL DEFAULT 0,
  win_rate        NUMERIC(5,2) GENERATED ALWAYS AS (
                    CASE WHEN total_bets > 0
                    THEN ROUND(wins::numeric / total_bets * 100, 2)
                    ELSE 0 END
                  ) STORED,
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ─── LOGS ADMIN ──────────────────────────────────────────────
CREATE TABLE admin_logs (
  id          UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  admin_id    UUID REFERENCES users(id),
  action      VARCHAR(64)  NOT NULL,
  target_type VARCHAR(32),   -- user | round | bet | transaction
  target_id   UUID,
  details     JSONB,
  ip_address  INET,
  created_at  TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

-- ─── INDEX PERFORMANCES ──────────────────────────────────────
CREATE INDEX idx_bets_user_id       ON bets(user_id);
CREATE INDEX idx_bets_round_id      ON bets(round_id);
CREATE INDEX idx_bets_status        ON bets(status);
CREATE INDEX idx_rounds_status      ON rounds(status);
CREATE INDEX idx_rounds_camera      ON rounds(camera_id);
CREATE INDEX idx_transactions_user  ON transactions(user_id);
CREATE INDEX idx_transactions_type  ON transactions(type);
CREATE INDEX idx_leaderboard_won    ON leaderboard(total_won DESC);

-- ─── TRIGGERS : updated_at auto ──────────────────────────────
CREATE OR REPLACE FUNCTION update_updated_at()
RETURNS TRIGGER AS $$
BEGIN NEW.updated_at = NOW(); RETURN NEW; END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_users_updated_at
  BEFORE UPDATE ON users
  FOR EACH ROW EXECUTE FUNCTION update_updated_at();

-- ─── TRIGGER : leaderboard auto-update après settlement ──────
CREATE OR REPLACE FUNCTION update_leaderboard_on_bet_settle()
RETURNS TRIGGER AS $$
BEGIN
  IF NEW.status IN ('won','lost') AND OLD.status = 'pending' THEN
    INSERT INTO leaderboard (user_id, total_staked, total_bets, wins, losses, total_won)
    VALUES (
      NEW.user_id,
      NEW.stake,
      1,
      CASE WHEN NEW.status='won' THEN 1 ELSE 0 END,
      CASE WHEN NEW.status='lost' THEN 1 ELSE 0 END,
      CASE WHEN NEW.status='won' THEN NEW.payout ELSE 0 END
    )
    ON CONFLICT (user_id) DO UPDATE SET
      total_staked = leaderboard.total_staked + NEW.stake,
      total_bets   = leaderboard.total_bets + 1,
      wins         = leaderboard.wins + CASE WHEN NEW.status='won' THEN 1 ELSE 0 END,
      losses       = leaderboard.losses + CASE WHEN NEW.status='lost' THEN 1 ELSE 0 END,
      total_won    = leaderboard.total_won + CASE WHEN NEW.status='won' THEN NEW.payout ELSE 0 END,
      updated_at   = NOW();
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_leaderboard_update
  AFTER UPDATE ON bets
  FOR EACH ROW EXECUTE FUNCTION update_leaderboard_on_bet_settle();

-- ─── DONNÉES INITIALES ───────────────────────────────────────
INSERT INTO cameras (name, location, country, flag, stream_url, thumb_url, timezone) VALUES
  ('Rue de Rivoli',    'Paris, France',   'France',    '🇫🇷', 'https://stream1.betlive.live/hls/paris-rivoli.m3u8',    'https://images.unsplash.com/photo-1499856843040-57e7e244d4e1?w=800', 'Europe/Paris'),
  ('Shibuya Crossing', 'Tokyo, Japan',    'Japan',     '🇯🇵', 'https://stream1.betlive.live/hls/tokyo-shibuya.m3u8',   'https://images.unsplash.com/photo-1540959733332-eab4deabeeaf?w=800', 'Asia/Tokyo'),
  ('Times Square',     'New York, USA',   'USA',       '🇺🇸', 'https://stream1.betlive.live/hls/ny-timessquare.m3u8', 'https://images.unsplash.com/photo-1534430480872-3498386e7856?w=800', 'America/New_York');

-- Admin par défaut (mot de passe : changez-le immédiatement !)
INSERT INTO users (username, email, password_hash, role, coins) VALUES
  ('admin', 'admin@betlive.live', crypt('CHANGE_ME_NOW', gen_salt('bf', 12)), 'admin', 999999999);
