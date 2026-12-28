const express = require('express');
const pool = require('../config/db');
const { requireAuth } = require('../middleware/auth');

const router = express.Router();

// GET /api/patients?q=... — Search by name, phone, or patient_code
router.get('/', requireAuth(['HELPER', 'DOCTOR', 'MASTER']), async (req, res) => {
  try {
    const q = String(req.query.q || '').trim();
    if (!q) {
      const { rows } = await pool.query('SELECT * FROM patients ORDER BY created_at DESC LIMIT 100');
      return res.json(rows);
    }
    const like = `%${q}%`;
    const { rows } = await pool.query(
      `SELECT * FROM patients
       WHERE full_name ILIKE $1 OR phone ILIKE $1 OR patient_code ILIKE $1
       ORDER BY created_at DESC LIMIT 50`,
      [like]
    );
    res.json(rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/patients — Register new patient
router.post('/', requireAuth(['HELPER', 'DOCTOR', 'MASTER']), async (req, res) => {
  try {
    const { fullName, age, gender, phone, dob, allergies, prakriti } = req.body;
    if (!fullName || !phone) {
      return res.status(400).json({ error: 'fullName and phone are required' });
    }
    const code = 'VA-' + Math.floor(10000 + Math.random() * 90000);
    const { rows } = await pool.query(
      `INSERT INTO patients (patient_code, full_name, age, gender, phone, dob, allergies, prakriti)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       RETURNING *`,
      [code, fullName.trim(), age || null, gender || null, phone.trim(), dob || null, allergies || 'None', prakriti || null]
    );
    res.status(201).json(rows[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;