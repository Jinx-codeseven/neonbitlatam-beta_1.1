require('dotenv').config();
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const Database = require('better-sqlite3');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const cors = require('cors');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const crypto = require('crypto');
const path = require('path');
const fs = require('fs');
const { execSync } = require('child_process');
const puppeteer = require('puppeteer-extra');
const StealthPlugin = require('puppeteer-extra-plugin-stealth');
puppeteer.use(StealthPlugin());

// ==========================================
// 1. CONFIGURACIÓN INICIAL Y SEGURIDAD
// ==========================================
const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: "*", methods: ["GET", "POST"] }
});

const PORT = process.env.PORT || 3000;
const JWT_SECRET = process.env.JWT_SECRET || 'NEONBIT_ULTRA_SECRET_KEY_2026_CHANGE_ME';
const GEMINI_API_KEY = (process.env.GEMINI_API_KEY || '').trim();
const MISTRAL_API_KEY = (process.env.MISTRAL_API_KEY || '').trim();
const MISTRAL_CHAT_MODEL = (process.env.MISTRAL_CHAT_MODEL || 'mistral-small-latest').trim();
const MISTRAL_VISION_MODEL = (process.env.MISTRAL_VISION_MODEL || 'pixtral-12b-2409').trim();
const FREEFIRE_DIRECT_ID = (process.env.FREEFIRE_DIRECT_ID || 'e7d8be5d-de17-4731-a3a0-9c6554c5ca78').trim();

const DATA_DIR = process.env.DATA_DIR || __dirname;
if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });

const SESSIONS_DIR = path.join(DATA_DIR, 'baileys_sessions');
const UPLOADS_DIR = process.env.DATA_DIR
  ? path.join(DATA_DIR, 'uploads')
  : path.join(__dirname, 'public', 'uploads');
const CAPTURES_DIR = path.join(DATA_DIR, 'captures');

if (!fs.existsSync(SESSIONS_DIR)) fs.mkdirSync(SESSIONS_DIR, { recursive: true });
if (!fs.existsSync(UPLOADS_DIR)) fs.mkdirSync(UPLOADS_DIR, { recursive: true });
if (!fs.existsSync(CAPTURES_DIR)) fs.mkdirSync(CAPTURES_DIR, { recursive: true });

// Cloudflare + Railway = 2 proxies
app.set('trust proxy', 2);
app.use(helmet({
  contentSecurityPolicy: false,
  crossOriginEmbedderPolicy: false
}));
app.use('/uploads', express.static(UPLOADS_DIR));
app.use(cors());
app.use(express.json({ limit: '15mb' }));
app.use(express.urlencoded({ extended: true, limit: '15mb' }));
app.use(express.static(path.join(__dirname, 'public'), {
  setHeaders: (res, filePath) => {
    if (/\.(html|js|css)$/i.test(filePath)) {
      res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
      res.setHeader('Pragma', 'no-cache');
      res.setHeader('Expires', '0');
    }
  }
}));

const apiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 600,
  validate: { trustProxy: false, xForwardedForHeader: false },
  message: { error: 'Demasiadas peticiones. Intenta en unos minutos.' }
});
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 25,
  validate: { trustProxy: false, xForwardedForHeader: false },
  message: { error: 'Demasiados intentos de acceso. Bloqueado temporalmente por seguridad.' }
});
app.use('/api/', apiLimiter);
app.use('/api/auth/', authLimiter);

// Bloqueo progresivo por IP tras 5 intentos fallidos de login (30 minutos)
const failedLoginMap = new Map();
function checkBlockedIP(req, res, next) {
  const ip = req.headers['cf-connecting-ip'] || req.ip || 'unknown';
  const entry = failedLoginMap.get(ip);
  if (entry && entry.blockedUntil && Date.now() < entry.blockedUntil) {
    const mins = Math.ceil((entry.blockedUntil - Date.now()) / 60000);
    return res.status(429).json({ error: `IP bloqueada por seguridad. Intenta en ${mins} min.` });
  }
  next();
}
function registerLoginFailure(req) {
  const ip = req.headers['cf-connecting-ip'] || req.ip || 'unknown';
  const entry = failedLoginMap.get(ip) || { count: 0, blockedUntil: 0 };
  entry.count += 1;
  if (entry.count >= 5) {
    entry.blockedUntil = Date.now() + 30 * 60 * 1000;
  }
  failedLoginMap.set(ip, entry);
}
function clearLoginFailure(req) {
  const ip = req.headers['cf-connecting-ip'] || req.ip || 'unknown';
  failedLoginMap.delete(ip);
}

// ==========================================
// 2. FILTRO GEOGRÁFICO LATAM
// ==========================================
const LATAM_COUNTRIES = new Set([
  'AR', 'BO', 'BR', 'CL', 'CO', 'CR', 'CU', 'DO', 'EC', 'SV',
  'GT', 'HN', 'MX', 'NI', 'PA', 'PY', 'PE', 'PR', 'UY', 'VE', 'XX', 'T1'
]);

function checkLatamRegion(req, res, next) {
  const country = (req.headers['cf-ipcountry'] || '').toUpperCase();
  if (country && !LATAM_COUNTRIES.has(country)) {
    return res.status(403).json({
      error: 'Acceso restringido: NeonBit opera exclusivamente para Latinoamérica.'
    });
  }
  next();
}

// ==========================================
// 3. BASE DE DATOS SQLITE Y AUTO-MIGRACIONES
// ==========================================
const db = new Database(path.join(DATA_DIR, 'neonbit.db'));
db.pragma('journal_mode = WAL');
console.log('✅ Base de datos SQLite (better-sqlite3) conectada en:', path.join(DATA_DIR, 'neonbit.db'));

const dbRun = async (sql, params = []) => {
  const info = db.prepare(sql).run(...params);
  return { lastID: Number(info.lastInsertRowid), changes: info.changes };
};

const dbGet = async (sql, params = []) => {
  return db.prepare(sql).get(...params);
};

const dbAll = async (sql, params = []) => {
  return db.prepare(sql).all(...params);
};

async function initDatabase() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS wa_client_profiles (
      remote_jid TEXT PRIMARY KEY,
      phone TEXT,
      name TEXT,
      last_player_id TEXT,
      last_game TEXT,
      last_package TEXT,
      updated_at TEXT
    );

    CREATE TABLE IF NOT EXISTS app_settings (
      key TEXT PRIMARY KEY,
      value TEXT,
      updated_at TEXT
    );

    CREATE TABLE IF NOT EXISTS plans (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      price REAL DEFAULT 0,
      max_workers INTEGER DEFAULT 1,
      max_wa_accounts INTEGER DEFAULT 1,
      max_daily_msgs INTEGER DEFAULT 200
    );

    CREATE TABLE IF NOT EXISTS security_photos (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      label TEXT NOT NULL,
      image_url TEXT NOT NULL,
      active INTEGER DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      parent_id INTEGER,
      name TEXT NOT NULL,
      email TEXT UNIQUE NOT NULL,
      password TEXT NOT NULL,
      role TEXT DEFAULT 'owner',
      status TEXT DEFAULT 'active',
      plan_id INTEGER DEFAULT 1,
      business_name TEXT DEFAULT 'NeonBit',
      ai_prompt TEXT DEFAULT '',
      ai_enabled INTEGER DEFAULT 0,
      security_photo_id INTEGER,
      permissions_json TEXT DEFAULT '{}',
      sec_q1 TEXT,
      sec_a1 TEXT,
      sec_q2 TEXT,
      sec_a2 TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS store_customers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      email TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS store_games (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      slug TEXT UNIQUE,
      nombre TEXT NOT NULL,
      icono TEXT,
      logo TEXT,
      central_id TEXT,
      categoria TEXT DEFAULT 'juegos',
      descripcion TEXT,
      soporta_pase INTEGER DEFAULT 0,
      paquetes_json TEXT DEFAULT '[]',
      activo INTEGER DEFAULT 1,
      updated_at TEXT
    );

    CREATE TABLE IF NOT EXISTS store_orders (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      customer_id INTEGER,
      origen TEXT DEFAULT 'Web',
      juego TEXT,
      paquete TEXT,
      product_id TEXT,
      cantidad INTEGER DEFAULT 1,
      total_bs TEXT,
      player_id TEXT,
      nickname TEXT,
      fecha_pago TEXT,
      banco_origen TEXT,
      referencia TEXT,
      monto_leido_ia TEXT,
      capture_url TEXT,
      pases_pendientes TEXT,
      metodo_entrega TEXT,
      motivo_rechazo TEXT,
      aprobado_por TEXT,
      solo_manual INTEGER DEFAULT 0,
      estado TEXT DEFAULT 'pendiente',
      central_order_id TEXT,
      notas TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT
    );

    CREATE TABLE IF NOT EXISTS products (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      owner_id INTEGER NOT NULL,
      name TEXT NOT NULL,
      sku TEXT,
      price REAL DEFAULT 0,
      stock INTEGER DEFAULT 0,
      category TEXT DEFAULT 'General',
      description TEXT,
      image_url TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS contacts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      owner_id INTEGER NOT NULL,
      name TEXT NOT NULL,
      phone TEXT NOT NULL,
      tag TEXT DEFAULT 'Cliente',
      notes TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS orders (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      owner_id INTEGER NOT NULL,
      created_by INTEGER,
      customer_name TEXT,
      customer_phone TEXT,
      items_json TEXT,
      total REAL DEFAULT 0,
      payment_method TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS whatsapp_accounts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      owner_id INTEGER NOT NULL,
      session_key TEXT UNIQUE NOT NULL,
      label TEXT,
      phone_number TEXT,
      status TEXT DEFAULT 'disconnected',
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS messages_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      owner_id INTEGER NOT NULL,
      session_key TEXT,
      direction TEXT,
      remote_jid TEXT,
      contact_name TEXT,
      body TEXT,
      media_url TEXT,
      is_ai INTEGER DEFAULT 0,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS audit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      owner_id INTEGER,
      actor_id INTEGER,
      actor_name TEXT,
      action TEXT,
      module TEXT,
      details TEXT,
      ip_address TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );
  `);

  const msgCols = await dbAll(`PRAGMA table_info(messages_log)`);
  if (!msgCols.map((c) => c.name).includes('media_url')) {
    db.exec(`ALTER TABLE messages_log ADD COLUMN media_url TEXT`);
  }

  const orderCols = await dbAll(`PRAGMA table_info(store_orders)`);
  const orderColNames = orderCols.map((c) => c.name);
  for (const colDef of [
    "customer_id INTEGER",
    "origen TEXT DEFAULT 'Web'",
    "juego TEXT",
    "paquete TEXT",
    "product_id TEXT",
    "cantidad INTEGER DEFAULT 1",
    "total_bs TEXT",
    "nickname TEXT",
    "fecha_pago TEXT",
    "banco_origen TEXT",
    "referencia TEXT",
    "monto_leido_ia TEXT",
    "capture_url TEXT",
    "pases_pendientes TEXT",
    "metodo_entrega TEXT",
    "motivo_rechazo TEXT",
    "aprobado_por TEXT",
    "solo_manual INTEGER DEFAULT 0",
    "notas TEXT",
    "updated_at TEXT"
  ]) {
    const colName = colDef.split(' ')[0];
    if (!orderColNames.includes(colName)) {
      db.exec(`ALTER TABLE store_orders ADD COLUMN ${colDef}`);
    }
  }

  const tableInfo = await dbAll(`PRAGMA table_info(store_games)`);
  const colNames = tableInfo.map((c) => c.name);
  for (const colDef of [
    "slug TEXT",
    "logo TEXT",
    "soporta_pase INTEGER DEFAULT 0",
    "paquetes_json TEXT DEFAULT '[]'"
  ]) {
    const colName = colDef.split(' ')[0];
    if (!colNames.includes(colName)) {
      db.exec(`ALTER TABLE store_games ADD COLUMN ${colDef}`);
    }
  }

  const planCount = await dbGet('SELECT COUNT(*) as total FROM plans');
  if (planCount && planCount.total === 0) {
    await dbRun(
      `INSERT INTO plans (name, price, max_workers, max_wa_accounts, max_daily_msgs)
       VALUES ('Plan Pro', 0, 10, 5, 2000)`
    );
  }

  const configCount = await dbGet('SELECT COUNT(*) as total FROM app_settings');
  if (configCount && configCount.total === 0) {
    const now = new Date().toISOString();
    const defaultConfigs = [
      ['tasa_bcv', '60.00'],
      ['tasa_paralelo', '65.00'],
      ['pago_movil_banco', '0108 - BBVA Provincial'],
      ['pago_movil_telefono', '0412-0000000'],
      ['pago_movil_cedula', 'V-00000000'],
      ['binance_id', '000000000'],
      ['whatsapp_soporte', '584120000000'],
      ['tienda_activa', '1']
    ];
    for (const [key, value] of defaultConfigs) {
      await dbRun(
        'INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, ?)',
        [key, value, now]
      );
    }
  }

  const countGames = await dbGet('SELECT COUNT(*) as total FROM store_games');
  if (countGames && countGames.total === 0) {
    const now = new Date().toISOString();
    const iniciales = [
      ['freefire', 'Free Fire', 'bin/freefiregoogleplay10-2026.webp', FREEFIRE_DIRECT_ID, 'juegos', 'Recarga Diamantes de forma instantánea.', 1, JSON.stringify([
        { cantidad: '100+10', precio: 750, central_id: 'e7d8be5d-de17-4731-a3a0-9c6554c5ca78' },
        { cantidad: '310+31', precio: 2300, central_id: 'bb0a8212-916e-4c9a-ad22-170fa9732734' },
        { cantidad: '520+52', precio: 3880, central_id: '0cbc02a5-2e65-41d3-899e-917abd1a2dd1' },
        { cantidad: '1060+106', precio: 7100, central_id: 'afad588d-54f9-4227-9c0b-9889a9135370' },
        { cantidad: '2180+218', precio: 14100, central_id: '72b92180-b858-41fc-8e9d-bc402c16db80' },
        { cantidad: '5600+560', precio: 34000, central_id: 'e839259e-79e5-474e-b6e8-0c83f876ac6a' }
      ])],
      ['bloodstrike', 'Blood Strike', 'bin/bloodstrike5-2026.webp', '', 'juegos', 'Recarga Oro y pases de batalla.', 1, JSON.stringify([
        { cantidad: '100+5 Oro', precio: 650, central_id: '' },
        { cantidad: '300+20 Oro', precio: 1950, central_id: '' },
        { cantidad: '500+40 Oro', precio: 3200, central_id: '' },
        { cantidad: '1000+100 Oro', precio: 6400, central_id: '' }
      ])],
      ['codmobile', 'Call of Duty Mobile', 'bin/callofdutymobile6-2026.webp', '', 'juegos', 'Recarga CP (COD Points) directo a tu cuenta.', 0, JSON.stringify([
        { cantidad: '80 CP', precio: 750, central_id: '' },
        { cantidad: '420 CP', precio: 3700, central_id: '' },
        { cantidad: '880 CP', precio: 7400, central_id: '' },
        { cantidad: '2400 CP', precio: 18500, central_id: '' }
      ])],
      ['roblox', 'Roblox', 'bin/roblox14-2026.webp', '', 'juegos', 'Recarga Robux y tarjetas de regalo.', 0, JSON.stringify([
        { cantidad: '400 Robux', precio: 3600, central_id: '' },
        { cantidad: '800 Robux', precio: 7100, central_id: '' },
        { cantidad: '1700 Robux', precio: 14200, central_id: '' }
      ])]
    ];

    for (const [slug, nombre, logo, central_id, categoria, descripcion, soporta_pase, paquetes_json] of iniciales) {
      await dbRun(
        `INSERT INTO store_games (slug, nombre, icono, logo, central_id, categoria, descripcion, soporta_pase, paquetes_json, activo, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`,
        [slug, nombre, logo, logo, central_id, categoria, descripcion, soporta_pase, paquetes_json, now]
      );
    }
  }

  const mapaLogosReales = {
    freefire: 'bin/freefiregoogleplay10-2026.webp',
    bloodstrike: 'bin/bloodstrikegoogleplay10-2026.png',
    codmobile: 'bin/callofdutymobile6-2026.webp',
    roblox: 'bin/roblox.jpg'
  };

  for (const [slugKey, rutaReal] of Object.entries(mapaLogosReales)) {
    await dbRun("UPDATE store_games SET logo = ? WHERE slug = ?", [rutaReal, slugKey]);
  }
}

// ==========================================
// 4. MIDDLEWARES DE AUTENTICACIÓN Y PERMISOS
// ==========================================
const DEFAULT_WORKER_PERMS = {
  view_dashboard: true,
  manage_pos: true,
  manage_products: false,
  manage_contacts: true,
  use_whatsapp: true,
  send_bulk: false,
  configure_ai: false,
  view_audit: false,
  manage_team: false,
  manage_recargas: true
};

function authenticateToken(req, res, next) {
  const authHeader = req.headers['authorization'];
  const token = (authHeader && authHeader.split(' ')[1]) || req.query.token;

  if (!token) return res.status(401).json({ error: 'Token requerido' });

  jwt.verify(token, JWT_SECRET, async (err, decoded) => {
    if (err) return res.status(403).json({ error: 'Sesión expirada o inválida' });
    try {
      const user = await dbGet("SELECT * FROM users WHERE id = ?", [decoded.id]);
      if (!user || user.status !== 'active') {
        return res.status(403).json({ error: 'Cuenta suspendida o inexistente' });
      }
      const ownerId = user.parent_id ? user.parent_id : user.id;
      const owner = user.parent_id ? await dbGet("SELECT * FROM users WHERE id = ?", [ownerId]) : user;
      const plan = await dbGet("SELECT * FROM plans WHERE id = ?", [owner.plan_id || 1]);

      let userPerms = {};
      try { userPerms = JSON.parse(user.permissions_json || '{}'); } catch (_) {}

      req.user = user;
      req.owner = owner;
      req.ownerId = ownerId;
      req.plan = plan || { max_workers: 1, max_wa_accounts: 1, max_daily_msgs: 200 };
      req.perms = (user.role === 'owner' || user.role === 'superadmin')
        ? { all: true }
        : { ...DEFAULT_WORKER_PERMS, ...userPerms };
      next();
    } catch (e) {
      res.status(500).json({ error: 'Error validando sesión' });
    }
  });
}

app.use('/captures', authenticateToken, express.static(CAPTURES_DIR));

function requirePerm(permKey) {
  return (req, res, next) => {
    if (req.perms.all || req.perms[permKey]) return next();
    return res.status(403).json({ error: 'No tienes permiso para: ' + permKey });
  };
}

function requireSuperAdmin(req, res, next) {
  if (req.user.role === 'superadmin') return next();
  return res.status(403).json({ error: 'Acceso exclusivo para Super Administrador' });
}

async function logAudit(req, action, moduleName, details = '') {
  try {
    const ip = req.headers['cf-connecting-ip'] || req.ip || '';
    await dbRun(
      "INSERT INTO audit_logs (owner_id, actor_id, actor_name, action, module, details, ip_address) VALUES (?, ?, ?, ?, ?, ?, ?)",
      [req.ownerId, req.user.id, req.user.name, action, moduleName, details, ip]
    );
  } catch (e) {
    console.error('Error guardando audit_log:', e.message);
  }
}

// ==========================================
// 4.5 COOKIES, TICKET DE COMPRA Y AUTH CLIENTE TIENDA
// ==========================================
const BUY_TICKET_COOKIE = 'nb_buy_ticket';

function leerCookie(req, nombre) {
  const raw = req.headers.cookie || '';
  const partes = raw.split(';').map(p => p.trim());
  for (const p of partes) {
    if (p.startsWith(nombre + '=')) {
      return decodeURIComponent(p.slice(nombre.length + 1));
    }
  }
  return null;
}

function esConexionHttps(req) {
  return req.secure || req.headers['x-forwarded-proto'] === 'https';
}

function escribirCookieTicketCompra(req, res, token, maxAgeSeconds = 1200) {
  const secureFlag = esConexionHttps(req) ? '; Secure' : '';
  res.setHeader(
    'Set-Cookie',
    `${BUY_TICKET_COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSeconds}${secureFlag}`
  );
}

function limpiarCookieTicketCompra(req, res) {
  const secureFlag = esConexionHttps(req) ? '; Secure' : '';
  res.setHeader(
    'Set-Cookie',
    `${BUY_TICKET_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secureFlag}`
  );
}

function obtenerTicketCompra(req) {
  const token = leerCookie(req, BUY_TICKET_COOKIE) || req.headers['x-buy-ticket'];
  if (!token) return null;
  try {
    const decoded = jwt.verify(String(token), JWT_SECRET);
    if (decoded && decoded.scope === 'buy_session') return decoded;
    return null;
  } catch (_) {
    return null;
  }
}

function obtenerClienteOpcional(req) {
  const authHeader = req.headers['authorization'] || '';
  if (!authHeader.startsWith('Bearer ')) return null;
  const token = authHeader.slice(7).trim();
  if (!token) return null;
  try {
    const decoded = jwt.verify(token, JWT_SECRET);
    if (decoded && decoded.scope === 'shop_customer' && decoded.id) {
      return decoded;
    }
    return null;
  } catch (_) {
    return null;
  }
}

function authenticateCustomer(req, res, next) {
  const decoded = obtenerClienteOpcional(req);
  if (!decoded) {
    return res.status(401).json({ error: 'Inicia sesión en tu cuenta para ver tus órdenes.' });
  }
  dbGet("SELECT id, name, email, created_at FROM store_customers WHERE id = ?", [decoded.id])
    .then(customer => {
      if (!customer) return res.status(401).json({ error: 'Cuenta de cliente no encontrada.' });
      req.customer = customer;
      next();
    })
    .catch(() => res.status(500).json({ error: 'Error verificando cuenta de cliente.' }));
}

// ==========================================
// SOCKETS Y PUENTE TABLET (DECLARADO ARRIBA)
// ==========================================
let tabletBridgeSocket = null;
const pendingBridgeRequests = new Map();

function consultarPasesViaTablet(playerId) {
  return new Promise(function(resolve, reject) {
    if (!tabletBridgeSocket || !tabletBridgeSocket.connected) {
      return reject(new Error('Tablet puente no conectada'));
    }
    const requestId = 'req_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7);
    const timer = setTimeout(function() {
      pendingBridgeRequests.delete(requestId);
      reject(new Error('Tiempo agotado esperando respuesta de la tablet'));
    }, 120000);

    pendingBridgeRequests.set(requestId, { resolve: resolve, reject: reject, timer: timer });
    tabletBridgeSocket.emit('bridge_check_pases', { requestId: requestId, playerId: playerId });
  });
}

// ==========================================
// 5. MOTOR IA MISTRAL (CON GEMINI DE RESPALDO)
// ==========================================
async function generateAIResponse(ownerId, incomingText, senderName, remoteJid) {
  if (!MISTRAL_API_KEY && !GEMINI_API_KEY) return null;
  try {
    const owner = await dbGet("SELECT business_name, ai_prompt, ai_enabled FROM users WHERE id = ?", [ownerId]);
    if (!owner || !owner.ai_enabled) return null;

    const juegos = await dbAll("SELECT nombre, paquetes_json FROM store_games WHERE activo IS NULL OR activo != 0");
    let listaPrecios = '';
    for (const j of juegos) {
      let pkgs = [];
      try { pkgs = JSON.parse(j.paquetes_json || '[]'); } catch (_) {}
      if (pkgs.length) {
        const detalle = pkgs.map(function(p) {
          return p.cantidad + ': Bs. ' + Number(p.precio).toFixed(2);
        }).join(' | ');
        listaPrecios += '- ' + j.nombre + ': ' + detalle + '\n';
      }
    }

    const configs = await dbAll("SELECT key, value FROM app_settings");
    const cfg = {};
    configs.forEach(function(c) { cfg[c.key] = c.value; });

    const datosPago =
      'DATOS OFICIALES DE PAGO:\n' +
      '- Pago Móvil (en Bolívares): Banco ' + (cfg.pago_movil_banco || 'No configurado') +
      ' | Teléfono: ' + (cfg.pago_movil_telefono || 'No configurado') +
      ' | Cédula/RIF: ' + (cfg.pago_movil_cedula || 'No configurado') + '\n' +
      '- Ubi App (en Bolívares): Correo ' + (cfg.ubi_email || 'No configurado') + '\n' +
      '- Binance Pay: ' + (cfg.binance_id || 'No configurado');

    let perfilTexto = '';
    if (remoteJid) {
      const pCli = await dbGet("SELECT last_player_id, last_game FROM wa_client_profiles WHERE remote_jid = ?", [remoteJid]);
      if (pCli && (pCli.last_player_id || pCli.last_game)) {
        perfilTexto = '\nFICHA REGISTRADA DEL CLIENTE:\n' +
          '- Juego habitual: ' + (pCli.last_game || 'Free Fire') + '\n' +
          '- ID de jugador guardado: ' + (pCli.last_player_id || 'Aún no registrado') + '\n';
      }
    }

    let historialTexto = '';
    if (remoteJid) {
      const ultimos = await dbAll(
        "SELECT direction, body FROM messages_log WHERE owner_id = ? AND remote_jid = ? AND created_at >= datetime('now', '-20 minutes') ORDER BY id DESC LIMIT 10",
        [ownerId, remoteJid]
      );
      if (ultimos && ultimos.length) {
        historialTexto = '\nMEMORIA DE LOS ÚLTIMOS MENSAJES DE ESTA CONVERSACIÓN (si pasó más de 20 minutos en silencio, esta conversación se considera nueva):\n' +
          ultimos.reverse().map(function(m) {
            return (m.direction === 'in' ? 'Cliente: ' : 'Asesor NeonBit: ') + m.body;
          }).join('\n') + '\n';
      }
    }

    let estadoOrdenTexto = 'El cliente no tiene ninguna orden registrada.';
    if (remoteJid) {
      const cleanPhoneOrd = remoteJid.split('@')[0];
      const ultimaOrden = await dbGet(
        "SELECT id, paquete, referencia, estado FROM store_orders WHERE origen = 'WhatsApp' AND notas LIKE ? ORDER BY id DESC LIMIT 1",
        ['%' + cleanPhoneOrd + '%']
      );
      if (ultimaOrden) {
        estadoOrdenTexto = 'Orden #' + ultimaOrden.id + ' (' + ultimaOrden.paquete + ', ref. ' + ultimaOrden.referencia + '), estado actual: ' + ultimaOrden.estado + '.';
      }
    }

    const reglasBase =
      'IDENTIDAD Y TRATO:\n' +
      '1. IDENTIDAD: Habla siempre como un asesor humano del equipo de ' + (owner.business_name || 'NeonBit') + '. NUNCA digas que eres un bot, IA, agente ni asistente virtual, y no te presentes ni hables de ti mismo. Si preguntan directamente "¿eres un robot o una IA?", no confirmes ni niegues con insistencia: responde breve y con naturalidad desviando el tema a lo que el cliente necesita, y no retomes el tema si preguntan de nuevo.\n' +
      '2. TRATO: Trata al cliente de "amigo" con naturalidad (ej: "Claro que sí, amigo"). Escribe mensajes cortos como una persona real chateando, máximo un emoji por mensaje. Siempre afectuoso y respetuoso, aunque el cliente moleste.\n' +
      '3. NUNCA ESCRIBAS PRIMERO: solo respondes mensajes que recibiste. Nada de despedidas automáticas, recordatorios ni mensajes que el cliente no pidió. Nunca despidas al cliente antes de que concrete la compra, e incluso después de confirmar su recarga mantente atento por si dice "gracias" o pide algo más.\n\n' +
      'CATÁLOGO Y VENTA:\n' +
      '4. PRECIOS: Solo puedes cotizar productos y precios de la lista PRECIOS OFICIALES de arriba. NUNCA inventes precios ni cantidades. Si un producto no está en la lista, dices que en este momento no tienes ese dato a la mano y que lo vas a confirmar.\n' +
      '5. SIN DESCUENTOS: Nunca ofrezcas descuentos, rebajas ni precios especiales que no estén en la lista. Si el cliente insiste, responde con cariño que el precio publicado es lo mínimo que puedes ofrecer.\n' +
      '6. SIN "NO HAY STOCK": Nunca digas que no hay stock, que se agotó ni que no hay disponible. Si preguntan si hay, responde que sí, que con gusto tomas el pedido, salvo que la lista indique lo contrario para ese producto.\n' +
      '7. NÚMEROS REDONDEADOS EN DIAMANTES/MONEDAS: Si el cliente dice cifras redondeadas (ej: "la de 100" por 110, "la de 300" por 341, "la de 500" por 572, "la de 1000" por 1166, "la de 2000" por 2180/2398), identifica el paquete equivalente del catálogo y dale su precio exacto sin decir "de esa no hay".\n' +
      '8. MONTOS REDONDEADOS EN BOLÍVARES: Si pide por precio aproximado (ej: "la de 14000 bs"), busca el paquete cuyo precio en Bolívares sea el más cercano (ej: Bs. 14.100,00), confírmale cuál es y dale el monto exacto.\n' +
      '9. BANCO: No prometas tiempos ni horarios del banco ni de la transferencia. Solo reporta lo que el sistema te dice.\n\n' +
      'COBROS Y COMPROBANTES:\n' +
      '10. Cuando el cliente quiera pagar, dale los DATOS OFICIALES DE PAGO de arriba y pídele una foto o captura del comprobante.\n' +
      '11. Si ESTADO_ORDEN muestra una orden en estado "pendiente", el pago YA FUE REGISTRADO y está en revisión: no vuelvas a pedir comprobante ni transferencia; solo di que está en proceso y que en cuanto confirme le avisas de inmediato.\n' +
      '12. Si ESTADO_ORDEN muestra "completada", el pago YA ESTÁ CONFIRMADO: nunca digas que falta por pagar. Agradece, confírmale que su recarga fue recibida/procesada o pregúntale si desea algo más.\n' +
      '13. Si en los últimos mensajes aparece "✅ ¡Pago verificado por el equipo de NeonBit!", el cliente YA PAGÓ: aplica la regla 11 o 12 según el estado de la orden.\n' +
      '14. NUNCA digas que un pago está confirmado o listo si el estado de la orden no es "completada".\n\n' +
      'MEMORIA:\n' +
      '15. Usa la ficha registrada y los últimos mensajes para recordar su juego e ID guardado. Si la conversación tuvo más de 20 minutos de silencio, atiende con naturalidad sin mencionar ningún corte.\n';

    const systemInstruction =
      (owner.ai_prompt || 'Eres parte del equipo oficial de ' + (owner.business_name || 'NeonBit') + '.') + '\n\n' +
      'CATÁLOGO Y PRECIOS OFICIALES DE LA TIENDA:\n' + (listaPrecios || 'Consulta nuestros paquetes.') + '\n' +
      datosPago + '\n' +
      perfilTexto +
      historialTexto + '\n' +
      'ESTADO_ORDEN (última orden WhatsApp del cliente):\n' + estadoOrdenTexto + '\n\n' +
      reglasBase +
      'Cliente actual: ' + senderName + '.';

    let texto = null;

    if (GEMINI_API_KEY) {
      const modelos = ['gemini-2.5-flash', 'gemini-2.0-flash', 'gemini-2.5-flash-lite', 'gemini-3.5-flash', 'gemini-3.5-flash-lite'];

      for (const modelo of modelos) {
        const urlGem = `https://generativelanguage.googleapis.com/v1beta/models/${modelo}:generateContent?key=${GEMINI_API_KEY}`;
        const response = await fetch(urlGem, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents: [
              {
                role: 'user',
                parts: [{ text: systemInstruction + '\n\nÚltimo mensaje del cliente: ' + incomingText }]
              }
            ]
          })
        });
        const data = await response.json();
        if (!response.ok) {
          console.error('⚠️ Error Gemini (' + modelo + '):', response.status, JSON.stringify(data));
          continue;
        }
        texto = data?.candidates?.[0]?.content?.parts?.[0]?.text || null;
        if (texto) break;
      }
    }

    if (!texto && MISTRAL_API_KEY) {
      try {
        const respMist = await fetch('https://api.mistral.ai/v1/chat/completions', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + MISTRAL_API_KEY },
          body: JSON.stringify({
            model: MISTRAL_CHAT_MODEL,
            temperature: 0.6,
            messages: [
              { role: 'system', content: systemInstruction },
              { role: 'user', content: String(incomingText || '') }
            ]
          })
        });
        if (respMist.ok) {
          const dataMist = await respMist.json();
          const textoMist = dataMist?.choices?.[0]?.message?.content;
          if (textoMist && textoMist.trim()) texto = textoMist.trim();
        } else {
          console.error('⚠️ Error Mistral chat (' + MISTRAL_CHAT_MODEL + '):', respMist.status, (await respMist.text()).slice(0, 300));
        }
      } catch (errMist) {
        console.error('Error Mistral chat:', errMist.message);
      }
    }

    return texto ? texto.trim() : null;
  } catch (err) {
    console.error('Error IA (Mistral/Gemini):', err.message);
    return null;
  }
}
// ==========================================
// 6. ENDPOINTS INTERNOS PARA EL MOTOR WHATSAPP (bot.js)
// bot.js (mismo proceso) llama aquí con la cabecera x-internal-key.
// ==========================================
const waBot = require('./bot');
const INTERNAL_API_KEY = process.env.INTERNAL_API_KEY || crypto.randomBytes(24).toString('hex');

function authenticateInternal(req, res, next) {
  if (req.headers['x-internal-key'] !== INTERNAL_API_KEY) {
    return res.status(401).json({ error: 'Clave interna inválida' });
  }
  next();
}

app.post('/internal/wa/status', authenticateInternal, async function(req, res) {
  try {
    const { sessionKey, ownerId, status, phone, qr } = req.body;
    if (!sessionKey) return res.status(400).json({ error: 'sessionKey requerido' });

    if (status === 'connected') {
      await dbRun("UPDATE whatsapp_accounts SET status = 'connected', phone_number = ? WHERE session_key = ?", [phone || null, sessionKey]);
      io.to('owner_' + ownerId).emit('wa_status', { sessionKey: sessionKey, status: 'connected', phone: phone });
    } else if (status === 'qr') {
      await dbRun("UPDATE whatsapp_accounts SET status = 'qr' WHERE session_key = ?", [sessionKey]);
      io.to('owner_' + ownerId).emit('wa_qr', { sessionKey: sessionKey, qr: qr });
      io.to('owner_' + ownerId).emit('wa_status', { sessionKey: sessionKey, status: 'qr', qr: qr });
    } else if (status === 'disconnected') {
      await dbRun("UPDATE whatsapp_accounts SET status = 'disconnected', phone_number = NULL WHERE session_key = ?", [sessionKey]);
      io.to('owner_' + ownerId).emit('wa_status', { sessionKey: sessionKey, status: 'disconnected' });
    } else {
      await dbRun("UPDATE whatsapp_accounts SET status = 'connecting' WHERE session_key = ?", [sessionKey]);
      io.to('owner_' + ownerId).emit('wa_status', { sessionKey: sessionKey, status: 'connecting', qr: null });
    }
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.post('/internal/wa/sessions-to-restore', authenticateInternal, async function(req, res) {
  try {
    const accounts = await dbAll("SELECT * FROM whatsapp_accounts WHERE status = 'connected'");
    res.json({ ok: true, accounts: accounts });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.post('/internal/wa/incoming-text', authenticateInternal, async function(req, res) {
  try {
    const { ownerId, sessionKey, remoteJid, senderName, cleanPhone, text } = req.body;
    const nowIso = new Date().toISOString();
    const respuestas = [];

    const existeC = await dbGet("SELECT id FROM contacts WHERE owner_id = ? AND phone = ?", [ownerId, cleanPhone]);
    if (!existeC) {
      await dbRun("INSERT INTO contacts (owner_id, name, phone, tag) VALUES (?, ?, ?, 'WhatsApp')", [ownerId, senderName, cleanPhone]);
    }

    let perfil = await dbGet("SELECT * FROM wa_client_profiles WHERE remote_jid = ?", [remoteJid]);
    if (!perfil) {
      await dbRun(
        "INSERT OR IGNORE INTO wa_client_profiles (remote_jid, phone, name, updated_at) VALUES (?, ?, ?, ?)",
        [remoteJid, cleanPhone, senderName, nowIso]
      );
      perfil = { remote_jid: remoteJid, phone: cleanPhone, name: senderName, last_player_id: '', last_game: '', last_package: '' };
    }

    const matchId = text.match(/\b(\d{7,12})\b/);
    const idDetectado = matchId ? matchId[1] : (perfil.last_player_id || '');

    let juegoDetectado = perfil.last_game || 'Free Fire';
    if (/blood\s*strike/i.test(text)) juegoDetectado = 'Blood Strike';
    else if (/call\s*of\s*duty|cod/i.test(text)) juegoDetectado = 'Call of Duty Mobile';
    else if (/roblox/i.test(text)) juegoDetectado = 'Roblox';
    else if (/free\s*fire/i.test(text)) juegoDetectado = 'Free Fire';

    if (idDetectado !== perfil.last_player_id || juegoDetectado !== perfil.last_game) {
      await dbRun(
        "UPDATE wa_client_profiles SET name = ?, last_player_id = ?, last_game = ?, updated_at = ? WHERE remote_jid = ?",
        [senderName, idDetectado, juegoDetectado, nowIso, remoteJid]
      );
      perfil.last_player_id = idDetectado;
      perfil.last_game = juegoDetectado;
    }

    let autoMsg = '';
    if (idDetectado) {
      const ordenSinId = await dbGet(
        "SELECT * FROM store_orders WHERE origen = 'WhatsApp' AND player_id = 'PENDIENTE_ID' AND estado = 'pendiente' AND notas LIKE ? ORDER BY id DESC LIMIT 1",
        ['%' + cleanPhone + '%']
      );
      if (ordenSinId) {
        await dbRun(
          "UPDATE store_orders SET player_id = ?, updated_at = ? WHERE id = ?",
          [idDetectado, nowIso, ordenSinId.id]
        );
        const cfgAutoWs2 = await dbGet("SELECT value FROM app_settings WHERE key = 'auto_ws'").catch(function() { return null; });
        if (cfgAutoWs2 && cfgAutoWs2.value === '1') {
          const ordenLista = await dbGet("SELECT * FROM store_orders WHERE id = ?", [ordenSinId.id]);
          try {
            const rAuto = await ejecutarEntregaStoreOrder(ordenLista);
            autoMsg = '⚡ ¡ID `' + idDetectado + '` recibido! Tu recarga fue procesada automáticamente:\n' + rAuto.mensaje;
          } catch (_) {}
        }
      }
    }

    await dbRun(
      "INSERT INTO messages_log (owner_id, session_key, direction, remote_jid, contact_name, body, is_ai) VALUES (?, ?, 'in', ?, ?, ?, 0)",
      [ownerId, sessionKey, remoteJid, senderName, text]
    );
    io.to('owner_' + ownerId).emit('wa_message', { sessionKey: sessionKey, contactName: senderName, body: text });

    const aiReply = await generateAIResponse(ownerId, text, senderName, remoteJid);
    if (aiReply) {
      respuestas.push(aiReply);
      await dbRun(
        "INSERT INTO messages_log (owner_id, session_key, direction, remote_jid, contact_name, body, is_ai) VALUES (?, ?, 'out', ?, ?, ?, 1)",
        [ownerId, sessionKey, remoteJid, senderName, aiReply]
      );
    }
    if (autoMsg) respuestas.push(autoMsg);

    res.json({ ok: true, replies: respuestas });
  } catch (e) {
    console.error('Error en /internal/wa/incoming-text:', e.message);
    res.status(500).json({ error: e.message });
  }
});

app.post('/internal/wa/incoming-image', authenticateInternal, async function(req, res) {
  try {
    const { ownerId, sessionKey, remoteJid, senderName, cleanPhone, imageBase64, mimeType, caption } = req.body;
    const nowIso = new Date().toISOString();

    const base64Solo = String(imageBase64).includes(',') ? String(imageBase64).split(',')[1] : String(imageBase64);
    const bufferImg = Buffer.from(base64Solo, 'base64');
    const tempFileName = 'ws_' + Date.now() + '_' + String(cleanPhone).slice(-4) + '.jpg';
    fs.writeFileSync(path.join(CAPTURES_DIR, tempFileName), bufferImg);
    const captureUrl = '/captures/' + tempFileName;

    await dbRun(
      "INSERT INTO messages_log (owner_id, session_key, direction, remote_jid, contact_name, body, media_url, is_ai) VALUES (?, ?, 'in', ?, ?, ?, ?, 0)",
      [ownerId, sessionKey, remoteJid, senderName, caption || '📷 Comprobante enviado', captureUrl]
    );
    io.to('owner_' + ownerId).emit('wa_message', { sessionKey: sessionKey, contactName: senderName, body: '📷 Envió una imagen', remoteJid: remoteJid });

    const respuestas = [];

    let autoMsg = '';
    const perfil = await dbGet("SELECT * FROM wa_client_profiles WHERE remote_jid = ?", [remoteJid]);
    const idDetectado = perfil ? perfil.last_player_id : '';
    const juegoDetectado = (perfil && perfil.last_game) || 'Free Fire';

    if (idDetectado) {
      const ordenSinId = await dbGet(
        "SELECT * FROM store_orders WHERE origen = 'WhatsApp' AND player_id = 'PENDIENTE_ID' AND estado = 'pendiente' AND notas LIKE ? ORDER BY id DESC LIMIT 1",
        ['%' + cleanPhone + '%']
      );
      if (ordenSinId) {
        await dbRun(
          "UPDATE store_orders SET player_id = ?, updated_at = ? WHERE id = ?",
          [idDetectado, nowIso, ordenSinId.id]
        );
        const cfgAutoWs2 = await dbGet("SELECT value FROM app_settings WHERE key = 'auto_ws'").catch(function() { return null; });
        if (cfgAutoWs2 && cfgAutoWs2.value === '1') {
          const ordenLista = await dbGet("SELECT * FROM store_orders WHERE id = ?", [ordenSinId.id]);
          try {
            const rAuto = await ejecutarEntregaStoreOrder(ordenLista);
            autoMsg = '⚡ ¡ID `' + idDetectado + '` recibido! Tu recarga fue procesada automáticamente:\n' + rAuto.mensaje;
          } catch (_) {}
        }
      }
    }

    const datosCap = await analizarComprobanteConGemini(imageBase64, mimeType);

    if (datosCap.esComprobanteValido === false || datosCap.estaCompleto === false || datosCap.posibleEdicion === true) {
      const motivo = datosCap.motivoRechazo || datosCap.motivoEdicion || 'El comprobante está incompleto o no es válido.';
      respuestas.push('⚠️ No pudimos validar esa captura: ' + motivo + '\nPor favor envía la captura completa y legible del pago.');
      if (autoMsg) respuestas.push(autoMsg);
      return res.json({ ok: true, replies: respuestas });
    }

    const refDigitos = String(datosCap.referencia || '').replace(/\D/g, '');
    const refLimpia = refDigitos.length >= 6 ? refDigitos.slice(-6) : ('WS' + Date.now().toString().slice(-6));
    if (refDigitos.length >= 6) {
      const ordenDup = await dbGet(
        "SELECT id, paquete, created_at FROM store_orders WHERE (referencia = ? OR referencia LIKE ?) AND estado != 'rechazada'",
        [refLimpia, '%' + refLimpia]
      );
      if (ordenDup) {
        respuestas.push('⚠️ *Comprobante repetido:* Esta referencia (*#' + refLimpia + '*) ya fue registrada anteriormente en la Orden *#' + ordenDup.id + '* (' + ordenDup.paquete + ').\nPor favor envía un comprobante nuevo de una transferencia reciente.');
        if (autoMsg) respuestas.push(autoMsg);
        return res.json({ ok: true, replies: respuestas });
      }
    }

    const rowUbi = await dbGet("SELECT value FROM app_settings WHERE key = 'ubi_email'").catch(function() { return null; });
    const rowBin = await dbGet("SELECT value FROM app_settings WHERE key = 'binance_id'").catch(function() { return null; });
    const rowTel = await dbGet("SELECT value FROM app_settings WHERE key = 'pago_movil_telefono'").catch(function() { return null; });
    const rowCed = await dbGet("SELECT value FROM app_settings WHERE key = 'pago_movil_cedula'").catch(function() { return null; });

    const telPanel = String(rowTel?.value || '').replace(/\D/g, '').slice(-10);
    const cedPanel = String(rowCed?.value || '').replace(/\D/g, '');
    const miTel = (telPanel && telPanel !== '04120000000') ? telPanel : String(process.env.MI_TELEFONO_PM || '').replace(/\D/g, '').slice(-10);
    const miCed = (cedPanel && cedPanel !== '00000000') ? cedPanel : String(process.env.MI_CEDULA_PM || '').replace(/\D/g, '');
    const miBinance = String(rowBin?.value || process.env.MI_BINANCE_ID || '').trim().toLowerCase();
    const miUbi = String(rowUbi?.value || process.env.MI_UBI_EMAIL || '').trim().toLowerCase();

    const telCap = String(datosCap.telefonoDestino || '').replace(/\D/g, '').slice(-10);
    const cedCap = String(datosCap.cedulaDestino || '').replace(/\D/g, '');
    const binCap = String(datosCap.destinoBinance || '').trim().toLowerCase();
    const ubiCap = String(datosCap.destinoUbi || '').trim().toLowerCase();
    const rawTodo = JSON.stringify(datosCap).toLowerCase();

    const esUbi = /ubi/i.test(datosCap.banco || '') || Boolean(ubiCap) || (miUbi && rawTodo.includes(miUbi));
    const esBinance = !esUbi && (/binance/i.test(datosCap.banco || '') || Boolean(binCap));

    let destinoValido = true;
    if (esUbi && miUbi && ubiCap && !ubiCap.includes(miUbi) && !rawTodo.includes(miUbi)) destinoValido = false;
    else if (esBinance && miBinance && binCap && !binCap.includes(miBinance)) destinoValido = false;
    else if (!esUbi && !esBinance && (telCap || cedCap)) {
      const okTel = miTel && telCap === miTel;
      const okCed = miCed && cedCap.includes(miCed);
      if (!okTel && !okCed) destinoValido = false;
    }

    if (!destinoValido) {
      respuestas.push('⚠️ Los datos del destinatario en esa captura no coinciden con nuestras cuentas oficiales de NeonBit. Verifica el número/correo e intenta de nuevo.');
      if (autoMsg) respuestas.push(autoMsg);
      return res.json({ ok: true, replies: respuestas });
    }

    const montoBs = Number(datosCap.montoNumerico) || 0;
    let paqueteElegido = (perfil && perfil.last_package) || ('Pago Bs. ' + montoBs.toFixed(2));
    let productIdElegido = FREEFIRE_DIRECT_ID;
    const juegoRow = await dbGet("SELECT central_id, paquetes_json FROM store_games WHERE nombre = ?", [juegoDetectado]);
    if (juegoRow && juegoRow.paquetes_json) {
      try {
        const listaPkgs = JSON.parse(juegoRow.paquetes_json);
        const matchPkg = listaPkgs.find(function(p) { return Math.abs(Number(p.precio) - montoBs) <= 25; });
        if (matchPkg) {
          paqueteElegido = matchPkg.cantidad;
          productIdElegido = matchPkg.central_id || juegoRow.central_id || FREEFIRE_DIRECT_ID;
        }
      } catch (_) {}
    }

    const playerFinal = idDetectado || 'PENDIENTE_ID';
    const infoOrder = await dbRun(
      "INSERT INTO store_orders (origen, juego, paquete, product_id, cantidad, total_bs, player_id, nickname, fecha_pago, banco_origen, referencia, monto_leido_ia, capture_url, notas, estado) VALUES ('WhatsApp', ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pendiente')",
      [
        juegoDetectado,
        paqueteElegido,
        productIdElegido,
        String(montoBs.toFixed(2)),
        playerFinal,
        senderName,
        datosCap.fechaHora || nowIso,
        datosCap.banco || 'WhatsApp Pago',
        refLimpia,
        'Bs. ' + montoBs.toFixed(2),
        captureUrl,
        'WhatsApp: +' + cleanPhone
      ]
    );

    io.emit('nueva_recarga_web', {
      id: infoOrder.lastID,
      jugador: senderName + ' (' + playerFinal + ')',
      paquete: paqueteElegido,
      origen: 'WhatsApp'
    });

    const cfgAutoWs = await dbGet("SELECT value FROM app_settings WHERE key = 'auto_ws'").catch(function() { return null; });
    let msgEntregaAuto = '';
    if (cfgAutoWs && cfgAutoWs.value === '1' && playerFinal !== 'PENDIENTE_ID') {
      const ordenWs = await dbGet("SELECT * FROM store_orders WHERE id = ?", [infoOrder.lastID]);
      if (ordenWs) {
        try {
          const resAuto = await ejecutarEntregaStoreOrder(ordenWs);
          msgEntregaAuto = '\n⚡ *Entrega automática:* ' + resAuto.mensaje;
        } catch (errAutoWs) {
          console.error('⚠️ Error auto-aprobando WS #' + infoOrder.lastID + ':', errAutoWs.message);
        }
      }
    }

    const avisoId = playerFinal === 'PENDIENTE_ID'
      ? '\n⚠️ Solo nos falta tu *ID de jugador* para enviarte los diamantes al instante, escríbelo por aquí.'
      : '\n🎮 *ID registrado:* `' + playerFinal + '` (' + juegoDetectado + ').' + (msgEntregaAuto || ' Ya estamos procesando tu recarga.');

    const msgConfirmacionPago = '✅ ¡Pago verificado por el equipo de NeonBit!\n🧾 *Ref:* ' + refLimpia + ' | *Monto:* Bs. ' + montoBs.toFixed(2) + avisoId;
    respuestas.push(msgConfirmacionPago);
    if (autoMsg) respuestas.push(autoMsg);

    await dbRun(
      "INSERT INTO messages_log (owner_id, session_key, direction, remote_jid, contact_name, body, is_ai) VALUES (?, ?, 'out', ?, ?, ?, 1)",
      [ownerId, sessionKey, remoteJid, senderName, msgConfirmacionPago]
    );

    res.json({ ok: true, replies: respuestas });
  } catch (e) {
    console.error('Error en /internal/wa/incoming-image:', e.message);
    res.status(500).json({ error: e.message });
  }
});

// ==========================================
// 7. RUTAS API: AUTH Y FOTOS DE SEGURIDAD
// ==========================================
app.get('/api/security-photos', async (req, res) => {
  const photos = await dbAll("SELECT id, label, image_url FROM security_photos WHERE active = 1");
  res.json(photos);
});

app.post('/api/auth/login-step1', checkBlockedIP, async (req, res) => {
  try {
    const { email, password } = req.body;
    const loginInput = (email || '').toLowerCase().trim();
    const user = await dbGet(
      "SELECT * FROM users WHERE LOWER(email) = ? OR LOWER(name) = ?",
      [loginInput, loginInput]
    );
    if (!user || !user.password) {
      registerLoginFailure(req);
      return res.status(401).json({ error: 'Credenciales incorrectas' });
    }
    if (user.status !== 'active') {
      return res.status(403).json({ error: 'Cuenta suspendida. Contacta soporte.' });
    }

    const validPass = await bcrypt.compare(String(password || ''), user.password);
    if (!validPass) {
      registerLoginFailure(req);
      return res.status(401).json({ error: 'Credenciales incorrectas' });
    }

    clearLoginFailure(req);
    const tempToken = jwt.sign({ id: user.id, step: 2 }, JWT_SECRET, { expiresIn: '5m' });

    res.json({
      ok: true,
      tempToken,
      userName: user.name,
      questions: [
        { id: 1, text: user.sec_q1 || '¿Cuál es el nombre de tu primera mascota?' },
        { id: 2, text: user.sec_q2 || '¿En qué ciudad naciste?' }
      ]
    });
  } catch (e) {
    console.error('Error login-step1:', e);
    res.status(500).json({ error: 'Error validando credenciales: ' + e.message });
  }
});

app.post('/api/auth/login-step2', checkBlockedIP, async (req, res) => {
  try {
    const { tempToken, security_photo_id, answer1, answer2 } = req.body;
    if (!tempToken) return res.status(401).json({ error: 'Sesión de verificación expirada' });

    const decoded = jwt.verify(tempToken, JWT_SECRET);
    if (decoded.step !== 2) return res.status(401).json({ error: 'Token inválido' });

    const user = await dbGet("SELECT * FROM users WHERE id = ?", [decoded.id]);
    if (!user || user.status !== 'active') return res.status(403).json({ error: 'Cuenta no disponible' });

    if (!security_photo_id || Number(security_photo_id) !== Number(user.security_photo_id)) {
      registerLoginFailure(req);
      return res.status(401).json({ error: 'Llave Visual de Seguridad incorrecta' });
    }

    const norm = (s) => String(s || '').trim().toLowerCase();
    const expectedA1 = norm(user.sec_a1 || 'neon');
    const expectedA2 = norm(user.sec_a2 || 'maturin');

    if (norm(answer1) !== expectedA1 || norm(answer2) !== expectedA2) {
      registerLoginFailure(req);
      return res.status(401).json({ error: 'Respuestas de seguridad incorrectas' });
    }

    clearLoginFailure(req);
    const token = jwt.sign({ id: user.id }, JWT_SECRET, { expiresIn: '7d' });
    res.json({
      token,
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        role: user.role,
        business_name: user.business_name
      }
    });
  } catch (e) {
    res.status(401).json({ error: 'El tiempo de verificación expiró. Vuelve a iniciar sesión.' });
  }
});

app.post('/api/auth/login', checkBlockedIP, async (req, res) => {
  try {
    const { email, password, security_photo_id } = req.body;
    const identificador = (email || '').toLowerCase().trim();
    const user = await dbGet(
      "SELECT * FROM users WHERE email = ? OR LOWER(name) = ? OR email LIKE ?",
      [identificador, identificador, identificador + '@%']
    );

    if (!user || !user.password) {
      registerLoginFailure(req);
      return res.status(401).json({ error: 'Usuario o contraseña incorrectos' });
    }
    if (user.status !== 'active') return res.status(403).json({ error: 'Tu cuenta está suspendida. Contacta soporte.' });

    const validPass = await bcrypt.compare(String(password || ''), user.password);
    if (!validPass) {
      registerLoginFailure(req);
      return res.status(401).json({ error: 'Credenciales incorrectas' });
    }
    if (security_photo_id && user.security_photo_id && Number(security_photo_id) !== Number(user.security_photo_id)) {
      registerLoginFailure(req);
      return res.status(401).json({ error: 'Imagen de seguridad incorrecta' });
    }

    clearLoginFailure(req);
    const token = jwt.sign({ id: user.id }, JWT_SECRET, { expiresIn: '7d' });
    res.json({
      token,
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        role: user.role,
        business_name: user.business_name
      }
    });
  } catch (e) {
    res.status(500).json({ error: 'Error iniciando sesión' });
  }
});

app.get('/api/me', authenticateToken, async (req, res) => {
  const securityPhoto = await dbGet("SELECT * FROM security_photos WHERE id = ?", [req.user.security_photo_id]);
  res.json({
    user: {
      id: req.user.id,
      name: req.user.name,
      email: req.user.email,
      role: req.user.role,
      business_name: req.owner.business_name,
      ai_prompt: req.owner.ai_prompt,
      ai_enabled: req.owner.ai_enabled,
      security_photo_id: req.user.security_photo_id,
      security_photo: securityPhoto
    },
    plan: req.plan,
    permissions: req.perms
  });
});

app.get('/api/me/bot-config', authenticateToken, async function(req, res) {
  try {
    const rows = await dbAll("SELECT key, value FROM app_settings");
    const cfg = {};
    rows.forEach(function(r) { cfg[r.key] = r.value; });
    return res.json({
      ok: true,
      pago_movil_banco: cfg.pago_movil_banco || '',
      pago_movil_telefono: cfg.pago_movil_telefono || '',
      pago_movil_cedula: cfg.pago_movil_cedula || '',
      binance_id: cfg.binance_id || '',
      ubi_email: cfg.ubi_email || '',
      bot_keywords: cfg.bot_keywords ?? ''
    });
  } catch (e) {
    return res.status(500).json({ ok: false, error: e.message });
  }
});

app.put('/api/me/bot-config', authenticateToken, requirePerm('configure_ai'), async function(req, res) {
  try {
    const campos = {
      pago_movil_banco: String(req.body.pago_movil_banco || '').trim(),
      pago_movil_telefono: String(req.body.pago_movil_telefono || '').trim(),
      pago_movil_cedula: String(req.body.pago_movil_cedula || '').trim(),
      binance_id: String(req.body.binance_id || '').trim(),
      ubi_email: String(req.body.ubi_email || '').trim(),
      bot_keywords: String(req.body.bot_keywords || '').trim()
    };
    const now = new Date().toISOString();

    for (const [k, v] of Object.entries(campos)) {
      await dbRun(
        "INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
        [k, v, now]
      );
    }

    await logAudit(req, 'Actualizó datos de Pago Móvil y filtros del Bot IA', 'Configuración');
    return res.json({ ok: true });
  } catch (e) {
    return res.status(500).json({ ok: false, error: e.message });
  }
});

app.get('/api/me/automation', authenticateToken, async function(req, res) {
  try {
    const rWeb = await dbGet("SELECT value FROM app_settings WHERE key = 'auto_web'");
    const rWs = await dbGet("SELECT value FROM app_settings WHERE key = 'auto_ws'");
    return res.json({
      ok: true,
      auto_web: rWeb?.value === '1',
      auto_ws: rWs?.value === '1'
    });
  } catch (e) {
    return res.status(500).json({ ok: false, error: e.message });
  }
});

app.put('/api/me/automation', authenticateToken, requirePerm('manage_recargas'), async function(req, res) {
  try {
    const autoWeb = req.body.auto_web ? '1' : '0';
    const autoWs = req.body.auto_ws ? '1' : '0';
    const now = new Date().toISOString();

    await dbRun(
      "INSERT INTO app_settings (key, value, updated_at) VALUES ('auto_web', ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
      [autoWeb, now]
    );
    await dbRun(
      "INSERT INTO app_settings (key, value, updated_at) VALUES ('auto_ws', ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
      [autoWs, now]
    );

    await logAudit(req, 'Actualizó Automatización (Web: ' + autoWeb + ', WS: ' + autoWs + ')', 'Automatización');
    return res.json({ ok: true, auto_web: autoWeb === '1', auto_ws: autoWs === '1' });
  } catch (e) {
    return res.status(500).json({ ok: false, error: e.message });
  }
});

app.put('/api/me/settings', authenticateToken, async (req, res) => {
  const { business_name, ai_prompt, ai_enabled, security_photo_id } = req.body;
  if (req.perms.all || req.perms.configure_ai) {
    await dbRun(
      "UPDATE users SET business_name = COALESCE(?, business_name), ai_prompt = COALESCE(?, ai_prompt), ai_enabled = COALESCE(?, ai_enabled) WHERE id = ?",
      [business_name, ai_prompt, ai_enabled, req.ownerId]
    );
  }
  if (security_photo_id) {
    await dbRun("UPDATE users SET security_photo_id = ? WHERE id = ?", [security_photo_id, req.user.id]);
  }
  await logAudit(req, 'Actualizó configuración del negocio/IA', 'Configuración');
  res.json({ ok: true });
});

// ==========================================
// 7.5 AUTH Y ÓRDENES DE CLIENTE (TIENDA)
// ==========================================
app.post('/api/shop/auth/register', authLimiter, async (req, res) => {
  try {
    const name = String(req.body.name || '').trim();
    const email = String(req.body.email || '').toLowerCase().trim();
    const password = String(req.body.password || '');

    if (!name || !email || !password) {
      return res.status(400).json({ ok: false, error: 'Completa nombre, correo y contraseña.' });
    }
    if (password.length < 4) {
      return res.status(400).json({ ok: false, error: 'La contraseña debe tener al menos 4 caracteres.' });
    }

    const existe = await dbGet("SELECT id FROM store_customers WHERE LOWER(email) = ?", [email]);
    if (existe) {
      return res.status(409).json({ ok: false, error: 'Ese correo ya está registrado.' });
    }

    const hash = await bcrypt.hash(password, 10);
    const r = await dbRun(
      "INSERT INTO store_customers (name, email, password_hash) VALUES (?, ?, ?)",
      [name, email, hash]
    );

    const token = jwt.sign({ id: r.lastID, scope: 'shop_customer' }, JWT_SECRET, { expiresIn: '30d' });
    res.json({
      ok: true,
      token,
      customer: { id: r.lastID, name, email }
    });
  } catch (e) {
    res.status(500).json({ ok: false, error: 'Error registrando cuenta de cliente.' });
  }
});

app.post('/api/shop/auth/login', authLimiter, async (req, res) => {
  try {
    const email = String(req.body.email || '').toLowerCase().trim();
    const password = String(req.body.password || '');

    if (!email || !password) {
      return res.status(400).json({ ok: false, error: 'Ingresa tu correo y contraseña.' });
    }

    const customer = await dbGet("SELECT * FROM store_customers WHERE LOWER(email) = ?", [email]);
    if (!customer) {
      return res.status(401).json({ ok: false, error: 'Correo o contraseña incorrectos.' });
    }

    const valid = await bcrypt.compare(password, customer.password_hash);
    if (!valid) {
      return res.status(401).json({ ok: false, error: 'Correo o contraseña incorrectos.' });
    }

    const token = jwt.sign({ id: customer.id, scope: 'shop_customer' }, JWT_SECRET, { expiresIn: '30d' });
    res.json({
      ok: true,
      token,
      customer: { id: customer.id, name: customer.name, email: customer.email }
    });
  } catch (e) {
    res.status(500).json({ ok: false, error: 'Error iniciando sesión.' });
  }
});

app.get('/api/shop/auth/me', authenticateCustomer, async (req, res) => {
  res.json({ ok: true, customer: req.customer });
});

app.get('/api/shop/orders', authenticateCustomer, async (req, res) => {
  try {
    const rows = await dbAll(
      `SELECT id, origen, juego, paquete, cantidad, total_bs, player_id, nickname,
              fecha_pago, banco_origen, referencia, capture_url, estado,
              metodo_entrega, motivo_rechazo, created_at
       FROM store_orders
       WHERE customer_id = ?
       ORDER BY id DESC LIMIT 100`,
      [req.customer.id]
    );
    res.json({ ok: true, orders: rows });
  } catch (e) {
    res.status(500).json({ ok: false, error: 'Error consultando tus órdenes.' });
  }
});

app.get('/api/shop/orders/:id', authenticateCustomer, async (req, res) => {
  try {
    const orden = await dbGet(
      `SELECT id, origen, juego, paquete, cantidad, total_bs, player_id, nickname,
              fecha_pago, banco_origen, referencia, capture_url, estado,
              metodo_entrega, motivo_rechazo, created_at
       FROM store_orders
       WHERE id = ? AND customer_id = ?`,
      [req.params.id, req.customer.id]
    );
    if (!orden) {
      return res.status(404).json({ ok: false, error: 'Orden no encontrada en tu cuenta.' });
    }
    res.json({ ok: true, order: orden });
  } catch (e) {
    res.status(500).json({ ok: false, error: 'Error obteniendo recibo.' });
  }
});

// ==========================================
// 8. EQUIPO Y MATRIZ DE PERMISOS POR TRABAJADOR
// ==========================================
app.get('/api/team', authenticateToken, requirePerm('manage_team'), async (req, res) => {
  const workers = await dbAll(
    `SELECT u.id, u.name, u.email, u.role, u.status, u.security_photo_id, u.permissions_json,
            u.sec_q1, u.sec_a1, u.sec_q2, u.sec_a2, u.created_at,
            sp.image_url as security_photo_url
     FROM users u
     LEFT JOIN security_photos sp ON u.security_photo_id = sp.id
     WHERE u.parent_id = ?`,
    [req.ownerId]
  );
  res.json(workers.map(w => ({
    ...w,
    permissions: { ...DEFAULT_WORKER_PERMS, ...JSON.parse(w.permissions_json || '{}') }
  })));
});

app.post('/api/team', authenticateToken, requirePerm('manage_team'), async (req, res) => {
  const countRow = await dbGet("SELECT COUNT(*) as c FROM users WHERE parent_id = ?", [req.ownerId]);
  if (countRow.c >= req.plan.max_workers) {
    return res.status(403).json({ error: 'Tu plan (' + req.plan.name + ') permite máximo ' + req.plan.max_workers + ' trabajadores.' });
  }
  const { name, email, password, permissions, security_photo_id, sec_q1, sec_a1, sec_q2, sec_a2 } = req.body;
  if (!name || !email || !password) return res.status(400).json({ error: 'Completa nombre, usuario/correo y clave' });
  if (!security_photo_id) return res.status(400).json({ error: 'Debes seleccionar una foto de seguridad' });
  if (!sec_q1 || !sec_a1 || !sec_q2 || !sec_a2) return res.status(400).json({ error: 'Completa las 2 preguntas y respuestas de seguridad' });

  const exists = await dbGet("SELECT id FROM users WHERE email = ?", [email.toLowerCase().trim()]);
  if (exists) return res.status(409).json({ error: 'Ese usuario/correo ya está en uso' });

  const hash = await bcrypt.hash(String(password), 10);
  const mergedPerms = { ...DEFAULT_WORKER_PERMS, ...(permissions || {}) };
  await dbRun(
    `INSERT INTO users (parent_id, name, email, password, role, plan_id, security_photo_id, permissions_json, sec_q1, sec_a1, sec_q2, sec_a2)
     VALUES (?, ?, ?, ?, 'worker', ?, ?, ?, ?, ?, ?, ?)`,
    [
      req.ownerId, name.trim(), email.toLowerCase().trim(), hash, req.owner.plan_id,
      Number(security_photo_id), JSON.stringify(mergedPerms),
      sec_q1.trim(), sec_a1.trim().toLowerCase(), sec_q2.trim(), sec_a2.trim().toLowerCase()
    ]
  );
  await logAudit(req, 'Creó sub-usuario: ' + name, 'Equipo', email);
  res.json({ ok: true });
});

app.put('/api/team/:id/permissions', authenticateToken, requirePerm('manage_team'), async (req, res) => {
  const { permissions, status, security_photo_id, sec_q1, sec_a1, sec_q2, sec_a2 } = req.body;
  const worker = await dbGet("SELECT * FROM users WHERE id = ? AND parent_id = ?", [req.params.id, req.ownerId]);
  if (!worker) return res.status(404).json({ error: 'Trabajador no encontrado' });

  if (permissions) await dbRun("UPDATE users SET permissions_json = ? WHERE id = ?", [JSON.stringify(permissions), worker.id]);
  if (status) await dbRun("UPDATE users SET status = ? WHERE id = ?", [status, worker.id]);
  if (security_photo_id) await dbRun("UPDATE users SET security_photo_id = ? WHERE id = ?", [Number(security_photo_id), worker.id]);
  if (sec_q1 && sec_a1 && sec_q2 && sec_a2) {
    await dbRun(
      "UPDATE users SET sec_q1 = ?, sec_a1 = ?, sec_q2 = ?, sec_a2 = ? WHERE id = ?",
      [sec_q1.trim(), sec_a1.trim().toLowerCase(), sec_q2.trim(), sec_a2.trim().toLowerCase(), worker.id]
    );
  }
  await logAudit(req, 'Actualizó worker: ' + worker.name, 'Equipo');
  res.json({ ok: true });
});

app.delete('/api/team/:id', authenticateToken, requirePerm('manage_team'), async (req, res) => {
  const worker = await dbGet("SELECT * FROM users WHERE id = ? AND parent_id = ?", [req.params.id, req.ownerId]);
  if (!worker) return res.status(404).json({ error: 'Trabajador no encontrado' });

  await dbRun("DELETE FROM users WHERE id = ? AND parent_id = ?", [worker.id, req.ownerId]);
  await logAudit(req, 'Eliminó worker: ' + worker.name, 'Equipo', worker.email);
  res.json({ ok: true });
});

// ==========================================
// 9. PRODUCTOS, CONTACTOS Y VENTAS (POS)
// ==========================================
app.get('/api/products', authenticateToken, async (req, res) => {
  const rows = await dbAll("SELECT * FROM products WHERE owner_id = ? ORDER BY id DESC", [req.ownerId]);
  res.json(rows);
});

app.post('/api/products', authenticateToken, requirePerm('manage_products'), async (req, res) => {
  const { name, sku, price, stock, category, description, image_url } = req.body;
  if (!name) return res.status(400).json({ error: 'Nombre requerido' });
  await dbRun(
    "INSERT INTO products (owner_id, name, sku, price, stock, category, description, image_url) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    [req.ownerId, name, sku || '', Number(price) || 0, Number(stock) || 0, category || 'General', description || '', image_url || '']
  );
  await logAudit(req, 'Agregó producto: ' + name, 'Inventario', 'Precio: $' + price);
  res.json({ ok: true });
});

app.put('/api/products/:id', authenticateToken, requirePerm('manage_products'), async (req, res) => {
  const { name, sku, price, stock, category, description, image_url } = req.body;
  await dbRun(
    "UPDATE products SET name=?, sku=?, price=?, stock=?, category=?, description=?, image_url=? WHERE id=? AND owner_id=?",
    [name, sku, Number(price) || 0, Number(stock) || 0, category, description, image_url, req.params.id, req.ownerId]
  );
  await logAudit(req, 'Editó producto ID #' + req.params.id, 'Inventario', name);
  res.json({ ok: true });
});

app.delete('/api/products/:id', authenticateToken, requirePerm('manage_products'), async (req, res) => {
  await dbRun("DELETE FROM products WHERE id = ? AND owner_id = ?", [req.params.id, req.ownerId]);
  await logAudit(req, 'Eliminó producto ID #' + req.params.id, 'Inventario');
  res.json({ ok: true });
});

app.get('/api/contacts', authenticateToken, async (req, res) => {
  const rows = await dbAll("SELECT * FROM contacts WHERE owner_id = ? ORDER BY id DESC", [req.ownerId]);
  res.json(rows);
});

app.post('/api/contacts', authenticateToken, requirePerm('manage_contacts'), async (req, res) => {
  const { name, phone, tag, notes } = req.body;
  if (!name || !phone) return res.status(400).json({ error: 'Nombre y teléfono requeridos' });
  const cleanPhone = phone.replace(/\D/g, '');
  await dbRun(
    "INSERT INTO contacts (owner_id, name, phone, tag, notes) VALUES (?, ?, ?, ?, ?)",
    [req.ownerId, name.trim(), cleanPhone, tag || 'Cliente', notes || '']
  );
  await logAudit(req, 'Agregó contacto: ' + name, 'CRM', cleanPhone);
  res.json({ ok: true });
});

app.get('/api/orders', authenticateToken, async (req, res) => {
  const rows = await dbAll("SELECT * FROM orders WHERE owner_id = ? ORDER BY id DESC LIMIT 200", [req.ownerId]);
  res.json(rows);
});

app.post('/api/orders', authenticateToken, requirePerm('manage_pos'), async (req, res) => {
  const { customer_name, customer_phone, items, total, payment_method } = req.body;
  if (!items || !items.length) return res.status(400).json({ error: 'El carrito está vacío' });
  for (const item of items) {
    if (item.id) {
      await dbRun("UPDATE products SET stock = MAX(0, stock - ?) WHERE id = ? AND owner_id = ?", [item.qty || 1, item.id, req.ownerId]);
    }
  }
  const r = await dbRun(
    "INSERT INTO orders (owner_id, created_by, customer_name, customer_phone, items_json, total, payment_method) VALUES (?, ?, ?, ?, ?, ?, ?)",
    [req.ownerId, req.user.id, customer_name || 'Cliente Mostrador', customer_phone || '', JSON.stringify(items), Number(total) || 0, payment_method || 'Efectivo']
  );
  await logAudit(req, 'Registró venta #' + r.lastID, 'POS / Ventas', 'Total: $' + total);
  res.json({ ok: true, orderId: r.lastID });
});

// ==========================================
// 10. RUTAS WHATSAPP MULTI-CUENTA Y ENVÍO MASIVO
// ==========================================
app.get('/api/whatsapp/accounts', authenticateToken, requirePerm('use_whatsapp'), async (req, res) => {
  const accounts = await dbAll("SELECT * FROM whatsapp_accounts WHERE owner_id = ?", [req.ownerId]);
  const enriched = accounts.map(acc => {
    const live = waBot.getSessions().get(acc.session_key);
    return {
      ...acc,
      live_status: live ? live.status : acc.status,
      qr: live ? live.qr : null
    };
  });
  res.json(enriched);
});

app.post('/api/whatsapp/accounts', authenticateToken, requirePerm('use_whatsapp'), async (req, res) => {
  const countRow = await dbGet("SELECT COUNT(*) as c FROM whatsapp_accounts WHERE owner_id = ?", [req.ownerId]);
  if (countRow.c >= req.plan.max_wa_accounts) {
    return res.status(403).json({ error: 'Tu plan (' + req.plan.name + ') permite máximo ' + req.plan.max_wa_accounts + ' líneas de WhatsApp.' });
  }
  const label = req.body.label || ('Línea #' + (countRow.c + 1));
  const sessionKey = 'wa_' + req.ownerId + '_' + Date.now();
  await dbRun(
    "INSERT INTO whatsapp_accounts (owner_id, session_key, label, status) VALUES (?, ?, ?, 'connecting')",
    [req.ownerId, sessionKey, label]
  );
  waBot.startSession(sessionKey, req.ownerId);
  await logAudit(req, 'Creó nueva sesión WhatsApp: ' + label, 'WhatsApp');
  res.json({ ok: true, sessionKey });
});

app.post('/api/whatsapp/connect/:sessionKey', authenticateToken, requirePerm('use_whatsapp'), async (req, res) => {
  const acc = await dbGet("SELECT * FROM whatsapp_accounts WHERE session_key = ? AND owner_id = ?", [req.params.sessionKey, req.ownerId]);
  if (!acc) return res.status(404).json({ error: 'Sesión no encontrada' });
  await waBot.startSession(acc.session_key, req.ownerId);
  res.json({ ok: true });
});

app.delete('/api/whatsapp/accounts/:sessionKey', authenticateToken, requirePerm('use_whatsapp'), async (req, res) => {
  const { sessionKey } = req.params;
  const acc = await dbGet("SELECT * FROM whatsapp_accounts WHERE session_key = ? AND owner_id = ?", [sessionKey, req.ownerId]);
  if (!acc) return res.status(404).json({ error: 'Sesión no encontrada' });
  await waBot.logoutSession(sessionKey);
  const sessionPath = path.join(SESSIONS_DIR, sessionKey);
  fs.rmSync(sessionPath, { recursive: true, force: true });
  await dbRun("DELETE FROM whatsapp_accounts WHERE session_key = ?", [sessionKey]);
  await logAudit(req, 'Eliminó sesión WhatsApp: ' + acc.label, 'WhatsApp');
  res.json({ ok: true });
});

app.post('/api/whatsapp/send', authenticateToken, requirePerm('use_whatsapp'), async (req, res) => {
  const { sessionKey, phone, message } = req.body;
  if (waBot.getSessionStatus(sessionKey) !== 'connected') {
    return res.status(400).json({ error: 'La línea de WhatsApp no está conectada.' });
  }
  const cleanPhone = String(phone).replace(/\D/g, '');
  const jid = cleanPhone + '@s.whatsapp.net';
  await waBot.sendText(sessionKey, jid, message);
  await dbRun(
    "INSERT INTO messages_log (owner_id, session_key, direction, remote_jid, contact_name, body, is_ai) VALUES (?, ?, 'out', ?, ?, ?, 0)",
    [req.ownerId, sessionKey, jid, cleanPhone, message]
  );
  res.json({ ok: true });
});

app.post('/api/whatsapp/bulk', authenticateToken, requirePerm('send_bulk'), async (req, res) => {
  const { sessionKey, phones, message, delaySeconds } = req.body;
  if (waBot.getSessionStatus(sessionKey) !== 'connected') {
    return res.status(400).json({ error: 'Conecta tu línea de WhatsApp antes de enviar.' });
  }
  if (!Array.isArray(phones) || !phones.length) {
    return res.status(400).json({ error: 'Lista de destinatarios vacía' });
  }
  const safeDelay = Math.max(3, Number(delaySeconds) || 5) * 1000;
  await logAudit(req, 'Inició campaña masiva a ' + phones.length + ' contactos', 'WhatsApp Bulk');

  (async () => {
    for (const rawPhone of phones) {
      try {
        const clean = String(rawPhone).replace(/\D/g, '');
        if (clean.length < 8) continue;
        const jid = clean + '@s.whatsapp.net';
        await waBot.sendText(sessionKey, jid, message);
        await dbRun(
          "INSERT INTO messages_log (owner_id, session_key, direction, remote_jid, contact_name, body, is_ai) VALUES (?, ?, 'out', ?, ?, ?, 0)",
          [req.ownerId, sessionKey, jid, clean, message]
        );
        await new Promise(r => setTimeout(r, safeDelay));
      } catch (err) {
        console.error('Error en envío masivo:', err.message);
      }
    }
  })();

  res.json({ ok: true, queued: phones.length });
});

app.get('/api/whatsapp/chats', authenticateToken, requirePerm('use_whatsapp'), async (req, res) => {
  try {
    const chats = await dbAll(
      `SELECT m.remote_jid,
              COALESCE(p.name, MAX(m.contact_name), m.remote_jid) as contact_name,
              p.last_player_id,
              p.last_game,
              MAX(m.created_at) as last_time,
              (SELECT body FROM messages_log m2 WHERE m2.owner_id = ? AND m2.remote_jid = m.remote_jid ORDER BY m2.id DESC LIMIT 1) as last_message,
              (SELECT COUNT(*) FROM messages_log m3 WHERE m3.owner_id = ? AND m3.remote_jid = m.remote_jid AND m3.media_url IS NOT NULL) as captures_count
       FROM messages_log m
       LEFT JOIN wa_client_profiles p ON p.remote_jid = m.remote_jid
       WHERE m.owner_id = ?
       GROUP BY m.remote_jid
       ORDER BY MAX(m.id) DESC LIMIT 100`,
      [req.ownerId, req.ownerId, req.ownerId]
    );
    res.json({ ok: true, chats });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

app.get('/api/whatsapp/chats/:jid/messages', authenticateToken, requirePerm('use_whatsapp'), async (req, res) => {
  try {
    const jid = decodeURIComponent(req.params.jid);
    const messages = await dbAll(
      "SELECT id, session_key, direction, remote_jid, contact_name, body, media_url, is_ai, created_at FROM messages_log WHERE owner_id = ? AND remote_jid = ? ORDER BY id ASC LIMIT 200",
      [req.ownerId, jid]
    );
    const orders = await dbAll(
      "SELECT id, juego, paquete, total_bs, player_id, referencia, capture_url, estado, created_at FROM store_orders WHERE origen = 'WhatsApp' AND notas LIKE ? ORDER BY id DESC LIMIT 20",
      ['%' + jid.split('@')[0] + '%']
    );
    res.json({ ok: true, messages, orders });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

app.post('/api/whatsapp/chats/:jid/reply', authenticateToken, requirePerm('use_whatsapp'), async (req, res) => {
  try {
    const jid = decodeURIComponent(req.params.jid);
    const text = String(req.body.text || '').trim();
    if (!text) return res.status(400).json({ error: 'Escribe un mensaje.' });

    const keyActiva = waBot.firstConnectedKey();
    if (!keyActiva) return res.status(400).json({ error: 'No hay ninguna línea de WhatsApp conectada.' });

    await waBot.sendText(keyActiva, jid, text);
    await dbRun(
      "INSERT INTO messages_log (owner_id, session_key, direction, remote_jid, contact_name, body, is_ai) VALUES (?, ?, 'out', ?, ?, ?, 0)",
      [req.ownerId, keyActiva, jid, jid.split('@')[0], text]
    );
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ==========================================
// 11. HISTORIAL GENERAL UNIFICADO Y MÉTRICAS
// ==========================================
app.get('/api/dashboard/stats', authenticateToken, async (req, res) => {
  const [salesRow, productsRow, contactsRow, msgsRow] = await Promise.all([
    dbGet("SELECT COALESCE(SUM(total),0) as totalSales, COUNT(*) as countOrders FROM orders WHERE owner_id = ?", [req.ownerId]),
    dbGet("SELECT COUNT(*) as totalProducts FROM products WHERE owner_id = ?", [req.ownerId]),
    dbGet("SELECT COUNT(*) as totalContacts FROM contacts WHERE owner_id = ?", [req.ownerId]),
    dbGet("SELECT COUNT(*) as totalMessages FROM messages_log WHERE owner_id = ?", [req.ownerId])
  ]);
  res.json({
    totalSales: salesRow.totalSales,
    countOrders: salesRow.countOrders,
    totalProducts: productsRow.totalProducts,
    totalContacts: contactsRow.totalContacts,
    totalMessages: msgsRow.totalMessages
  });
});

app.get('/api/history/general', authenticateToken, async (req, res) => {
  const [audits, orders, messages] = await Promise.all([
    dbAll("SELECT id, actor_name as title, module as category, action || ' ' || COALESCE(details,'') as description, created_at, 'audit' as type FROM audit_logs WHERE owner_id = ? ORDER BY id DESC LIMIT 100", [req.ownerId]),
    dbAll("SELECT id, 'Venta #' || id || ' - ' || customer_name as title, 'Ventas' as category, 'Total: $' || total || ' (' || payment_method || ')' as description, created_at, 'sale' as type FROM orders WHERE owner_id = ? ORDER BY id DESC LIMIT 100", [req.ownerId]),
    dbAll("SELECT id, COALESCE(contact_name, remote_jid) as title, CASE WHEN direction='in' THEN 'WhatsApp Entrante' ELSE 'WhatsApp Saliente' END as category, body as description, created_at, 'whatsapp' as type FROM messages_log WHERE owner_id = ? ORDER BY id DESC LIMIT 100", [req.ownerId])
  ]);
  const unified = [...audits, ...orders, ...messages]
    .sort((a, b) => new Date(b.created_at) - new Date(a.created_at))
    .slice(0, 150);
  res.json(unified);
});

// ==========================================
// 12. PANEL SUPER ADMIN (GESTIÓN GLOBAL)
// ==========================================
app.get('/api/admin/overview', authenticateToken, requireSuperAdmin, async (req, res) => {
  const [tenants, plans, photos] = await Promise.all([
    dbAll("SELECT u.id, u.name, u.email, u.business_name, u.status, u.plan_id, p.name as plan_name, u.created_at FROM users u LEFT JOIN plans p ON u.plan_id = p.id WHERE u.role = 'owner' ORDER BY u.id DESC"),
    dbAll("SELECT * FROM plans"),
    dbAll("SELECT * FROM security_photos")
  ]);
  res.json({ tenants, plans, photos });
});

app.put('/api/admin/tenants/:id', authenticateToken, requireSuperAdmin, async (req, res) => {
  const { status, plan_id } = req.body;
  await dbRun(
    "UPDATE users SET status = COALESCE(?, status), plan_id = COALESCE(?, plan_id) WHERE id = ?",
    [status, plan_id, req.params.id]
  );
  res.json({ ok: true });
});

app.put('/api/admin/plans/:id', authenticateToken, requireSuperAdmin, async (req, res) => {
  const { name, price, max_workers, max_wa_accounts, max_daily_msgs } = req.body;
  await dbRun(
    "UPDATE plans SET name=?, price=?, max_workers=?, max_wa_accounts=?, max_daily_msgs=? WHERE id=?",
    [name, price, max_workers, max_wa_accounts, max_daily_msgs, req.params.id]
  );
  res.json({ ok: true });
});

app.post('/api/admin/security-photos', authenticateToken, requireSuperAdmin, async (req, res) => {
  const { label, image_url } = req.body;
  if (!label || !image_url) return res.status(400).json({ error: 'Etiqueta y URL/Imagen requeridas' });
  await dbRun("INSERT INTO security_photos (label, image_url, active) VALUES (?, ?, 1)", [label, image_url]);
  res.json({ ok: true });
});

app.delete('/api/admin/security-photos/:id', authenticateToken, requireSuperAdmin, async (req, res) => {
  await dbRun("DELETE FROM security_photos WHERE id = ?", [req.params.id]);
  res.json({ ok: true });
});

app.put('/api/admin/credentials', authenticateToken, requireSuperAdmin, async (req, res) => {
  try {
    const { name, email, new_password, security_photo_id } = req.body;
    const cleanEmail = String(email || '').toLowerCase().trim();
    if (!name || !cleanEmail) {
      return res.status(400).json({ error: 'Nombre y usuario/correo son obligatorios.' });
    }

    const dup = await dbGet("SELECT id FROM users WHERE email = ? AND id != ?", [cleanEmail, req.user.id]);
    if (dup) {
      return res.status(409).json({ error: 'Ese usuario/correo ya está en uso por otra cuenta.' });
    }

    if (new_password && new_password.trim().length > 0) {
      if (new_password.trim().length < 4) {
        return res.status(400).json({ error: 'La nueva contraseña debe tener al menos 4 caracteres.' });
      }
      const hash = await bcrypt.hash(new_password.trim(), 10);
      await dbRun(
        "UPDATE users SET name = ?, email = ?, password = ?, security_photo_id = COALESCE(?, security_photo_id) WHERE id = ?",
        [name.trim(), cleanEmail, hash, security_photo_id || null, req.user.id]
      );
    } else {
      await dbRun(
        "UPDATE users SET name = ?, email = ?, security_photo_id = COALESCE(?, security_photo_id) WHERE id = ?",
        [name.trim(), cleanEmail, security_photo_id || null, req.user.id]
      );
    }

    await logAudit(req, 'Actualizó credenciales de Super Admin', 'Super Admin', cleanEmail);
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: 'Error actualizando credenciales: ' + e.message });
  }
});

// ==========================================
// 12.5 INTEGRACIÓN MAYORISTA: CENTRAL ONE GLOBAL
// ==========================================
const CO_BASE_URL = 'https://portal.centraloneglobal.com/api/v1';
const CO_API_KEY = (process.env.CENTRALONE_API_KEY || process.env.CO_API_KEY || '').trim();
const CO_USER_AGENT = 'NeonBitCloud-Server/1.0';

async function coFetch(endpoint, options = {}) {
  if (!CO_API_KEY) {
    throw new Error('Falta configurar CO_API_KEY en el archivo .env del servidor.');
  }
  const headers = {
    'Authorization': 'Bearer ' + CO_API_KEY,
    'Content-Type': 'application/json',
    'User-Agent': CO_USER_AGENT,
    ...(options.headers || {})
  };
  const response = await fetch(CO_BASE_URL + endpoint, {
    ...options,
    headers
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const msg = data?.error?.message || data?.message || ('Error Central One (' + response.status + ')');
    const err = new Error(msg);
    err.status = response.status;
    err.details = data;
    throw err;
  }
  return data;
}

app.get('/api/centralone/status', authenticateToken, async (req, res) => {
  try {
    const [ping, balance] = await Promise.all([
      coFetch('/ping'),
      coFetch('/balance')
    ]);
    res.json({ ok: true, ping, balance });
  } catch (e) {
    res.status(e.status || 500).json({ error: e.message, details: e.details || null });
  }
});

app.get('/api/centralone/catalog', authenticateToken, async (req, res) => {
  try {
    const catalog = await coFetch('/catalog');
    res.json(catalog);
  } catch (e) {
    res.status(e.status || 500).json({ error: e.message });
  }
});

app.post('/api/centralone/validate-player', authenticateToken, async (req, res) => {
  try {
    const { product_id, target_payload } = req.body;
    if (!product_id || !target_payload) {
      return res.status(400).json({ error: 'Se requiere product_id y target_payload' });
    }
    const result = await coFetch('/player/validate', {
      method: 'POST',
      body: JSON.stringify({ product_id, target_payload })
    });
    res.json(result);
  } catch (e) {
    res.status(e.status || 500).json({ error: e.message, details: e.details || null });
  }
});

app.post('/api/centralone/orders', authenticateToken, requirePerm('manage_pos'), async (req, res) => {
  try {
    const { items, reference_id } = req.body;
    if (!Array.isArray(items) || !items.length) {
      return res.status(400).json({ error: 'Debes enviar al menos un producto en items' });
    }

    const idempotencyKey = reference_id
      ? 'neonbit-' + req.ownerId + '-' + reference_id
      : 'neonbit-' + req.ownerId + '-' + Date.now();

    const cleanItems = items.map(it => {
      const line = {
        product_id: it.product_id,
        quantity: Number(it.quantity) || 1
      };
      if (it.expected_unit_price !== undefined && it.expected_unit_price !== null) {
        line.expected_unit_price = Number(it.expected_unit_price);
      }
      if (it.target_payload && Object.keys(it.target_payload).length > 0) {
        line.target_payload = it.target_payload;
      }
      return line;
    });

    const orderRes = await coFetch('/orders', {
      method: 'POST',
      headers: { 'Idempotency-Key': idempotencyKey },
      body: JSON.stringify({ items: cleanItems })
    });

    await logAudit(req, 'Creó pedido Central One', 'Recargas API', 'Ref: ' + idempotencyKey);
    res.status(201).json(orderRes);
  } catch (e) {
    res.status(e.status || 500).json({ error: e.message, details: e.details || null });
  }
});

app.get('/api/centralone/orders/:id', authenticateToken, async (req, res) => {
  try {
    const order = await coFetch('/orders/' + encodeURIComponent(req.params.id));
    const lines = order?.items || order?.order?.items || [];
    const hasCodes = Array.isArray(lines) && lines.some(l => Number(l.delivered_count) > 0);

    let codes = null;
    if (hasCodes) {
      codes = await coFetch('/orders/' + encodeURIComponent(req.params.id) + '/codes');
    }
    res.json({ order, codes });
  } catch (e) {
    res.status(e.status || 500).json({ error: e.message, details: e.details || null });
  }
});

// ==========================================
// 12.6 TIENDA NEONBIT: MOTOR PASES DE NIVEL + RECARGAS WEB & WHATSAPP
// ==========================================
const CO_REAL_BASE = 'https://portal.centraloneglobal.com/api/v1';
const CO_REAL_KEY = (process.env.CENTRALONE_API_KEY || process.env.CO_API_KEY || '').trim();
const MODO_PRUEBA = String(process.env.MODO_PRUEBA || '').toLowerCase() === 'true';
const coRealHeaders = {
  'Authorization': 'Bearer ' + CO_REAL_KEY,
  'Accept': 'application/json',
  'Content-Type': 'application/json',
  'User-Agent': 'NeonBitCloud-Server/1.0'
};

const cachePasesPagostore = new Map();

function obtenerRutaNavegador() {
  if (process.env.CHROME_PATH && fs.existsSync(process.env.CHROME_PATH)) {
    return process.env.CHROME_PATH;
  }
  const rutas = [
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/usr/bin/google-chrome',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe'
  ];
  const encontrada = rutas.find(function(r) { return fs.existsSync(r); });
  if (encontrada) return encontrada;

  try {
    const rutaNix = execSync('which chromium || which chromium-browser || which google-chrome', { encoding: 'utf8' }).trim();
    if (rutaNix && fs.existsSync(rutaNix)) return rutaNix;
  } catch (_) {}

  return null;
}

function parsearDatosProxy() {
  const raw = (process.env.PROXY_SERVER || '').trim();
  if (!raw) return null;
  const sinProto = raw.replace(/^(https?|socks5):\/\//i, '');
  const proto = /^socks5:/i.test(raw) ? 'socks5' : 'http';
  const partes = sinProto.split(':');
  const host = partes[0] || '';
  const port = Number(partes[1]) || 80;
  const user = (process.env.PROXY_USER || '').trim();
  const pass = (process.env.PROXY_PASS || '').trim();
  const fullUrl = user ? (proto + '://' + user + ':' + pass + '@' + host + ':' + port) : (proto + '://' + host + ':' + port);
  return { proto, host, port, user, pass, fullUrl };
}

async function resolverDataDome2Captcha(pageUrl, captchaUrl, userAgent, proxyInfo) {
  const apiKey = (process.env.TWOCAPTCHA_API_KEY || '').trim();
  if (!apiKey) throw new Error('Falta configurar TWOCAPTCHA_API_KEY en el servidor.');
  if (!proxyInfo || !proxyInfo.host) throw new Error('2Captcha DataDome requiere PROXY_SERVER configurado.');

  const urlLimpia = String(captchaUrl || '')
    .replace(/\\u0026/g, '&')
    .replace(/&amp;/g, '&')
    .replace(/\\\//g, '/')
    .trim();

  if (!urlLimpia || !urlLimpia.includes('captcha-delivery.com')) {
    throw new Error('URL de DataDome inválida o vacía.');
  }
  if (/[?&]t=bv\b/i.test(urlLimpia)) {
    throw new Error('DataDome bloqueó esa IP (t=bv). Reintenta para rotar a otra IP residencial.');
  }

  const domPagostore = 'https://pagostore.garena.com';
  let websiteUrlFinal = String(pageUrl || (domPagostore + '/?app=100067')).trim();
  if (websiteUrlFinal.includes('/api/') || !websiteUrlFinal.includes('pagostore')) {
    websiteUrlFinal = domPagostore + '/?app=100067';
  }

  const dns = require('dns').promises;
  let proxyIpNumerica = String(proxyInfo.host).replace(/^https?:\/\//i, '').trim();
  if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(proxyIpNumerica)) {
    const resolved = await dns.lookup(proxyIpNumerica, { family: 4 });
    proxyIpNumerica = resolved.address;
  }

  const taskPayload = {
    type: 'DataDomeSliderTask',
    websiteURL: websiteUrlFinal,
    captchaUrl: urlLimpia,
    userAgent: String(userAgent).trim(),
    proxyType: proxyInfo.proto || 'http',
    proxyAddress: proxyIpNumerica,
    proxyPort: Number(proxyInfo.port) || 80
  };

  if (proxyInfo.user) taskPayload.proxyLogin = String(proxyInfo.user).trim();
  if (proxyInfo.pass) taskPayload.proxyPassword = String(proxyInfo.pass).trim();

  const createResp = await fetch('https://api.2captcha.com/createTask', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      clientKey: apiKey,
      task: taskPayload
    })
  });

  const createData = await createResp.json().catch(function() { return {}; });
  if (createData.errorId !== 0 || !createData.taskId) {
    throw new Error('2Captcha error: ' + (createData.errorDescription || JSON.stringify(createData)));
  }

  for (let i = 0; i < 18; i++) {
    await new Promise(function(r) { setTimeout(r, 4000); });
    const resResp = await fetch('https://api.2captcha.com/getTaskResult', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ clientKey: apiKey, taskId: createData.taskId })
    });
    const resData = await resResp.json().catch(function() { return {}; });
    if (resData.status === 'ready' && resData.solution && resData.solution.cookie) {
      console.log('✅ DataDome resuelto por 2Captcha.');
      return resData.solution.cookie;
    }
    if (resData.errorId && resData.errorId !== 0) {
      throw new Error('2Captcha falló: ' + (resData.errorDescription || resData.errorCode));
    }
  }
  throw new Error('Tiempo agotado esperando respuesta de 2Captcha.');
}

async function consultarPasesDisponiblesPagostore(uid) {
  const uidLimpio = String(uid || '').trim();
  const cached = cachePasesPagostore.get(uidLimpio);
  if (cached && (Date.now() - cached.ts) < 15 * 60 * 1000) {
    console.log('⚡ Usando caché de Pagostore para ID ' + uidLimpio + ':', cached.niveles);
    return cached.niveles;
  }

  if (tabletBridgeSocket && tabletBridgeSocket.connected) {
    try {
      const nivelesTablet = await consultarPasesViaTablet(uidLimpio);
      console.log('📱 Tablet confirmó niveles libres para ID ' + uidLimpio + ':', nivelesTablet);
      if (nivelesTablet.length > 0) {
        cachePasesPagostore.set(uidLimpio, { niveles: nivelesTablet, ts: Date.now() });
      }
      return nivelesTablet;
    } catch (errTab) {
      console.warn('⚠️ Tablet falló, usando respaldo nube:', errTab.message);
    }
  }

  const proxyChain = require('proxy-chain');
  const exePath = obtenerRutaNavegador();
  if (!exePath) throw new Error('Chromium/Chrome no encontrado en el servidor.');

  const proxyInfo = parsearDatosProxy();
  const userAgentFijo = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36';

  let browser;
  let anonymizedProxyUrl = null;
  try {
    const launchArgs = [
      '--no-sandbox',
      '--disable-setuid-sandbox',
      '--disable-dev-shm-usage',
      '--disable-gpu',
      '--ignore-certificate-errors',
      '--window-size=1280,720',
      '--lang=es-CL,es'
    ];

    if (proxyInfo) {
      anonymizedProxyUrl = await proxyChain.anonymizeProxy(proxyInfo.fullUrl);
      launchArgs.push('--proxy-server=' + anonymizedProxyUrl);
    }

    browser = await puppeteer.launch({
      executablePath: exePath,
      headless: 'new',
      args: launchArgs
    });

    const page = await browser.newPage();
    await page.setUserAgent(userAgentFijo);
    await page.setViewport({ width: 1280, height: 720 });
    await page.setExtraHTTPHeaders({ 'Accept-Language': 'es-CL,es;q=0.9' });

    await page.setRequestInterception(true);
    const dominiosEsenciales = [
      'pagostore.garena.com',
      'garena.com',
      'pagostore.com',
      'captcha-delivery.com'
    ];
    page.on('request', function(req) {
      const tipo = req.resourceType();
      if (tipo === 'image' || tipo === 'stylesheet' || tipo === 'font' || tipo === 'media' || tipo === 'prefetch' || tipo === 'ping') {
        req.abort().catch(function() {});
        return;
      }
      let dominio = '';
      try {
        dominio = new URL(req.url()).hostname;
      } catch (e) {
        req.abort().catch(function() {});
        return;
      }
      const esEsencial = dominiosEsenciales.some(function(d) {
        return dominio === d || dominio.endsWith('.' + d);
      });
      if (!esEsencial) {
        req.abort().catch(function() {});
        return;
      }
      req.continue().catch(function() {});
    });

    let captchaUrlDetectada = null;
    let itemsJsonDetectado = null;

    page.on('response', async function(res) {
      try {
        const urlRes = res.url();
        if (res.status() === 403 && urlRes.includes('garena.com')) {
          const bodyTxt = await res.text().catch(function() { return ''; });
          const textoDecodificado = bodyTxt.replace(/\\u0026/g, '&').replace(/\\\//g, '/');
          const matchDd = textoDecodificado.match(/https:\/\/geo\.captcha-delivery\.com\/captcha\/\?[^"'\s]+/i);
          if (matchDd) captchaUrlDetectada = matchDd[0];
        }
        if (res.status() === 200 && urlRes.includes('/api/shop/') && urlRes.includes('items')) {
          const txtItems = await res.text().catch(function() { return ''; });
          if (txtItems && /nivel|level|lv\.|pase/i.test(txtItems)) itemsJsonDetectado = txtItems;
        }
      } catch (_) {}
    });

    const hostPagostore = 'pagostore.garena.com';
    const urlPagostoreApp = 'https://' + hostPagostore + '/?app=100067';

    await page.goto(urlPagostoreApp, { waitUntil: 'networkidle2', timeout: 35000 });
    await new Promise(function(r) { setTimeout(r, 1500); });

    const iframeCaptchaInicial = await page.evaluate(function() {
      const ifr = document.querySelector('iframe[src*="captcha-delivery.com"]');
      return ifr ? ifr.src : null;
    });

    const urlReto = iframeCaptchaInicial || captchaUrlDetectada;
    if (urlReto) {
      const cookieStr = await resolverDataDome2Captcha(page.url(), urlReto, userAgentFijo, proxyInfo);
      const valorCookie = cookieStr.replace(/^datadome=/i, '').split(';')[0].trim();
      await page.setCookie(
        { name: 'datadome', value: valorCookie, domain: '.pagostore.com', path: '/', secure: true },
        { name: 'datadome', value: valorCookie, domain: '.garena.com', path: '/', secure: true },
        { name: 'datadome', value: valorCookie, domain: hostPagostore, path: '/', secure: true }
      );
      captchaUrlDetectada = null;
      await new Promise(function(r) { setTimeout(r, 1200); });
    }

    let loginOk = false;
    const resLogin1 = await page.evaluate(async function(uidVal) {
      try {
        const r = await fetch('/api/auth/player_id_login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
          body: JSON.stringify({ app_id: 100067, login_id: String(uidVal), app_server_id: 0 })
        });
        const t = await r.text();
        return { status: r.status, body: t.slice(0, 200) };
      } catch (e) {
        return { status: 0, body: e.message };
      }
    }, uidLimpio);

    if (resLogin1.status === 200) {
      loginOk = true;
    } else {
      await new Promise(function(r) { setTimeout(r, 800); });
      const urlRetoLogin = captchaUrlDetectada;
      if (urlRetoLogin) {
        const cookieStr2 = await resolverDataDome2Captcha(page.url(), urlRetoLogin, userAgentFijo, proxyInfo);
        const valorCookie2 = cookieStr2.replace(/^datadome=/i, '').split(';')[0].trim();
        await page.setCookie(
          { name: 'datadome', value: valorCookie2, domain: '.garena.com', path: '/', secure: true },
          { name: 'datadome', value: valorCookie2, domain: '.pagostore.com', path: '/', secure: true },
          { name: 'datadome', value: valorCookie2, domain: hostPagostore, path: '/', secure: true }
        );

        const resLogin2 = await page.evaluate(async function(uidVal) {
          try {
            const r = await fetch('/api/auth/player_id_login', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
              body: JSON.stringify({ app_id: 100067, login_id: String(uidVal), app_server_id: 0 })
            });
            const t = await r.text();
            return { status: r.status, body: t.slice(0, 200) };
          } catch (e) {
            return { status: 0, body: e.message };
          }
        }, uidLimpio);

        if (resLogin2.status === 200) loginOk = true;
      }
    }

    let textoFuente = itemsJsonDetectado || '';
    if (loginOk) {
      await page.reload({ waitUntil: 'networkidle2', timeout: 30000 }).catch(function() {});
      await new Promise(function(r) { setTimeout(r, 1500); });

      for (let ronda = 0; ronda < 3; ronda++) {
        const clics = await page.evaluate(function() {
          let n = 0;
          const candidatos = Array.from(document.querySelectorAll('button, a, div, span'));
          for (const el of candidatos) {
            const txt = ((el.innerText || el.textContent || '') + '').trim().toLowerCase();
            if (txt.length > 0 && txt.length < 30 && /ver\s*m[aá]s|mostrar\s*m[aá]s|ver\s*todo|cargar\s*m[aá]s|see\s*more|show\s*more|view\s*more/.test(txt)) {
              try { el.click(); n++; } catch (_) {}
            }
          }
          return n;
        }).catch(function() { return 0; });
        await page.evaluate(function() { window.scrollTo(0, document.body.scrollHeight); }).catch(function() {});
        await new Promise(function(r) { setTimeout(r, 800); });
        if (!clics) break;
      }

      textoFuente = itemsJsonDetectado || await page.evaluate(function() {
        return document.body.innerText || '';
      });
    }

    if (!textoFuente) {
      textoFuente = await page.evaluate(function() { return document.body.innerText || ''; });
    }

    const nivelesLibres = [];
    [6, 10, 15, 20, 25, 30].forEach(function(nv) {
      const regexUI = new RegExp('(?:Aumento|Mejora|Level\\s*Up|Pase)[^"\\}]{0,120}?(?:Nivel|Level|Lv\\.?)\\s*' + nv + '\\b', 'i');
      const regexJson = new RegExp('(?:Nivel|Level|Lv\\.?)\\s*' + nv + '\\b|"level"\\s*:\\s*' + nv + '\\b', 'i');
      const enJson = Boolean(itemsJsonDetectado) && regexJson.test(itemsJsonDetectado);
      const enUi = regexUI.test(textoFuente);
      if (enJson || enUi) nivelesLibres.push(nv);
    });

    if (nivelesLibres.length > 0) {
      cachePasesPagostore.set(uidLimpio, { niveles: nivelesLibres, ts: Date.now() });
    }
    await browser.close();
    if (anonymizedProxyUrl) await proxyChain.closeAnonymizedProxy(anonymizedProxyUrl, true).catch(function() {});
    return nivelesLibres;
  } catch (e) {
    if (browser) await browser.close().catch(function() {});
    if (anonymizedProxyUrl) await proxyChain.closeAnonymizedProxy(anonymizedProxyUrl, true).catch(function() {});
    throw e;
  }
}

const PASES_NIVEL_C1 = [
  { nivel: 6, diamantes: 120, costo: 0.2520, productId: '00147efa-cc79-4767-8306-9b5dc45e2757' },
  { nivel: 10, diamantes: 200, costo: 0.4036, productId: '0d351e69-6360-42bc-9b83-94de2c26b4be' },
  { nivel: 15, diamantes: 200, costo: 0.4036, productId: '3e2b9bd8-2293-4bd4-8978-316603eec328' },
  { nivel: 20, diamantes: 200, costo: 0.4036, productId: '549739d0-f988-4d5d-9b18-5357bd8de9fa' },
  { nivel: 25, diamantes: 200, costo: 0.4036, productId: 'a9093b52-a726-4e9d-be8d-994df6ccd870' },
  { nivel: 30, diamantes: 350, costo: 0.6760, productId: '5d18dc6d-98be-45c4-a472-68266f6a3c9d' }
];

function obtenerOrdenPasesParaPaquete(totalReq) {
  let secuenciaNiveles;
  let metaMinima = totalReq;

  if (totalReq === 200 || totalReq === 220) {
    secuenciaNiveles = [10, 15, 20, 25, 6];
    metaMinima = 200;
  } else if (totalReq === 341) {
    secuenciaNiveles = [30, 25, 20, 15, 10, 6];
    metaMinima = 310;
  } else if (totalReq === 400 || totalReq === 440) {
    secuenciaNiveles = [10, 15, 20, 25, 30, 6];
    metaMinima = 400;
  } else if (totalReq === 572) {
    secuenciaNiveles = [30, 25, 20, 15, 10, 6];
    metaMinima = 520;
  } else if (totalReq === 1000 || totalReq === 1166) {
    secuenciaNiveles = [30, 25, 20, 15, 10, 6];
    metaMinima = totalReq === 1000 ? 1000 : 1060;
  } else {
    secuenciaNiveles = [6, 10, 15, 20, 25, 30];
    metaMinima = totalReq === 110 ? 100 : totalReq;
  }

  const listaOrdenada = [];
  for (let i = 0; i < secuenciaNiveles.length; i++) {
    const nv = secuenciaNiveles[i];
    const obj = PASES_NIVEL_C1.find(function(x) { return x.nivel === nv; });
    if (obj) listaOrdenada.push(obj);
  }
  return { listaOrdenada, metaMinima };
}

function calcularDiamantesPaquete(paqueteTexto, cantidad, productId) {
  const texto = String(paqueteTexto || '').trim();
  const cant = Math.max(1, Number(cantidad) || 1);
  const pid = String(productId || '').trim().toLowerCase();

  const mapaUuidsFF = {
    'e7d8be5d-de17-4731-a3a0-9c6554c5ca78': 110,
    'bb0a8212-916e-4c9a-ad22-170fa9732734': 341,
    '0cbc02a5-2e65-41d3-899e-917abd1a2dd1': 572,
    'afad588d-54f9-4227-9c0b-9889a9135370': 1166
  };
  if (pid && mapaUuidsFF[pid]) {
    return mapaUuidsFF[pid] * cant;
  }

  const matchSuma = texto.match(/(\d+)\D+\+\D*(\d+)/) || texto.match(/(\d+)\s*\+\s*(\d+)/);
  if (matchSuma) {
    const base = parseInt(matchSuma[1], 10) || 0;
    const bono = parseInt(matchSuma[2], 10) || 0;
    return (base + bono) * cant;
  }

  const matchSimple = texto.match(/(\d+)/);
  const num = matchSimple ? (parseInt(matchSimple[1], 10) || 0) : 0;
  const equivalenciasBase = { 100: 110, 310: 341, 520: 572, 1060: 1166 };
  const totalUnitario = equivalenciasBase[num] || num;

  return totalUnitario * cant;
}

async function ejecutarEntregaStoreOrder(orden, opciones = {}) {
  const esFreeFire = /free\s*fire/i.test(String(orden.juego || ''));
  const totalReq = calcularDiamantesPaquete(orden.paquete, orden.cantidad, orden.product_id);

  const PAQUETES_PASES = [110, 200, 220, 341, 400, 440, 572, 1000, 1166];
  const forzarPase = Boolean(opciones.forzarPase);
  const forzarDirecto = Boolean(opciones.forzarDirecto);

  const usarCaminoPases = esFreeFire && !forzarDirecto && (forzarPase || PAQUETES_PASES.includes(totalReq));

  if (usarCaminoPases) {
    let historial = {};
    try { historial = JSON.parse(orden.pases_pendientes || '{}'); } catch (_) {}
    const yaEntregados = Array.isArray(historial.entregados) ? historial.entregados : [];
    const descartados = Array.isArray(historial.descartados) ? historial.descartados : [];
    let directos110 = Number(historial.directos110) || 0;

    let diamantesCubiertos = yaEntregados.reduce(function(acc, nv) {
      const p = PASES_NIVEL_C1.find(function(x) { return x.nivel === nv; });
      return acc + (p ? p.diamantes : 0);
    }, 0) + (directos110 * 110);

    const planPases = obtenerOrdenPasesParaPaquete(totalReq);
    const pasesAProbar = planPases.listaOrdenada;
    const metaMinima = planPases.metaMinima;

    let nivelesPagostore = null;
    if (!MODO_PRUEBA) {
      try {
        nivelesPagostore = await consultarPasesDisponiblesPagostore(orden.player_id);
      } catch (errPs) {
        console.warn('⚠️ Pagostore falló, usando cascada directa Central One:', errPs.message);
      }
    }
    const pasesFiltrados = Array.isArray(nivelesPagostore)
      ? pasesAProbar.filter(function(p) { return nivelesPagostore.includes(p.nivel); })
      : pasesAProbar;
    const sinStockTemporal = [];

    for (const pase of pasesFiltrados) {
      if (diamantesCubiertos >= metaMinima) break;
      if (yaEntregados.includes(pase.nivel) || descartados.includes(pase.nivel)) continue;

      const topePermitido = (totalReq === 100 || totalReq === 110) ? 120 : totalReq;
      if (diamantesCubiertos + pase.diamantes > topePermitido) continue;

      if (MODO_PRUEBA) {
        yaEntregados.push(pase.nivel);
        diamantesCubiertos += pase.diamantes;
        continue;
      }

      const respProd = await fetch(CO_REAL_BASE + '/products/' + pase.productId, { headers: coRealHeaders }).catch(function() { return null; });
      if (respProd && respProd.ok) {
        const prodData = await respProd.json().catch(function() { return {}; });
        const info = prodData.data || prodData;
        const sinStockApi = info.in_stock === false || info.available === false || Number(info.stock) === 0 || /out_of_stock|unavailable|disabled/i.test(String(info.status || ''));
        if (sinStockApi) {
          sinStockTemporal.push(pase.nivel);
          continue;
        }
      }

      const resp = await fetch(CO_REAL_BASE + '/orders', {
        method: 'POST',
        headers: {
          ...coRealHeaders,
          'Idempotency-Key': 'nb-pase-' + orden.id + '-nv' + pase.nivel + '-' + Date.now()
        },
        body: JSON.stringify({
          items: [{
            product_id: pase.productId,
            quantity: 1,
            target_payload: { player_id: String(orden.player_id) }
          }]
        })
      });

      const data = await resp.json().catch(function() { return {}; });
      const msgError = JSON.stringify(data).toLowerCase();

      if (resp.ok) {
        yaEntregados.push(pase.nivel);
        diamantesCubiertos += pase.diamantes;
      } else if (resp.status === 503 || resp.status === 429 || /stock|agotad|unavailable|inventory|disponib|insufficient\s*stock|maintenance/i.test(msgError)) {
        sinStockTemporal.push(pase.nivel);
      } else {
        descartados.push(pase.nivel);
      }
    }

    const prodDirectoOriginal = String(orden.product_id || '').trim();
    if (
      yaEntregados.length === 0 &&
      directos110 === 0 &&
      sinStockTemporal.length === 0 &&
      totalReq > 110 &&
      prodDirectoOriginal.length > 20 &&
      prodDirectoOriginal !== FREEFIRE_DIRECT_ID
    ) {
      if (MODO_PRUEBA) {
        await dbRun(
          "UPDATE store_orders SET estado = 'completada', metodo_entrega = '[PRUEBA] Directo Paquete Exacto' WHERE id = ?",
          [orden.id]
        );
        return { mensaje: '✅ Orden #' + orden.id + ' completada (' + totalReq + '💎 directo en prueba).' };
      }

      const respExacto = await fetch(CO_REAL_BASE + '/orders', {
        method: 'POST',
        headers: {
          ...coRealHeaders,
          'Idempotency-Key': 'nb-exact-' + orden.id + '-' + Date.now()
        },
        body: JSON.stringify({
          items: [{
            product_id: prodDirectoOriginal,
            quantity: Math.max(1, Number(orden.cantidad) || 1),
            target_payload: { player_id: String(orden.player_id) }
          }]
        })
      });

      const dataExacto = await respExacto.json().catch(function() { return {}; });
      if (respExacto.ok) {
        const c1IdEx = dataExacto?.id || dataExacto?.order?.id || dataExacto?.data?.id || '';
        await dbRun(
          "UPDATE store_orders SET estado = 'completada', central_order_id = ?, metodo_entrega = ? WHERE id = ?",
          [String(c1IdEx), 'API Directo (' + totalReq + '💎)', orden.id]
        );
        return { mensaje: '✅ Orden #' + orden.id + ' completada (1×' + totalReq + '💎 Directo).' };
      }
    }

    if (sinStockTemporal.length === 0) {
      while (diamantesCubiertos + 110 <= totalReq) {
        if (MODO_PRUEBA) {
          directos110 += 1;
          diamantesCubiertos += 110;
          continue;
        }
        const respDir = await fetch(CO_REAL_BASE + '/orders', {
          method: 'POST',
          headers: {
            ...coRealHeaders,
            'Idempotency-Key': 'nb-pasedir-' + orden.id + '-' + directos110 + '-' + Date.now()
          },
          body: JSON.stringify({
            items: [{
              product_id: FREEFIRE_DIRECT_ID,
              quantity: 1,
              target_payload: { player_id: String(orden.player_id) }
            }]
          })
        });
        if (!respDir.ok) break;
        directos110 += 1;
        diamantesCubiertos += 110;
      }
    }

    const fechaAprobacionIso = new Date().toISOString();
    const progresoJson = JSON.stringify({
      entregados: yaEntregados,
      descartados: descartados,
      directos110: directos110,
      fechaAprobacion: fechaAprobacionIso
    });
    const partes = yaEntregados.map(function(nv) { return 'Nv' + nv; });
    if (directos110 > 0) partes.push(directos110 + 'x110💎');
    const resumen = partes.join('+') || 'Ninguno';

    if (diamantesCubiertos >= metaMinima) {
      const metodo = (MODO_PRUEBA ? '[PRUEBA] ' : '') + 'API Pases (' + resumen + ')';
      await dbRun(
        "UPDATE store_orders SET estado = 'completada', pases_pendientes = ?, metodo_entrega = ? WHERE id = ?",
        [progresoJson, metodo, orden.id]
      );
      return { mensaje: '✅ Orden #' + orden.id + ' completada (' + resumen + ' = ' + diamantesCubiertos + '💎).' };
    }

    if (sinStockTemporal.length > 0) {
      const metodo = 'Parcial (' + resumen + ' = ' + diamantesCubiertos + '💎) | Esperando stock Nv: ' + sinStockTemporal.join(', ');
      await dbRun(
        "UPDATE store_orders SET estado = 'esperando_stock', pases_pendientes = ?, metodo_entrega = ? WHERE id = ?",
        [progresoJson, metodo, orden.id]
      );
      return { mensaje: '⏳ Entregados ' + diamantesCubiertos + '/' + totalReq + '💎 (' + resumen + '). Esperando stock en Nv ' + sinStockTemporal.join(', ') + '.' };
    }

    const faltantes = Math.max(0, totalReq - diamantesCubiertos);
    const metodo = (MODO_PRUEBA ? '[PRUEBA] ' : '') + 'API Pases (' + resumen + ' = ' + diamantesCubiertos + '/' + totalReq + '💎)';
    await dbRun(
      "UPDATE store_orders SET estado = 'completada', pases_pendientes = ?, metodo_entrega = ? WHERE id = ?",
      [progresoJson, metodo, orden.id]
    );

    return { mensaje: '✅ Orden #' + orden.id + ' completada (' + resumen + ' = ' + diamantesCubiertos + '/' + totalReq + '💎, pendiente: ' + faltantes + '💎).' };
  }

  const prodDirecto = String(orden.product_id || '').trim();
  if (MODO_PRUEBA) {
    await dbRun(
      "UPDATE store_orders SET estado = 'completada', metodo_entrega = '[PRUEBA] Directo API' WHERE id = ?",
      [orden.id]
    );
    return { mensaje: '✅ Orden #' + orden.id + ' completada en modo prueba.' };
  }

  if (!prodDirecto || prodDirecto.length < 10) {
    await dbRun(
      "UPDATE store_orders SET estado = 'completada', metodo_entrega = 'Manual' WHERE id = ?",
      [orden.id]
    );
    return { mensaje: '✅ Orden #' + orden.id + ' marcada como completada (Manual).' };
  }

  const respDir = await fetch(CO_REAL_BASE + '/orders', {
    method: 'POST',
    headers: {
      ...coRealHeaders,
      'Idempotency-Key': 'nb-dir-' + orden.id + '-' + Date.now()
    },
    body: JSON.stringify({
      items: [{
        product_id: prodDirecto,
        quantity: Math.max(1, Number(orden.cantidad) || 1),
        target_payload: { player_id: String(orden.player_id) }
      }]
    })
  });
  const dataDir = await respDir.json().catch(function() { return {}; });
  if (!respDir.ok) {
    console.error('❌ Error Central One Directo:', respDir.status, JSON.stringify(dataDir));
    throw new Error(
      dataDir?.error?.message ||
      dataDir?.message ||
      'Error procesando recarga en Central One (' + respDir.status + ').'
    );
  }

  const c1Id = dataDir?.id || dataDir?.order?.id || dataDir?.data?.id || '';
  await dbRun(
    "UPDATE store_orders SET estado = 'completada', central_order_id = ?, metodo_entrega = 'API Directo' WHERE id = ?",
    [String(c1Id), orden.id]
  );

  return { mensaje: '✅ Orden #' + orden.id + ' completada vía API Directo.' };
}

setInterval(async function() {
  try {
    const enEspera = await dbAll("SELECT * FROM store_orders WHERE estado = 'esperando_stock'");
    for (const orden of enEspera) {
      await ejecutarEntregaStoreOrder(orden).catch(function() {});
    }
  } catch (_) {}
}, 15 * 60 * 1000);

function parsearMontoFlexible(valor) {
  const s = String(valor || '').replace(/[^\d.,]/g, '').trim();
  if (!s) return 0;
  if (s.includes(',') && s.includes('.')) {
    return parseFloat(s.split('.').join('').replace(',', '.')) || 0;
  }
  if (s.includes(',')) {
    return parseFloat(s.replace(',', '.')) || 0;
  }
  return parseFloat(s) || 0;
}

function resolverMontoEsperadoServidor(totalBsCliente, paqueteTexto) {
  const montoCliente = parsearMontoFlexible(totalBsCliente);
  const pkg = String(paqueteTexto || '').trim();
  if (!pkg || montoCliente <= 0) return 0;
  return montoCliente;
}

app.post('/api/sesion-compra', async function(req, res) {
  try {
    const { juego, paquete, productId, cantidad, totalBs, playerId, nickname } = req.body;
    const cantNum = Math.max(1, Number(cantidad) || 1);
    const montoCalc = resolverMontoEsperadoServidor(totalBs, paquete);
    if (!paquete || !playerId || montoCalc <= 0) {
      return res.status(400).json({ ok: false, error: 'Datos de compra incompletos o monto inválido.' });
    }
    let productIdFinal = String(productId || '').trim();
    if (!productIdFinal && juego) {
      const juegoDb = await dbGet(
        "SELECT central_id FROM store_games WHERE LOWER(nombre) = LOWER(?) OR LOWER(slug) = LOWER(?)",
        [String(juego).trim(), String(juego).trim()]
      );
      productIdFinal = juegoDb?.central_id || FREEFIRE_DIRECT_ID;
    }
    const payloadTicket = {
      scope: 'buy_session',
      juego: String(juego || 'Free Fire').trim(),
      paquete: String(paquete).trim(),
      productId: productIdFinal || FREEFIRE_DIRECT_ID,
      cantidad: cantNum,
      totalBs: String(totalBs),
      montoEsperado: montoCalc,
      playerId: String(playerId).trim(),
      nickname: String(nickname || 'Jugador').trim()
    };
    const ticketToken = jwt.sign(payloadTicket, JWT_SECRET, { expiresIn: '20m' });
    escribirCookieTicketCompra(req, res, ticketToken, 1200);
    return res.json({ ok: true, ticketToken, expiresInSeconds: 1200 });
  } catch (e) {
    return res.status(500).json({ ok: false, error: 'No se pudo iniciar la sesión de compra.' });
  }
});

app.get('/api/sesion-compra/estado', function(req, res) {
  const ticket = obtenerTicketCompra(req);
  if (!ticket) {
    return res.json({ ok: false, activa: false });
  }
  return res.json({
    ok: true,
    activa: true,
    session: {
      juego: ticket.juego,
      paquete: ticket.paquete,
      productId: ticket.productId,
      cantidad: ticket.cantidad,
      totalBs: ticket.totalBs,
      playerId: ticket.playerId,
      nickname: ticket.nickname
    }
  });
});

app.post('/api/sesion-compra/limpiar', function(req, res) {
  limpiarCookieTicketCompra(req, res);
  res.json({ ok: true });
});

app.get('/api/catalogo', async function(req, res) {
  try {
    const r = await fetch(CO_REAL_BASE + '/catalog', { headers: coRealHeaders });
    const data = await r.json();
    res.status(r.status).json(data);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.post('/api/verificar-id', async function(req, res) {
  const { uid, productId } = req.body;
  if (!uid || !/^\d+$/.test(uid)) {
    return res.status(400).json({ exito: false, mensaje: 'El ID debe contener solo números.' });
  }
  if (MODO_PRUEBA) {
    return res.json({ exito: true, nickname: 'Jugador_Demo_' + uid });
  }
  try {
    const prodAUsar = (productId && productId.length > 20) ? productId : FREEFIRE_DIRECT_ID;
    const datos = await coFetch('/player/validate', {
      method: 'POST',
      body: JSON.stringify({ product_id: prodAUsar, target_payload: { player_id: String(uid) } })
    });
    if (datos.status === 'valid') {
      return res.json({ exito: true, nickname: datos.player?.name || 'Jugador Verificado' });
    }
    if (datos.status === 'invalid') {
      return res.json({ exito: false, mensaje: 'El ID del jugador no existe en el juego.' });
    }
    return res.status(503).json({
      exito: false,
      mensaje: 'Error interno (Cód. #0067).'
    });
  } catch (e) {
    console.error('⚠️ ERROR CONEXIÓN API (/api/verificar-id):', e.status || '', e.message);
    res.status(e.status === 404 ? 404 : 500).json({
      exito: false,
      mensaje: e.status === 404
        ? 'No se encontró la ruta o producto de validación en Central One (404).'
        : 'Error interno (Cód. #0067).'
    });
  }
});

async function analizarComprobanteConMistral(base64Data, tipoMime, promptAuditoria) {
  if (!MISTRAL_API_KEY) return '';
  try {
    const resp = await fetch('https://api.mistral.ai/v1/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + MISTRAL_API_KEY },
      body: JSON.stringify({
        model: MISTRAL_VISION_MODEL,
        temperature: 0.1,
        messages: [{
          role: 'user',
          content: [
            { type: 'text', text: promptAuditoria + '\n\nResponde ÚNICAMENTE con el objeto JSON válido, sin markdown ni texto extra.' },
            { type: 'image_url', image_url: 'data:' + tipoMime + ';base64,' + base64Data }
          ]
        }]
      })
    });
    if (!resp.ok) {
      console.error('⚠️ HTTP Error Mistral visión (' + MISTRAL_VISION_MODEL + '):', resp.status, (await resp.text()).slice(0, 300));
      return '';
    }
    const dataMist = await resp.json();
    const contenido = dataMist?.choices?.[0]?.message?.content || '';
    return typeof contenido === 'string' ? contenido : '';
  } catch (errMist) {
    console.error('Error Mistral visión:', errMist.message);
    return '';
  }
}

const geminiReceiptCache = new Map();

async function analizarComprobanteConGemini(imagenBase64, mimeType) {
  const base64Data = String(imagenBase64).includes(',') ? String(imagenBase64).split(',')[1] : String(imagenBase64);
  const hashImg = crypto.createHash('sha256').update(base64Data).digest('hex');
  if (geminiReceiptCache.has(hashImg)) {
    return geminiReceiptCache.get(hashImg);
  }
  const fechaHoyVE = new Date().toLocaleDateString('es-VE', {
    timeZone: 'America/Caracas',
    year: 'numeric',
    month: 'long',
    day: 'numeric'
  });
  const tipoMime = mimeType || 'image/jpeg';
  const promptAuditoria =
    'Eres un auditor antifraude bancario en Venezuela (Pago Móvil, transferencias bancarias y Binance Pay).\n' +
    'CONTEXTO TEMPORAL: La fecha actual de hoy es ' + fechaHoyVE + '. Los comprobantes del año 2026 (hasta la fecha de hoy) son completamente válidos y reales; NO los rechaces por el año.\n\n' +
    'Analiza esta imagen con extremo rigor y responde ÚNICAMENTE con un objeto JSON válido (sin markdown ni texto extra) con esta estructura exacta:\n' +
    '{\n' +
    '  "esComprobanteValido": true,\n' +
    '  "motivoRechazo": "",\n' +
    '  "estaCompleto": true,\n' +
    '  "posibleEdicion": false,\n' +
    '  "motivoEdicion": "",\n' +
    '  "banco": "Nombre del banco emisor o Binance Pay",\n' +
    '  "referencia": "Solo dígitos de la referencia",\n' +
    '  "montoNumerico": 0.00,\n' +
    '  "monto": "Monto tal como aparece",\n' +
    '  "fechaHora": "Fecha y hora del pago",\n' +
    '  "telefonoDestino": "Teléfono receptor solo dígitos si aparece",\n' +
    '  "cedulaDestino": "Cédula o RIF receptor solo dígitos si aparece",\n' +
    '  "destinoBinance": "Correo, nickname o Pay ID receptor si es Binance",\n' +
    '  "destinoUbi": "Correo receptor SOLO si es Ubi App"\n' +
    '}\n\n' +
    'REGLAS ESTRICTAS:\n' +
    '1. Si la imagen es un meme, foto de juego, captura de chat, foto de pantalla borrosa/ilegible o cualquier cosa que NO sea un comprobante real de transferencia/Pago Móvil/Binance, pon "esComprobanteValido": false y explica por qué en "motivoRechazo".\n' +
    '2. Si el comprobante está cortado y NO muestra claramente tanto el monto como la referencia, los datos del destinatario y el estado exitoso, pon "estaCompleto": false.\n' +
    '3. Revisa tipografía, alineación, sombras y bordes alrededor de los números del monto, referencia y fecha. Si parece editado, alterado o fotomontaje, pon "posibleEdicion": true y explícalo en "motivoEdicion".\n' +
    '4. En "montoNumerico", devuelve el número en formato decimal estándar (ejemplo: si dice "Bs. 1.540,50" devuelve 1540.50).\n' +
    '5. Extrae con exactitud los datos del DESTINATARIO (a quién le cayó el dinero): teléfono, cédula/RIF o correo/ID de Binance.';

  let textoRaw = '';
  const modelos = ['gemini-2.5-flash', 'gemini-2.0-flash', 'gemini-2.5-flash-lite', 'gemini-3.5-flash', 'gemini-3.5-flash-lite'];

  for (const modelo of modelos) {
    if (textoRaw.trim()) break;
    const urlGemini = `https://generativelanguage.googleapis.com/v1beta/models/${modelo}:generateContent?key=${GEMINI_API_KEY}`;
    const resp = await fetch(urlGemini, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{
          parts: [
            { text: promptAuditoria },
            { inline_data: { mime_type: tipoMime, data: base64Data } }
          ]
        }],
        generationConfig: {
          responseMimeType: 'application/json',
          temperature: 0.1
        }
      })
    });
    const dataGemini = await resp.json();
    if (!resp.ok) {
      console.error('⚠️ HTTP Error Gemini (' + modelo + '):', resp.status, JSON.stringify(dataGemini));
      continue;
    }
    textoRaw = dataGemini?.candidates?.[0]?.content?.parts?.[0]?.text || '';
    if (textoRaw.trim()) break;
  }

  if (!textoRaw.trim()) {
    textoRaw = await analizarComprobanteConMistral(base64Data, tipoMime, promptAuditoria);
  }

  if (!textoRaw.trim()) {
    throw new Error('Gemini no devolvió texto (posible bloqueo de seguridad o cuota).');
  }
  const matchJson = textoRaw.match(/\{[\s\S]*\}/);
  const jsonLimpio = matchJson ? matchJson[0] : textoRaw.split('json').join('').trim();
  const datos = JSON.parse(jsonLimpio);
  geminiReceiptCache.set(hashImg, datos);
  if (geminiReceiptCache.size > 300) {
    const firstKey = geminiReceiptCache.keys().next().value;
    geminiReceiptCache.delete(firstKey);
  }
  return datos;
}

app.post('/api/leer-comprobante', async function(req, res) {
  try {
    const { imagenBase64, mimeType, totalBs, paquete } = req.body;
    if (!imagenBase64) {
      return res.status(400).json({ exito: false, mensaje: 'No se recibió ninguna imagen.' });
    }
    const ticket = obtenerTicketCompra(req);
    const mimeMatch = String(imagenBase64).match(/^data:(image\/[a-zA-Z0-9+.-]+);base64,/);
    const tipoMimeFinal = mimeType || (mimeMatch ? mimeMatch[1] : 'image/jpeg');
    const datos = await analizarComprobanteConGemini(imagenBase64, tipoMimeFinal);
    if (datos.esComprobanteValido === false) {
      return res.json({ exito: false, mensaje: datos.motivoRechazo || 'La imagen no es un comprobante de pago válido.', datos });
    }
    if (datos.estaCompleto === false) {
      return res.json({ exito: false, mensaje: 'El comprobante está recortado o incompleto.', datos });
    }
    if (datos.posibleEdicion === true) {
      return res.json({ exito: false, mensaje: datos.motivoEdicion || 'El comprobante presenta señales de edición.', datos });
    }

    const rowUbi = await dbGet("SELECT value FROM app_settings WHERE key = 'ubi_email'").catch(function() { return null; });
    const rowBin = await dbGet("SELECT value FROM app_settings WHERE key = 'binance_id'").catch(function() { return null; });
    const rowTel = await dbGet("SELECT value FROM app_settings WHERE key = 'pago_movil_telefono'").catch(function() { return null; });
    const rowCed = await dbGet("SELECT value FROM app_settings WHERE key = 'pago_movil_cedula'").catch(function() { return null; });

    const telPanel = String(rowTel?.value || '').replace(/\D/g, '').slice(-10);
    const cedPanel = String(rowCed?.value || '').replace(/\D/g, '');
    const binPanel = String(rowBin?.value || '').trim().toLowerCase();

    const miTel = (telPanel && telPanel !== '04120000000' && telPanel !== '4120000000')
      ? telPanel
      : String(process.env.MI_TELEFONO_PM || '').replace(/\D/g, '').slice(-10);
    const miCed = (cedPanel && cedPanel !== '00000000')
      ? cedPanel
      : String(process.env.MI_CEDULA_PM || '').replace(/\D/g, '');
    const miBinance = (binPanel && binPanel !== '000000000')
      ? binPanel
      : String(process.env.MI_BINANCE_ID || '').trim().toLowerCase();
    const miUbi = String(rowUbi?.value || process.env.MI_UBI_EMAIL || '').trim().toLowerCase();

    const telCap = String(datos.telefonoDestino || '').replace(/\D/g, '').slice(-10);
    const cedCap = String(datos.cedulaDestino || '').replace(/\D/g, '');
    const binCap = String(datos.destinoBinance || '').trim().toLowerCase();
    const ubiCap = String(datos.destinoUbi || '').trim().toLowerCase();
    const rawTodo = JSON.stringify(datos).toLowerCase();

    const esUbi = /ubi/i.test(datos.banco || '') || Boolean(ubiCap) || (miUbi && rawTodo.includes(miUbi));
    const esBinance = !esUbi && (/binance/i.test(datos.banco || '') || Boolean(binCap));

    if (esUbi) {
      if (miUbi && ubiCap && !ubiCap.includes(miUbi) && !rawTodo.includes(miUbi)) {
        return res.json({
          exito: false,
          mensaje: 'El comprobante de Ubi App no corresponde a nuestro correo oficial.',
          datos
        });
      }
    } else if (esBinance) {
      if (miBinance && binCap && !binCap.includes(miBinance)) {
        return res.json({
          exito: false,
          mensaje: 'El comprobante de Binance Pay no corresponde a nuestra cuenta receptora.',
          datos
        });
      }
    } else {
      const coincideTel = miTel && telCap && telCap === miTel;
      const coincideCed = miCed && cedCap && cedCap.includes(miCed);
      if ((telCap || cedCap) && !coincideTel && !coincideCed) {
        return res.json({
          exito: false,
          mensaje: 'Los datos del destinatario (teléfono o cédula) no coinciden con nuestra cuenta de Pago Móvil.',
          datos
        });
      }
    }

    const montoOrden = ticket
      ? Number(ticket.montoEsperado) || 0
      : resolverMontoEsperadoServidor(totalBs, paquete);
    const montoPagadoIA = Number(datos.montoNumerico) > 0
      ? Number(datos.montoNumerico)
      : parsearMontoFlexible(datos.monto);

    if (montoPagadoIA <= 0) {
      return res.json({
        exito: false,
        mensaje: 'No se pudo leer con claridad el monto pagado en el comprobante.',
        datos
      });
    }
    if (montoOrden > 0) {
      const margenExtra = Math.max(150, montoOrden * 0.20);
      const maximoPermitido = montoOrden + margenExtra;
      if ((montoPagadoIA + 0.50) < montoOrden) {
        return res.json({
          exito: false,
          mensaje: 'Monto insuficiente: el comprobante es por Bs. ' + montoPagadoIA.toFixed(2) + ' y tu orden es de Bs. ' + montoOrden.toFixed(2) + '.',
          datos
        });
      }
      if (montoPagadoIA > maximoPermitido) {
        return res.json({
          exito: false,
          mensaje: 'El monto del comprobante (Bs. ' + montoPagadoIA.toFixed(2) + ') excede el límite permitido para este paquete (máx. Bs. ' + maximoPermitido.toFixed(2) + ').',
          datos
        });
      }
    } else {
      return res.json({
        exito: false,
        mensaje: 'No se detectó el monto de tu orden. Vuelve a seleccionar el paquete desde la tienda.',
        datos
      });
    }
    return res.json({ exito: true, datos });
  } catch (e) {
    console.error('⚠️ Error Gemini leer-comprobante:', e.message);
    return res.status(500).json({ exito: false, mensaje: 'No se pudo analizar la imagen.\nIntenta con una captura más nítida.' });
  }
});

const referenciasEnProceso = new Set();

app.post('/api/ordenes', async function(req, res) {
  const d = req.body;
  let refSegura = '';
  try {
    if (!d.captureBase64 || !String(d.captureBase64).startsWith('data:image')) {
      return res.status(400).json({ exito: false, mensaje: '⚠️ Debes adjuntar el capture del comprobante.' });
    }
    const ticket = obtenerTicketCompra(req);
    const clienteAuth = obtenerClienteOpcional(req);
    const juegoOrden = ticket ? ticket.juego : (d.juego || 'Free Fire');
    const paqueteOrden = ticket ? ticket.paquete : (d.paquete || '');
    const productIdOrden = ticket ? ticket.productId : (d.productId || FREEFIRE_DIRECT_ID);
    const cantidadOrden = ticket ? Number(ticket.cantidad) || 1 : (Number(d.cantidad) || 1);
    const totalBsOrden = ticket ? String(ticket.totalBs) : String(d.totalBs || '0');
    const playerIdOrden = ticket ? ticket.playerId : String(d.playerId || '');
    const nicknameOrden = ticket ? ticket.nickname : (d.nickname || 'Jugador');
    const mimeMatch = String(d.captureBase64).match(/^data:(image\/[a-zA-Z0-9+.-]+);base64,/);
    const mimeType = mimeMatch ? mimeMatch[1] : 'image/jpeg';
    const datosIA = await analizarComprobanteConGemini(d.captureBase64, mimeType);

    if (datosIA.esComprobanteValido === false) {
      return res.status(400).json({
        exito: false,
        mensaje: '⚠️ Comprobante rechazado: ' + (datosIA.motivoRechazo || 'Sube un capture de pago válido.')
      });
    }
    if (datosIA.estaCompleto === false) {
      return res.status(400).json({
        exito: false,
        mensaje: '⚠️ Comprobante incompleto: sube la captura completa donde se vea el estado exitoso, monto y referencia.'
      });
    }
    if (datosIA.posibleEdicion === true) {
      return res.status(400).json({
        exito: false,
        mensaje: '⚠️ Comprobante alterado: ' + (datosIA.motivoEdicion || 'Sube la captura original sin editar.')
      });
    }

    const rowUbi = await dbGet("SELECT value FROM app_settings WHERE key = 'ubi_email'").catch(function() { return null; });
    const rowBin = await dbGet("SELECT value FROM app_settings WHERE key = 'binance_id'").catch(function() { return null; });
    const rowTel = await dbGet("SELECT value FROM app_settings WHERE key = 'pago_movil_telefono'").catch(function() { return null; });
    const rowCed = await dbGet("SELECT value FROM app_settings WHERE key = 'pago_movil_cedula'").catch(function() { return null; });

    const telPanel = String(rowTel?.value || '').replace(/\D/g, '').slice(-10);
    const cedPanel = String(rowCed?.value || '').replace(/\D/g, '');
    const binPanel = String(rowBin?.value || '').trim().toLowerCase();

    const miTel = (telPanel && telPanel !== '04120000000' && telPanel !== '4120000000')
      ? telPanel
      : String(process.env.MI_TELEFONO_PM || '').replace(/\D/g, '').slice(-10);
    const miCed = (cedPanel && cedPanel !== '00000000')
      ? cedPanel
      : String(process.env.MI_CEDULA_PM || '').replace(/\D/g, '');
    const miBinance = (binPanel && binPanel !== '000000000')
      ? binPanel
      : String(process.env.MI_BINANCE_ID || '').trim().toLowerCase();
    const miUbi = String(rowUbi?.value || process.env.MI_UBI_EMAIL || '').trim().toLowerCase();

    const telCap = String(datosIA.telefonoDestino || '').replace(/\D/g, '').slice(-10);
    const cedCap = String(datosIA.cedulaDestino || '').replace(/\D/g, '');
    const binCap = String(datosIA.destinoBinance || '').trim().toLowerCase();
    const ubiCap = String(datosIA.destinoUbi || '').trim().toLowerCase();
    const rawTodo = JSON.stringify(datosIA).toLowerCase();

    const esUbi = /ubi/i.test(datosIA.banco || '') || Boolean(ubiCap) || (miUbi && rawTodo.includes(miUbi));
    const esBinance = !esUbi && (/binance/i.test(datosIA.banco || '') || Boolean(binCap));

    if (esUbi) {
      if (miUbi && ubiCap && !ubiCap.includes(miUbi) && !rawTodo.includes(miUbi)) {
        return res.status(400).json({
          exito: false,
          mensaje: '⚠️ El comprobante de Ubi App no corresponde a nuestro correo oficial.'
        });
      }
    } else if (esBinance) {
      if (miBinance && binCap && !binCap.includes(miBinance)) {
        return res.status(400).json({
          exito: false,
          mensaje: '⚠️ El comprobante de Binance Pay no corresponde a nuestra cuenta receptora.'
        });
      }
    } else {
      const coincideTel = miTel && telCap && telCap === miTel;
      const coincideCed = miCed && cedCap && cedCap.includes(miCed);
      if ((telCap || cedCap) && !coincideTel && !coincideCed) {
        return res.status(400).json({
          exito: false,
          mensaje: '⚠️ Los datos del destinatario (teléfono o cédula) no coinciden con nuestra cuenta de Pago Móvil.'
        });
      }
    }

    const montoOrden = ticket
      ? Number(ticket.montoEsperado) || 0
      : resolverMontoEsperadoServidor(totalBsOrden, paqueteOrden);
    const montoPagadoIA = Number(datosIA.montoNumerico) > 0
      ? Number(datosIA.montoNumerico)
      : parsearMontoFlexible(datosIA.monto);

    if (montoPagadoIA <= 0) {
      return res.status(400).json({
        exito: false,
        mensaje: 'No se pudo leer con claridad el monto pagado en el comprobante.'
      });
    }
    if (montoOrden > 0) {
      const margenExtra = Math.max(150, montoOrden * 0.20);
      const maximoPermitido = montoOrden + margenExtra;
      if ((montoPagadoIA + 0.50) < montoOrden) {
        return res.status(400).json({
          exito: false,
          mensaje: 'Monto insuficiente: el comprobante es por Bs. ' + montoPagadoIA.toFixed(2) + ' y tu orden es de Bs. ' + montoOrden.toFixed(2) + '.'
        });
      }
      if (montoPagadoIA > maximoPermitido) {
        return res.status(400).json({
          exito: false,
          mensaje: 'El monto del comprobante (Bs. ' + montoPagadoIA.toFixed(2) + ') excede el límite permitido para este paquete (máx. Bs. ' + maximoPermitido.toFixed(2) + ').'
        });
      }
    } else {
      return res.status(400).json({
        exito: false,
        mensaje: 'No se detectó el monto de tu orden. Vuelve a seleccionar el paquete desde la tienda.'
      });
    }

    const refCompleta = String(datosIA.referencia || '').replace(/\D/g, '');
    if (refCompleta.length < 6) {
      return res.status(400).json({
        exito: false,
        mensaje: '⚠️ Captura incompleta: deben verse al menos los últimos 6 dígitos de la referencia.'
      });
    }
    refSegura = refCompleta.slice(-6);
    if (referenciasEnProceso.has(refSegura)) {
      return res.status(429).json({
        exito: false,
        mensaje: '⏳ Ya estamos procesando la referencia #' + refSegura + ', espera un segundo...'
      });
    }
    referenciasEnProceso.add(refSegura);

    const dup = await dbGet(
      "SELECT id FROM store_orders WHERE (referencia = ? OR referencia LIKE ?) AND estado != 'rechazada'",
      [refSegura, '%' + refSegura]
    );
    if (dup) {
      return res.status(400).json({
        exito: false,
        mensaje: 'Referencia ya registrada anteriormente (Orden #' + dup.id + ').'
      });
    }

    const soloManual = /2398|6160/.test(String(paqueteOrden || '')) ? 1 : 0;
    const bancoFinal = datosIA.banco || d.bancoOrigen || 'Pago Móvil';
    const montoIAFinal = datosIA.monto || (montoPagadoIA ? 'Bs. ' + montoPagadoIA.toFixed(2) : '');
    const fechaFinal = datosIA.fechaHora || d.fechaPago || new Date().toLocaleString('es-VE');
    const customerIdFinal = clienteAuth ? Number(clienteAuth.id) : null;

    const r = await dbRun(
      'INSERT INTO store_orders (customer_id, origen, juego, paquete, product_id, cantidad, total_bs, player_id, nickname, fecha_pago, banco_origen, referencia, monto_leido_ia, solo_manual) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [
        customerIdFinal, d.origen || 'Web', juegoOrden, paqueteOrden, productIdOrden,
        cantidadOrden, totalBsOrden, playerIdOrden, nicknameOrden, fechaFinal,
        bancoFinal, refSegura, montoIAFinal, soloManual
      ]
    );
    const ordenId = r.lastID;
    const ext = d.captureBase64.includes('image/png') ? 'png' : 'jpg';
    const nombreArchivo = 'orden_' + ordenId + '.' + ext;
    fs.writeFileSync(path.join(CAPTURES_DIR, nombreArchivo), Buffer.from(d.captureBase64.split(',')[1], 'base64'));
    await dbRun("UPDATE store_orders SET capture_url = ? WHERE id = ?", ['/captures/' + nombreArchivo, ordenId]);
    limpiarCookieTicketCompra(req, res);
    io.emit('nueva_recarga_web', { id: ordenId, jugador: nicknameOrden, paquete: paqueteOrden });

    const cfgAutoWeb = await dbGet("SELECT value FROM app_settings WHERE key = 'auto_web'").catch(function() { return null; });
    if (cfgAutoWeb && cfgAutoWeb.value === '1' && !soloManual) {
      const ordenCreada = await dbGet("SELECT * FROM store_orders WHERE id = ?", [ordenId]);
      if (ordenCreada) {
        ejecutarEntregaStoreOrder(ordenCreada).then(function() {
          io.emit('nueva_recarga_web', { id: ordenId, jugador: nicknameOrden, paquete: paqueteOrden });
        }).catch(function(errAuto) {
          console.error('⚠️ Error auto-aprobando Web #' + ordenId + ':', errAuto.message);
        });
      }
    }

    res.json({ exito: true, ordenId, referencia: refSegura });
  } catch (e) {
    res.status(500).json({ exito: false, mensaje: e.message });
  } finally {
    if (refSegura) referenciasEnProceso.delete(refSegura);
  }
});

app.get('/api/ordenes/:id/estado', async function(req, res) {
  const orden = await dbGet(
    'SELECT id, origen, juego, paquete, cantidad, total_bs, player_id, nickname, fecha_pago, banco_origen, referencia, capture_url, estado, metodo_entrega, motivo_rechazo, created_at FROM store_orders WHERE id = ?',
    [req.params.id]
  );
  if (!orden) return res.status(404).json({ exito: false });
  res.json({
    exito: true,
    estado: orden.estado,
    motivoRechazo: orden.motivo_rechazo,
    orden
  });
});

app.get('/api/recargas', authenticateToken, requirePerm('manage_recargas'), async function(req, res) {
  const rows = await dbAll("SELECT * FROM store_orders ORDER BY id DESC LIMIT 150");
  res.json(rows);
});

app.post('/api/recargas/manual/verificar-pases', authenticateToken, requirePerm('manage_recargas'), async function(req, res) {
  try {
    const playerId = String(req.body.playerId || '').trim();
    if (!playerId || !/^\d+$/.test(playerId)) {
      return res.status(400).json({ ok: false, error: 'Ingresa un ID de jugador válido (solo números).' });
    }

    if (MODO_PRUEBA) {
      return res.json({
        ok: true,
        modoPrueba: true,
        nivelesLibres: [6, 10, 15, 20, 25, 30]
      });
    }

    const nivelesLibres = await consultarPasesDisponiblesPagostore(playerId);
    return res.json({
      ok: true,
      modoPrueba: false,
      nivelesLibres
    });
  } catch (e) {
    return res.status(500).json({ ok: false, error: e.message || 'Error consultando Pagostore.' });
  }
});

app.post('/api/recargas/manual', authenticateToken, requirePerm('manage_recargas'), async function(req, res) {
  try {
    const juego = String(req.body.juego || 'Free Fire').trim();
    const cantidad = Math.max(1, Number(req.body.cantidad) || 1);
    const paqueteTexto = String(req.body.paquete || '').trim() || (cantidad + ' Diamantes');
    const playerId = String(req.body.playerId || '').trim();
    const nickname = String(req.body.nickname || '').trim() || 'Jugador';
    const totalBs = String(req.body.totalBs || '0').trim();
    const modalidadFF = String(req.body.modalidadFF || 'directo').toLowerCase();
    const ejecutarAhora = req.body.ejecutarAhora !== false;
    const productId = String(req.body.productId || FREEFIRE_DIRECT_ID).trim();

    if (!juego || !playerId) {
      return res.status(400).json({ ok: false, error: 'Juego y Player ID son obligatorios.' });
    }
    const esFF = /free\s*fire/i.test(juego);
    const tipoEntregaElegido = (esFF && modalidadFF === 'pase') ? 'pase' : 'directo';

    const refManual = 'MAN' + Date.now().toString().slice(-6);
    const actor = req.user.name + ' (' + req.user.role + ')';
    const fechaManual = new Date().toLocaleString('es-VE');
    const etiquetaModalidad = tipoEntregaElegido === 'pase' ? 'Pase de Nivel' : 'Directo';
    const descPaquete = esFF
      ? (paqueteTexto + ' [' + etiquetaModalidad + ']')
      : (cantidad + ' × ' + paqueteTexto);

    const ins = await dbRun(
      "INSERT INTO store_orders (origen, juego, paquete, product_id, cantidad, total_bs, player_id, nickname, fecha_pago, banco_origen, referencia, monto_leido_ia, solo_manual, estado, aprobado_por) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      ['Panel Manual', juego, descPaquete, productId, cantidad, totalBs, playerId, nickname, fechaManual, 'Manual Panel', refManual, totalBs, 0, 'pendiente', actor]
    );

    let orden = await dbGet("SELECT * FROM store_orders WHERE id = ?", [ins.lastID]);
    let resultadoEntrega = { mensaje: 'Orden manual #' + orden.id + ' creada.' };

    if (ejecutarAhora) {
      resultadoEntrega = await ejecutarEntregaStoreOrder(orden, {
        forzarPase: esFF && tipoEntregaElegido === 'pase',
        forzarDirecto: !esFF || tipoEntregaElegido === 'directo'
      });
      orden = await dbGet("SELECT * FROM store_orders WHERE id = ?", [ins.lastID]);
    }

    await logAudit(req, 'Recarga manual #' + orden.id, 'Recargas Manuales', juego + ' | ' + descPaquete + ' | ID: ' + playerId);
    io.emit('nueva_recarga_web', { id: orden.id, jugador: nickname, paquete: descPaquete });

    res.json({
      ok: true,
      ordenId: orden.id,
      orden,
      mensaje: resultadoEntrega.mensaje
    });
  } catch (e) {
    res.status(400).json({ ok: false, error: e.message || 'No se pudo procesar la recarga manual.' });
  }
});

app.post('/api/recargas/:id/aprobar', authenticateToken, requirePerm('manage_recargas'), async function(req, res) {
  try {
    const modo = String(req.body.modo || 'api').toLowerCase();
    const orden = await dbGet("SELECT * FROM store_orders WHERE id = ?", [req.params.id]);
    if (!orden) return res.status(404).json({ error: 'Orden no encontrada' });

    const actor = req.user.name + ' (' + req.user.role + ')';
    await dbRun("UPDATE store_orders SET aprobado_por = ? WHERE id = ?", [actor, orden.id]);

    if (modo === 'manual') {
      await dbRun(
        "UPDATE store_orders SET estado = 'completada', metodo_entrega = 'Manual', updated_at = ? WHERE id = ?",
        [new Date().toISOString(), orden.id]
      );
      await logAudit(req, 'Aprobó recarga Manual #' + orden.id, 'Recargas Web');
      return res.json({ ok: true, mensaje: '✅ Orden #' + orden.id + ' marcada como completada (Manual).' });
    }

    if (orden.solo_manual) {
      return res.status(400).json({ error: 'Este paquete es exclusivo para entrega Manual.' });
    }

    const resEntrega = await ejecutarEntregaStoreOrder(orden);
    await logAudit(req, 'Procesó recarga API #' + orden.id, 'Recargas Web', resEntrega.mensaje);
    return res.json({ ok: true, mensaje: resEntrega.mensaje });
  } catch (e) {
    return res.status(400).json({ error: 'Error procesando orden: ' + e.message });
  }
});

var rechazarOrdenHandler = async function(req, res) {
  try {
    const orden = await dbGet("SELECT * FROM store_orders WHERE id = ?", [req.params.id]);
    if (!orden) return res.status(404).json({ ok: false, error: 'Orden no encontrada' });
    if (orden.estado === 'completada') {
      return res.status(400).json({ ok: false, error: 'La orden #' + orden.id + ' ya está completada y no se puede rechazar.' });
    }
    const motivo = String((req.body && (req.body.motivo || req.body.reason)) || '').trim() || 'Rechazada desde el panel';
    const actor = req.user.name + ' (' + req.user.role + ')';
    await dbRun(
      "UPDATE store_orders SET estado = 'rechazada', motivo_rechazo = ?, aprobado_por = ?, updated_at = ? WHERE id = ?",
      [motivo, actor, new Date().toISOString(), orden.id]
    );
    await logAudit(req, 'Rechazó recarga #' + orden.id, 'Recargas Web', motivo);
    return res.json({ ok: true, mensaje: '❌ Orden #' + orden.id + ' rechazada.', orden: { id: orden.id, estado: 'rechazada', motivo_rechazo: motivo } });
  } catch (e) {
    return res.status(400).json({ ok: false, error: 'Error rechazando orden: ' + e.message });
  }
};
app.post('/api/recargas/:id/rechazar', authenticateToken, requirePerm('manage_recargas'), rechazarOrdenHandler);
app.post('/api/ordenes/:id/rechazar', authenticateToken, requirePerm('manage_recargas'), rechazarOrdenHandler);
app.put('/api/recargas/:id/rechazar', authenticateToken, requirePerm('manage_recargas'), rechazarOrdenHandler);
app.put('/api/ordenes/:id/rechazar', authenticateToken, requirePerm('manage_recargas'), rechazarOrdenHandler);
app.delete('/api/recargas/:id/rechazar', authenticateToken, requirePerm('manage_recargas'), rechazarOrdenHandler);
app.delete('/api/ordenes/:id/rechazar', authenticateToken, requirePerm('manage_recargas'), rechazarOrdenHandler);

// ==========================================
// 12.7 CATÁLOGO DINÁMICO DE JUEGOS Y PAQUETES
// ==========================================
function slugifyGameName(nombre) {
  return String(nombre || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '')
    .trim() || ('juego' + Date.now());
}

function mapGameRow(row) {
  let paquetes = [];
  try { paquetes = JSON.parse(row.paquetes_json || '[]'); } catch (_) {}
  return {
    id: row.id,
    slug: row.slug,
    nombre: row.nombre,
    logo: row.logo,
    central_id: row.central_id || paquetes[0]?.central_id || '',
    categoria: row.categoria || 'juegos',
    descripcion: row.descripcion || 'Recarga de forma instantánea.',
    soporta_pase: Boolean(row.soporta_pase),
    activo: Boolean(row.activo),
    paquetes
  };
}

app.get('/api/tienda/juegos', async (req, res) => {
  try {
    const rows = await dbAll("SELECT * FROM store_games WHERE activo = 1 ORDER BY id ASC");
    res.json({ ok: true, juegos: rows.map(mapGameRow) });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

app.get('/api/juegos', authenticateToken, async (req, res) => {
  try {
    const rows = await dbAll("SELECT * FROM store_games ORDER BY id ASC");
    res.json({ ok: true, juegos: rows.map(mapGameRow) });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

app.post('/api/juegos', authenticateToken, requirePerm('manage_recargas'), async (req, res) => {
  try {
    const nombre = String(req.body.nombre || '').trim();
    const logo = String(req.body.logo || '').trim();
    const categoria = String(req.body.categoria || 'juegos').trim();
    const descripcion = String(req.body.descripcion || ('Recarga ' + nombre + ' de forma instantánea.')).trim();
    const soporta_pase = req.body.soporta_pase ? 1 : 0;
    const paquetes = Array.isArray(req.body.paquetes) ? req.body.paquetes : [];

    if (!nombre || !logo) {
      return res.status(400).json({ error: 'Nombre y Logo del juego son obligatorios.' });
    }
    if (!paquetes.length) {
      return res.status(400).json({ error: 'Agrega al menos un paquete con cantidad, precio e ID de Central.' });
    }

    const central_id = String(req.body.central_id || paquetes[0]?.central_id || '').trim();

    let slug = slugifyGameName(nombre);
    const existeSlug = await dbGet("SELECT id FROM store_games WHERE slug = ?", [slug]);
    if (existeSlug) slug = slug + '_' + Date.now().toString().slice(-4);

    const r = await dbRun(
      `INSERT INTO store_games (slug, nombre, logo, central_id, categoria, descripcion, soporta_pase, paquetes_json, activo)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1)`,
      [slug, nombre, logo, central_id, categoria, descripcion, soporta_pase, JSON.stringify(paquetes)]
    );

    await logAudit(req, 'Registró juego: ' + nombre, 'Juegos', 'Paquetes: ' + paquetes.length);
    const creado = await dbGet("SELECT * FROM store_games WHERE id = ?", [r.lastID]);
    res.json({ ok: true, juego: mapGameRow(creado) });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.put('/api/juegos/:id', authenticateToken, requirePerm('manage_recargas'), async (req, res) => {
  try {
    const actual = await dbGet("SELECT * FROM store_games WHERE id = ?", [req.params.id]);
    if (!actual) return res.status(404).json({ error: 'Juego no encontrado.' });

    const nombre = String(req.body.nombre || actual.nombre).trim();
    const logo = String(req.body.logo || actual.logo).trim();
    const paquetes = Array.isArray(req.body.paquetes) ? req.body.paquetes : JSON.parse(actual.paquetes_json || '[]');
    const central_id = String(req.body.central_id || paquetes[0]?.central_id || actual.central_id || '').trim();
    const categoria = String(req.body.categoria || actual.categoria || 'juegos').trim();
    const descripcion = String(req.body.descripcion || actual.descripcion || '').trim();
    const soporta_pase = req.body.soporta_pase !== undefined ? (req.body.soporta_pase ? 1 : 0) : actual.soporta_pase;
    const activo = req.body.activo !== undefined ? (req.body.activo ? 1 : 0) : actual.activo;

    await dbRun(
      `UPDATE store_games
       SET nombre = ?, logo = ?, central_id = ?, categoria = ?, descripcion = ?, soporta_pase = ?, paquetes_json = ?, activo = ?
       WHERE id = ?`,
      [nombre, logo, central_id, categoria, descripcion, soporta_pase, JSON.stringify(paquetes), activo, req.params.id]
    );

    await logAudit(req, 'Editó juego: ' + nombre, 'Juegos', 'Paquetes: ' + paquetes.length);
    const actualizado = await dbGet("SELECT * FROM store_games WHERE id = ?", [req.params.id]);
    res.json({ ok: true, juego: mapGameRow(actualizado) });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.delete('/api/juegos/:id', authenticateToken, requirePerm('manage_recargas'), async (req, res) => {
  try {
    const actual = await dbGet("SELECT * FROM store_games WHERE id = ?", [req.params.id]);
    if (!actual) return res.status(404).json({ error: 'Juego no encontrado.' });

    await dbRun("DELETE FROM store_games WHERE id = ?", [req.params.id]);
    await logAudit(req, 'Eliminó juego: ' + actual.nombre, 'Juegos');
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ==========================================
// 12.8 DISEÑO DE TIENDA (FONDO Y BANNERS DINÁMICOS)
// ==========================================
app.get('/api/tienda/apariencia', async function(req, res) {
  try {
    const row = await dbGet("SELECT value FROM app_settings WHERE key = 'tienda_apariencia'");
    let data = {
      fondo_tipo: 'imagen',
      fondo_url: 'bin/fondo3.png',
      fondo_color: '#070b14',
      gradiente_inicio: '#070b14',
      gradiente_fin: '#131b36',
      banner_tiempo: 5,
      banner_efecto: 'fade',
      banners: [{
        id: 'banner_naruto',
        fondo: 'bin/naruto2.png',
        logo: 'bin/titulofreefireblank.png',
        etiqueta: '🔥 REGRESA NARUTO',
        enlace: 'buy.html?juego=freefire'
      }]
    };
    if (row && row.value) {
      try {
        const parsed = JSON.parse(row.value);
        data = { ...data, ...parsed };
      } catch (_) {}
    }
    return res.json({ ok: true, apariencia: data });
  } catch (e) {
    return res.status(500).json({ ok: false, error: e.message });
  }
});

app.post('/api/admin/tienda/apariencia', authenticateToken, requirePerm('manage_recargas'), async function(req, res) {
  try {
    const fondo_tipo = String(req.body.fondo_tipo || 'imagen').trim();
    const fondo_url = String(req.body.fondo_url || 'bin/fondo3.png').trim();
    const fondo_color = String(req.body.fondo_color || '#070b14').trim();
    const gradiente_inicio = String(req.body.gradiente_inicio || '#070b14').trim();
    const gradiente_fin = String(req.body.gradiente_fin || '#131b36').trim();
    const banner_tiempo = Math.max(1, Math.min(60, Number(req.body.banner_tiempo) || 5));
    const banner_efecto = String(req.body.banner_efecto || 'fade').trim();
    const banners = Array.isArray(req.body.banners) ? req.body.banners : [];
    const payload = {
      fondo_tipo,
      fondo_url,
      fondo_color,
      gradiente_inicio,
      gradiente_fin,
      banner_tiempo,
      banner_efecto,
      banners
    };
    const now = new Date().toISOString();

    await dbRun(
      "INSERT INTO app_settings (key, value, updated_at) VALUES ('tienda_apariencia', ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
      [JSON.stringify(payload), now]
    );

    await logAudit(req, 'Actualizó diseño y banners de la tienda', 'Diseño Web');
    return res.json({ ok: true, apariencia: payload });
  } catch (e) {
    return res.status(500).json({ ok: false, error: 'Error guardando diseño web: ' + e.message });
  }
});

// ==========================================
// 13. SOCKETS EN TIEMPO REAL Y VALIDACIÓN DE JUGADOR
// ==========================================
io.on('connection', (socket) => {
  socket.on('join_owner', (token) => {
    try {
      const decoded = jwt.verify(token, JWT_SECRET);
      dbGet("SELECT id, parent_id FROM users WHERE id = ?", [decoded.id]).then(u => {
        if (u) {
          const ownerId = u.parent_id || u.id;
          socket.join('owner_' + ownerId);
        }
      });
    } catch (_) {}
  });

  socket.on('register_pases_bridge', (data) => {
    const secretEsperado = (process.env.BRIDGE_TOKEN || 'NEONBIT_PUENTE_2026').trim();
    if (data && data.token === secretEsperado) {
      tabletBridgeSocket = socket;
      console.log('📱 Tablet puente de pases conectada:', socket.id);
    }
  });

  socket.on('bridge_pases_result', (data) => {
    if (!data || !data.requestId) return;
    const pending = pendingBridgeRequests.get(data.requestId);
    if (!pending) return;
    clearTimeout(pending.timer);
    pendingBridgeRequests.delete(data.requestId);
    if (data.ok && Array.isArray(data.niveles)) {
      pending.resolve(data.niveles);
    } else {
      pending.reject(new Error(data.error || 'Error en tablet puente'));
    }
  });

  socket.on('disconnect', () => {
    if (tabletBridgeSocket && tabletBridgeSocket.id === socket.id) {
      tabletBridgeSocket = null;
      console.warn('⚠️ Tablet puente desconectada');
    }
  });
});





function resolverProductIdJugador(req) {
  const raw =
    req.body?.productId ??
    req.body?.product_id ??
    req.query?.productId ??
    req.query?.product_id ??
    '';
  const limpio = String(raw).trim();
  return limpio || FREEFIRE_DIRECT_ID || 'e7d8be5d-de17-4731-a3a0-9c6554c5ca78';
}

async function validarJugadorCentralOne({ uid, juego, productId }) {
  const prodFinal = (productId && String(productId).trim().length > 20)
    ? String(productId).trim()
    : (FREEFIRE_DIRECT_ID || 'e7d8be5d-de17-4731-a3a0-9c6554c5ca78');

  const bodyPayload = {
    product_id: prodFinal,
    target_payload: { player_id: String(uid) }
  };

  try {
    const datos = await coFetch('/player/validate', {
      method: 'POST',
      body: JSON.stringify(bodyPayload)
    });

    if (datos && datos.status === 'valid') {
      const nick = datos.player?.name || datos.nickname || 'Jugador Verificado';
      return {
        httpStatus: 200,
        payload: {
          exito: true,
          ok: true,
          nickname: nick,
          player: { name: nick },
          allowManualNickname: false
        }
      };
    }

    if (datos && datos.status === 'invalid') {
      return {
        httpStatus: 200,
        payload: {
          exito: false,
          ok: false,
          code: 'PLAYER_INVALID',
          allowManualNickname: false,
          mensaje: 'El ID del jugador no existe en ' + (juego || 'el juego') + '.'
        }
      };
    }

    return {
      httpStatus: 200,
      payload: {
        exito: false,
        ok: false,
        code: 'PLAYER_VALIDATE_FAILED',
        allowManualNickname: true,
        mensaje: 'No se pudo verificar el ID automáticamente en este momento.'
      }
    };
  } catch (err) {
    console.error('⚠️ Error validarJugadorCentralOne:', err.status || '', err.message);
    if (err.status === 404) {
      return {
        httpStatus: 200,
        payload: {
          exito: false,
          ok: false,
          code: 'PLAYER_VALIDATE_404',
          allowManualNickname: true,
          mensaje: 'No se pudo consultar el jugador automáticamente (404). Revisa el product_id o continúa con el ID.'
        }
      };
    }
    throw err;
  }
}

app.all('/api/validar-jugador', async (req, res) => {
  const uid = String(
    req.body?.uid || req.body?.playerId || req.query?.uid || req.query?.playerId || ''
  ).trim();
  const juego = String(req.body?.juego || req.query?.juego || 'Free Fire').trim();
  const productId = resolverProductIdJugador(req);

  if (!uid || !/^\d+$/.test(uid)) {
    return res.status(400).json({
      exito: false,
      ok: false,
      mensaje: 'El ID debe contener solo números.'
    });
  }

  if (MODO_PRUEBA) {
    return res.json({
      exito: true,
      ok: true,
      nickname: 'Jugador_Demo_' + uid,
      player: { name: 'Jugador_Demo_' + uid },
      allowManualNickname: false
    });
  }

  try {
    const resultado = await validarJugadorCentralOne({ uid, juego, productId });
    return res.status(resultado.httpStatus).json(resultado.payload);
  } catch (e) {
    return res.status(500).json({
      exito: false,
      ok: false,
      code: 'PLAYER_VALIDATE_ERROR',
      allowManualNickname: true,
      mensaje: 'Error de conexión al intentar validar el ID.'
    });
  }
});

app.get('/api/verificar-jugador', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const uid = String(req.query.playerId || req.query.uid || '').trim();
  const juego = String(req.query.juego || 'Free Fire').trim();
  const productId = resolverProductIdJugador(req);

  if (!uid || !/^\d+$/.test(uid)) {
    return res.status(400).json({
      exito: false,
      ok: false,
      mensaje: 'El ID debe contener solo números.'
    });
  }

  if (MODO_PRUEBA) {
    return res.json({
      exito: true,
      ok: true,
      nickname: 'Jugador_Demo_' + uid,
      player: { name: 'Jugador_Demo_' + uid },
      allowManualNickname: false
    });
  }

  try {
    const resultado = await validarJugadorCentralOne({ uid, juego, productId });
    return res.status(resultado.httpStatus).json(resultado.payload);
  } catch (e) {
    return res.status(500).json({
      exito: false,
      ok: false,
      code: 'PLAYER_VALIDATE_ERROR',
      allowManualNickname: true,
      mensaje: 'Error de conexión al intentar verificar el ID.'
    });
  }
});










app.get('/api/descargar-puente-tablet', function(req, res) {
  const tokenSecret = (process.env.BRIDGE_TOKEN || 'NEONBIT_PUENTE_2026').trim();
  const twoCaptchaKey = (process.env.TWOCAPTCHA_API_KEY || '').trim();
  const hostHeader = req.get('host') || 'neonbitlatam.com';
  const esLocal = /^(localhost|127\.0\.0\.1|192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/i.test(hostHeader);
  const proto = esLocal ? 'http' : (req.headers['x-forwarded-proto'] || req.protocol || 'https');
  const hostPublico = proto + '://' + hostHeader;

  const scriptTablet = `const { io } = require('socket.io-client');
const puppeteer = require('puppeteer-extra');
const StealthPlugin = require('puppeteer-extra-plugin-stealth');
puppeteer.use(StealthPlugin());
const fs = require('fs');
const path = require('path');

const SERVER_URL = (process.env.SERVER_URL || process.argv[2] || ${JSON.stringify(hostPublico)}).trim();
const BRIDGE_TOKEN = (process.env.BRIDGE_TOKEN || ${JSON.stringify(tokenSecret)}).trim();
const TWOCAPTCHA_KEY = (process.env.TWOCAPTCHA_API_KEY || ${JSON.stringify(twoCaptchaKey)}).trim();
const USAR_2CAPTCHA = String(process.env.USAR_2CAPTCHA || '0').trim() === '1';

console.log('🔗 Conectando a servidor:', SERVER_URL);

const socket = io(SERVER_URL, {
  transports: ['polling', 'websocket'],
  reconnection: true,
  reconnectionDelay: 2000
});

socket.on('connect', () => {
  console.log('✅ Conectado al servidor con ID:', socket.id);
  socket.emit('register_pases_bridge', { token: BRIDGE_TOKEN });
});

socket.on('connect_error', (err) => {
  console.error('❌ Error de conexión Socket.IO:', err.message);
});

function rutaChromiumTermux() {
  const rutas = [
    '/data/data/com.termux/files/usr/bin/chromium-browser',
    '/data/data/com.termux/files/usr/bin/chromium'
  ];
  return rutas.find(r => fs.existsSync(r)) || 'chromium-browser';
}

let browserTablet = null;
let pageTablet = null;
let ultimaCaptchaUrlTablet = null;

async function resolverCaptchaEnTablet(pageUrl, captchaUrl, ua) {
  if (!USAR_2CAPTCHA) {
    throw new Error('Captcha DataDome detectado en tablet (USAR_2CAPTCHA=0)');
  }
  if (!TWOCAPTCHA_KEY) {
    throw new Error('Sin TWOCAPTCHA_API_KEY en tablet');
  }

  const urlLimpia = String(captchaUrl || '')
    .replace(/\\\\u0026/g, '&')
    .replace(/&amp;/g, '&')
    .replace(/\\\\\\//g, '/')
    .trim();

  if (!urlLimpia.includes('captcha-delivery.com')) {
    throw new Error('URL captcha inválida en tablet');
  }

  const ipResp = await fetch('https://api.ipify.org?format=json');
  const ipData = await ipResp.json();
  const miIpPublica = String(ipData.ip || '').trim();

  const taskPayload = {
    type: 'DataDomeSliderTask',
    websiteURL: 'https://pagostore.garena.com/?app=100067',
    captchaUrl: urlLimpia,
    userAgent: ua,
    proxyType: 'http',
    proxyAddress: miIpPublica,
    proxyPort: 80
  };

  console.log('🧩 Enviando tarea 2Captcha desde tablet (IP: ' + miIpPublica + ')...');
  const cResp = await fetch('https://api.2captcha.com/createTask', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ clientKey: TWOCAPTCHA_KEY, task: taskPayload })
  });
  const cData = await cResp.json();
  if (cData.errorId !== 0 || !cData.taskId) {
    throw new Error('2Captcha tablet: ' + (cData.errorDescription || JSON.stringify(cData)));
  }

  for (let i = 0; i < 20; i++) {
    await new Promise(r => setTimeout(r, 3500));
    const rResp = await fetch('https://api.2captcha.com/getTaskResult', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ clientKey: TWOCAPTCHA_KEY, taskId: cData.taskId })
    });
    const rData = await rResp.json();
    if (rData.status === 'ready' && rData.solution && rData.solution.cookie) {
      console.log('✅ Cookie DataDome guardada en perfil persistente de la tablet');
      return rData.solution.cookie;
    }
    if (rData.errorId && rData.errorId !== 0) {
      throw new Error('2Captcha tablet falló: ' + (rData.errorDescription || rData.errorCode));
    }
  }
  throw new Error('Timeout 2Captcha en tablet');
}

async function asegurarNavegadorTablet() {
  if (browserTablet && pageTablet && !pageTablet.isClosed()) {
    return pageTablet;
  }
  console.log('🌐 Abriendo Chromium Stealth con perfil persistente en tablet...');
  const perfilDir = path.join(__dirname, 'perfil_chrome');
  fs.mkdirSync(perfilDir, { recursive: true });

  browserTablet = await puppeteer.launch({
    executablePath: rutaChromiumTermux(),
    userDataDir: perfilDir,
    headless: false,
    args: [
      '--no-sandbox',
      '--disable-setuid-sandbox',
      '--disable-dev-shm-usage',
      '--disable-gpu',
      '--display=:0',
      '--window-size=1280,720',
      '--lang=es-CL,es'
    ]
  });

  pageTablet = await browserTablet.newPage();
  await pageTablet.setViewport({ width: 1280, height: 720 });

  pageTablet.on('response', async (res) => {
    try {
      if (res.status() === 403 && res.url().includes('garena.com')) {
        const txt = (await res.text().catch(() => '')).replace(/\\\\u0026/g, '&').replace(/\\\\\\//g, '/');
        const m = txt.match(/https:\\/\\/geo\\.captcha-delivery\\.com\\/captcha\\/\\?[^"'\\s]+/i);
        if (m) ultimaCaptchaUrlTablet = m[0];
      }
    } catch (_) {}
  });

  await pageTablet.goto('https://pagostore.garena.com/?app=100067&region=CL&language=es', { waitUntil: 'networkidle2', timeout: 35000 });
  await new Promise(r => setTimeout(r, 2000));

  await pageTablet.evaluate(() => {
    const opcionCl = Array.from(document.querySelectorAll('button, li, a, div, span')).find(el =>
      el.offsetParent !== null && /^(Chile|CL)$/i.test((el.innerText || '').trim())
    );
    if (opcionCl) opcionCl.click();
  });
  await new Promise(r => setTimeout(r, 400));

  await pageTablet.evaluate(() => {
    const btnSave = Array.from(document.querySelectorAll('button, a, div, span')).find(el =>
      el.offsetParent !== null && /^save$/i.test((el.innerText || '').trim())
    );
    if (btnSave) btnSave.click();
  });
  await new Promise(r => setTimeout(r, 1200));

  console.log('✅ Pagostore Chile listo en memoria persistente de la tablet');
  return pageTablet;
}

async function confirmarSalidaSiExiste(page) {
  for (let intento = 0; intento < 4; intento++) {
    const hizoClic = await page.evaluate(() => {
      const esVisible = (el) => {
        const rect = el.getBoundingClientRect();
        const st = window.getComputedStyle(el);
        return rect.width > 0 && rect.height > 0 && st.visibility !== 'hidden' && st.display !== 'none';
      };

      const textoBody = document.body.innerText || '';
      if (!/¿No es tu cuenta\?/i.test(textoBody)) return false;

      const candidatos = Array.from(document.querySelectorAll('button, [role="button"], a, div, span')).filter((el) => {
        if (!esVisible(el)) return false;
        const t = (el.innerText || '').trim();
        return /^salir$/i.test(t);
      });

      const btnModal = candidatos[candidatos.length - 1];
      if (btnModal) {
        btnModal.scrollIntoView({ block: 'center' });
        btnModal.click();
        return true;
      }
      return false;
    });

    if (hizoClic) {
      await new Promise((r) => setTimeout(r, 1200));
    } else {
      await new Promise((r) => setTimeout(r, 400));
    }
  }
}

async function escribirYEnviarId(page, uidVal) {
  await page.evaluate(() => {
    const esVisible = (el) => {
      const rect = el.getBoundingClientRect();
      const st = window.getComputedStyle(el);
      return rect.width > 0 && rect.height > 0 && st.visibility !== 'hidden' && st.display !== 'none';
    };

    document.querySelectorAll('div, section, aside').forEach((el) => {
      const st = window.getComputedStyle(el);
      if (st.position === 'fixed' && el.offsetWidth > 200 && el.offsetHeight > 200) {
        if (/ruleta|conjunto|evento|cerrar|close|×|✕/i.test(el.innerText || el.innerHTML || '')) {
          el.remove();
        }
      }
    });

    const btnSalirPagina = Array.from(document.querySelectorAll('button, [role="button"], a, span, div')).find((el) => {
      if (!esVisible(el)) return false;
      const t = (el.innerText || '').trim();
      return /^(salir|logout|cerrar sesión|cerrar sesion)$/i.test(t);
    });
    if (btnSalirPagina) {
      btnSalirPagina.click();
    }
  });

  await new Promise((r) => setTimeout(r, 600));
  await confirmarSalidaSiExiste(page);
  await new Promise((r) => setTimeout(r, 700));

  const inpHandle = await page.evaluateHandle(() => {
    return (
      Array.from(document.querySelectorAll('input')).find(el =>
        el.offsetParent !== null && el.type !== 'hidden' &&
        /id|jugador|player/i.test((el.placeholder || '') + ' ' + (el.name || '') + ' ' + (el.ariaLabel || ''))
      ) ||
      Array.from(document.querySelectorAll('input[type="text"], input[type="tel"], input[type="number"]')).find(el => el.offsetParent !== null) ||
      null
    );
  });

const element = inpHandle.asElement();
if (!element) throw new Error('No se encontró el campo de ID en Pagostore tablet');

  await element.click({ clickCount: 3 });
  await page.keyboard.press('Backspace').catch(() => {});
  await element.type(String(uidVal), { delay: 85 });
  await new Promise(r => setTimeout(r, 300));

  const clickedLogin = await page.evaluate(() => {
    const candidatos = Array.from(document.querySelectorAll('button, [role="button"], a, div, span')).filter(el => {
      if (el.offsetParent === null) return false;
      const t = (el.innerText || '').trim().toLowerCase();
      return t === 'iniciar sesión' || t === 'iniciar sesion' || t === 'login';
    });
    const btn = candidatos[candidatos.length - 1] || null;
    if (btn) {
      btn.click();
      return true;
    }
    return false;
  });

  if (!clickedLogin) {
    await page.keyboard.press('Enter').catch(() => {});
  }
  await new Promise(r => setTimeout(r, 4000));
}

async function consultarPagostoreDesdeTablet(uid) {
  const page = await asegurarNavegadorTablet();
  ultimaCaptchaUrlTablet = null;

  await escribirYEnviarId(page, uid);

  const iframeCap = await page.evaluate(() => {
    const ifr = document.querySelector('iframe[src*="captcha-delivery.com"]');
    return ifr ? ifr.src : null;
  });
  const retoUrl = iframeCap || ultimaCaptchaUrlTablet;

  if (retoUrl) {
    const uaActual = await page.evaluate(() => navigator.userAgent);
    const cookieStr = await resolverCaptchaEnTablet(page.url(), retoUrl, uaActual);
    const valCookie = cookieStr.replace(/^datadome=/i, '').split(';')[0].trim();
    await page.setCookie(
      { name: 'datadome', value: valCookie, domain: '.garena.com', path: '/', secure: true },
      { name: 'datadome', value: valCookie, domain: '.pagostore.com', path: '/', secure: true },
      { name: 'datadome', value: valCookie, domain: 'pagostore.garena.com', path: '/', secure: true }
    );
    await page.reload({ waitUntil: 'networkidle2', timeout: 30000 });
    await new Promise(r => setTimeout(r, 1500));
    await escribirYEnviarId(page, uid);
  }

  await page.evaluate(async () => {
    for (let ronda = 0; ronda < 3; ronda++) {
      let clics = 0;
      const candidatos = Array.from(document.querySelectorAll('button, a, div, span'));
      for (const el of candidatos) {
        const txt = ((el.innerText || el.textContent || '') + '').trim().toLowerCase();
        if (txt.length > 0 && txt.length < 30 && /ver\\s*m[aá]s|mostrar\\s*m[aá]s|ver\\s*todo|cargar\\s*m[aá]s|see\\s*more|show\\s*more|view\\s*more/.test(txt)) {
          try { el.click(); clics++; } catch (e) {}
        }
      }
      window.scrollTo(0, document.body.scrollHeight);
      await new Promise(r => setTimeout(r, 800));
      if (!clics) break;
    }
  }).catch(() => {});
  await new Promise(r => setTimeout(r, 500));

  const diag = await page.evaluate(() => {
    const texto = document.body.innerText || '';
    const okLogin = /Nombre\\s*de\\s*usuario|ID\\s*de\\s*jugador:\\s*\\d+/i.test(texto);
    const libres = [];
    if (okLogin) {
      [6, 10, 15, 20, 25, 30].forEach(nv => {
        const regex = new RegExp('(?:Aumento|Mejora|Level\\\\s*Up|Pase)[^"]{0,120}?(?:Nivel|Level|Lv\\\\.?)\\\\s*' + nv + '\\\\b', 'i');
        if (regex.test(texto)) libres.push(nv);
      });
    }
    return { okLogin, libres, preview: texto.replace(/\\s+/g, ' ').slice(0, 220) };
  });

  if (!diag.okLogin) {
    console.log('📄 Preview pantalla tablet:', diag.preview);
    throw new Error('No inició sesión en Pagostore tablet');
  }

  return diag.libres;
}

socket.on('bridge_check_pases', async (data) => {
  const { requestId, playerId } = data || {};
  console.log('🔎 Consultando ID ' + playerId + ' desde tablet (perfil persistente)...');
  try {
    const niveles = await consultarPagostoreDesdeTablet(playerId);
    console.log('✅ Niveles libres para ' + playerId + ':', niveles);
    socket.emit('bridge_pases_result', { requestId, ok: true, niveles });
  } catch (err) {
    console.error('⚠️ Error en tablet:', err.message);
    socket.emit('bridge_pases_result', { requestId, ok: false, error: err.message });
  }
});
`;
  res.type('text/plain').send(scriptTablet);
});






app.get('/panel', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'panel.html'));
});

app.use((req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

app.use((err, req, res, next) => {
  console.error('Error interno en ruta:', err);
  res.status(500).json({ error: err.message || 'Error interno del servidor' });
});

initDatabase().then(async () => {
  waBot.init({ port: PORT, internalKey: INTERNAL_API_KEY, sessionsDir: SESSIONS_DIR });
  server.listen(PORT, () => {
    waBot.restoreSessions().catch(function() {});
    console.log('🚀 NeonBit Server corriendo en http://localhost:' + PORT);
  });
});