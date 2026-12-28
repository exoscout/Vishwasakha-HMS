require('dotenv').config();
const express = require('express');
const cors = require('cors');
const http = require('http');
const { Server } = require('socket.io');
const crypto = require('crypto');
const pool = require('./config/db');
const { requireAuth } = require('./middleware/auth');

// Route modules
const authRoutes = require('./routes/auth.routes');
const patientRoutes = require('./routes/patients.routes');
const inventoryRoutes = require('./routes/inventory.routes');
const ipdRoutes = require('./routes/ipd.routes');
const billingRoutes = require('./routes/billing.routes');
const analyticsRoutes = require('./routes/analytics.routes');
const appointmentRoutes = require('./routes/appointments.routes');
const visitRoutes = require('./routes/visits.routes');

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: '*' } });

app.use(cors());
app.use(express.json({ limit: '10mb' }));

// ---------- Health Check ----------
app.get('/api/health', async (_req, res) => {
  try {
    await pool.query('SELECT 1');
    res.json({ ok: true, service: 'vishwasakha-ayurveda-api', time: new Date().toISOString() });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// ---------- Modular Routes ----------
app.use('/api/auth', authRoutes);
app.use('/api/patients', patientRoutes);
app.use('/api/inventory', inventoryRoutes);
app.use('/api/ipd', ipdRoutes);
app.use('/api/billing', billingRoutes);
app.use('/api/analytics', analyticsRoutes);
app.use('/api/appointments', appointmentRoutes);
app.use('/api/visits', visitRoutes);

// ---------- Smart Card Machine Auto-Detect ----------
app.get('/api/terminals/detect', requireAuth(), async (_req, res) => {
  const { rows } = await pool.query('SELECT * FROM payment_terminals ORDER BY priority ASC');
  const online = rows.find(t => t.health_status === 'ONLINE');
  const failedOver = rows.length > 0 && online && rows[0].id !== online.id;
  res.json({ selected: online || null, failedOver, terminals: rows });
});

// PATCH /api/terminals/:id/status — Master toggles POS terminal ONLINE / OFFLINE
app.patch('/api/terminals/:id/status', requireAuth(['MASTER']), async (req, res) => {
  try {
    const status = String(req.body.status || '').toUpperCase();
    if (!['ONLINE', 'OFFLINE'].includes(status)) {
      return res.status(400).json({ error: 'status must be ONLINE or OFFLINE' });
    }
    const { rows } = await pool.query(
      'UPDATE payment_terminals SET health_status = $1 WHERE id = $2 RETURNING *',
      [status, req.params.id]
    );
    if (!rows[0]) return res.status(404).json({ error: 'Terminal not found' });
    io.emit('terminal:status', rows[0]);
    res.json(rows[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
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