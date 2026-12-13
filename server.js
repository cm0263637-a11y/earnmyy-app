const fs = require('fs');
const path = require('path');
const express = require('express');

const app = express();
const PORT = process.env.PORT || 3000;

const DATA_DIR = path.join(__dirname, 'data');
const DB_FILE = path.join(DATA_DIR, 'db.json');

app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

const DURATION_CONFIG = {
  30: { seconds: 30, profitRate: 0.10, label: '30s (+10%)' }
};

function ensureDb() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  if (!fs.existsSync(DB_FILE)) {
    const initial = {
      users: [],
      tokens: [],
      orders: [],
      deposits: []
    };
    fs.writeFileSync(DB_FILE, JSON.stringify(initial, null, 2), 'utf8');
  }
}

function readDb() {
  ensureDb();
  try {
    const raw = fs.readFileSync(DB_FILE, 'utf8');
    const parsed = JSON.parse(raw || '{}');
    return {
      users: Array.isArray(parsed.users) ? parsed.users : [],
      tokens: Array.isArray(parsed.tokens) ? parsed.tokens : [],
      orders: Array.isArray(parsed.orders) ? parsed.orders : [],
      deposits: Array.isArray(parsed.deposits) ? parsed.deposits : []
    };
  } catch (_) {
    return { users: [], tokens: [], orders: [], deposits: [] };
  }
}

function writeDb(db) {
  ensureDb();
  fs.writeFileSync(DB_FILE, JSON.stringify(db, null, 2), 'utf8');
}

function syncUserToAgent(db, user) {
  const userOrders = db.orders.filter(o => o.phone === user.phone);
  const pendingAmount = Number(
    userOrders
      .filter(o => o.status === 'pending')
      .reduce((sum, o) => sum + Number(o.amount || 0), 0)
      .toFixed(2)
  );
  user.pending_amount = pendingAmount;
  user.agent_visible = true;
  user.last_active_at = new Date().toISOString();
}

function createToken(db, phone) {
  const existing = db.tokens.find(t => t.phone === phone);
  if (existing) {
    existing.persistent = true;
    existing.updated_at = Date.now();
    return existing.token;
  }
  const token = 'tok_' + Buffer.from(`${phone}:${Date.now()}`).toString('base64');
  db.tokens.push({
    token,
    phone,
    persistent: true,
    created_at: Date.now(),
    updated_at: Date.now()
  });
  return token;
}

function getUserByToken(db, req) {
  const auth = req.headers.authorization || '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
  if (!token) return null;
  const tokRec = db.tokens.find(t => t.token === token);
  if (!tokRec) return null;
  return db.users.find(u => u.phone === tokRec.phone) || null;
}

function settleExpiredOrders(db) {
  const now = Date.now();
  let changed = false;
  for (const order of db.orders) {
    if (order.status === 'pending' && now >= Number(order.settle_at || 0)) {
      order.status = 'settled';
      const user = db.users.find(u => u.phone === order.phone);
      if (user) {
        const profit = Number((Number(order.amount || 0) * Number(order.profit_rate || 0.1)).toFixed(2));
        user.balance = Number((Number(user.balance || 0) + Number(order.amount || 0) + profit).toFixed(2));
        user.total_earning = Number((Number(user.total_earning || 0) + profit).toFixed(2));
        user.today_earning = Number((Number(user.today_earning || 0) + profit).toFixed(2));
      }
      changed = true;
    }
  }
  for (const u of db.users) {
    syncUserToAgent(db, u);
  }
  if (changed) {
    writeDb(db);
  }
}

setInterval(() => {
  const db = readDb();
  settleExpiredOrders(db);
}, 2000);

app.post('/api/register', (req, res) => {
  const { phone, password, invite_code } = req.body || {};
  const cleanPhone = String(phone || '').trim();
  if (!cleanPhone || !password || String(password).length < 6) {
    return res.status(400).json({ error: 'Invalid account or password (min 6 chars).' });
  }

  const db = readDb();
  settleExpiredOrders(db);

  if (db.users.some(u => u.phone === cleanPhone)) {
    return res.status(400).json({ error: 'Account already exists.' });
  }

  const user = {
    phone: cleanPhone,
    password: String(password),
    invite_code: String(invite_code || '8834'),
    withdraw_password: String(password),
    balance: 1000.0,
    total_earning: 0.0,
    today_earning: 0.0,
    pending_amount: 0.0,
    credit: 100,
    agent_visible: true,
    created_at: new Date().toISOString(),
    last_active_at: new Date().toISOString()
  };

  db.users.push(user);
  const token = createToken(db, user.phone);
  syncUserToAgent(db, user);
  writeDb(db);

  return res.json({ token, user });
});

app.post('/api/login', (req, res) => {
  const { phone, password } = req.body || {};
  const cleanPhone = String(phone || '').trim();
  if (!cleanPhone || !password) {
    return res.status(400).json({ error: 'Please enter account and password.' });
  }

  const db = readDb();
  settleExpiredOrders(db);

  let user = db.users.find(u => u.phone === cleanPhone);
  if (!user) {
    user = {
      phone: cleanPhone,
      password: String(password),
      invite_code: '8834',
      withdraw_password: String(password),
      balance: 1000.0,
      total_earning: 0.0,
      today_earning: 0.0,
      pending_amount: 0.0,
      credit: 100,
      agent_visible: true,
      created_at: new Date().toISOString(),
      last_active_at: new Date().toISOString()
    };
    db.users.push(user);
  } else if (user.password !== String(password)) {
    return res.status(401).json({ error: 'Incorrect password.' });
  }

  const token = createToken(db, user.phone);
  syncUserToAgent(db, user);
  writeDb(db);

  return res.json({ token, user });
});

app.get('/api/me', (req, res) => {
  const db = readDb();
  settleExpiredOrders(db);
  const user = getUserByToken(db, req);
  if (!user) return res.status(401).json({ error: 'Unauthorized' });
  syncUserToAgent(db, user);
  writeDb(db);
  const userOrders = db.orders.filter(o => o.phone === user.phone);
  return res.json({ user, orders: userOrders });
});

app.post('/api/play', (req, res) => {
  const db = readDb();
  settleExpiredOrders(db);
  const user = getUserByToken(db, req);
  if (!user) return res.status(401).json({ error: 'Unauthorized' });

  const { symbol, side, amount, duration } = req.body || {};
  const numAmount = Number(amount);
  if (!numAmount || numAmount <= 0 || numAmount > Number(user.balance || 0)) {
    return res.status(400).json({ error: 'Insufficient or invalid amount.' });
  }

  const cfg = DURATION_CONFIG[Number(duration)] || DURATION_CONFIG[30];
  const settleMs = cfg.seconds * 1000;

  user.balance = Number((Number(user.balance || 0) - numAmount).toFixed(2));
  const order = {
    id: db.orders.length + 1,
    phone: user.phone,
    symbol: symbol || 'BTC/USDT',
    side: side === 'sell' ? 'sell' : 'buy',
    amount: numAmount,
    duration: cfg.seconds,
    profit_rate: cfg.profitRate,
    status: 'pending',
    created_at: Date.now(),
    settle_at: Date.now() + settleMs
  };
  db.orders.push(order);
  syncUserToAgent(db, user);
  writeDb(db);

  return res.json({
    message: `Order placed (${cfg.seconds}s, +${Math.round(cfg.profitRate * 100)}%)! Settling in ${cfg.seconds} seconds.`,
    order
  });
});

app.post('/api/deposits', (req, res) => {
  const db = readDb();
  settleExpiredOrders(db);
  const user = getUserByToken(db, req);
  if (!user) return res.status(401).json({ error: 'Unauthorized' });

  const { coin, network, address, amount, tx_hash } = req.body || {};
  const numAmount = Number(amount);
  if (!numAmount || numAmount <= 0) {
    return res.status(400).json({ error: 'Invalid deposit amount.' });
  }

  db.deposits.push({
    id: db.deposits.length + 1,
    phone: user.phone,
    coin,
    network,
    address,
    amount: numAmount,
    tx_hash: tx_hash || '',
    status: 'pending',
    created_at: new Date().toISOString()
  });
  syncUserToAgent(db, user);
  writeDb(db);

  return res.json({ message: 'Deposit request submitted.' });
});

app.post('/api/change-login-password', (req, res) => {
  const db = readDb();
  const user = getUserByToken(db, req);
  if (!user) return res.status(401).json({ error: 'Unauthorized' });
  const { oldPassword, newPassword } = req.body || {};
  if (user.password !== String(oldPassword || '')) {
    return res.status(400).json({ error: 'Old password is incorrect.' });
  }
  if (!newPassword || String(newPassword).length < 6) {
    return res.status(400).json({ error: 'New password must be at least 6 characters.' });
  }
  user.password = String(newPassword);
  syncUserToAgent(db, user);
  writeDb(db);
  return res.json({ message: 'Login password updated successfully.' });
});

app.post('/api/change-withdraw-password', (req, res) => {
  const db = readDb();
  const user = getUserByToken(db, req);
  if (!user) return res.status(401).json({ error: 'Unauthorized' });
  const { oldPassword, newPassword } = req.body || {};
  if (user.withdraw_password !== String(oldPassword || '')) {
    return res.status(400).json({ error: 'Old withdraw password is incorrect.' });
  }
  if (!newPassword || String(newPassword).length < 6) {
    return res.status(400).json({ error: 'New password must be at least 6 characters.' });
  }
  user.withdraw_password = String(newPassword);
  syncUserToAgent(db, user);
  writeDb(db);
  return res.json({ message: 'Withdraw password updated successfully.' });
});

app.get('/api/agent/users', (req, res) => {
  const db = readDb();
  settleExpiredOrders(db);
  writeDb(db);
  const agentUsers = db.users.map(u => {
    const userOrders = db.orders.filter(o => o.phone === u.phone);
    const userDeposits = db.deposits.filter(d => d.phone === u.phone);
    return {
      phone: u.phone,
      invite_code: u.invite_code || '8834',
      balance: Number(u.balance || 0).toFixed(2),
      pending_amount: Number(u.pending_amount || 0).toFixed(2),
      total_earning: Number(u.total_earning || 0).toFixed(2),
      today_earning: Number(u.today_earning || 0).toFixed(2),
      credit: u.credit ?? 100,
      orders_count: userOrders.length,
      deposits_count: userDeposits.length,
      created_at: u.created_at || ''
    };
  });
  return res.json({
    users: agentUsers,
    orders: db.orders,
    deposits: db.deposits
  });
});

app.use((req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

ensureDb();
app.listen(PORT, () => {
  console.log(`Server running at http://localhost:${PORT}`);
});
