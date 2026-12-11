const express = require('express');
const path = require('path');
const sqlite3 = require('sqlite3').verbose();
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');

const app = express();
const PORT = process.env.PORT || 3000;
const JWT_SECRET = process.env.JWT_SECRET || 'earnmyy_secret_key_2026';
const DEFAULT_INVITE_CODE = '8834';
const SETTLE_DELAY_MS = 30000; // 30 seconds

app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

const db = new sqlite3.Database(path.join(__dirname, 'platform.db'));

db.serialize(() => {
  db.run(`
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
    )
  `);

  db.run(`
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
    )
  `);

  // Safe schema migrations for existing SQLite databases
  db.run(`ALTER TABLE users ADD COLUMN total_earning REAL DEFAULT 0`, () => {});
  db.run(`ALTER TABLE users ADD COLUMN today_earning REAL DEFAULT 0`, () => {});
  db.run(`ALTER TABLE users ADD COLUMN credit INTEGER DEFAULT 100`, () => {});
  db.run(`ALTER TABLE orders ADD COLUMN symbol TEXT`, () => {});
  db.run(`ALTER TABLE orders ADD COLUMN side TEXT`, () => {});
  db.run(`ALTER TABLE orders ADD COLUMN direction TEXT DEFAULT 'up'`, () => {});
  db.run(`ALTER TABLE orders ADD COLUMN profit REAL DEFAULT 0`, () => {});
  db.run(`ALTER TABLE orders ADD COLUMN status TEXT DEFAULT 'pending'`, () => {});
  db.run(`UPDATE orders SET direction = 'up' WHERE direction IS NULL OR direction = ''`, () => {});
});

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

  db.run(
    'INSERT INTO users (phone, password, invite_code, balance, total_earning, today_earning, credit) VALUES (?, ?, ?, 0, 0, 0, 100)',
    [phone, hashed, invite_code],
    function (err) {
      if (err) {
        return res.status(400).json({ error: 'Account already exists' });
      }
      const token = jwt.sign({ id: this.lastID, phone }, JWT_SECRET, { expiresIn: '30d' });
      res.json({ token });
    }
  );
});

app.post('/api/login', (req, res) => {
  const phone = String(req.body.phone || '').trim();
  const password = String(req.body.password || '');

  if (!phone || !password) {
    return res.status(400).json({ error: 'Account and password are required' });
  }

  db.get('SELECT * FROM users WHERE phone = ?', [phone], async (err, user) => {
    if (err || !user) return res.status(400).json({ error: 'Invalid account or password' });
    const match = await bcrypt.compare(password, user.password);
    if (!match) return res.status(400).json({ error: 'Invalid account or password' });
    const token = jwt.sign({ id: user.id, phone: user.phone }, JWT_SECRET, { expiresIn: '30d' });
    res.json({ token });
  });
});

app.get('/api/me', authMiddleware, (req, res) => {
  db.get(
    'SELECT id, phone, invite_code, balance, total_earning, today_earning, credit FROM users WHERE id = ?',
    [req.user.id],
    (err, user) => {
      if (err || !user) return res.status(404).json({ error: 'User not found' });
      db.all('SELECT * FROM orders WHERE user_id = ? ORDER BY id DESC', [req.user.id], (err2, orders) => {
        res.json({ user, orders: orders || [] });
      });
    }
  );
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

  db.get('SELECT * FROM users WHERE id = ?', [userId], (err, user) => {
    if (err || !user) return res.status(404).json({ error: 'User not found' });

    const currentBal = Number(user.balance) || 0;
    if (currentBal < amount) {
      return res.status(400).json({ error: 'Insufficient balance' });
    }

    const deductedBal = Number((currentBal - amount).toFixed(2));
    const profit = Number((amount * 0.10).toFixed(2));
    const totalReturn = Number((amount + profit).toFixed(2));

    db.run('UPDATE users SET balance = ? WHERE id = ?', [deductedBal, userId], function (err2) {
      if (err2) {
        return res.status(500).json({ error: 'Failed to deduct balance' });
      }

      db.run(
        'INSERT INTO orders (user_id, symbol, side, direction, amount, profit, status) VALUES (?, ?, ?, ?, ?, ?, ?)',
        [userId, symbol, side, direction, amount, profit, 'pending'],
        function (err3) {
          if (err3) {
            return res.status(500).json({ error: 'Order insert failed: ' + err3.message });
          }

          const orderId = this.lastID;

          setTimeout(() => {
            db.run(
              `UPDATE users
               SET balance = ROUND(COALESCE(balance, 0) + ?, 2),
                   total_earning = ROUND(COALESCE(total_earning, 0) + ?, 2),
                   today_earning = ROUND(COALESCE(today_earning, 0) + ?, 2)
               WHERE id = ?`,
              [totalReturn, profit, profit, userId]
            );
            db.run('UPDATE orders SET status = ? WHERE id = ?', ['settled', orderId]);
          }, SETTLE_DELAY_MS);

          res.json({
            message: 'Order placed! Settling in 30 seconds.',
            order_id: orderId,
            balance: deductedBal,
            profit
          });
        }
      );
    });
  });
});

app.post('/api/admin/add-balance', (req, res) => {
  const phone = String(req.body.phone || '').trim();
  const addAmt = Number(req.body.amount);
  if (!phone || !Number.isFinite(addAmt) || addAmt <= 0) {
    return res.status(400).json({ error: 'Valid phone and positive amount required' });
  }
  db.run(
    'UPDATE users SET balance = ROUND(COALESCE(balance, 0) + ?, 2) WHERE phone = ?',
    [addAmt, phone],
    function (err) {
      if (err || this.changes === 0) return res.status(404).json({ error: 'User not found' });
      res.json({ message: `Added ${addAmt} to ${phone}` });
    }
  );
});

// Express v5 compatible fallback route
app.use((req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

app.listen(PORT, () => {
  console.log(`Server running on http://localhost:${PORT}`);
});