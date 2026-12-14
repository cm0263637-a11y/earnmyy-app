const path = require('path');
const express = require('express');
const mongoose = require('mongoose');

const app = express();
const PORT = process.env.PORT || 3000;
const MONGODB_URI = process.env.MONGODB_URI || '';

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

const userSchema = new mongoose.Schema({
  id: { type: Number, required: true, unique: true },
  phone: { type: String, required: true, unique: true, index: true },
  phoneKey: { type: String, required: true, unique: true, index: true },
  password: { type: String, default: 'password123' },
  invite_code: { type: String, default: '8834' },
  withdraw_password: { type: String, default: 'password123' },
  balance: { type: Number, default: 0 },
  total_earning: { type: Number, default: 0 },
  today_earning: { type: Number, default: 0 },
  pending_amount: { type: Number, default: 0 },
  credit: { type: Number, default: 100 },
  can_play: { type: Boolean, default: true },
  agent_visible: { type: Boolean, default: true },
  created_at: { type: String, default: () => new Date().toISOString() },
  last_active_at: { type: String, default: () => new Date().toISOString() }
}, { strict: false });

const tokenSchema = new mongoose.Schema({
  token: { type: String, required: true, unique: true, index: true },
  phone: { type: String, required: true },
  phoneKey: { type: String, required: true, index: true },
  persistent: { type: Boolean, default: true },
  expires_at: { type: Number, default: () => Date.now() + 365 * 24 * 60 * 60 * 1000 },
  created_at: { type: Number, default: () => Date.now() },
  updated_at: { type: Number, default: () => Date.now() }
}, { strict: false });

const orderSchema = new mongoose.Schema({
  id: { type: Number, required: true, unique: true },
  phone: { type: String, required: true, index: true },
  phoneKey: { type: String, required: true, index: true },
  symbol: { type: String, default: 'BTC/USDT' },
  side: { type: String, default: 'buy' },
  direction: { type: String, default: 'Up' },
  amount: { type: Number, default: 0 },
  profit: { type: Number, default: 0 },
  duration: { type: Number, default: 30 },
  profit_rate: { type: Number, default: 0.10 },
  timeframe: { type: String, default: '30s' },
  entry_price: { type: mongoose.Schema.Types.Mixed, default: null },
  outcome: { type: String, default: 'win' },
  status: { type: String, default: 'pending', index: true },
  created_at: { type: Number, default: () => Date.now() },
  settle_at: { type: Number, default: () => Date.now() + 30000 }
}, { strict: false });

const depositSchema = new mongoose.Schema({
  id: { type: Number, required: true, unique: true },
  user_id: { type: Number, default: null },
  phone: { type: String, required: true, index: true },
  phoneKey: { type: String, required: true, index: true },
  coin: { type: String, default: '' },
  network: { type: String, default: '' },
  address: { type: String, default: '' },
  amount: { type: Number, default: 0 },
  tx_hash: { type: String, default: '' },
  status: { type: String, default: 'pending', index: true },
  created_at: { type: String, default: () => new Date().toISOString() }
}, { strict: false });

const balanceLogSchema = new mongoose.Schema({
  id: { type: Number, required: true, unique: true },
  user_id: { type: Number, default: null },
  phone: { type: String, required: true, index: true },
  delta: { type: Number, default: 0 },
  note: { type: String, default: '' },
  created_at: { type: String, default: () => new Date().toISOString() }
}, { strict: false });

const counterSchema = new mongoose.Schema({
  name: { type: String, required: true, unique: true },
  seq: { type: Number, default: 0 }
});

const User = mongoose.model('User', userSchema);
const Token = mongoose.model('Token', tokenSchema);
const Order = mongoose.model('Order', orderSchema);
const Deposit = mongoose.model('Deposit', depositSchema);
const BalanceLog = mongoose.model('BalanceLog', balanceLogSchema);
const Counter = mongoose.model('Counter', counterSchema);

let dbConnected = false;

function roundMoney(val) {
  const num = Number(val);
  if (!Number.isFinite(num)) return 0;
  return Number(num.toFixed(2));
}

function normalizeKey(val) {
  return String(val || '').trim().toLowerCase();
}

async function getNextId(seqName, Model) {
  const doc = await Counter.findOneAndUpdate(
    { name: seqName },
    { $inc: { seq: 1 } },
    { new: true, upsert: true }
  );
  if (doc && Number.isFinite(doc.seq) && doc.seq > 1) {
    return doc.seq;
  }
  const latest = await Model.findOne().sort({ id: -1 }).lean();
  const maxExisting = latest && Number.isFinite(Number(latest.id)) ? Number(latest.id) : 0;
  const nextVal = Math.max(doc ? doc.seq : 1, maxExisting + 1);
  await Counter.updateOne({ name: seqName }, { $set: { seq: nextVal } });
  return nextVal;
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

function sanitizeUser(doc) {
  if (!doc) return null;
  const obj = typeof doc.toObject === 'function' ? doc.toObject() : { ...doc };
  delete obj._id;
  delete obj.__v;
  delete obj.phoneKey;
  obj.balance = roundMoney(obj.balance);
  obj.total_earning = roundMoney(obj.total_earning);
  obj.today_earning = roundMoney(obj.today_earning);
  obj.pending_amount = roundMoney(obj.pending_amount);
  obj.credit = obj.credit ?? 100;
  obj.can_play = obj.can_play === undefined ? true : Boolean(obj.can_play);
  obj.agent_visible = true;
  return obj;
}

function sanitizeOrder(doc) {
  if (!doc) return null;
  const obj = typeof doc.toObject === 'function' ? doc.toObject() : { ...doc };
  delete obj._id;
  delete obj.__v;
  delete obj.phoneKey;
  return obj;
}

function sanitizeDeposit(doc) {
  if (!doc) return null;
  const obj = typeof doc.toObject === 'function' ? doc.toObject() : { ...doc };
  delete obj._id;
  delete obj.__v;
  delete obj.phoneKey;
  return obj;
}

async function syncUserToAgent(userDoc) {
  if (!userDoc) return;
  const pKey = userDoc.phoneKey || normalizeKey(userDoc.phone);
  const pendingOrders = await Order.find({ phoneKey: pKey, status: 'pending' }).lean();
  const pendingAmount = roundMoney(
    pendingOrders.reduce((sum, o) => sum + Number(o.amount || 0), 0)
  );

  userDoc.phoneKey = pKey;
  userDoc.balance = roundMoney(userDoc.balance);
  userDoc.total_earning = roundMoney(userDoc.total_earning);
  userDoc.today_earning = roundMoney(userDoc.today_earning);
  userDoc.pending_amount = pendingAmount;
  userDoc.can_play = userDoc.can_play === undefined ? true : Boolean(userDoc.can_play);
  userDoc.agent_visible = true;
  userDoc.last_active_at = new Date().toISOString();
  await userDoc.save();
}

async function createToken(phone) {
  const cleanPhone = String(phone || '').trim();
  const pKey = normalizeKey(cleanPhone);
  const now = Date.now();
  const expiresAt = now + 365 * 24 * 60 * 60 * 1000;

  const existing = await Token.findOne({ phoneKey: pKey });
  if (existing) {
    existing.phone = cleanPhone;
    existing.persistent = true;
    existing.expires_at = expiresAt;
    existing.updated_at = now;
    await existing.save();
    return existing.token;
  }

  const token = 'tok_' + Buffer.from(`${cleanPhone}:${now}:${Math.random().toString(36).slice(2, 8)}`).toString('base64');
  await Token.create({
    token,
    phone: cleanPhone,
    phoneKey: pKey,
    persistent: true,
    expires_at: expiresAt,
    created_at: now,
    updated_at: now
  });
  return token;
}

async function ensureUserRecord(phone, password = 'password123', inviteCode = '8834', fallbackBalance = 0) {
  const cleanPhone = String(phone || '').trim();
  if (!cleanPhone) return null;

  const pKey = normalizeKey(cleanPhone);
  const fallbackNum = roundMoney(fallbackBalance);
  let user = await User.findOne({ phoneKey: pKey });

  if (!user) {
    const id = await getNextId('users', User);
    user = new User({
      id,
      phone: cleanPhone,
      phoneKey: pKey,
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
    });
    await user.save();
  } else {
    if (user.can_play === undefined) user.can_play = true;
    if (roundMoney(user.balance) <= 0 && fallbackNum > 0) {
      user.balance = fallbackNum;
    }
    await user.save();
  }

  return user;
}

async function getUserByToken(req, allowRecover = true) {
  const auth = req.headers.authorization || '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';

  if (token) {
    const tokRec = await Token.findOne({ token });
    if (tokRec) {
      tokRec.persistent = true;
      tokRec.expires_at = Date.now() + 365 * 24 * 60 * 60 * 1000;
      tokRec.updated_at = Date.now();
      await tokRec.save();

      const found = await User.findOne({ phoneKey: tokRec.phoneKey || normalizeKey(tokRec.phone) });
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
    const recovered = await ensureUserRecord(hdrAcc, hdrPass || 'password123', '8834', hdrBal);
    if (recovered) {
      await createToken(recovered.phone);
      return recovered;
    }
  }

  return null;
}

async function settleExpiredOrders() {
  if (!dbConnected) return;
  const now = Date.now();
  const dueOrders = await Order.find({ status: 'pending', settle_at: { $lte: now } });

  for (const order of dueOrders) {
    const outcome = order.outcome === 'loss' ? 'loss' : 'win';
    const amt = roundMoney(order.amount || 0);
    const rate = Number(order.profit_rate ?? 0.10);
    const pKey = order.phoneKey || normalizeKey(order.phone);
    const user = await User.findOne({ phoneKey: pKey });

    if (outcome === 'win') {
      const profit = roundMoney(amt * rate);
      order.status = 'settled_win';
      order.profit = profit;
      if (user) {
        user.balance = roundMoney(roundMoney(user.balance) + amt + profit);
        user.total_earning = roundMoney(roundMoney(user.total_earning) + profit);
        user.today_earning = roundMoney(roundMoney(user.today_earning) + profit);
        await user.save();
      }
    } else {
      order.status = 'settled_loss';
      order.profit = 0;
    }
    await order.save();
  }

  const allUsers = await User.find({});
  for (const u of allUsers) {
    await syncUserToAgent(u);
  }
}

setInterval(() => {
  settleExpiredOrders().catch(() => {});
}, 2000);

app.get('/api/health', (req, res) => {
  res.status(200).json({ ok: true, dbConnected });
});

app.use('/api', (req, res, next) => {
  if (req.path === '/health') return next();
  if (!dbConnected) {
    return res.status(503).json({ error: 'Database is not connected yet. Please check MONGODB_URI.' });
  }
  return next();
});

app.post('/api/register', async (req, res) => {
  try {
    const { phone, password, invite_code, cachedBalance } = req.body || {};
    const cleanPhone = String(phone || '').trim();
    if (!cleanPhone || !password || String(password).length < 6) {
      return res.status(400).json({ error: 'Invalid account or password (min 6 chars).' });
    }

    await settleExpiredOrders();

    const fallbackBal = roundMoney(cachedBalance || 0);
    const existing = await User.findOne({ phoneKey: normalizeKey(cleanPhone) });
    if (existing) {
      existing.can_play = true;
      if (roundMoney(existing.balance) <= 0 && fallbackBal > 0) {
        existing.balance = fallbackBal;
      }
      const token = await createToken(existing.phone);
      await syncUserToAgent(existing);
      return res.json({ token, user: sanitizeUser(existing) });
    }

    const user = await ensureUserRecord(cleanPhone, String(password), String(invite_code || '8834'), fallbackBal);
    const token = await createToken(user.phone);
    await syncUserToAgent(user);

    return res.json({ token, user: sanitizeUser(user) });
  } catch (err) {
    return res.status(500).json({ error: 'Registration failed.' });
  }
});

app.post('/api/login', async (req, res) => {
  try {
    const { phone, identifier, password, cachedBalance } = req.body || {};
    const cleanPhone = String(phone || identifier || '').trim();
    if (!cleanPhone || !password) {
      return res.status(400).json({ error: 'Please enter account and password.' });
    }

    await settleExpiredOrders();

    const fallbackBal = roundMoney(cachedBalance || 0);
    const existing = await User.findOne({ phoneKey: normalizeKey(cleanPhone) });

    if (existing && existing.password && existing.password !== String(password)) {
      return res.status(401).json({ error: 'Incorrect password.' });
    }

    const user = await ensureUserRecord(cleanPhone, String(password), '8834', fallbackBal);
    if (!user.password) {
      user.password = String(password);
    }
    if (user.can_play === undefined) {
      user.can_play = true;
    }

    const token = await createToken(user.phone);
    await syncUserToAgent(user);

    return res.json({ token, user: sanitizeUser(user) });
  } catch (err) {
    return res.status(500).json({ error: 'Login failed.' });
  }
});

app.get('/api/me', async (req, res) => {
  try {
    await settleExpiredOrders();
    const user = await getUserByToken(req, true);
    if (!user) return res.status(401).json({ error: 'Unauthorized' });

    const token = await createToken(user.phone);
    await syncUserToAgent(user);

    const pKey = user.phoneKey || normalizeKey(user.phone);
    const rawOrders = await Order.find({ phoneKey: pKey }).lean();
    const userOrders = rawOrders.map(sanitizeOrder);
    return res.json({ token, user: sanitizeUser(user), orders: userOrders });
  } catch (err) {
    return res.status(500).json({ error: 'Failed to load profile.' });
  }
});

app.post('/api/play', async (req, res) => {
  try {
    await settleExpiredOrders();
    const user = await getUserByToken(req, true);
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
    const orderId = await getNextId('orders', Order);
    const pKey = user.phoneKey || normalizeKey(user.phone);

    const orderDoc = await Order.create({
      id: orderId,
      phone: user.phone,
      phoneKey: pKey,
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
    });

    await syncUserToAgent(user);

    return res.json({
      message: `Order placed (${resolved.seconds}s, +${pct}%)! Settling in ${resolved.seconds} seconds.`,
      order: sanitizeOrder(orderDoc)
    });
  } catch (err) {
    return res.status(500).json({ error: 'Order failed.' });
  }
});

app.post('/api/deposits', async (req, res) => {
  try {
    await settleExpiredOrders();
    const user = await getUserByToken(req, true);
    if (!user) return res.status(401).json({ error: 'Unauthorized' });

    const { coin, network, address, amount, tx_hash } = req.body || {};
    const numAmount = roundMoney(amount);
    if (!numAmount || numAmount <= 0) {
      return res.status(400).json({ error: 'Invalid deposit amount.' });
    }

    const depId = await getNextId('deposits', Deposit);
    await Deposit.create({
      id: depId,
      user_id: user.id,
      phone: user.phone,
      phoneKey: user.phoneKey || normalizeKey(user.phone),
      coin,
      network,
      address,
      amount: numAmount,
      tx_hash: tx_hash || '',
      status: 'pending',
      created_at: new Date().toISOString()
    });

    await syncUserToAgent(user);
    return res.json({ message: 'Deposit request submitted.' });
  } catch (err) {
    return res.status(500).json({ error: 'Deposit submission failed.' });
  }
});

app.post('/api/change-login-password', async (req, res) => {
  try {
    const user = await getUserByToken(req, true);
    if (!user) return res.status(401).json({ error: 'Unauthorized' });
    const { oldPassword, newPassword } = req.body || {};
    if (user.password !== String(oldPassword || '')) {
      return res.status(400).json({ error: 'Old password is incorrect.' });
    }
    if (!newPassword || String(newPassword).length < 6) {
      return res.status(400).json({ error: 'New password must be at least 6 characters.' });
    }
    user.password = String(newPassword);
    await syncUserToAgent(user);
    return res.json({ message: 'Login password updated successfully.' });
  } catch (err) {
    return res.status(500).json({ error: 'Failed to update login password.' });
  }
});

app.post('/api/change-withdraw-password', async (req, res) => {
  try {
    const user = await getUserByToken(req, true);
    if (!user) return res.status(401).json({ error: 'Unauthorized' });
    const { oldPassword, newPassword } = req.body || {};
    if (user.withdraw_password !== String(oldPassword || '')) {
      return res.status(400).json({ error: 'Old withdraw password is incorrect.' });
    }
    if (!newPassword || String(newPassword).length < 6) {
      return res.status(400).json({ error: 'New password must be at least 6 characters.' });
    }
    user.withdraw_password = String(newPassword);
    await syncUserToAgent(user);
    return res.json({ message: 'Withdraw password updated successfully.' });
  } catch (err) {
    return res.status(500).json({ error: 'Failed to update withdraw password.' });
  }
});

app.get('/api/agent/users', async (req, res) => {
  try {
    await settleExpiredOrders();
    const users = await User.find({}).lean();
    const orders = await Order.find({}).lean();
    const deposits = await Deposit.find({}).lean();

    const agentUsers = users.map((u, idx) => {
      const uid = u.id ?? (idx + 1);
      const pKey = u.phoneKey || normalizeKey(u.phone);
      const userOrders = orders.filter(o => (o.phoneKey || normalizeKey(o.phone)) === pKey);
      const userDeposits = deposits.filter(d => (d.phoneKey || normalizeKey(d.phone)) === pKey);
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
      orders: orders.map(sanitizeOrder),
      deposits: deposits.map(sanitizeDeposit)
    });
  } catch (err) {
    return res.status(500).json({ error: 'Failed to load agent users.' });
  }
});

app.post('/api/agent/adjust-balance', async (req, res) => {
  try {
    const { userId, phone, delta, note } = req.body || {};
    const numDelta = Number(delta);
    if (!Number.isFinite(numDelta) || numDelta === 0) {
      return res.status(400).json({ error: 'Invalid delta amount.' });
    }

    const query = phone
      ? { $or: [{ id: Number(userId) }, { phoneKey: normalizeKey(phone) }] }
      : { id: Number(userId) };
    const user = await User.findOne(query);
    if (!user) return res.status(404).json({ error: 'User not found.' });

    user.balance = roundMoney(roundMoney(user.balance || 0) + numDelta);
    await syncUserToAgent(user);

    const logId = await getNextId('balanceLogs', BalanceLog);
    await BalanceLog.create({
      id: logId,
      user_id: user.id,
      phone: user.phone,
      delta: roundMoney(numDelta),
      note: note || 'Agent balance adjustment',
      created_at: new Date().toISOString()
    });

    return res.json({ message: 'Balance updated.', user: sanitizeUser(user) });
  } catch (err) {
    return res.status(500).json({ error: 'Failed to adjust balance.' });
  }
});

app.post('/api/agent/toggle-play', async (req, res) => {
  try {
    const { userId, phone, canPlay } = req.body || {};
    const query = phone
      ? { $or: [{ id: Number(userId) }, { phoneKey: normalizeKey(phone) }] }
      : { id: Number(userId) };
    const user = await User.findOne(query);
    if (!user) return res.status(404).json({ error: 'User not found.' });

    user.can_play = Boolean(canPlay);
    await syncUserToAgent(user);
    return res.json({ message: `Play status set to ${user.can_play ? 'Enable' : 'freeze'}.`, user: sanitizeUser(user) });
  } catch (err) {
    return res.status(500).json({ error: 'Failed to toggle play status.' });
  }
});

app.post('/api/agent/reset-password', async (req, res) => {
  try {
    const { phone, newPassword } = req.body || {};
    const cleanPhone = String(phone || '').trim();
    if (!cleanPhone || !newPassword || String(newPassword).length < 6) {
      return res.status(400).json({ error: 'Account and new password (min 6 chars) are required.' });
    }

    const user = await User.findOne({ phoneKey: normalizeKey(cleanPhone) });
    if (!user) return res.status(404).json({ error: 'Account not found.' });

    user.password = String(newPassword);
    await syncUserToAgent(user);
    return res.json({ message: 'Member password updated.', phone: user.phone });
  } catch (err) {
    return res.status(500).json({ error: 'Failed to reset password.' });
  }
});

app.get('/api/agent/lookup', async (req, res) => {
  try {
    const q = String(req.query.q || '').trim().toLowerCase();
    if (!q) return res.status(400).json({ error: 'Query is required.' });

    await settleExpiredOrders();
    const users = await User.find({}).lean();
    const user = users.find(
      u => String(u.phone || '').toLowerCase().includes(q) || String(u.id || '') === q
    );
    if (!user) return res.status(404).json({ error: 'Account not found.' });

    const pKey = user.phoneKey || normalizeKey(user.phone);
    const rawOrders = await Order.find({ phoneKey: pKey }).lean();
    const orders = rawOrders.map(o => {
      const clean = sanitizeOrder(o);
      return {
        ...clean,
        created_at: typeof clean.created_at === 'number' ? new Date(clean.created_at).toLocaleString() : clean.created_at
      };
    });

    return res.json({ user: sanitizeUser(user), orders });
  } catch (err) {
    return res.status(500).json({ error: 'Lookup failed.' });
  }
});

app.get('/api/agent/balance-logs', async (req, res) => {
  try {
    const logs = await BalanceLog.find({}).lean();
    return res.json({ logs: logs.map(sanitizeOrder) });
  } catch (err) {
    return res.status(500).json({ error: 'Failed to load balance logs.' });
  }
});

app.get('/api/agent/deposits', async (req, res) => {
  try {
    const deposits = await Deposit.find({}).lean();
    return res.json({ deposits: deposits.map(sanitizeDeposit) });
  } catch (err) {
    return res.status(500).json({ error: 'Failed to load deposits.' });
  }
});

app.post('/api/agent/approve-deposit', async (req, res) => {
  try {
    const { depositId } = req.body || {};
    const dep = await Deposit.findOne({ id: Number(depositId) });
    if (!dep) return res.status(404).json({ error: 'Deposit not found.' });
    if (dep.status !== 'pending') return res.status(400).json({ error: 'Deposit already processed.' });

    dep.status = 'approved';
    await dep.save();

    const user = await User.findOne({ phoneKey: dep.phoneKey || normalizeKey(dep.phone) });
    if (user) {
      const depAmt = roundMoney(dep.amount || 0);
      user.balance = roundMoney(roundMoney(user.balance || 0) + depAmt);
      await syncUserToAgent(user);

      const logId = await getNextId('balanceLogs', BalanceLog);
      await BalanceLog.create({
        id: logId,
        user_id: user.id,
        phone: user.phone,
        delta: depAmt,
        note: `Deposit #${dep.id} approved (${dep.coin || ''})`,
        created_at: new Date().toISOString()
      });
    }

    return res.json({ message: 'Deposit approved and balance credited.' });
  } catch (err) {
    return res.status(500).json({ error: 'Failed to approve deposit.' });
  }
});

app.post('/api/agent/reject-deposit', async (req, res) => {
  try {
    const { depositId } = req.body || {};
    const dep = await Deposit.findOne({ id: Number(depositId) });
    if (!dep) return res.status(404).json({ error: 'Deposit not found.' });
    if (dep.status !== 'pending') return res.status(400).json({ error: 'Deposit already processed.' });

    dep.status = 'rejected';
    await dep.save();
    return res.json({ message: 'Deposit rejected.' });
  } catch (err) {
    return res.status(500).json({ error: 'Failed to reject deposit.' });
  }
});

app.use((req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

async function startServer() {
  if (!MONGODB_URI) {
    console.warn('MONGODB_URI is not set. Set MONGODB_URI in environment variables to connect to MongoDB Atlas.');
  } else {
    try {
      await mongoose.connect(MONGODB_URI);
      dbConnected = true;
      console.log('Connected to MongoDB Atlas');
    } catch (err) {
      console.error('MongoDB connection error:', err.message);
    }
  }

  app.listen(PORT, () => {
    console.log(`Server running at http://localhost:${PORT}`);
  });
}

startServer();
