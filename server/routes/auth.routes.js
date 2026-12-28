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

module.exports = router;