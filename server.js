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
      deposits: [],
      balanceLogs: []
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
      deposits: Array.isArray(parsed.deposits) ? parsed.deposits : [],
      balanceLogs: Array.isArray(parsed.balanceLogs) ? parsed.balanceLogs : []
    };
  } catch (_) {
    return { users: [], tokens: [], orders: [], deposits: [], balanceLogs: [] };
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
  user.can_play = user.can_play === undefined ? true : Boolean(user.can_play);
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
      const outcome = order.outcome === 'loss' ? 'loss' : 'win';
      const amt = Number(order.amount || 0);
      const rate = Number(order.profit_rate ?? 0.10);
      const user = db.users.find(u => u.phone === order.phone);

      if (outcome === 'win') {
        const profit = Number((amt * rate).toFixed(2));
        order.status = 'settled_win';
        order.profit = profit;
        if (user) {
          user.balance = Number((Number(user.balance || 0) + amt + profit).toFixed(2));
          user.total_earning = Number((Number(user.total_earning || 0) + profit).toFixed(2));
          user.today_earning = Number((Number(user.today_earning || 0) + profit).toFixed(2));
        }
      } else {
        order.status = 'settled_loss';
        order.profit = 0;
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
    id: db.users.length + 1,
    phone: cleanPhone,
    password: String(password),
    invite_code: String(invite_code || '8834'),
    withdraw_password: String(password),
    balance: 0.0,
    total_earning: 0.0,
    today_earning: 0.0,
    pending_amount: 0.0,
    credit: 100,
    can_play: true,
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
  const { phone, identifier, password } = req.body || {};
  const cleanPhone = String(phone || identifier || '').trim();
  if (!cleanPhone || !password) {
    return res.status(400).json({ error: 'Please enter account and password.' });
  }

  const db = readDb();
  settleExpiredOrders(db);

  let user = db.users.find(u => u.phone === cleanPhone);
  if (!user) {
    user = {
      id: db.users.length + 1,
      phone: cleanPhone,
      password: String(password),
      invite_code: '8834',
      withdraw_password: String(password),
      balance: 0.0,
      total_earning: 0.0,
      today_earning: 0.0,
      pending_amount: 0.0,
      credit: 100,
      can_play: true,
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

  if (user.can_play === false) {
    return res.status(403).json({ error: 'Playing is currently frozen for this account.' });
  }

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
    direction: side === 'sell' ? 'Down' : 'Up',
    amount: numAmount,
    profit: 0,
    duration: cfg.seconds,
    profit_rate: cfg.profitRate,
    outcome: 'win',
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
    user_id: user.id,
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

  const agentUsers = db.users.map((u, idx) => {
    const uid = u.id ?? (idx + 1);
    const userOrders = db.orders.filter(o => o.phone === u.phone);
    const userDeposits = db.deposits.filter(d => d.phone === u.phone);
    return {
      id: uid,
      phone: u.phone,
      invite_code: u.invite_code || '8834',
      balance: Number(u.balance || 0),
      pending_amount: Number(u.pending_amount || 0),
      total_earning: Number(u.total_earning || 0),
      today_earning: Number(u.today_earning || 0),
      credit: u.credit ?? 100,
      can_play: u.can_play === undefined ? true : Boolean(u.can_play),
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

app.post('/api/agent/adjust-balance', (req, res) => {
  const { userId, phone, delta, note } = req.body || {};
  const numDelta = Number(delta);
  if (!Number.isFinite(numDelta) || numDelta === 0) {
    return res.status(400).json({ error: 'Invalid delta amount.' });
  }

  const db = readDb();
  const user = db.users.find(
    u => String(u.id) === String(userId) || (phone && String(u.phone).toLowerCase() === String(phone).toLowerCase())
  );
  if (!user) return res.status(404).json({ error: 'User not found.' });

  user.balance = Number((Number(user.balance || 0) + numDelta).toFixed(2));
  syncUserToAgent(db, user);

  db.balanceLogs.push({
    id: db.balanceLogs.length + 1,
    user_id: user.id,
    phone: user.phone,
    delta: numDelta,
    note: note || 'Agent balance adjustment',
    created_at: new Date().toISOString()
  });

  writeDb(db);
  return res.json({ message: 'Balance updated.', user });
});

app.post('/api/agent/toggle-play', (req, res) => {
  const { userId, phone, canPlay } = req.body || {};
  const db = readDb();
  const user = db.users.find(
    u => String(u.id) === String(userId) || (phone && String(u.phone).toLowerCase() === String(phone).toLowerCase())
  );
  if (!user) return res.status(404).json({ error: 'User not found.' });

  user.can_play = Boolean(canPlay);
  syncUserToAgent(db, user);
  writeDb(db);
  return res.json({ message: `Play status set to ${user.can_play ? 'Enable' : 'freeze'}.`, user });
});

app.post('/api/agent/reset-password', (req, res) => {
  const { phone, newPassword } = req.body || {};
  const cleanPhone = String(phone || '').trim();
  if (!cleanPhone || !newPassword || String(newPassword).length < 6) {
    return res.status(400).json({ error: 'Account and new password (min 6 chars) are required.' });
  }

  const db = readDb();
  const user = db.users.find(u => String(u.phone).toLowerCase() === cleanPhone.toLowerCase());
  if (!user) return res.status(404).json({ error: 'Account not found.' });

  user.password = String(newPassword);
  syncUserToAgent(db, user);
  writeDb(db);
  return res.json({ message: 'Member password updated.', phone: user.phone });
});

app.get('/api/agent/lookup', (req, res) => {
  const q = String(req.query.q || '').trim().toLowerCase();
  if (!q) return res.status(400).json({ error: 'Query is required.' });

  const db = readDb();
  settleExpiredOrders(db);
  const user = db.users.find(
    u => String(u.phone || '').toLowerCase().includes(q) || String(u.id || '') === q
  );
  if (!user) return res.status(404).json({ error: 'Account not found.' });

  const orders = db.orders
    .filter(o => o.phone === user.phone)
    .map(o => ({
      ...o,
      created_at: typeof o.created_at === 'number' ? new Date(o.created_at).toLocaleString() : o.created_at
    }));

  return res.json({ user, orders });
});

app.get('/api/agent/balance-logs', (req, res) => {
  const db = readDb();
  return res.json({ logs: db.balanceLogs });
});

app.get('/api/agent/deposits', (req, res) => {
  const db = readDb();
  return res.json({ deposits: db.deposits });
});

app.post('/api/agent/approve-deposit', (req, res) => {
  const { depositId } = req.body || {};
  const db = readDb();
  const dep = db.deposits.find(d => Number(d.id) === Number(depositId));
  if (!dep) return res.status(404).json({ error: 'Deposit not found.' });
  if (dep.status !== 'pending') return res.status(400).json({ error: 'Deposit already processed.' });

  dep.status = 'approved';
  const user = db.users.find(u => u.phone === dep.phone);
  if (user) {
    user.balance = Number((Number(user.balance || 0) + Number(dep.amount || 0)).toFixed(2));
    syncUserToAgent(db, user);
    db.balanceLogs.push({
      id: db.balanceLogs.length + 1,
      user_id: user.id,
      phone: user.phone,
      delta: Number(dep.amount || 0),
      note: `Deposit #${dep.id} approved (${dep.coin || ''})`,
      created_at: new Date().toISOString()
    });
  }

  writeDb(db);
  return res.json({ message: 'Deposit approved and balance credited.' });
});

app.post('/api/agent/reject-deposit', (req, res) => {
  const { depositId } = req.body || {};
  const db = readDb();
  const dep = db.deposits.find(d => Number(d.id) === Number(depositId));
  if (!dep) return res.status(404).json({ error: 'Deposit not found.' });
  if (dep.status !== 'pending') return res.status(400).json({ error: 'Deposit already processed.' });

  dep.status = 'rejected';
  writeDb(db);
  return res.json({ message: 'Deposit rejected.' });
});

app.use((req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

ensureDb();
app.listen(PORT, () => {
  console.log(`Server running at http://localhost:${PORT}`);
});
