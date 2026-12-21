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
      categoryOrder: []
    },
    menu: [],
    orders: [],
    billRequests: {}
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
  if (!Array.isArray(db.menu)) db.menu = [];
  if (!Array.isArray(db.orders)) db.orders = [];
  if (!db.billRequests || typeof db.billRequests !== 'object') db.billRequests = {};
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
}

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
      activeOrders: db.orders.filter((o) => ['pending', 'accepted', 'served'].includes(o.status)).length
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

  // --- Server info & settings ---
  if (method === 'GET' && pathname === '/api/info') {
    const ips = getLocalIps();
    const hostHeader = req.headers.host || `localhost:${PORT}`;
    const defaultLanUrl = ips.length > 0 ? `http://${ips[0]}:${PORT}` : `http://${hostHeader}`;
    return sendJson(res, 200, {
      port: PORT,
      ips,
      defaultLanUrl,
      settings: db.settings,
      billRequests: db.billRequests
    });
  }

  if (method === 'PUT' && pathname === '/api/settings') {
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
    saveDb();
    broadcast('settings_updated', db.settings);
    return sendJson(res, 200, db.settings);
  }

  // --- Category Display Order ---
  if (method === 'PUT' && pathname === '/api/categories/order') {
    const body = await readJsonBody(req);
    if (!Array.isArray(body.order)) {
      return sendError(res, 400, 'Category order array is required.');
    }
    db.settings.categoryOrder = body.order
      .map((c) => String(c || '').trim())
      .filter((c, i, arr) => c && arr.indexOf(c) === i);
    saveDb();
    broadcast('settings_updated', db.settings);
    return sendJson(res, 200, { categoryOrder: db.settings.categoryOrder });
  }

  // --- Flush Day's Orders ---
  if (method === 'POST' && pathname === '/api/day/flush') {
    db.orders = [];
    db.billRequests = {};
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

  // --- Menu Bulk Import (CSV / Excel) ---
  if (method === 'POST' && pathname === '/api/menu/import') {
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
    db.menu = [];
    saveDb();
    broadcast('menu_updated', { action: 'cleared', menu: [] });
    return sendJson(res, 200, { cleared: true });
  }

  if (method === 'POST' && pathname === '/api/menu') {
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
      const [removed] = db.menu.splice(idx, 1);
      saveDb();
      broadcast('menu_updated', { action: 'deleted', item: removed, menu: db.menu });
      return sendJson(res, 200, { deleted: true, id: removed.id });
    }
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
      if (order.status !== 'pending') {
        return sendError(
          res,
          409,
          'Order has already been accepted and sent to kitchen (KOT generated). It can no longer be cancelled.'
        );
      }
      order.status = 'cancelled';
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
      if (order.status !== 'pending') {
        return sendError(
          res,
          409,
          `Order is locked (${order.kotNumber ? order.kotNumber + ' generated' : order.status}). It cannot be edited after acceptance.`
        );
      }
      const body = await readJsonBody(req);
      const built = buildOrderItems(body.items, order.items);
      if (built.error) return sendError(res, 400, built.error);

      order.items = built.items;
      order.total = built.total;
      if (body.note !== undefined) {
        order.note = String(body.note).trim().slice(0, 300);
      }
      order.editCount = (order.editCount || 0) + 1;
      order.updatedAt = new Date().toISOString();
      saveDb();
      broadcast('order_updated', order);
      return sendJson(res, 200, order);
    }
  }

  return sendError(res, 404, 'API endpoint not found.');
}

loadDb();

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
