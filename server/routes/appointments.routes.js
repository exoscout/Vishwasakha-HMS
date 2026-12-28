const express = require('express');
const pool = require('../config/db');
const { requireAuth } = require('../middleware/auth');

const router = express.Router();

// Ensure staging & appointments tables exist if schema wasn't extended yet
async function ensureTables() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS appointments (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      patient_id UUID REFERENCES patients(id),
      doctor_id UUID REFERENCES doctors(id),
      apt_date DATE NOT NULL DEFAULT CURRENT_DATE,
      slot TEXT,
      token_no TEXT,
      source TEXT DEFAULT 'WALKIN',
      complaint TEXT,
      status TEXT DEFAULT 'WAITING' CHECK (status IN ('BOOKED','WAITING','IN_CONSULTATION','COMPLETED','NO_SHOW')),
      created_at TIMESTAMPTZ DEFAULT NOW()
    );
  `);
}
ensureTables().catch(() => {});

// GET /api/appointments?date=YYYY-MM-DD — Queue list (scoped for doctors)
router.get('/', requireAuth(['HELPER', 'DOCTOR', 'MASTER']), async (req, res) => {
  try {
    const date = req.query.date || new Date().toISOString().split('T')[0];
    const params = [date];
    let filter = '';
    if (req.user.role === 'DOCTOR' && req.user.doctorId) {
      params.push(req.user.doctorId);
      filter = 'AND a.doctor_id = $2';
    }
    const { rows } = await pool.query(
      `SELECT a.*, p.full_name AS patient_name, p.phone AS patient_phone, d.full_name AS doctor_name
       FROM appointments a
       LEFT JOIN patients p ON p.id = a.patient_id
       LEFT JOIN doctors d ON d.id = a.doctor_id
       WHERE a.apt_date = $1 ${filter}
       ORDER BY a.created_at ASC`,
      params
    );
    res.json(rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/appointments — Create walk-in / booked appointment with sequential token
router.post('/', requireAuth(['HELPER', 'MASTER']), async (req, res) => {
  try {
    const { patientId, doctorId, aptDate, slot, source, complaint } = req.body;
    const date = aptDate || new Date().toISOString().split('T')[0];
    const countRes = await pool.query(
      'SELECT COUNT(*)::int AS c FROM appointments WHERE apt_date = $1 AND doctor_id = $2',
      [date, doctorId || null]
    );
    const tokenNo = `T-${String((countRes.rows[0]?.c || 0) + 1).padStart(2, '0')}`;
    const { rows } = await pool.query(
      `INSERT INTO appointments (patient_id, doctor_id, apt_date, slot, token_no, source, complaint, status)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'WAITING') RETURNING *`,
      [patientId, doctorId || null, date, slot || null, tokenNo, source || 'WALKIN', complaint || '']
    );
    res.status(201).json(rows[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// PATCH /api/appointments/:id/status — Update queue status
router.patch('/:id/status', requireAuth(['HELPER', 'DOCTOR', 'MASTER']), async (req, res) => {
  try {
    const { status } = req.body;
    const allowed = ['BOOKED', 'WAITING', 'IN_CONSULTATION', 'COMPLETED', 'NO_SHOW'];
    if (!allowed.includes(status)) return res.status(400).json({ error: 'Invalid status' });
    const { rows } = await pool.query(
      'UPDATE appointments SET status = $1 WHERE id = $2 RETURNING *',
      [status, req.params.id]
    );
    res.json(rows[0] || null);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;