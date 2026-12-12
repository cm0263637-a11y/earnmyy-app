const express = require('express');
const path = require('path');
const Database = require('better-sqlite3');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');

const app = express();
const PORT = process.env.PORT || 3000;
const JWT_SECRET = process.env.JWT_SECRET || 'earnmyy_secret_key_2026';
const DEFAULT_INVITE_CODE = '8834';
const SETTLE_DELAY_MS = 30000; // 30 seconds

app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

const db = new Database(path.join(__dirname, 'platform.db'));

db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    phone TEXT UNIQUE NOT NULL,
    password TEXT NOT NULL,
    invite_code TEXT,
    balance REAL DEFAULT 0,
    total_earning REAL DEFAULT 0,
    today_earning REAL DEFAULT 0,
    credit INTEGER DEFAULT 100,
    is_play_blocked INTEGER DEFAULT 0,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS orders (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    symbol TEXT,
    side TEXT,
    direction TEXT DEFAULT 'up',
    amount REAL NOT NULL,
    profit REAL DEFAULT 0,
    status TEXT DEFAULT 'pending',
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS balance_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    phone TEXT,
    delta REAL NOT NULL,
    note TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS deposits (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    phone TEXT,
    coin TEXT NOT NULL,
    network TEXT,
    address TEXT NOT NULL,
    amount REAL NOT NULL,
    tx_hash TEXT,
    status TEXT DEFAULT 'pending',
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );
`);

// Safe schema migrations for existing SQLite databases
const migrations = [
  "ALTER TABLE users ADD COLUMN total_earning REAL DEFAULT 0",
  "ALTER TABLE users ADD COLUMN today_earning REAL DEFAULT 0",
  "ALTER TABLE users ADD COLUMN credit INTEGER DEFAULT 100",
  "ALTER TABLE users ADD COLUMN is_play_blocked INTEGER DEFAULT 0",
  "ALTER TABLE orders ADD COLUMN symbol TEXT",
  "ALTER TABLE orders ADD COLUMN side TEXT",
  "ALTER TABLE orders ADD COLUMN direction TEXT DEFAULT 'up'",
  "ALTER TABLE orders ADD COLUMN profit REAL DEFAULT 0",
  "ALTER TABLE orders ADD COLUMN status TEXT DEFAULT 'pending'",
  "UPDATE orders SET direction = 'up' WHERE direction IS NULL OR direction = ''"
];

for (const sql of migrations) {
  try {
    db.exec(sql);
  } catch (e) {
    // Column already exists or migration not needed
  }
}

function authMiddleware(req, res, next) {
  const auth = req.headers.authorization || '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7) : null;
  if (!token) return res.status(401).json({ error: 'Unauthorized' });
  try {
    req.user = jwt.verify(token, JWT_SECRET);
    next();
  } catch (e) {
    return res.status(401).json({ error: 'Invalid token' });
  }
}

app.post('/api/register', async (req, res) => {
  const phone = String(req.body.phone || '').trim();
  const password = String(req.body.password || '');
  const invite_code = String(req.body.invite_code || DEFAULT_INVITE_CODE).trim() || DEFAULT_INVITE_CODE;

  if (!phone || !password) {
    return res.status(400).json({ error: 'Account and password are required' });
  }
  if (password.length < 6) {
    return res.status(400).json({ error: 'Password must be at least 6 characters' });
  }

  const hashed = await bcrypt.hash(password, 10);

  try {
    const info = db.prepare(
      'INSERT INTO users (phone, password, invite_code, balance, total_earning, today_earning, credit, is_play_blocked) VALUES (?, ?, ?, 0, 0, 0, 100, 0)'
    ).run(phone, hashed, invite_code);

    const token = jwt.sign({ id: info.lastInsertRowid, phone }, JWT_SECRET, { expiresIn: '30d' });
    res.json({ token });
  } catch (err) {
    return res.status(400).json({ error: 'Account already exists' });
  }
});

app.post('/api/login', async (req, res) => {
  const phone = String(req.body.phone || '').trim();
  const password = String(req.body.password || '');

  if (!phone || !password) {
    return res.status(400).json({ error: 'Account and password are required' });
  }

  const user = db.prepare('SELECT * FROM users WHERE phone = ?').get(phone);
  if (!user) {
    return res.status(400).json({ error: 'Invalid account or password' });
  }

  const match = await bcrypt.compare(password, user.password);
  if (!match) {
    return res.status(400).json({ error: 'Invalid account or password' });
  }

  const token = jwt.sign({ id: user.id, phone: user.phone }, JWT_SECRET, { expiresIn: '30d' });
  res.json({ token });
});

app.get('/api/me', authMiddleware, (req, res) => {
  const user = db.prepare(
    'SELECT id, phone, invite_code, balance, total_earning, today_earning, credit, is_play_blocked FROM users WHERE id = ?'
  ).get(req.user.id);

  if (!user) {
    return res.status(404).json({ error: 'User not found' });
  }

  const orders = db.prepare('SELECT * FROM orders WHERE user_id = ? ORDER BY id DESC').all(req.user.id);
  res.json({ user, orders: orders || [] });
});

app.post('/api/play', authMiddleware, (req, res) => {
  const userId = req.user.id;
  const amount = Number(req.body.amount);
  const symbol = String(req.body.symbol || req.body.pair || 'BTC/USDT');
  const side = String(req.body.side || 'buy').toLowerCase();
  const direction = side === 'sell' ? 'down' : 'up';

  if (!Number.isFinite(amount) || amount <= 0) {
    return res.status(400).json({ error: 'Invalid amount' });
  }

  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
  if (!user) {
    return res.status(404).json({ error: 'User not found' });
  }

  if (user.is_play_blocked) {
    return res.status(403).json({ error: 'Play is disabled for this account' });
  }

  const currentBal = Number(user.balance) || 0;
  if (currentBal < amount) {
    return res.status(400).json({ error: 'Insufficient balance' });
  }

  const deductedBal = Number((currentBal - amount).toFixed(2));
  const profit = Number((amount * 0.10).toFixed(2));
  const totalReturn = Number((amount + profit).toFixed(2));

  let orderId;
  try {
    db.prepare('UPDATE users SET balance = ? WHERE id = ?').run(deductedBal, userId);
    const info = db.prepare(
      'INSERT INTO orders (user_id, symbol, side, direction, amount, profit, status) VALUES (?, ?, ?, ?, ?, ?, ?)'
    ).run(userId, symbol, side, direction, amount, profit, 'pending');
    orderId = info.lastInsertRowid;
  } catch (err) {
    return res.status(500).json({ error: 'Order insert failed: ' + err.message });
  }

  setTimeout(() => {
    try {
      db.prepare(`
        UPDATE users
        SET balance = ROUND(COALESCE(balance, 0) + ?, 2),
            total_earning = ROUND(COALESCE(total_earning, 0) + ?, 2),
            today_earning = ROUND(COALESCE(today_earning, 0) + ?, 2)
        WHERE id = ?
      `).run(totalReturn, profit, profit, userId);

      db.prepare('UPDATE orders SET status = ? WHERE id = ?').run('settled', orderId);
    } catch (e) {
      console.error('Settle error:', e);
    }
  }, SETTLE_DELAY_MS);

  res.json({
    message: 'Order placed! Settling in 30 seconds.',
    order_id: orderId,
    balance: deductedBal,
    profit
  });
});

// User: Submit deposit request
app.post('/api/deposits', authMiddleware, (req, res) => {
  const userId = req.user.id;
  const coin = String(req.body.coin || '').trim().toUpperCase();
  const network = String(req.body.network || '').trim();
  const address = String(req.body.address || '').trim();
  const amount = Number(req.body.amount);
  const txHash = String(req.body.tx_hash || req.body.txHash || '').trim();

  const allowedCoins = ['BTC', 'USDT', 'ETH', 'BNB'];
  if (!allowedCoins.includes(coin)) {
    return res.status(400).json({ error: 'Invalid coin. Choose BTC, USDT, ETH, or BNB.' });
  }
  if (!Number.isFinite(amount) || amount <= 0) {
    return res.status(400).json({ error: 'Enter a valid deposit amount.' });
  }
  if (!address) {
    return res.status(400).json({ error: 'Deposit address is missing.' });
  }

  const user = db.prepare('SELECT id, phone FROM users WHERE id = ?').get(userId);
  if (!user) {
    return res.status(404).json({ error: 'User not found' });
  }

  const info = db.prepare(`
    INSERT INTO deposits (user_id, phone, coin, network, address, amount, tx_hash, status)
    VALUES (?, ?, ?, ?, ?, ?, ?, 'pending')
  `).run(userId, user.phone, coin, network, address, amount, txHash);

  res.json({
    message: 'Deposit request submitted! Waiting for confirmation.',
    deposit_id: info.lastInsertRowid,
    status: 'pending'
  });
});

// User: Get own deposit history
app.get('/api/deposits', authMiddleware, (req, res) => {
  const rows = db.prepare(`
    SELECT id, coin, network, address, amount, tx_hash, status, created_at
    FROM deposits
    WHERE user_id = ?
    ORDER BY id DESC
    LIMIT 50
  `).all(req.user.id);
  res.json({ deposits: rows || [] });
});

// Direct balance add (kept compatible)
app.post('/api/admin/add-balance', (req, res) => {
  const phone = String(req.body.phone || '').trim();
  const addAmt = Number(req.body.amount);
  if (!phone || !Number.isFinite(addAmt) || addAmt <= 0) {
    return res.status(400).json({ error: 'Valid phone and positive amount required' });
  }

  const info = db.prepare(
    'UPDATE users SET balance = ROUND(COALESCE(balance, 0) + ?, 2) WHERE phone = ?'
  ).run(addAmt, phone);

  if (info.changes === 0) {
    return res.status(404).json({ error: 'User not found' });
  }

  res.json({ message: `Added ${addAmt} to ${phone}` });
});

// Direct balance adjust: positive (+) to add, negative (-) to deduct
app.post('/api/admin/adjust-balance', (req, res) => {
  const phone = String(req.body.phone || '').trim();
  const delta = Number(req.body.amount);

  if (!phone || !Number.isFinite(delta) || delta === 0) {
    return res.status(400).json({ error: 'Valid account/phone and non-zero amount required' });
  }

  const user = db.prepare('SELECT id, balance FROM users WHERE phone = ?').get(phone);
  if (!user) {
    return res.status(404).json({ error: 'User not found' });
  }

  const currentBal = Number(user.balance) || 0;
  const nextBal = Number((currentBal + delta).toFixed(2));
  if (nextBal < 0) {
    return res.status(400).json({ error: 'Balance cannot be negative' });
  }

  db.prepare('UPDATE users SET balance = ? WHERE id = ?').run(nextBal, user.id);
  res.json({ message: 'Balance updated', phone, balance: nextBal });
});

// Lookup user by account/phone + return all orders
app.get('/api/admin/lookup', (req, res) => {
  const q = String(req.query.phone || req.query.q || '').trim();
  if (!q) {
    return res.status(400).json({ error: 'Account/phone query is required' });
  }

  const user = db.prepare(`
    SELECT id, phone, invite_code, balance, total_earning, today_earning, credit, is_play_blocked, created_at
    FROM users
    WHERE phone = ? OR phone LIKE ?
    LIMIT 1
  `).get(q, `%${q}%`);

  if (!user) {
    return res.status(404).json({ error: 'Account not found' });
  }

  const orders = db.prepare(`
    SELECT id, symbol, side, direction, amount, profit, status, created_at
    FROM orders
    WHERE user_id = ?
    ORDER BY id DESC
  `).all(user.id);

  res.json({
    user,
    play_enabled: user.is_play_blocked ? false : true,
    orders: orders || []
  });
});

// Toggle play permission (open / close) for an account
app.post('/api/admin/toggle-play', (req, res) => {
  const phone = String(req.body.phone || '').trim();
  if (!phone) {
    return res.status(400).json({ error: 'Account/phone is required' });
  }

  const user = db.prepare('SELECT id, phone, is_play_blocked FROM users WHERE phone = ?').get(phone);
  if (!user) {
    return res.status(404).json({ error: 'User not found' });
  }

  let nextBlocked;
  if (typeof req.body.play_enabled === 'boolean') {
    nextBlocked = req.body.play_enabled ? 0 : 1;
  } else if (typeof req.body.blocked === 'boolean') {
    nextBlocked = req.body.blocked ? 1 : 0;
  } else {
    nextBlocked = user.is_play_blocked ? 0 : 1;
  }

  db.prepare('UPDATE users SET is_play_blocked = ? WHERE id = ?').run(nextBlocked, user.id);

  res.json({
    message: nextBlocked ? 'Play disabled for account' : 'Play enabled for account',
    phone: user.phone,
    is_play_blocked: nextBlocked,
    play_enabled: nextBlocked === 0
  });
});

// Agent: Get all users (with can_play field for UI compatibility)
app.get('/api/agent/users', authMiddleware, (req, res) => {
  const rows = db.prepare(`
    SELECT id, phone, invite_code, balance, total_earning, today_earning, credit, is_play_blocked, created_at
    FROM users
    ORDER BY id DESC
  `).all();

  const users = rows.map(u => ({
    ...u,
    can_play: u.is_play_blocked ? false : true
  }));

  res.json({ users });
});

// Agent: Adjust balance (+ or -) by userId or phone + log it
app.post('/api/agent/adjust-balance', authMiddleware, (req, res) => {
  const delta = Number(req.body.delta ?? req.body.amount);
  const note = String(req.body.note || 'Balance revision').trim();
  const userId = req.body.userId;
  const phone = String(req.body.phone || '').trim();

  if (!Number.isFinite(delta) || delta === 0) {
    return res.status(400).json({ error: 'Enter a non-zero amount (+ or -).' });
  }

  let user = null;
  if (userId) {
    user = db.prepare('SELECT id, phone, balance FROM users WHERE id = ?').get(userId);
  } else if (phone) {
    user = db.prepare('SELECT id, phone, balance FROM users WHERE phone = ?').get(phone);
  }

  if (!user) {
    return res.status(404).json({ error: 'User not found' });
  }

  const currentBal = Number(user.balance) || 0;
  const nextBal = Number((currentBal + delta).toFixed(2));
  if (nextBal < 0) {
    return res.status(400).json({ error: 'Balance cannot be negative' });
  }

  db.prepare('UPDATE users SET balance = ? WHERE id = ?').run(nextBal, user.id);
  db.prepare('INSERT INTO balance_logs (user_id, phone, delta, note) VALUES (?, ?, ?, ?)').run(
    user.id,
    user.phone,
    delta,
    note
  );

  res.json({
    message: 'Balance updated successfully',
    userId: user.id,
    phone: user.phone,
    balance: nextBal
  });
});

// Agent: Toggle play (canPlay true = enable, false = freeze/block)
app.post('/api/agent/toggle-play', authMiddleware, (req, res) => {
  const userId = req.body.userId;
  const phone = String(req.body.phone || '').trim();

  let user = null;
  if (userId) {
    user = db.prepare('SELECT id, phone, is_play_blocked FROM users WHERE id = ?').get(userId);
  } else if (phone) {
    user = db.prepare('SELECT id, phone, is_play_blocked FROM users WHERE phone = ?').get(phone);
  }

  if (!user) {
    return res.status(404).json({ error: 'User not found' });
  }

  let nextCanPlay;
  if (typeof req.body.canPlay === 'boolean') {
    nextCanPlay = req.body.canPlay;
  } else if (typeof req.body.play_enabled === 'boolean') {
    nextCanPlay = req.body.play_enabled;
  } else {
    nextCanPlay = Boolean(user.is_play_blocked);
  }

  const nextBlocked = nextCanPlay ? 0 : 1;
  db.prepare('UPDATE users SET is_play_blocked = ? WHERE id = ?').run(nextBlocked, user.id);

  res.json({
    message: nextCanPlay ? 'Account play enabled' : 'Account play frozen',
    userId: user.id,
    phone: user.phone,
    can_play: nextCanPlay,
    is_play_blocked: nextBlocked
  });
});

// Agent: Reset user password by userId or phone
app.post('/api/agent/reset-password', authMiddleware, async (req, res) => {
  const newPassword = String(req.body.newPassword ?? req.body.password ?? '');
  const userId = req.body.userId;
  const phone = String(req.body.phone || req.body.account || '').trim();

  if (!newPassword || newPassword.length < 6) {
    return res.status(400).json({ error: 'New password must be at least 6 characters' });
  }

  let user = null;
  if (userId) {
    user = db.prepare('SELECT id, phone FROM users WHERE id = ?').get(userId);
  } else if (phone) {
    user = db.prepare('SELECT id, phone FROM users WHERE phone = ?').get(phone);
  }

  if (!user) {
    return res.status(404).json({ error: 'User not found' });
  }

  const hashed = await bcrypt.hash(newPassword, 10);
  db.prepare('UPDATE users SET password = ? WHERE id = ?').run(hashed, user.id);

  res.json({
    message: 'Password updated successfully',
    userId: user.id,
    phone: user.phone
  });
});

// Agent: List all deposit requests
app.get('/api/agent/deposits', authMiddleware, (req, res) => {
  const rows = db.prepare(`
    SELECT id, user_id, phone, coin, network, address, amount, tx_hash, status, created_at
    FROM deposits
    ORDER BY id DESC
    LIMIT 200
  `).all();
  res.json({ deposits: rows || [] });
});

// Agent: Approve deposit -> add balance + log
app.post('/api/agent/approve-deposit', authMiddleware, (req, res) => {
  const depositId = Number(req.body.depositId ?? req.body.id);
  if (!depositId) {
    return res.status(400).json({ error: 'Deposit ID is required' });
  }

  const dep = db.prepare('SELECT * FROM deposits WHERE id = ?').get(depositId);
  if (!dep) {
    return res.status(404).json({ error: 'Deposit request not found' });
  }
  if (dep.status !== 'pending') {
    return res.status(400).json({ error: `Deposit already ${dep.status}` });
  }

  const user = db.prepare('SELECT id, phone, balance FROM users WHERE id = ?').get(dep.user_id);
  if (!user) {
    return res.status(404).json({ error: 'User not found' });
  }

  const amt = Number(dep.amount) || 0;
  const nextBal = Number(((Number(user.balance) || 0) + amt).toFixed(2));

  const tx = db.transaction(() => {
    db.prepare('UPDATE users SET balance = ? WHERE id = ?').run(nextBal, user.id);
    db.prepare('UPDATE deposits SET status = ? WHERE id = ?').run('approved', dep.id);
    db.prepare('INSERT INTO balance_logs (user_id, phone, delta, note) VALUES (?, ?, ?, ?)').run(
      user.id,
      user.phone,
      amt,
      `Deposit ${dep.coin} (${dep.network || 'Mainnet'}) #${dep.id}`
    );
  });

  tx();
  res.json({
    message: `Approved +${amt} for ${user.phone}`,
    userId: user.id,
    balance: nextBal
  });
});

// Agent: Reject deposit
app.post('/api/agent/reject-deposit', authMiddleware, (req, res) => {
  const depositId = Number(req.body.depositId ?? req.body.id);
  if (!depositId) {
    return res.status(400).json({ error: 'Deposit ID is required' });
  }

  const dep = db.prepare('SELECT * FROM deposits WHERE id = ?').get(depositId);
  if (!dep) {
    return res.status(404).json({ error: 'Deposit request not found' });
  }
  if (dep.status !== 'pending') {
    return res.status(400).json({ error: `Deposit already ${dep.status}` });
  }

  db.prepare('UPDATE deposits SET status = ? WHERE id = ?').run('rejected', dep.id);
  res.json({ message: 'Deposit rejected' });
});

// Agent: Balance logs
app.get('/api/agent/balance-logs', authMiddleware, (req, res) => {
  const logs = db.prepare(`
    SELECT id, user_id, phone, delta, note, created_at
    FROM balance_logs
    ORDER BY id DESC
    LIMIT 200
  `).all();
  res.json({ logs: logs || [] });
});

// Agent: Lookup account + full game/order history
app.get('/api/agent/lookup', authMiddleware, (req, res) => {
  const q = String(req.query.q || req.query.phone || '').trim();
  if (!q) {
    return res.status(400).json({ error: 'Account/phone query is required' });
  }

  const user = db.prepare(`
    SELECT id, phone, invite_code, balance, total_earning, today_earning, credit, is_play_blocked, created_at
    FROM users
    WHERE phone = ? OR phone LIKE ? OR CAST(id AS TEXT) = ?
    LIMIT 1
  `).get(q, `%${q}%`, q);

  if (!user) {
    return res.status(404).json({ error: 'Account not found' });
  }

  const orders = db.prepare(`
    SELECT id, symbol, side, direction, amount, profit, status, created_at
    FROM orders
    WHERE user_id = ?
    ORDER BY id DESC
  `).all(user.id);

  res.json({
    user: {
      ...user,
      can_play: user.is_play_blocked ? false : true
    },
    orders: orders || []
  });
});

// Return JSON 404 for unknown /api routes instead of HTML
app.use('/api', (req, res) => {
  res.status(404).json({ error: 'API endpoint not found' });
});

// Express v5 compatible fallback route for frontend
app.use((req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

app.listen(PORT, () => {
  console.log(`Server running on http://localhost:${PORT}`);
});
