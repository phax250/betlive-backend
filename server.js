// server.js — Point d'entrée principal BetLive Backend
require('dotenv').config();
const express    = require('express');
const http       = require('http');
const { Server } = require('socket.io');
const cors       = require('cors');
const helmet     = require('helmet');
const rateLimit  = require('express-rate-limit');

const { pool }         = require('./config/db');
const { startEngine, setSocketIO } = require('./engine/roundEngine');

// ── Routes ────────────────────────────────────────────────────────────────────
const authRoutes   = require('./routes/auth');
const betsRoutes   = require('./routes/bets');
const walletRoutes = require('./routes/wallet');
const adminRoutes  = require('./routes/admin');

const app    = express();
const server = http.createServer(app);

// ── Socket.IO ─────────────────────────────────────────────────────────────────
const io = new Server(server, {
  cors: {
    origin: process.env.FRONTEND_URL || 'http://localhost:3000',
    methods: ['GET', 'POST'],
  },
});

setSocketIO(io);

io.on('connection', (socket) => {
  console.log(`🔌 Nouveau client connecté : ${socket.id}`);

  socket.on('join:round', (roundId) => {
    socket.join(`round:${roundId}`);
  });

  socket.on('disconnect', () => {
    console.log(`🔌 Client déconnecté : ${socket.id}`);
  });
});

// ── Middlewares globaux ───────────────────────────────────────────────────────
app.use(helmet());

app.use(cors({
  origin: process.env.FRONTEND_URL || 'http://localhost:3000',
  credentials: true,
}));

// Rate limiting
const generalLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 min
  max: 200,
  message: { error: 'Trop de requêtes, réessayez dans 15 minutes' },
});
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  message: { error: 'Trop de tentatives de connexion' },
});
const betLimiter = rateLimit({
  windowMs: 60 * 1000, // 1 min
  max: 30,
  message: { error: 'Trop de paris par minute' },
});

app.use(generalLimiter);

// Parse JSON sauf pour le webhook (besoin du raw body)
app.use((req, res, next) => {
  if (req.path === '/api/wallet/webhook/nowpayments') return next();
  express.json({ limit: '1mb' })(req, res, next);
});

// ── Routes API ────────────────────────────────────────────────────────────────
app.use('/api/auth',   authLimiter, authRoutes);
app.use('/api/bets',   betLimiter,  betsRoutes);
app.use('/api/wallet', walletRoutes);
app.use('/api/admin',  adminRoutes);

// ── Health check ──────────────────────────────────────────────────────────────
app.get('/health', async (req, res) => {
  try {
    await pool.query('SELECT 1');
    res.json({
      status: 'ok',
      db: 'connected',
      uptime: process.uptime(),
      timestamp: new Date().toISOString(),
    });
  } catch (err) {
    res.status(503).json({ status: 'error', db: 'disconnected' });
  }
});

// ── 404 ───────────────────────────────────────────────────────────────────────
app.use((req, res) => {
  res.status(404).json({ error: `Route ${req.method} ${req.path} introuvable` });
});

// ── Erreurs globales ──────────────────────────────────────────────────────────
app.use((err, req, res, next) => {
  console.error('💥 Erreur non gérée:', err);
  res.status(500).json({ error: 'Erreur serveur interne' });
});

// ── Démarrage ─────────────────────────────────────────────────────────────────
const PORT = process.env.PORT || 4000;
server.listen(PORT, async () => {
  console.log(`
  ╔══════════════════════════════════════╗
  ║   🎯 BETLIVE Backend v1.0            ║
  ║   Port     : ${PORT}                     ║
  ║   Env      : ${process.env.NODE_ENV || 'development'}              ║
  ║   DB       : ${process.env.DATABASE_URL?.split('@')[1]?.split('/')[0] || 'localhost'} ║
  ╚══════════════════════════════════════╝
  `);

  // Vérifier la connexion DB
  try {
    await pool.query('SELECT NOW()');
    console.log('✅ Base de données connectée');
  } catch (err) {
    console.error('❌ Impossible de se connecter à la base de données:', err.message);
    process.exit(1);
  }

  // Démarrer le moteur de rounds
  await startEngine();
});

// ── Graceful shutdown ─────────────────────────────────────────────────────────
process.on('SIGTERM', async () => {
  console.log('🛑 Arrêt du serveur...');
  server.close(() => {
    pool.end(() => {
      console.log('✅ Serveur arrêté proprement');
      process.exit(0);
    });
  });
});

module.exports = { app, io };
