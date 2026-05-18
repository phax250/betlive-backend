# 🎯 BetLive — Backend API

## Stack technique
- **Node.js 18+** + Express
- **PostgreSQL 15+** (base de données)
- **Socket.IO** (temps réel WebSocket)
- **JWT** (authentification)
- **NOWPayments** (paiements crypto)

---

## 🚀 Installation rapide

### 1. Cloner et installer
```bash
cd betlive-backend
npm install
```

### 2. Configurer l'environnement
```bash
cp .env.example .env
# Éditez .env avec vos valeurs
```

### 3. Créer la base de données PostgreSQL
```bash
# Localement
createdb betlive_db
npm run db:setup

# Ou avec Railway (recommandé en production)
# Copiez DATABASE_URL depuis Railway et lancez :
psql $DATABASE_URL -f db/schema.sql
```

### 4. Lancer le serveur
```bash
# Développement (avec rechargement auto)
npm run dev

# Production
npm start
```

Le serveur démarre sur `http://localhost:4000`

---

## 📡 API Endpoints

### Auth
| Méthode | Route | Description |
|---------|-------|-------------|
| POST | `/api/auth/register` | Créer un compte |
| POST | `/api/auth/login` | Se connecter |
| POST | `/api/auth/refresh` | Rafraîchir le token |
| POST | `/api/auth/logout` | Se déconnecter |
| GET  | `/api/auth/me` | Profil utilisateur |

### Paris
| Méthode | Route | Description |
|---------|-------|-------------|
| GET  | `/api/bets/round/current` | Round actif + cotes |
| POST | `/api/bets/place` | Placer un pari |
| GET  | `/api/bets/history` | Historique des paris |
| GET  | `/api/bets/stats` | Statistiques joueur |
| GET  | `/api/bets/leaderboard` | Classement mondial |

### Wallet
| Méthode | Route | Description |
|---------|-------|-------------|
| GET  | `/api/wallet/balance` | Solde actuel |
| POST | `/api/wallet/deposit/crypto/create` | Créer adresse dépôt |
| POST | `/api/wallet/webhook/nowpayments` | Webhook IPN |
| GET  | `/api/wallet/transactions` | Historique transactions |
| POST | `/api/wallet/withdraw/request` | Demande retrait |

### Admin (🔒 role=admin requis)
| Méthode | Route | Description |
|---------|-------|-------------|
| GET  | `/api/admin/dashboard` | Vue d'ensemble |
| GET  | `/api/admin/users` | Liste utilisateurs |
| POST | `/api/admin/users/:id/ban` | Bannir |
| POST | `/api/admin/users/:id/credit` | Créditer coins |
| POST | `/api/admin/users/:id/kyc` | Valider KYC |
| GET  | `/api/admin/rounds` | Historique rounds |
| POST | `/api/admin/rounds/:id/cancel` | Annuler round |
| GET  | `/api/admin/withdrawals` | Retraits en attente |
| GET  | `/api/admin/logs` | Journal admin |

---

## 🔌 WebSocket Events

### Serveur → Clients
```javascript
// Round démarré
socket.on('round:start', ({ roundId, roundNumber, profile, odds, duration, betsCloseAt, resolvesAt }) => {})

// Paris fermés
socket.on('round:closing', ({ roundId }) => {})

// Résultat disponible
socket.on('round:result', ({ roundId, result, profile }) => {})

// Round annulé
socket.on('round:cancelled', ({ roundId, reason }) => {})
```

### Clients → Serveur
```javascript
// Rejoindre un round pour recevoir ses updates
socket.emit('join:round', roundId)
```

---

## 🏗️ Hébergement recommandé

### Option 1 : Railway (recommandé pour débuter)
```bash
# 1. Créer un projet sur railway.app
# 2. Ajouter un service PostgreSQL
# 3. Déployer depuis GitHub
# 4. Configurer les variables d'environnement
# Coût : ~$5-20/mois
```

### Option 2 : VPS (DigitalOcean / Hetzner)
```bash
# Ubuntu 22.04
apt update && apt install -y nodejs npm postgresql nginx certbot
# Configurer Nginx comme reverse proxy
# Certbot pour HTTPS
# PM2 pour garder le serveur actif
npm install -g pm2
pm2 start server.js --name betlive
pm2 save && pm2 startup
```

---

## 🔐 Sécurité en production

1. **Changer** tous les secrets dans `.env`
2. **Changer** le mot de passe admin par défaut dans la DB
3. **Activer** HTTPS (obligatoire pour les paiements)
4. **Configurer** un pare-feu (UFW)
5. **Activer** les backups PostgreSQL automatiques
6. **Monitorer** avec Sentry ou Datadog

---

## 🗺️ Roadmap backend

- [ ] Intégration Google Vision AI (détection réelle)
- [ ] Flux HLS caméras publiques
- [ ] Système d'affiliation
- [ ] 2FA (authentification deux facteurs)
- [ ] Emails transactionnels (Mailgun)
- [ ] Dashboard analytics avancé
