const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const QRCode = require('qrcode');
const XLSX = require('xlsx');

const PORT = Number(process.env.PORT) || 3000;
const HOST = '0.0.0.0';
const PUBLIC_DIR = path.join(__dirname, 'public');
const DATA_DIR = path.join(__dirname, 'data');
const DB_PATH = path.join(DATA_DIR, 'db.json');
const BACKUP_PATH = path.join(DATA_DIR, 'backup-latest.json');
const BACKUP_INTERVAL_MS = 30 * 60 * 1000; // 30 minutes

// Load local .env file if present (zero dependencies, never overrides real env vars)
function loadLocalEnv() {
  const envPath = path.join(__dirname, '.env');
  if (!fs.existsSync(envPath)) return;
  try {
    const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
    for (const raw of lines) {
      const line = raw.trim();
      if (!line || line.startsWith('#')) continue;
      const eq = line.indexOf('=');
      if (eq === -1) continue;
      const key = line.slice(0, eq).trim();
      let val = line.slice(eq + 1).trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      if (key && process.env[key] === undefined) {
        process.env[key] = val;
      }
    }
  } catch (err) {
    console.warn('Could not read .env:', err.message);
  }
}
loadLocalEnv();

function normalizeSupabaseUrl(raw) {
  return String(raw || '')
    .trim()
    .replace(/\/rest\/v1\/?$/i, '')
    .replace(/\/+$/, '');
}

const SUPABASE_URL = normalizeSupabaseUrl(process.env.SUPABASE_URL);
const SUPABASE_KEY = String(process.env.SUPABASE_KEY || '').trim();
const SUPABASE_STATE_ID = String(process.env.SUPABASE_STATE_ID || 'main').trim() || 'main';

let supabaseStatus = {
  configured: Boolean(SUPABASE_URL && SUPABASE_KEY),
  url: SUPABASE_URL || null,
  lastSyncedAt: null,
  lastError: null
};

const GH_BACKUP_TOKEN = String(process.env.GITHUB_BACKUP_TOKEN || '').trim();
const GH_BACKUP_REPO = String(process.env.GITHUB_BACKUP_REPO || '').trim();
const GH_BACKUP_FILE = String(process.env.GITHUB_BACKUP_PATH || 'backup-latest.json').trim().replace(/^\/+/, '');
const GH_BACKUP_BRANCH = String(process.env.GITHUB_BACKUP_BRANCH || 'main').trim();

let lastGithubBackup = {
  configured: Boolean(GH_BACKUP_TOKEN && GH_BACKUP_REPO),
  repo: GH_BACKUP_REPO || null,
  file: GH_BACKUP_FILE,
  branch: GH_BACKUP_BRANCH,
  lastPushedAt: null,
  lastError: null
};

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2'
};

function createEmptyDb() {
  return {
    settings: {
      restaurantName: 'Mami Tiffen Stall',
      tableCount: 10,
      nextOrderNumber: 1,
      nextKotNumber: 1,
      categoryOrder: [],
      counterPin: process.env.COUNTER_PIN !== undefined ? String(process.env.COUNTER_PIN).trim() : '1234'
    },
    menu: [],
    orders: [],
    billRequests: {},
    waiterCall: null
  };
}

function ensureDb() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  if (!fs.existsSync(DB_PATH)) {
    fs.writeFileSync(DB_PATH, JSON.stringify(createEmptyDb(), null, 2), 'utf8');
  }
}

let db = null;

function loadDb() {
  ensureDb();
  try {
    db = JSON.parse(fs.readFileSync(DB_PATH, 'utf8'));
  } catch (err) {
    console.error('Failed to read db.json, recreating clean DB:', err);
    db = createEmptyDb();
    writeDbSync();
  }
  const empty = createEmptyDb();
  if (!db.settings) db.settings = empty.settings;
  if (!db.settings.restaurantName) db.settings.restaurantName = 'Mami Tiffen Stall';
  if (!Array.isArray(db.settings.categoryOrder)) db.settings.categoryOrder = [];
  if (db.settings.counterPin === undefined) {
    db.settings.counterPin = process.env.COUNTER_PIN !== undefined ? String(process.env.COUNTER_PIN).trim() : '1234';
  }
  if (!Array.isArray(db.menu)) db.menu = [];
  if (!Array.isArray(db.orders)) db.orders = [];
  if (!db.billRequests || typeof db.billRequests !== 'object') db.billRequests = {};
  if (!db.waiterCall || typeof db.waiterCall !== 'object') db.waiterCall = null;
}

// Serialized atomic save queue (prevents concurrent Windows rename collisions with 20-30 users)
let savePending = false;
let saveInFlight = false;

function writeDbSync() {
  const tmpPath = DB_PATH + '.tmp';
  fs.writeFileSync(tmpPath, JSON.stringify(db, null, 2), 'utf8');
  fs.renameSync(tmpPath, DB_PATH);
}

function saveDb() {
  if (saveInFlight) {
    savePending = true;
    return;
  }
  saveInFlight = true;
  const payload = JSON.stringify(db, null, 2);
  const tmpPath = `${DB_PATH}.${process.pid}.tmp`;
  fs.writeFile(tmpPath, payload, 'utf8', (writeErr) => {
    if (writeErr) {
      console.error('DB write error:', writeErr);
      saveInFlight = false;
      return;
    }
    fs.rename(tmpPath, DB_PATH, (renameErr) => {
      if (renameErr) {
        console.error('DB rename error (retrying sync):', renameErr);
        try {
          fs.writeFileSync(DB_PATH, payload, 'utf8');
        } catch (fallbackErr) {
          console.error('DB fallback write failed:', fallbackErr);
        }
        fs.unlink(tmpPath, () => {});
      }
      saveInFlight = false;
      if (savePending) {
        savePending = false;
        saveDb();
      }
    });
  });

  scheduleSupabaseSync();
}

// --- Permanent Cloud Storage: Supabase Postgres (via REST API, zero deps) ---
let supaSyncTimer = null;
let supaSyncInFlight = false;
let supaSyncPending = false;

function supabaseHeaders(extra = {}) {
  return {
    apikey: SUPABASE_KEY,
    Authorization: `Bearer ${SUPABASE_KEY}`,
    'Content-Type': 'application/json',
    ...extra
  };
}

function scheduleSupabaseSync() {
  if (!SUPABASE_URL || !SUPABASE_KEY) return;
  if (supaSyncTimer) clearTimeout(supaSyncTimer);
  supaSyncTimer = setTimeout(() => {
    supaSyncTimer = null;
    pushDbToSupabase();
  }, 250);
}

async function pushDbToSupabase() {
  if (!SUPABASE_URL || !SUPABASE_KEY) return { ok: false, skipped: true };
  if (supaSyncInFlight) {
    supaSyncPending = true;
    return { ok: false, queued: true };
  }
  supaSyncInFlight = true;
  try {
    const now = new Date().toISOString();
    const res = await fetch(`${SUPABASE_URL}/rest/v1/app_state?on_conflict=id`, {
      method: 'POST',
      headers: supabaseHeaders({ Prefer: 'resolution=merge-duplicates,return=minimal' }),
      body: JSON.stringify({
        id: SUPABASE_STATE_ID,
        data: {
          settings: db.settings,
          menu: db.menu,
          orders: db.orders,
          billRequests: db.billRequests,
          waiterCall: db.waiterCall
        },
        updated_at: now
      })
    });
    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`HTTP ${res.status}: ${errText.slice(0, 140)}`);
    }
    supabaseStatus.lastSyncedAt = now;
    supabaseStatus.lastError = null;
    return { ok: true, syncedAt: now };
  } catch (err) {
    supabaseStatus.lastError = err.message;
    console.error('Supabase sync error:', err.message);
    return { ok: false, error: err.message };
  } finally {
    supaSyncInFlight = false;
    if (supaSyncPending) {
      supaSyncPending = false;
      pushDbToSupabase();
    }
  }
}

async function loadFromSupabaseOnBoot() {
  if (!SUPABASE_URL || !SUPABASE_KEY) return false;
  try {
    const res = await fetch(
      `${SUPABASE_URL}/rest/v1/app_state?id=eq.${encodeURIComponent(SUPABASE_STATE_ID)}&select=data,updated_at`,
      { headers: supabaseHeaders() }
    );
    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`HTTP ${res.status}: ${errText.slice(0, 140)}`);
    }
    const rows = await res.json();
    if (Array.isArray(rows) && rows.length > 0 && rows[0].data && Array.isArray(rows[0].data.menu)) {
      const data = rows[0].data;
      const empty = createEmptyDb();
      const keepPin = process.env.COUNTER_PIN !== undefined ? String(process.env.COUNTER_PIN).trim() : db.settings.counterPin;
      db.settings = { ...empty.settings, ...(data.settings || {}) };
      if (!db.settings.counterPin && keepPin) db.settings.counterPin = keepPin;
      db.menu = data.menu;
      db.orders = Array.isArray(data.orders) ? data.orders : [];
      db.billRequests = data.billRequests && typeof data.billRequests === 'object' ? data.billRequests : {};
      db.waiterCall = data.waiterCall && typeof data.waiterCall === 'object' ? data.waiterCall : null;
      writeDbSync();
      writeRollingBackup();
      supabaseStatus.lastSyncedAt = rows[0].updated_at || new Date().toISOString();
      supabaseStatus.lastError = null;
      console.log(`🗄️  Loaded permanent data from Supabase (${db.menu.length} menu items, ${db.orders.length} orders)`);
      return true;
    }

    // First-time boot with empty Supabase table: seed from local db if available
    if (db.menu.length > 0 || db.orders.length > 0) {
      const pushed = await pushDbToSupabase();
      if (pushed.ok) {
        console.log(`🗄️  Migrated local data to Supabase (${db.menu.length} menu items, ${db.orders.length} orders)`);
      }
    }
    return false;
  } catch (err) {
    supabaseStatus.lastError = err.message;
    console.error('Supabase boot load error:', err.message);
    return false;
  }
}

// --- Rolling Full Local Backup (every 30 mins, replaces old backup) ---
function writeRollingBackup() {
  try {
    ensureDb();
    const snapshot = {
      backedUpAt: new Date().toISOString(),
      version: 1,
      settings: db.settings,
      menu: db.menu,
      orders: db.orders,
      billRequests: db.billRequests
    };
    const tmpPath = `${BACKUP_PATH}.${process.pid}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(snapshot, null, 2), 'utf8');
    fs.renameSync(tmpPath, BACKUP_PATH);
    return {
      backedUpAt: snapshot.backedUpAt,
      menuCount: snapshot.menu.length,
      ordersCount: snapshot.orders.length,
      sizeBytes: fs.statSync(BACKUP_PATH).size
    };
  } catch (err) {
    console.error('Auto-backup error:', err);
    return null;
  }
}

function getBackupInfo() {
  const base = {
    exists: false,
    backedUpAt: null,
    menuCount: 0,
    ordersCount: 0,
    sizeBytes: 0,
    intervalMinutes: 30,
    github: { ...lastGithubBackup },
    supabase: { ...supabaseStatus }
  };
  if (!fs.existsSync(BACKUP_PATH)) {
    return base;
  }
  try {
    const stat = fs.statSync(BACKUP_PATH);
    const data = JSON.parse(fs.readFileSync(BACKUP_PATH, 'utf8'));
    return {
      ...base,
      exists: true,
      backedUpAt: data.backedUpAt || stat.mtime.toISOString(),
      menuCount: Array.isArray(data.menu) ? data.menu.length : 0,
      ordersCount: Array.isArray(data.orders) ? data.orders.length : 0,
      sizeBytes: stat.size
    };
  } catch {
    return base;
  }
}

function buildBackupSnapshot({ includePin = true } = {}) {
  const settingsCopy = includePin ? db.settings : publicSettings();
  return {
    backedUpAt: new Date().toISOString(),
    version: 1,
    settings: settingsCopy,
    menu: db.menu,
    orders: db.orders,
    billRequests: db.billRequests
  };
}

async function pushBackupToGithub() {
  if (!GH_BACKUP_TOKEN || !GH_BACKUP_REPO) {
    return { ok: false, skipped: true };
  }
  const apiUrl = `https://api.github.com/repos/${GH_BACKUP_REPO}/contents/${GH_BACKUP_FILE}`;
  const headers = {
    Authorization: `Bearer ${GH_BACKUP_TOKEN}`,
    Accept: 'application/vnd.github+json',
    'User-Agent': 'mami-tiffen-stall-backup',
    'X-GitHub-Api-Version': '2022-11-28'
  };

  try {
    let sha = undefined;
    const getRes = await fetch(`${apiUrl}?ref=${encodeURIComponent(GH_BACKUP_BRANCH)}`, { headers });
    if (getRes.ok) {
      const existing = await getRes.json();
      sha = existing.sha;
    } else if (getRes.status !== 404) {
      const errText = await getRes.text();
      throw new Error(`GitHub GET failed (${getRes.status}): ${errText.slice(0, 120)}`);
    }

    const snapshot = buildBackupSnapshot({ includePin: false });
    const contentBase64 = Buffer.from(JSON.stringify(snapshot, null, 2), 'utf8').toString('base64');
    const body = {
      message: `Auto-backup ${snapshot.backedUpAt} (${snapshot.menu.length} menu, ${snapshot.orders.length} orders)`,
      content: contentBase64,
      branch: GH_BACKUP_BRANCH
    };
    if (sha) body.sha = sha;

    const putRes = await fetch(apiUrl, {
      method: 'PUT',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
    if (!putRes.ok) {
      const errText = await putRes.text();
      throw new Error(`GitHub PUT failed (${putRes.status}): ${errText.slice(0, 120)}`);
    }

    lastGithubBackup.lastPushedAt = snapshot.backedUpAt;
    lastGithubBackup.lastError = null;
    console.log(`☁️  GitHub backup pushed to ${GH_BACKUP_REPO}/${GH_BACKUP_FILE}`);
    return { ok: true, pushedAt: snapshot.backedUpAt };
  } catch (err) {
    lastGithubBackup.lastError = err.message;
    console.error('GitHub auto-backup error:', err.message);
    return { ok: false, error: err.message };
  }
}

async function restoreFromGithubOnBootIfEmpty() {
  if (!GH_BACKUP_TOKEN || !GH_BACKUP_REPO) return;
  if (db.menu.length > 0 || db.orders.length > 0) return;

  const apiUrl = `https://api.github.com/repos/${GH_BACKUP_REPO}/contents/${GH_BACKUP_FILE}?ref=${encodeURIComponent(GH_BACKUP_BRANCH)}`;
  try {
    const res = await fetch(apiUrl, {
      headers: {
        Authorization: `Bearer ${GH_BACKUP_TOKEN}`,
        Accept: 'application/vnd.github+json',
        'User-Agent': 'mami-tiffen-stall-backup',
        'X-GitHub-Api-Version': '2022-11-28'
      }
    });
    if (!res.ok) return;
    const json = await res.json();
    if (!json.content) return;
    const decoded = Buffer.from(json.content, 'base64').toString('utf8');
    const data = JSON.parse(decoded);
    if (!data || !Array.isArray(data.menu)) return;

    const empty = createEmptyDb();
    const keepPin = db.settings.counterPin;
    db.settings = { ...empty.settings, ...(data.settings || {}) };
    if (!db.settings.counterPin) db.settings.counterPin = keepPin;
    db.menu = data.menu;
    db.orders = Array.isArray(data.orders) ? data.orders : [];
    db.billRequests = data.billRequests && typeof data.billRequests === 'object' ? data.billRequests : {};
    writeDbSync();
    writeRollingBackup();
    lastGithubBackup.lastPushedAt = data.backedUpAt || null;
    console.log(`☁️  Auto-restored from GitHub backup (${db.menu.length} menu items, ${db.orders.length} orders)`);
  } catch (err) {
    console.error('GitHub auto-restore on boot failed:', err.message);
  }
}

function publicSettings() {
  const { counterPin, ...safe } = db.settings || {};
  return { ...safe, pinEnabled: Boolean(counterPin) };
}

function isPinValid(req) {
  const requiredPin = String(db.settings.counterPin || '').trim();
  if (!requiredPin) return true;
  const supplied = String(req.headers['x-counter-pin'] || '').trim();
  return supplied === requiredPin;
}

function requirePin(req, res) {
  if (!isPinValid(req)) {
    sendError(res, 401, 'Invalid or missing Counter PIN.');
    return false;
  }
  return true;
}

setInterval(() => {
  if (db && (db.menu.length > 0 || db.orders.length > 0)) {
    const info = writeRollingBackup();
    if (info) console.log(`💾 Auto-backup saved (${info.menuCount} menu items, ${info.ordersCount} orders)`);
    pushBackupToGithub();
  }
}, BACKUP_INTERVAL_MS).unref();

function getLocalIps() {
  const interfaces = os.networkInterfaces();
  const ips = [];
  for (const name of Object.keys(interfaces)) {
    for (const iface of interfaces[name] || []) {
      if (iface.family === 'IPv4' && !iface.internal) {
        ips.push(iface.address);
      }
    }
  }
  return ips;
}

// --- Real-time SSE broadcast ---
const sseClients = new Set();

function broadcast(event, payload) {
  const message = `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const res of sseClients) {
    try {
      res.write(message);
    } catch {
      sseClients.delete(res);
    }
  }
}

setInterval(() => {
  for (const res of sseClients) {
    try {
      res.write(': heartbeat\n\n');
    } catch {
      sseClients.delete(res);
    }
  }
}, 15000).unref();

// --- HTTP helpers ---
function sendJson(res, statusCode, data) {
  const body = JSON.stringify(data);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  });
  res.end(body);
}

function sendError(res, statusCode, message) {
  sendJson(res, statusCode, { error: message });
}

function readJsonBody(req, maxBytes = 6 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error('File/payload too large (max 6 MB).'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw.trim()) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error('Invalid JSON body'));
      }
    });
    req.on('error', reject);
  });
}

function normalizeSeat(seat) {
  return String(seat || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 6);
}

function makeSeatKey(table, seat = '') {
  const s = normalizeSeat(seat);
  return s ? `${table}-${s}` : String(table);
}

function formatKotNumber(num) {
  return 'KOT-' + String(num).padStart(3, '0');
}

function formatOrderCode(num) {
  return 'ORD-' + String(num).padStart(3, '0');
}

function normalizeHeader(h) {
  return String(h || '')
    .replace(/^\uFEFF/, '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

function parseAvailability(val) {
  if (val === undefined || val === null || String(val).trim() === '') return true;
  if (typeof val === 'boolean') return val;
  if (typeof val === 'number') return val !== 0;
  const s = String(val).trim().toLowerCase();
  if (['off', 'no', 'false', '0', 'unavailable', 'soldout', 'sold out', 'inactive'].includes(s)) {
    return false;
  }
  return true;
}

function parseMenuRowsFromBuffer(buffer, filename = '') {
  const isCsv = String(filename || '').toLowerCase().endsWith('.csv');
  let workbook;
  if (isCsv) {
    const text = buffer.toString('utf8').replace(/^\uFEFF/, '');
    workbook = XLSX.read(text, { type: 'string', raw: false });
  } else {
    workbook = XLSX.read(buffer, { type: 'buffer', raw: false });
  }
  const sheetName = workbook.SheetNames[0];
  if (!sheetName) {
    throw new Error('No sheet found in uploaded file.');
  }
  const sheet = workbook.Sheets[sheetName];
  const rawRows = XLSX.utils.sheet_to_json(sheet, { defval: '' });
  if (!Array.isArray(rawRows) || rawRows.length === 0) {
    throw new Error('Uploaded file has no rows. Make sure the first row has headers: category, name, nameTa, price.');
  }

  const CATEGORY_KEYS = ['category', 'cat', 'group', 'section', 'type'];
  const NAME_KEYS = ['name', 'itemname', 'item', 'dish', 'englishname', 'itemnameenglish', 'itemnameinenglish'];
  const TAMIL_KEYS = ['nameta', 'tamilname', 'tamil', 'itemnameintamil', 'itemnametamil', 'intamil', 'nameintamil'];
  const PRICE_KEYS = ['price', 'rate', 'cost', 'amount', 'mrp', 'rs', 'inr'];
  const AVAIL_KEYS = ['available', 'status', 'active', 'onoff', 'instock', 'enabled'];

  const findValue = (normalizedRow, keys) => {
    for (const k of keys) {
      if (normalizedRow[k] !== undefined && String(normalizedRow[k]).trim() !== '') {
        return normalizedRow[k];
      }
    }
    return '';
  };

  const validItems = [];
  const errors = [];

  rawRows.forEach((row, index) => {
    const rowNum = index + 2; // 1-indexed including header
    const norm = {};
    for (const [k, v] of Object.entries(row)) {
      norm[normalizeHeader(k)] = v;
    }

    const category = String(findValue(norm, CATEGORY_KEYS)).trim() || 'General';
    const name = String(findValue(norm, NAME_KEYS)).trim();
    const nameTa = String(findValue(norm, TAMIL_KEYS)).trim() || name;
    const priceRaw = String(findValue(norm, PRICE_KEYS))
      .replace(/[₹,]/g, '')
      .trim();
    const price = Number(priceRaw);
    const available = parseAvailability(findValue(norm, AVAIL_KEYS));

    if (!name && !priceRaw) {
      // Skip completely blank row
      return;
    }
    if (!name) {
      errors.push(`Row ${rowNum}: missing item name.`);
      return;
    }
    if (!Number.isFinite(price) || price <= 0) {
      errors.push(`Row ${rowNum} ("${name}"): invalid price "${priceRaw}".`);
      return;
    }

    validItems.push({
      category,
      name,
      nameTa,
      price: Number(price.toFixed(2)),
      available
    });
  });

  if (validItems.length === 0) {
    throw new Error(
      errors.length > 0
        ? `No valid items found. First issue: ${errors[0]}`
        : 'No valid items found. Required columns: category, name, nameTa, price.'
    );
  }

  return { validItems, errors };
}

function buildOrderItems(requestedItems, existingItems = []) {
  if (!Array.isArray(requestedItems) || requestedItems.length === 0) {
    return { error: 'Order must contain at least one item.' };
  }

  const existingQtyById = new Map();
  for (const item of existingItems) {
    existingQtyById.set(item.itemId, item.qty);
  }

  const merged = new Map();
  for (const entry of requestedItems) {
    const itemId = String(entry.itemId || '').trim();
    const qty = Number(entry.qty);
    if (!itemId || !Number.isInteger(qty) || qty < 1 || qty > 99) {
      return { error: 'Invalid item or quantity (must be between 1 and 99).' };
    }
    merged.set(itemId, (merged.get(itemId) || 0) + qty);
  }

  const resolved = [];
  let total = 0;

  for (const [itemId, qty] of merged.entries()) {
    const menuItem = db.menu.find((m) => m.id === itemId);
    if (!menuItem) {
      const existing = existingItems.find((e) => e.itemId === itemId);
      if (existing && qty <= existing.qty) {
        const lineTotal = Number((existing.price * qty).toFixed(2));
        total += lineTotal;
        resolved.push({ ...existing, qty, lineTotal });
        continue;
      }
      return { error: `Menu item not found (${itemId}).` };
    }

    const prevQty = existingQtyById.get(itemId) || 0;
    if (!menuItem.available && qty > prevQty) {
      return { error: `"${menuItem.name}" is currently unavailable (turned OFF).` };
    }

    const lineTotal = Number((menuItem.price * qty).toFixed(2));
    total += lineTotal;
    resolved.push({
      itemId: menuItem.id,
      category: menuItem.category,
      name: menuItem.name,
      nameTa: menuItem.nameTa,
      price: menuItem.price,
      qty,
      lineTotal
    });
  }

  return { items: resolved, total: Number(total.toFixed(2)) };
}

function serveStatic(req, res, pathname) {
  let relPath = pathname === '/' ? '/index.html' : pathname;
  try {
    relPath = decodeURIComponent(relPath);
  } catch {
    res.writeHead(400);
    return res.end('Bad Request');
  }

  const filePath = path.normalize(path.join(PUBLIC_DIR, relPath));
  if (!filePath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    return res.end('Forbidden');
  }

  fs.stat(filePath, (err, stats) => {
    if (err || !stats.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('Not Found');
    }
    const ext = path.extname(filePath).toLowerCase();
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';
    res.writeHead(200, { 'Content-Type': contentType, 'Cache-Control': 'no-cache' });
    fs.createReadStream(filePath).pipe(res);
  });
}

async function handleApi(req, res, url) {
  const { pathname, searchParams } = url;
  const method = req.method;

  // --- Health check (for hosting platforms) ---
  if (method === 'GET' && pathname === '/api/health') {
    return sendJson(res, 200, {
      status: 'ok',
      restaurant: db.settings.restaurantName,
      uptime: Math.round(process.uptime()),
      activeOrders: db.orders.filter((o) => ['pending', 'accepted', 'served'].includes(o.status)).length,
      storage: supabaseStatus.configured ? 'supabase' : 'local-file'
    });
  }

  // --- SSE Events ---
  if (method === 'GET' && pathname === '/api/events') {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no'
    });
    res.write(`event: connected\ndata: ${JSON.stringify({ time: new Date().toISOString() })}\n\n`);
    sseClients.add(res);
    req.on('close', () => sseClients.delete(res));
    return;
  }

  // --- PIN verification ---
  if (method === 'POST' && pathname === '/api/auth/verify') {
    const body = await readJsonBody(req);
    const requiredPin = String(db.settings.counterPin || '').trim();
    if (!requiredPin) return sendJson(res, 200, { ok: true, pinEnabled: false });
    const pin = String(body.pin || '').trim();
    if (pin !== requiredPin) {
      return sendError(res, 401, 'Wrong PIN. Please try again.');
    }
    return sendJson(res, 200, { ok: true, pinEnabled: true });
  }

  // --- Server info & settings ---
  if (method === 'GET' && pathname === '/api/info') {
    const ips = getLocalIps();
    const hostHeader = req.headers.host || `localhost:${PORT}`;
    const defaultLanUrl = ips.length > 0 ? `http://${ips[0]}:${PORT}` : `http://${hostHeader}`;
    return sendJson(res, 200, {
      port: PORT,
      ips,
      defaultLanUrl,
      settings: publicSettings(),
      billRequests: db.billRequests,
      waiterCall: db.waiterCall
    });
  }

  if (method === 'PUT' && pathname === '/api/settings') {
    if (!requirePin(req, res)) return;
    const body = await readJsonBody(req);
    if (typeof body.restaurantName === 'string' && body.restaurantName.trim()) {
      db.settings.restaurantName = body.restaurantName.trim().slice(0, 80);
    }
    if (body.tableCount !== undefined) {
      const count = Number(body.tableCount);
      if (!Number.isInteger(count) || count < 1 || count > 100) {
        return sendError(res, 400, 'Table count must be between 1 and 100.');
      }
      db.settings.tableCount = count;
    }
    if (Array.isArray(body.categoryOrder)) {
      db.settings.categoryOrder = body.categoryOrder
        .map((c) => String(c || '').trim())
        .filter((c, i, arr) => c && arr.indexOf(c) === i);
    }
    if (body.counterPin !== undefined) {
      const newPin = String(body.counterPin || '').trim();
      if (newPin && !/^\d{4,6}$/.test(newPin)) {
        return sendError(res, 400, 'PIN must be 4 to 6 digits (or leave blank to disable).');
      }
      db.settings.counterPin = newPin;
    }
    saveDb();
    const safe = publicSettings();
    broadcast('settings_updated', safe);
    return sendJson(res, 200, safe);
  }

  // --- Full Rolling Backup & Restore ---
  if (method === 'GET' && pathname === '/api/backup/info') {
    if (!requirePin(req, res)) return;
    return sendJson(res, 200, getBackupInfo());
  }

  if (method === 'POST' && pathname === '/api/backup/run') {
    if (!requirePin(req, res)) return;
    const info = writeRollingBackup();
    if (!info) return sendError(res, 500, 'Failed to write backup.');
    const ghResult = await pushBackupToGithub();
    return sendJson(res, 200, {
      exists: true,
      ...info,
      intervalMinutes: 30,
      github: { ...lastGithubBackup },
      githubResult: ghResult
    });
  }

  if (method === 'GET' && pathname === '/api/backup/download') {
    if (!requirePin(req, res)) return;
    const snapshot = {
      backedUpAt: new Date().toISOString(),
      version: 1,
      settings: db.settings,
      menu: db.menu,
      orders: db.orders,
      billRequests: db.billRequests
    };
    const dateStamp = new Date().toISOString().slice(0, 10);
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Disposition': `attachment; filename="mami-tiffen-backup-${dateStamp}.json"`,
      'Cache-Control': 'no-store'
    });
    return res.end(JSON.stringify(snapshot, null, 2));
  }

  if (method === 'POST' && pathname === '/api/backup/restore-github') {
    if (!requirePin(req, res)) return;
    if (!GH_BACKUP_TOKEN || !GH_BACKUP_REPO) {
      return sendError(res, 400, 'GitHub backup is not configured. Set GITHUB_BACKUP_TOKEN and GITHUB_BACKUP_REPO.');
    }
    const apiUrl = `https://api.github.com/repos/${GH_BACKUP_REPO}/contents/${GH_BACKUP_FILE}?ref=${encodeURIComponent(GH_BACKUP_BRANCH)}`;
    try {
      const ghRes = await fetch(apiUrl, {
        headers: {
          Authorization: `Bearer ${GH_BACKUP_TOKEN}`,
          Accept: 'application/vnd.github+json',
          'User-Agent': 'mami-tiffen-stall-backup',
          'X-GitHub-Api-Version': '2022-11-28'
        }
      });
      if (!ghRes.ok) {
        const errText = await ghRes.text();
        return sendError(res, ghRes.status, `GitHub fetch failed (${ghRes.status}): ${errText.slice(0, 120)}`);
      }
      const json = await ghRes.json();
      if (!json.content) {
        return sendError(res, 400, 'Backup file on GitHub is empty or invalid.');
      }
      const decoded = Buffer.from(json.content, 'base64').toString('utf8');
      const data = JSON.parse(decoded);
      if (!data || typeof data !== 'object' || !Array.isArray(data.menu)) {
        return sendError(res, 400, 'Invalid backup format in GitHub backup file.');
      }
      const empty = createEmptyDb();
      const keepPin = db.settings.counterPin;
      db.settings = { ...empty.settings, ...(data.settings || {}) };
      if (!db.settings.counterPin) db.settings.counterPin = keepPin;
      db.menu = data.menu;
      db.orders = Array.isArray(data.orders) ? data.orders : [];
      db.billRequests = data.billRequests && typeof data.billRequests === 'object' ? data.billRequests : {};
      saveDb();
      writeRollingBackup();
      lastGithubBackup.lastPushedAt = data.backedUpAt || lastGithubBackup.lastPushedAt;
      broadcast('menu_updated', { action: 'restored', menu: db.menu });
      broadcast('settings_updated', publicSettings());
      broadcast('day_flushed', { restoredAt: new Date().toISOString() });
      return sendJson(res, 200, {
        ok: true,
        source: 'github',
        backedUpAt: data.backedUpAt || null,
        menuCount: db.menu.length,
        ordersCount: db.orders.length
      });
    } catch (err) {
      return sendError(res, 500, 'GitHub restore failed: ' + err.message);
    }
  }

  if (method === 'POST' && pathname === '/api/backup/restore') {
    if (!requirePin(req, res)) return;
    const body = await readJsonBody(req);
    const data = body.backup || body;
    if (!data || typeof data !== 'object' || !Array.isArray(data.menu)) {
      return sendError(res, 400, 'Invalid backup file. Expected full JSON backup.');
    }
    const empty = createEmptyDb();
    const keepPin = db.settings.counterPin;
    db.settings = { ...empty.settings, ...(data.settings || {}) };
    if (!db.settings.counterPin) db.settings.counterPin = keepPin;
    db.menu = data.menu;
    db.orders = Array.isArray(data.orders) ? data.orders : [];
    db.billRequests = data.billRequests && typeof data.billRequests === 'object' ? data.billRequests : {};
    saveDb();
    writeRollingBackup();
    broadcast('menu_updated', { action: 'restored', menu: db.menu });
    broadcast('settings_updated', publicSettings());
    broadcast('day_flushed', { restoredAt: new Date().toISOString() });
    return sendJson(res, 200, {
      ok: true,
      menuCount: db.menu.length,
      ordersCount: db.orders.length
    });
  }

  // --- Category Display Order ---
  if (method === 'PUT' && pathname === '/api/categories/order') {
    if (!requirePin(req, res)) return;
    const body = await readJsonBody(req);
    if (!Array.isArray(body.order)) {
      return sendError(res, 400, 'Category order array is required.');
    }
    db.settings.categoryOrder = body.order
      .map((c) => String(c || '').trim())
      .filter((c, i, arr) => c && arr.indexOf(c) === i);
    saveDb();
    broadcast('settings_updated', publicSettings());
    return sendJson(res, 200, { categoryOrder: db.settings.categoryOrder });
  }

  // --- Flush Day's Orders ---
  if (method === 'POST' && pathname === '/api/day/flush') {
    if (!requirePin(req, res)) return;
    db.orders = [];
    db.billRequests = {};
    db.waiterCall = null;
    db.settings.nextOrderNumber = 1;
    db.settings.nextKotNumber = 1;
    saveDb();
    broadcast('day_flushed', { flushedAt: new Date().toISOString() });
    return sendJson(res, 200, { ok: true, message: "All day's orders flushed and KOT counter reset to KOT-001." });
  }

  // --- QR Code SVG endpoint ---
  if (method === 'GET' && pathname === '/api/qr') {
    const table = Number(searchParams.get('table'));
    if (!Number.isInteger(table) || table < 1 || table > 200) {
      return sendError(res, 400, 'Valid table number is required.');
    }
    const baseUrlRaw = (searchParams.get('baseUrl') || '').trim();
    const hostHeader = req.headers.host || `localhost:${PORT}`;
    const baseUrl = (baseUrlRaw || `http://${hostHeader}`).replace(/\/+$/, '');
    const targetUrl = `${baseUrl}/menu.html?table=${table}`;

    try {
      const svg = await QRCode.toString(targetUrl, {
        type: 'svg',
        margin: 1,
        width: 240,
        errorCorrectionLevel: 'M',
        color: { dark: '#1e1b18', light: '#ffffff' }
      });
      res.writeHead(200, {
        'Content-Type': 'image/svg+xml; charset=utf-8',
        'Cache-Control': 'no-cache'
      });
      return res.end(svg);
    } catch (err) {
      return sendError(res, 500, 'Failed to generate QR code: ' + err.message);
    }
  }

  // --- Menu Template Download (CSV / XLSX) ---
  if (method === 'GET' && pathname === '/api/menu/template') {
    const format = (searchParams.get('format') || 'csv').toLowerCase();
    const sampleRows = [
      { category: 'Tiffin', name: 'Idli (2 Pcs)', nameTa: 'இட்லி (2)', price: 30, available: 'ON' },
      { category: 'Tiffin', name: 'Masala Dosa', nameTa: 'மசாலா தோசை', price: 70, available: 'ON' },
      { category: 'Beverages', name: 'Filter Coffee', nameTa: 'பில்டர் காபி', price: 25, available: 'ON' }
    ];

    if (format === 'xlsx') {
      const wb = XLSX.utils.book_new();
      const ws = XLSX.utils.json_to_sheet(sampleRows);
      ws['!cols'] = [{ wch: 16 }, { wch: 22 }, { wch: 24 }, { wch: 10 }, { wch: 12 }];
      XLSX.utils.book_append_sheet(wb, ws, 'Menu');
      const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
      res.writeHead(200, {
        'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Content-Disposition': 'attachment; filename="mami-tiffen-menu-template.xlsx"',
        'Cache-Control': 'no-store'
      });
      return res.end(buf);
    }

    // CSV with UTF-8 BOM so Excel displays Tamil properly
    const ws = XLSX.utils.json_to_sheet(sampleRows);
    const csv = '\uFEFF' + XLSX.utils.sheet_to_csv(ws);
    res.writeHead(200, {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': 'attachment; filename="mami-tiffen-menu-template.csv"',
      'Cache-Control': 'no-store'
    });
    return res.end(csv);
  }

  // --- Export Current Menu (Excel / CSV) ---
  if (method === 'GET' && pathname === '/api/menu/export') {
    const format = (searchParams.get('format') || 'xlsx').toLowerCase();
    const rows = db.menu.map((m) => ({
      category: m.category,
      name: m.name,
      nameTa: m.nameTa,
      price: m.price,
      available: m.available ? 'ON' : 'OFF'
    }));
    const dateStamp = new Date().toISOString().slice(0, 10);

    if (format === 'csv') {
      const ws = XLSX.utils.json_to_sheet(rows);
      const csv = '\uFEFF' + XLSX.utils.sheet_to_csv(ws);
      res.writeHead(200, {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="mami-tiffen-menu-${dateStamp}.csv"`,
        'Cache-Control': 'no-store'
      });
      return res.end(csv);
    }

    const wb = XLSX.utils.book_new();
    const ws = XLSX.utils.json_to_sheet(rows);
    ws['!cols'] = [{ wch: 16 }, { wch: 24 }, { wch: 24 }, { wch: 10 }, { wch: 12 }];
    XLSX.utils.book_append_sheet(wb, ws, 'Menu');
    const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
    res.writeHead(200, {
      'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition': `attachment; filename="mami-tiffen-menu-${dateStamp}.xlsx"`,
      'Cache-Control': 'no-store'
    });
    return res.end(buf);
  }

  // --- Menu Bulk Import (CSV / Excel) ---
  if (method === 'POST' && pathname === '/api/menu/import') {
    if (!requirePin(req, res)) return;
    const body = await readJsonBody(req);
    const dataBase64 = String(body.dataBase64 || '').trim();
    const mode = body.mode === 'replace' ? 'replace' : 'merge';

    if (!dataBase64) {
      return sendError(res, 400, 'Please choose a CSV or Excel file to upload.');
    }

    let buffer;
    try {
      const cleaned = dataBase64.includes(',') ? dataBase64.split(',')[1] : dataBase64;
      buffer = Buffer.from(cleaned, 'base64');
    } catch {
      return sendError(res, 400, 'Invalid file data.');
    }

    let parsed;
    try {
      parsed = parseMenuRowsFromBuffer(buffer, body.filename || '');
    } catch (err) {
      return sendError(res, 400, err.message);
    }

    let imported = 0;
    let updated = 0;

    if (mode === 'replace') {
      db.menu = parsed.validItems.map((item) => ({
        id: 'm-' + crypto.randomBytes(4).toString('hex'),
        ...item
      }));
      imported = db.menu.length;
    } else {
      for (const item of parsed.validItems) {
        const existing = db.menu.find(
          (m) =>
            m.name.toLowerCase() === item.name.toLowerCase() &&
            m.category.toLowerCase() === item.category.toLowerCase()
        );
        if (existing) {
          existing.name = item.name;
          existing.nameTa = item.nameTa;
          existing.price = item.price;
          existing.available = item.available;
          updated++;
        } else {
          db.menu.push({
            id: 'm-' + crypto.randomBytes(4).toString('hex'),
            ...item
          });
          imported++;
        }
      }
    }

    saveDb();
    broadcast('menu_updated', { action: 'imported', menu: db.menu });
    return sendJson(res, 200, {
      imported,
      updated,
      skipped: parsed.errors.length,
      errors: parsed.errors.slice(0, 10),
      totalMenuCount: db.menu.length
    });
  }

  // --- Menu Endpoints ---
  if (method === 'GET' && pathname === '/api/menu') {
    const onlyAvailable = searchParams.get('available') === 'true';
    const items = onlyAvailable ? db.menu.filter((m) => m.available) : db.menu;
    return sendJson(res, 200, items);
  }

  if (method === 'DELETE' && pathname === '/api/menu') {
    if (!requirePin(req, res)) return;
    db.menu = [];
    saveDb();
    broadcast('menu_updated', { action: 'cleared', menu: [] });
    return sendJson(res, 200, { cleared: true });
  }

  if (method === 'POST' && pathname === '/api/menu') {
    if (!requirePin(req, res)) return;
    const body = await readJsonBody(req);
    const category = String(body.category || '').trim();
    const name = String(body.name || '').trim();
    const nameTa = String(body.nameTa || '').trim() || name;
    const price = Number(body.price);
    const available = body.available !== false;

    if (!category || !name) {
      return sendError(res, 400, 'Category and English item name are required.');
    }
    if (!Number.isFinite(price) || price <= 0) {
      return sendError(res, 400, 'Price must be a positive number.');
    }

    const newItem = {
      id: 'm-' + crypto.randomBytes(4).toString('hex'),
      category,
      name,
      nameTa,
      price: Number(price.toFixed(2)),
      available
    };
    db.menu.push(newItem);
    saveDb();
    broadcast('menu_updated', { action: 'created', item: newItem, menu: db.menu });
    return sendJson(res, 201, newItem);
  }

  const menuToggleMatch = pathname.match(/^\/api\/menu\/([^/]+)\/toggle$/);
  if (method === 'PATCH' && menuToggleMatch) {
    if (!requirePin(req, res)) return;
    const id = decodeURIComponent(menuToggleMatch[1]);
    const item = db.menu.find((m) => m.id === id);
    if (!item) return sendError(res, 404, 'Menu item not found.');
    const body = await readJsonBody(req);
    item.available = typeof body.available === 'boolean' ? body.available : !item.available;
    saveDb();
    broadcast('menu_updated', { action: 'toggled', item, menu: db.menu });
    return sendJson(res, 200, item);
  }

  const menuItemMatch = pathname.match(/^\/api\/menu\/([^/]+)$/);
  if (menuItemMatch) {
    const id = decodeURIComponent(menuItemMatch[1]);
    const idx = db.menu.findIndex((m) => m.id === id);
    if (idx === -1) return sendError(res, 404, 'Menu item not found.');

    if (method === 'PUT') {
      if (!requirePin(req, res)) return;
      const body = await readJsonBody(req);
      const item = db.menu[idx];
      if (body.category !== undefined) {
        const category = String(body.category).trim();
        if (!category) return sendError(res, 400, 'Category cannot be empty.');
        item.category = category;
      }
      if (body.name !== undefined) {
        const name = String(body.name).trim();
        if (!name) return sendError(res, 400, 'English item name cannot be empty.');
        item.name = name;
      }
      if (body.nameTa !== undefined) {
        item.nameTa = String(body.nameTa).trim() || item.name;
      }
      if (body.price !== undefined) {
        const price = Number(body.price);
        if (!Number.isFinite(price) || price <= 0) {
          return sendError(res, 400, 'Price must be a positive number.');
        }
        item.price = Number(price.toFixed(2));
      }
      if (typeof body.available === 'boolean') {
        item.available = body.available;
      }
      saveDb();
      broadcast('menu_updated', { action: 'updated', item, menu: db.menu });
      return sendJson(res, 200, item);
    }

    if (method === 'DELETE') {
      if (!requirePin(req, res)) return;
      const [removed] = db.menu.splice(idx, 1);
      saveDb();
      broadcast('menu_updated', { action: 'deleted', item: removed, menu: db.menu });
      return sendJson(res, 200, { deleted: true, id: removed.id });
    }
  }

  // --- Simple Global Ring Waiter (no table number) ---
  if (method === 'GET' && pathname === '/api/waiter-call') {
    return sendJson(res, 200, db.waiterCall || { active: false, calledAt: null });
  }

  if (method === 'POST' && pathname === '/api/ring-waiter') {
    const callInfo = {
      active: true,
      calledAt: new Date().toISOString()
    };
    db.waiterCall = callInfo;
    saveDb();
    broadcast('waiter_called', callInfo);
    return sendJson(res, 200, callInfo);
  }

  if (method === 'POST' && pathname === '/api/ack-waiter') {
    db.waiterCall = null;
    saveDb();
    broadcast('waiter_acked', { active: false, ackedAt: new Date().toISOString() });
    return sendJson(res, 200, { ok: true, active: false });
  }

  // --- Bill Requests & Table Clear Endpoints ---
  if (method === 'GET' && pathname === '/api/bill-requests') {
    return sendJson(res, 200, db.billRequests);
  }

  const tableActionMatch = pathname.match(/^\/api\/tables\/(\d+)\/(request-bill|revoke-bill|bill-clear|reopen-bill)$/);
  if (method === 'POST' && tableActionMatch) {
    const table = Number(tableActionMatch[1]);
    const action = tableActionMatch[2];
    if (!Number.isInteger(table) || table < 1 || table > 200) {
      return sendError(res, 400, 'Valid table number is required.');
    }

    const body = await readJsonBody(req);
    const seat = normalizeSeat(body.seat);
    const seatKey = makeSeatKey(table, seat);
    const matchesSeat = (o) => o.table === table && normalizeSeat(o.seat) === seat;

    if (action === 'request-bill') {
      const running = db.orders.filter(
        (o) => matchesSeat(o) && (o.status === 'accepted' || o.status === 'served')
      );
      if (running.length === 0) {
        return sendError(res, 400, 'No KOT orders yet for this table/seat.');
      }
      const total = Number(running.reduce((s, o) => s + (Number(o.total) || 0), 0).toFixed(2));
      const reqInfo = {
        table,
        seat,
        seatKey,
        total,
        orderCount: running.length,
        requestedAt: new Date().toISOString()
      };
      db.billRequests[seatKey] = reqInfo;
      saveDb();
      broadcast('bill_requested', reqInfo);
      return sendJson(res, 200, reqInfo);
    }

    if (action === 'revoke-bill') {
      if (!db.billRequests[seatKey]) {
        return sendJson(res, 200, { ok: true, table, seat, seatKey, revoked: false });
      }
      delete db.billRequests[seatKey];
      saveDb();
      broadcast('bill_revoked', { table, seat, seatKey, revokedAt: new Date().toISOString() });
      return sendJson(res, 200, { ok: true, table, seat, seatKey, revoked: true });
    }

    if (action === 'bill-clear') {
      if (!requirePin(req, res)) return;
      const pending = db.orders.filter((o) => matchesSeat(o) && o.status === 'pending');
      if (pending.length > 0 && !body.force) {
        return sendError(res, 409, `Still has ${pending.length} pending order(s). Accept or cancel them first.`);
      }

      const now = new Date().toISOString();
      let clearedCount = 0;
      for (const order of db.orders) {
        if (matchesSeat(order) && (order.status === 'accepted' || order.status === 'served')) {
          order.status = 'billed';
          order.billedAt = now;
          order.updatedAt = now;
          clearedCount++;
        }
      }
      delete db.billRequests[seatKey];
      saveDb();
      broadcast('table_cleared', { table, seat, seatKey, clearedCount, clearedAt: now });
      return sendJson(res, 200, { table, seat, seatKey, clearedCount, ok: true });
    }

    if (action === 'reopen-bill') {
      if (!requirePin(req, res)) return;
      const targetBilledAt = String(body.billedAt || '').trim();
      const now = new Date().toISOString();
      let reopenedCount = 0;

      for (const order of db.orders) {
        if (matchesSeat(order) && order.status === 'billed') {
          if (!targetBilledAt || order.billedAt === targetBilledAt || order.updatedAt === targetBilledAt) {
            order.status = 'served';
            order.billedAt = null;
            order.updatedAt = now;
            reopenedCount++;
          }
        }
      }

      if (reopenedCount === 0) {
        return sendError(res, 404, 'No cleared bill found to reopen.');
      }

      saveDb();
      broadcast('bill_reopened', { table, seat, seatKey, reopenedCount, reopenedAt: now });
      return sendJson(res, 200, { table, seat, seatKey, reopenedCount, ok: true });
    }
  }

  // --- Orders Endpoints ---
  if (method === 'GET' && pathname === '/api/orders') {
    let result = [...db.orders];
    const tableFilter = searchParams.get('table');
    const statusFilter = searchParams.get('status');
    const activeOnly = searchParams.get('active') === 'true';

    if (tableFilter) {
      const tableNum = Number(tableFilter);
      result = result.filter((o) => o.table === tableNum);
    }
    if (activeOnly) {
      result = result.filter((o) => ['pending', 'accepted', 'served'].includes(o.status));
    } else if (statusFilter) {
      const statuses = statusFilter.split(',').map((s) => s.trim());
      result = result.filter((o) => statuses.includes(o.status));
    }
    result.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
    return sendJson(res, 200, result);
  }

  if (method === 'POST' && pathname === '/api/orders') {
    const body = await readJsonBody(req);
    const table = Number(body.table);
    if (!Number.isInteger(table) || table < 1 || table > 200) {
      return sendError(res, 400, 'Valid table number is required.');
    }

    const built = buildOrderItems(body.items);
    if (built.error) return sendError(res, 400, built.error);

    const now = new Date().toISOString();
    const source = body.source === 'waiter' ? 'waiter' : 'customer';
    const seat = normalizeSeat(body.seat);
    const seatKey = makeSeatKey(table, seat);

    if (db.billRequests[seatKey]) {
      return sendError(
        res,
        409,
        `Bill is already requested for ${seat ? `Table ${table} · ${seat}` : `Table ${table}`}. Revoke the bill request first to add a new KOT.`
      );
    }

    const orderNum = db.settings.nextOrderNumber++;
    const waiterName = source === 'waiter' ? String(body.waiterName || '').trim().slice(0, 40) : '';
    const autoAccept = source === 'waiter' && body.autoAccept === true;

    const order = {
      id: 'ord-' + crypto.randomBytes(5).toString('hex'),
      orderCode: formatOrderCode(orderNum),
      table,
      seat,
      seatKey,
      status: autoAccept ? 'accepted' : 'pending',
      kotNumber: autoAccept ? formatKotNumber(db.settings.nextKotNumber++) : null,
      source,
      waiterName,
      items: built.items,
      total: built.total,
      note: String(body.note || '').trim().slice(0, 300),
      editCount: 0,
      createdAt: now,
      updatedAt: now,
      acceptedAt: autoAccept ? now : null,
      servedAt: null,
      billedAt: null
    };

    db.orders.push(order);
    saveDb();
    broadcast(autoAccept ? 'order_accepted' : 'order_created', order);
    return sendJson(res, 201, order);
  }

  const orderActionMatch = pathname.match(/^\/api\/orders\/([^/]+)\/(accept|serve|cancel)$/);
  if (method === 'POST' && orderActionMatch) {
    const id = decodeURIComponent(orderActionMatch[1]);
    const action = orderActionMatch[2];
    const order = db.orders.find((o) => o.id === id);
    if (!order) return sendError(res, 404, 'Order not found.');

    if (action === 'accept') {
      if (order.status !== 'pending') {
        return sendError(res, 409, `Order cannot be accepted (current status: ${order.status}).`);
      }
      order.status = 'accepted';
      order.kotNumber = formatKotNumber(db.settings.nextKotNumber++);
      order.acceptedAt = new Date().toISOString();
      order.updatedAt = order.acceptedAt;
      saveDb();
      broadcast('order_accepted', order);
      return sendJson(res, 200, order);
    }

    if (action === 'serve') {
      if (order.status !== 'accepted') {
        return sendError(res, 409, 'Only accepted KOT orders can be marked as served.');
      }
      order.status = 'served';
      order.servedAt = new Date().toISOString();
      order.updatedAt = order.servedAt;
      saveDb();
      broadcast('order_served', order);
      return sendJson(res, 200, order);
    }

    if (action === 'cancel') {
      const body = await readJsonBody(req);
      const seatKey = makeSeatKey(order.table, order.seat);
      if (order.status === 'billed' || order.status === 'cancelled') {
        return sendError(res, 409, `Order cannot be cancelled (status: ${order.status}).`);
      }
      if (order.status === 'served') {
        return sendError(res, 409, 'Already served KOT cannot be cancelled. Contact counter if needed.');
      }
      if (order.status === 'accepted') {
        if (db.billRequests[seatKey]) {
          return sendError(res, 409, 'Bill is requested for this table/seat. Revoke the bill request first to cancel a KOT.');
        }
        const allowedByWaiterOrAdmin = body.byWaiter === true || isPinValid(req);
        if (!allowedByWaiterOrAdmin) {
          return sendError(
            res,
            409,
            'Order has already been accepted and sent to kitchen (KOT generated). It can no longer be cancelled.'
          );
        }
      }
      order.status = 'cancelled';
      order.cancelledBy = body.byWaiter ? 'waiter' : isPinValid(req) ? 'counter' : 'customer';
      order.updatedAt = new Date().toISOString();
      saveDb();
      broadcast('order_cancelled', order);
      return sendJson(res, 200, order);
    }
  }

  const orderMatch = pathname.match(/^\/api\/orders\/([^/]+)$/);
  if (orderMatch) {
    const id = decodeURIComponent(orderMatch[1]);
    const order = db.orders.find((o) => o.id === id);
    if (!order) return sendError(res, 404, 'Order not found.');

    if (method === 'GET') {
      return sendJson(res, 200, order);
    }

    if (method === 'PUT') {
      const body = await readJsonBody(req);
      const seatKey = makeSeatKey(order.table, order.seat);
      if (order.status === 'billed' || order.status === 'cancelled') {
        return sendError(
          res,
          409,
          `Order cannot be edited (status: ${order.status}).`
        );
      }
      if (order.status !== 'pending') {
        if (db.billRequests[seatKey]) {
          return sendError(
            res,
            409,
            'Bill is requested for this table/seat. Revoke the bill request first to edit a KOT.'
          );
        }
        const allowedByWaiterOrAdmin = body.byWaiter === true || isPinValid(req);
        if (!allowedByWaiterOrAdmin) {
          return sendError(
            res,
            409,
            `Order is locked (${order.kotNumber ? order.kotNumber + ' generated' : order.status}). It cannot be edited after acceptance.`
          );
        }
      }
      const built = buildOrderItems(body.items, order.items);
      if (built.error) return sendError(res, 400, built.error);

      order.items = built.items;
      order.total = built.total;
      if (body.note !== undefined) {
        order.note = String(body.note).trim().slice(0, 300);
      }
      order.editCount = (order.editCount || 0) + 1;
      order.editedBy = body.byWaiter ? 'waiter' : isPinValid(req) ? 'counter' : 'customer';
      order.updatedAt = new Date().toISOString();
      saveDb();
      broadcast('order_updated', order);
      return sendJson(res, 200, order);
    }
  }

  return sendError(res, 404, 'API endpoint not found.');
}

loadDb();
if (db.menu.length > 0 || db.orders.length > 0) {
  writeRollingBackup();
}

async function bootCloudSync() {
  const loadedFromSupa = await loadFromSupabaseOnBoot();
  if (!loadedFromSupa) {
    await restoreFromGithubOnBootIfEmpty();
    if (db.menu.length > 0 || db.orders.length > 0) {
      await pushDbToSupabase();
    }
  }
}
bootCloudSync();

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host || 'localhost:' + PORT}`);
    if (url.pathname.startsWith('/api/')) {
      await handleApi(req, res, url);
    } else {
      serveStatic(req, res, url.pathname);
    }
  } catch (err) {
    console.error('Request error:', err);
    if (!res.headersSent) {
      sendError(res, 500, err.message || 'Internal server error');
    } else {
      res.end();
    }
  }
});

server.listen(PORT, HOST, () => {
  const ips = getLocalIps();
  console.log(`\n🍽️  Mami Tiffen Stall — QR & KOT Server running!`);
  console.log(`   Local:   http://localhost:${PORT}`);
  if (ips.length > 0) {
    console.log(`   Network: http://${ips[0]}:${PORT}  (use this for phone QR scanning on Wi-Fi)`);
  }
  console.log(`   Counter: http://localhost:${PORT}/billing.html`);
  console.log(`   Admin:   http://localhost:${PORT}/admin.html`);
  console.log(`   Table 1: http://localhost:${PORT}/menu.html?table=1\n`);
});
