require('dotenv').config();
const express = require('express');
const cors = require('cors');
const http = require('http');
const { Server } = require('socket.io');
const { Pool } = require('pg');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const { authenticator } = require('otplib');

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: '*' } });

app.use(cors());
app.use(express.json({ limit: '10mb' }));

// ---------- PostgreSQL Pool ----------
const pool = new Pool({ connectionString: process.env.DATABASE_URL });

// ---------- Health Check ----------
app.get('/api/health', async (_req, res) => {
  try {
    await pool.query('SELECT 1');
    res.json({ ok: true, service: 'vishwasakha-ayurveda-api', time: new Date().toISOString() });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// ---------- Auth Middleware ----------
function requireAuth(roles = []) {
  return (req, res, next) => {
    const header = req.headers.authorization || '';
    const token = header.startsWith('Bearer ') ? header.slice(7) : null;
    if (!token) return res.status(401).json({ error: 'Missing token' });
    try {
      const payload = jwt.verify(token, process.env.JWT_SECRET);
      if (roles.length && !roles.includes(payload.role)) {
        return res.status(403).json({ error: 'Insufficient permissions' });
      }
      req.user = payload;
      next();
    } catch {
      return res.status(401).json({ error: 'Invalid or expired token' });
    }
  };
}

// ---------- Login + Master 2FA (TOTP Authenticator) ----------
app.post('/api/auth/login', async (req, res) => {
  const { username, password, totpCode } = req.body;
  const { rows } = await pool.query('SELECT * FROM users WHERE username = $1', [username]);
  const user = rows[0];
  if (!user) return res.status(401).json({ error: 'Invalid credentials' });

  const ok = await bcrypt.compare(password, user.password_hash);
  if (!ok) return res.status(401).json({ error: 'Invalid credentials' });

  // Enforce 2-Phase Auth (Google Authenticator / Authy) for MASTER role
  if (user.role === 'MASTER' && user.totp_enabled && user.totp_secret) {
    if (!totpCode || !authenticator.check(String(totpCode), user.totp_secret)) {
      return res.status(401).json({ error: '2FA_REQUIRED', message: 'Valid 6-digit Authenticator code required.' });
    }
  }

  const token = jwt.sign(
    { id: user.id, role: user.role, name: user.full_name, doctorId: user.doctor_id },
    process.env.JWT_SECRET,
    { expiresIn: '12h' }
  );
  res.json({ token, user: { id: user.id, role: user.role, name: user.full_name } });
});

// ---------- Idle Lock Quick PIN Unlock ----------
app.post('/api/auth/verify-pin', requireAuth(), async (req, res) => {
  const { pin } = req.body;
  const { rows } = await pool.query('SELECT pin_hash FROM users WHERE id = $1', [req.user.id]);
  if (!rows[0]) return res.status(404).json({ error: 'User not found' });
  const ok = await bcrypt.compare(String(pin || ''), rows[0].pin_hash);
  if (!ok) return res.status(401).json({ error: 'Incorrect PIN' });
  res.json({ unlocked: true });
});

// ---------- Hospital Wi-Fi Verified Phone Attendance ----------
function isClinicWifi(req) {
  const allowed = (process.env.CLINIC_WIFI_PUBLIC_IPS || '').split(',').map(s => s.trim()).filter(Boolean);
  const ip = (req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
  return { verified: allowed.includes(ip), ip };
}

app.post('/api/attendance/check-in', requireAuth(), async (req, res) => {
  const { verified, ip } = isClinicWifi(req);
  if (!verified) {
    return res.status(403).json({ error: 'Connect to Hospital Wi-Fi to check in.', ip });
  }
  const { rows } = await pool.query(
    `INSERT INTO doctor_attendance (user_id, att_date, check_in_at, wifi_verified, network_ip, status)
     VALUES ($1, CURRENT_DATE, NOW(), TRUE, $2, 'ON_TIME')
     ON CONFLICT (user_id, att_date)
     DO UPDATE SET check_in_at = COALESCE(doctor_attendance.check_in_at, NOW()), wifi_verified = TRUE, network_ip = $2, status = 'ON_TIME'
     RETURNING *`,
    [req.user.id, ip]
  );
  res.json({ attendance: rows[0] });
});

app.post('/api/attendance/check-out', requireAuth(), async (req, res) => {
  const { verified, ip } = isClinicWifi(req);
  if (!verified) {
    return res.status(403).json({ error: 'Connect to Hospital Wi-Fi to check out.', ip });
  }
  const { rows } = await pool.query(
    `UPDATE doctor_attendance SET check_out_at = NOW(), status = 'COMPLETED'
     WHERE user_id = $1 AND att_date = CURRENT_DATE RETURNING *`,
    [req.user.id]
  );
  res.json({ attendance: rows[0] || null });
});

// ---------- Smart Card Machine Auto-Detect ----------
app.get('/api/terminals/detect', requireAuth(), async (_req, res) => {
  const { rows } = await pool.query('SELECT * FROM payment_terminals ORDER BY priority ASC');
  const online = rows.find(t => t.health_status === 'ONLINE');
  const failedOver = rows.length > 0 && online && rows[0].id !== online.id;
  res.json({ selected: online || null, failedOver, terminals: rows });
});

// ---------- Direct Meta WhatsApp Cloud API (Zero Middleman Fee) ----------
app.post('/api/whatsapp/send', requireAuth(['HELPER', 'MASTER']), async (req, res) => {
  const { phone, templateName, messageText, triggerType } = req.body;
  const cleanPhone = String(phone || '').replace(/\D/g, '');

  // Always save to outbox first (offline-safe audit trail)
  const { rows } = await pool.query(
    `INSERT INTO notifications_outbox (phone, trigger_type, template_name, message_text, status)
     VALUES ($1, $2, $3, $4, 'QUEUED') RETURNING *`,
    [cleanPhone, triggerType || 'UTILITY', templateName || 'appointment_confirmation', messageText || '']
  );
  const outbox = rows[0];

  if (!process.env.WHATSAPP_PHONE_NUMBER_ID || !process.env.WHATSAPP_ACCESS_TOKEN) {
    return res.json({ outbox, note: 'Meta credentials not set — queued for 1-click manual wa.me send.' });
  }

  try {
    const url = `https://graph.facebook.com/${process.env.WHATSAPP_API_VERSION || 'v21.0'}/${process.env.WHATSAPP_PHONE_NUMBER_ID}/messages`;
    const r = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${process.env.WHATSAPP_ACCESS_TOKEN}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        messaging_product: 'whatsapp',
        to: cleanPhone.startsWith('91') ? cleanPhone : `91${cleanPhone}`,
        type: 'template',
        template: { name: templateName, language: { code: 'en' } }
      })
    });
    const data = await r.json();
    const metaId = data?.messages?.[0]?.id || null;
    await pool.query(
      'UPDATE notifications_outbox SET status = $1, meta_message_id = $2 WHERE id = $3',
      [r.ok ? 'SENT' : 'FAILED', metaId, outbox.id]
    );
    res.json({ ok: r.ok, metaId, data });
  } catch (err) {
    await pool.query('UPDATE notifications_outbox SET status = $1 WHERE id = $2', ['FAILED', outbox.id]);
    res.status(502).json({ ok: false, error: err.message });
  }
});

// ---------- Razorpay Webhook (Auto-Track Paid Links) ----------
app.post('/api/webhooks/razorpay', async (req, res) => {
  const sig = req.headers['x-razorpay-signature'];
  const secret = process.env.RAZORPAY_WEBHOOK_SECRET || '';
  if (secret && sig) {
    const expected = crypto.createHmac('sha256', secret).update(JSON.stringify(req.body)).digest('hex');
    if (expected !== sig) return res.status(400).json({ error: 'Invalid webhook signature' });
  }
  const payment = req.body?.payload?.payment?.entity;
  if (payment && payment.status === 'captured') {
    await pool.query(
      `INSERT INTO payment_ledger (mode, reference_no, amount)
       VALUES ('RAZORPAY', $1, $2)`,
      [payment.id, Number(payment.amount || 0) / 100]
    );
    io.emit('payment:captured', { id: payment.id, amount: Number(payment.amount || 0) / 100 });
  }
  res.json({ received: true });
});

// ---------- Start Server ----------
const PORT = process.env.PORT || 4000;
server.listen(PORT, () => {
  console.log(`Vishwasakha Ayurveda API running on port ${PORT}`);
});