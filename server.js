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
  30: { seconds: 30, profitRate: 0.10, label: '30s (+10%)' },
  60: { seconds: 60, profitRate: 0.15, label: '1m (+15%)' },
  180: { seconds: 180, profitRate: 0.20, label: '3m (+20%)' },
  300: { seconds: 300, profitRate: 0.25, label: '5m (+25%)' },
  900: { seconds: 900, profitRate: 0.35, label: '15m (+35%)' },
  1800: { seconds: 1800, profitRate: 0.45, label: '30m (+45%)' },
  3600: { seconds: 3600, profitRate: 0.55, label: '1h (+55%)' },
  7200: { seconds: 7200, profitRate: 0.62, label: '2h (+62%)' },
  14400: { seconds: 14400, profitRate: 0.70, label: '4h (+70%)' },
  21600: { seconds: 21600, profitRate: 0.75, label: '6h (+75%)' },
  28800: { seconds: 28800, profitRate: 0.78, label: '8h (+78%)' },
  43200: { seconds: 43200, profitRate: 0.80, label: '12h (+80%)' },
  86400: { seconds: 86400, profitRate: 0.85, label: '1D (+85%)' },
  604800: { seconds: 604800, profitRate: 0.90, label: '1w (+90%)' },
  2592000: { seconds: 2592000, profitRate: 1.00, label: '1M (+100%)' }
};

function roundMoney(val) {
  const num = Number(val);
  if (!Number.isFinite(num)) return 0;
  return Number(num.toFixed(2));
}

function nextNumericId(list) {
  if (!Array.isArray(list) || list.length === 0) return 1;
  const maxId = list.reduce((max, item) => {
    const idNum = Number(item && item.id);
    return Number.isFinite(idNum) && idNum > max ? idNum : max;
  }, 0);
  return maxId + 1;
}

function calcProfitRateBySeconds(sec) {
  const s = Number(sec) || 30;
  if (s <= 30) return 0.10;
  if (s <= 60) return 0.15;
  if (s <= 180) return 0.20;
  if (s <= 300) return 0.25;
  if (s <= 900) return 0.35;
  if (s <= 1800) return 0.45;
  if (s <= 3600) return 0.55;
  if (s <= 7200) return 0.62;
  if (s <= 14400) return 0.70;
  if (s <= 21600) return 0.75;
  if (s <= 28800) return 0.78;
  if (s <= 43200) return 0.80;
  if (s <= 86400) return 0.85;
  if (s <= 604800) return 0.90;
  return 1.00;
}

function resolvePlayDurationAndRate(rawDuration, rawProfitRate) {
  const secNum = Math.floor(Number(rawDuration));
  const seconds = Number.isFinite(secNum) && secNum >= 5 && secNum <= 2592000 ? secNum : 30;

  if (DURATION_CONFIG[seconds]) {
    return {
      seconds,
      profitRate: DURATION_CONFIG[seconds].profitRate
    };
  }

  const reqRate = Number(rawProfitRate);
  const profitRate = Number.isFinite(reqRate) && reqRate > 0 && reqRate <= 2
    ? Number(reqRate.toFixed(4))
    : calcProfitRateBySeconds(seconds);

  return { seconds, profitRate };
}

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
  const tmpFile = `${DB_FILE}.${process.pid}.tmp`;
  fs.writeFileSync(tmpFile, JSON.stringify(db, null, 2), 'utf8');
  fs.renameSync(tmpFile, DB_FILE);
}

function findUserByAccount(db, account) {
  const target = String(account || '').trim().toLowerCase();
  if (!target) return null;
  return db.users.find(u => String(u.phone || '').trim().toLowerCase() === target) || null;
}

function syncUserToAgent(db, user) {
  if (!user) return;
  const phoneKey = String(user.phone || '').trim().toLowerCase();
  const userOrders = db.orders.filter(o => String(o.phone || '').trim().toLowerCase() === phoneKey);
  const pendingAmount = roundMoney(
    userOrders
      .filter(o => o.status === 'pending')
      .reduce((sum, o) => sum + Number(o.amount || 0), 0)
  );
  user.balance = roundMoney(user.balance);
  user.total_earning = roundMoney(user.total_earning);
  user.today_earning = roundMoney(user.today_earning);
  user.pending_amount = pendingAmount;
  user.can_play = user.can_play === undefined ? true : Boolean(user.can_play);
  user.agent_visible = true;
  user.last_active_at = new Date().toISOString();
}

function createToken(db, phone) {
  const cleanPhone = String(phone || '').trim();
  const now = Date.now();
  const expiresAt = now + 365 * 24 * 60 * 60 * 1000;
  const existing = db.tokens.find(
    t => String(t.phone || '').trim().toLowerCase() === cleanPhone.toLowerCase()
  );

  if (existing) {
    existing.phone = cleanPhone;
    existing.persistent = true;
    existing.expires_at = expiresAt;
    existing.updated_at = now;
    return existing.token;
  }

  const token = 'tok_' + Buffer.from(`${cleanPhone}:${now}:${Math.random().toString(36).slice(2, 8)}`).toString('base64');
  db.tokens.push({
    token,
    phone: cleanPhone,
    persistent: true,
    expires_at: expiresAt,
    created_at: now,
    updated_at: now
  });
  return token;
}

function ensureUserRecord(db, phone, password = 'password123', inviteCode = '8834', fallbackBalance = 0) {
  const cleanPhone = String(phone || '').trim();
  if (!cleanPhone) return null;

  const fallbackNum = roundMoney(fallbackBalance);
  let user = findUserByAccount(db, cleanPhone);

  if (!user) {
    user = {
      id: nextNumericId(db.users),
      phone: cleanPhone,
      password: String(password || 'password123'),
      invite_code: String(inviteCode || '8834'),
      withdraw_password: String(password || 'password123'),
      balance: fallbackNum,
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
  } else {
    user.can_play = user.can_play === undefined ? true : Boolean(user.can_play);
    if (roundMoney(user.balance) <= 0 && fallbackNum > 0) {
      user.balance = fallbackNum;
    }
  }

  return user;
}

function getUserByToken(db, req, allowRecover = true) {
  const auth = req.headers.authorization || '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';

  if (token) {
    const tokRec = db.tokens.find(t => t.token === token);
    if (tokRec) {
      tokRec.persistent = true;
      tokRec.expires_at = Date.now() + 365 * 24 * 60 * 60 * 1000;
      tokRec.updated_at = Date.now();
      const found = findUserByAccount(db, tokRec.phone);
      if (found) {
        if (found.can_play === undefined) found.can_play = true;
        return found;
      }
    }
  }

  if (!allowRecover) return null;

  const hdrAcc = String(req.headers['x-account'] || '').trim();
  const hdrPass = String(req.headers['x-password'] || '').trim();
  const hdrBal = roundMoney(req.headers['x-cached-balance'] || 0);

  if (hdrAcc) {
    const recovered = ensureUserRecord(db, hdrAcc, hdrPass || 'password123', '8834', hdrBal);
    if (recovered) {
      createToken(db, recovered.phone);
      return recovered;
    }
  }

  return null;
}

function settleExpiredOrders(db) {
  const now = Date.now();
  let changed = false;

  for (const order of db.orders) {
    if (order.status === 'pending' && now >= Number(order.settle_at || 0)) {
      const outcome = order.outcome === 'loss' ? 'loss' : 'win';
      const amt = roundMoney(order.amount || 0);
      const rate = Number(order.profit_rate ?? 0.10);
      const user = findUserByAccount(db, order.phone);

      if (outcome === 'win') {
        const profit = roundMoney(amt * rate);
        order.status = 'settled_win';
        order.profit = profit;
        if (user) {
          user.balance = roundMoney(roundMoney(user.balance) + amt + profit);
          user.total_earning = roundMoney(roundMoney(user.total_earning) + profit);
          user.today_earning = roundMoney(roundMoney(user.today_earning) + profit);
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
  const { phone, password, invite_code, cachedBalance } = req.body || {};
  const cleanPhone = String(phone || '').trim();
  if (!cleanPhone || !password || String(password).length < 6) {
    return res.status(400).json({ error: 'Invalid account or password (min 6 chars).' });
  }

  const db = readDb();
  settleExpiredOrders(db);

  const fallbackBal = roundMoney(cachedBalance || 0);
  const existing = findUserByAccount(db, cleanPhone);
  if (existing) {
    existing.can_play = true;
    if (roundMoney(existing.balance) <= 0 && fallbackBal > 0) {
      existing.balance = fallbackBal;
    }
    const token = createToken(db, existing.phone);
    syncUserToAgent(db, existing);
    writeDb(db);
    return res.json({ token, user: existing });
  }

  const user = ensureUserRecord(db, cleanPhone, String(password), String(invite_code || '8834'), fallbackBal);
  const token = createToken(db, user.phone);
  syncUserToAgent(db, user);
  writeDb(db);

  return res.json({ token, user });
});

app.post('/api/login', (req, res) => {
  const { phone, identifier, password, cachedBalance } = req.body || {};
  const cleanPhone = String(phone || identifier || '').trim();
  if (!cleanPhone || !password) {
    return res.status(400).json({ error: 'Please enter account and password.' });
  }

  const db = readDb();
  settleExpiredOrders(db);

  const fallbackBal = roundMoney(cachedBalance || 0);
  const existing = findUserByAccount(db, cleanPhone);

  if (existing && existing.password && existing.password !== String(password)) {
    return res.status(401).json({ error: 'Incorrect password.' });
  }

  const user = ensureUserRecord(db, cleanPhone, String(password), '8834', fallbackBal);
  if (!user.password) {
    user.password = String(password);
  }
  if (user.can_play === undefined) {
    user.can_play = true;
  }

  const token = createToken(db, user.phone);
  syncUserToAgent(db, user);
  writeDb(db);

  return res.json({ token, user });
});

app.get('/api/me', (req, res) => {
  const db = readDb();
  settleExpiredOrders(db);
  const user = getUserByToken(db, req, true);
  if (!user) return res.status(401).json({ error: 'Unauthorized' });

  const token = createToken(db, user.phone);
  syncUserToAgent(db, user);
  writeDb(db);

  const phoneKey = String(user.phone || '').trim().toLowerCase();
  const userOrders = db.orders.filter(o => String(o.phone || '').trim().toLowerCase() === phoneKey);
  return res.json({ token, user, orders: userOrders });
});

app.post('/api/play', (req, res) => {
  const db = readDb();
  settleExpiredOrders(db);
  const user = getUserByToken(db, req, true);
  if (!user) return res.status(401).json({ error: 'Unauthorized' });

  if (user.can_play === false) {
    return res.status(403).json({ error: 'Playing is currently frozen for this account.' });
  }

  const { symbol, side, amount, duration, profitRate, timeframe, entryPrice } = req.body || {};
  const numAmount = roundMoney(amount);
  const currentBal = roundMoney(user.balance);

  if (!numAmount || numAmount <= 0 || numAmount > currentBal) {
    return res.status(400).json({ error: 'Insufficient or invalid amount.' });
  }

  const resolved = resolvePlayDurationAndRate(duration, profitRate);
  const settleMs = resolved.seconds * 1000;
  const pct = Math.round(resolved.profitRate * 100);

  user.balance = roundMoney(currentBal - numAmount);
  const order = {
    id: nextNumericId(db.orders),
    phone: user.phone,
    symbol: symbol || 'BTC/USDT',
    side: side === 'sell' ? 'sell' : 'buy',
    direction: side === 'sell' ? 'Down' : 'Up',
    amount: numAmount,
    profit: 0,
    duration: resolved.seconds,
    profit_rate: resolved.profitRate,
    timeframe: timeframe || `${resolved.seconds}s`,
    entry_price: entryPrice || null,
    outcome: 'win',
    status: 'pending',
    created_at: Date.now(),
    settle_at: Date.now() + settleMs
  };
  db.orders.push(order);
  syncUserToAgent(db, user);
  writeDb(db);

  return res.json({
    message: `Order placed (${resolved.seconds}s, +${pct}%)! Settling in ${resolved.seconds} seconds.`,
    order
  });
});

app.post('/api/deposits', (req, res) => {
  const db = readDb();
  settleExpiredOrders(db);
  const user = getUserByToken(db, req, true);
  if (!user) return res.status(401).json({ error: 'Unauthorized' });

  const { coin, network, address, amount, tx_hash } = req.body || {};
  const numAmount = roundMoney(amount);
  if (!numAmount || numAmount <= 0) {
    return res.status(400).json({ error: 'Invalid deposit amount.' });
  }

  db.deposits.push({
    id: nextNumericId(db.deposits),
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
  const user = getUserByToken(db, req, true);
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
  const user = getUserByToken(db, req, true);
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
    const phoneKey = String(u.phone || '').trim().toLowerCase();
    const userOrders = db.orders.filter(o => String(o.phone || '').trim().toLowerCase() === phoneKey);
    const userDeposits = db.deposits.filter(d => String(d.phone || '').trim().toLowerCase() === phoneKey);
    return {
      id: uid,
      phone: u.phone,
      invite_code: u.invite_code || '8834',
      balance: roundMoney(u.balance || 0),
      pending_amount: roundMoney(u.pending_amount || 0),
      total_earning: roundMoney(u.total_earning || 0),
      today_earning: roundMoney(u.today_earning || 0),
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
    u => String(u.id) === String(userId) || (phone && String(u.phone || '').trim().toLowerCase() === String(phone).trim().toLowerCase())
  );
  if (!user) return res.status(404).json({ error: 'User not found.' });

  user.balance = roundMoney(roundMoney(user.balance || 0) + numDelta);
  syncUserToAgent(db, user);

  db.balanceLogs.push({
    id: nextNumericId(db.balanceLogs),
    user_id: user.id,
    phone: user.phone,
    delta: roundMoney(numDelta),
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
    u => String(u.id) === String(userId) || (phone && String(u.phone || '').trim().toLowerCase() === String(phone).trim().toLowerCase())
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
  const user = findUserByAccount(db, cleanPhone);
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

  const phoneKey = String(user.phone || '').trim().toLowerCase();
  const orders = db.orders
    .filter(o => String(o.phone || '').trim().toLowerCase() === phoneKey)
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
  const user = findUserByAccount(db, dep.phone);
  if (user) {
    const depAmt = roundMoney(dep.amount || 0);
    user.balance = roundMoney(roundMoney(user.balance || 0) + depAmt);
    syncUserToAgent(db, user);
    db.balanceLogs.push({
      id: nextNumericId(db.balanceLogs),
      user_id: user.id,
      phone: user.phone,
      delta: depAmt,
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
