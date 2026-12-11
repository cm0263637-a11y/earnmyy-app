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
`);

const migrations = [
  "ALTER TABLE users ADD COLUMN total_earning REAL DEFAULT 0",
  "ALTER TABLE users ADD COLUMN today_earning REAL DEFAULT 0",
  "ALTER TABLE users ADD COLUMN credit INTEGER DEFAULT 100",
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
      'INSERT INTO users (phone, password, invite_code, balance, total_earning, today_earning, credit) VALUES (?, ?, ?, 0, 0, 0, 100)'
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
    'SELECT id, phone, invite_code, balance, total_earning, today_earning, credit FROM users WHERE id = ?'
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

app.use((req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

app.listen(PORT, () => {
  console.log(`Server running on http://localhost:${PORT}`);
});
