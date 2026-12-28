// server/routes/auth.routes.js
const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { authenticator } = require('otplib');
const pool = require('../config/db');
const { requireAuth, isClinicWifi } = require('../middleware/auth');

const router = express.Router();

// POST /api/auth/login — Login + Master 2FA (TOTP)
router.post('/login', async (req, res) => {
  try {
    const { username, password, totpCode } = req.body;
    const { rows } = await pool.query('SELECT * FROM users WHERE username = $1', [username]);
    const user = rows[0];
    if (!user) return res.status(401).json({ error: 'Invalid credentials' });

    const ok = await bcrypt.compare(password, user.password_hash);
    if (!ok) return res.status(401).json({ error: 'Invalid credentials' });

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
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/auth/verify-pin — Idle lock quick PIN unlock
router.post('/verify-pin', requireAuth(), async (req, res) => {
  try {
    const { pin } = req.body;
    const { rows } = await pool.query('SELECT pin_hash FROM users WHERE id = $1', [req.user.id]);
    if (!rows[0]) return res.status(404).json({ error: 'User not found' });
    const ok = await bcrypt.compare(String(pin || ''), rows[0].pin_hash);
    if (!ok) return res.status(401).json({ error: 'Incorrect PIN' });
    res.json({ unlocked: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/auth/attendance/check-in — Hospital Wi-Fi Verified
router.post('/attendance/check-in', requireAuth(), async (req, res) => {
  const { verified, ip } = isClinicWifi(req);
  if (!verified) {
    return res.status(403).json({ error: 'Connect to Hospital Wi-Fi to check in.', ip });
  }
  try {
    const { rows } = await pool.query(
      `INSERT INTO doctor_attendance (user_id, att_date, check_in_at, wifi_verified, network_ip, status)
       VALUES ($1, CURRENT_DATE, NOW(), TRUE, $2, 'ON_TIME')
       ON CONFLICT (user_id, att_date)
       DO UPDATE SET check_in_at = COALESCE(doctor_attendance.check_in_at, NOW()), wifi_verified = TRUE, network_ip = $2, status = 'ON_TIME'
       RETURNING *`,
      [req.user.id, ip]
    );
    res.json({ attendance: rows[0] });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/auth/attendance/check-out — Hospital Wi-Fi Verified
router.post('/attendance/check-out', requireAuth(), async (req, res) => {
  const { verified, ip } = isClinicWifi(req);
  if (!verified) {
    return res.status(403).json({ error: 'Connect to Hospital Wi-Fi to check out.', ip });
  }
  try {
    const { rows } = await pool.query(
      `UPDATE doctor_attendance SET check_out_at = NOW(), status = 'COMPLETED'
       WHERE user_id = $1 AND att_date = CURRENT_DATE RETURNING *`,
      [req.user.id]
    );
    res.json({ attendance: rows[0] || null });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /api/auth/users — Master lists all staff accounts
router.get('/users', requireAuth(['MASTER']), async (_req, res) => {
  try {
    const { rows } = await pool.query(
      `SELECT id, username, role, full_name, doctor_id, created_at
       FROM users
       ORDER BY created_at DESC`
    );
    res.json(rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/auth/users — Master creates new staff/doctor/master login IDs
router.post('/users', requireAuth(['MASTER']), async (req, res) => {
  const client = await pool.connect();
  try {
    const { username, password, pin = '1234', role, fullName, specialty = 'Ayurveda Physician', consultFee = 500 } = req.body;
    if (!username || !password || !role || !fullName) {
      return res.status(400).json({ error: 'username, password, role, and fullName are required' });
    }
    if (!['HELPER', 'DOCTOR', 'MASTER'].includes(role)) {
      return res.status(400).json({ error: 'Invalid role' });
    }

    await client.query('BEGIN');
    let doctorId = null;
    if (role === 'DOCTOR') {
      const docRes = await client.query(
        `INSERT INTO doctors (full_name, specialty, consult_fee, shift_start, shift_end)
         VALUES ($1, $2, $3, '10:00', '18:00') RETURNING id`,
        [fullName.trim(), specialty, Number(consultFee || 500)]
      );
      doctorId = docRes.rows[0].id;
    }

    const passHash = await bcrypt.hash(String(password), 12);
    const pinHash = await bcrypt.hash(String(pin || '1234'), 10);

    const { rows } = await client.query(
      `INSERT INTO users (username, password_hash, pin_hash, role, full_name, doctor_id)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING id, username, role, full_name, doctor_id, created_at`,
      [username.trim().toLowerCase(), passHash, pinHash, role, fullName.trim(), doctorId]
    );
    await client.query('COMMIT');
    res.status(201).json(rows[0]);
  } catch (err) {
    await client.query('ROLLBACK');
    res.status(err.code === '23505' ? 409 : 500).json({ error: err.code === '23505' ? 'Username already exists' : err.message });
  } finally {
    client.release();
  }
});

module.exports = router;