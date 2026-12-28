const express = require('express');
const fs = require('fs');
const path = require('path');
const pool = require('../config/db');
const { requireAuth } = require('../middleware/auth');

const router = express.Router();

async function ensureTables() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS visits (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      patient_id UUID REFERENCES patients(id),
      doctor_id UUID REFERENCES doctors(id),
      visit_date DATE NOT NULL DEFAULT CURRENT_DATE,
      primary_complaint TEXT,
      diagnosis TEXT,
      notes TEXT,
      rx_mode TEXT DEFAULT 'PRINTED' CHECK (rx_mode IN ('PRINTED','WRITTEN')),
      history_status TEXT DEFAULT 'FINALIZED',
      photo_path TEXT,
      follow_up_date DATE,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );
  `);
}
ensureTables().catch(() => {});

// GET /api/visits/patient/:patientId — EMR history for a patient
router.get('/patient/:patientId', requireAuth(['HELPER', 'DOCTOR', 'MASTER']), async (req, res) => {
  try {
    const { rows } = await pool.query(
      `SELECT v.*, d.full_name AS doctor_name
       FROM visits v
       LEFT JOIN doctors d ON d.id = v.doctor_id
       WHERE v.patient_id = $1
       ORDER BY v.created_at DESC`,
      [req.params.patientId]
    );
    res.json(rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/visits — Save consultation & Rx
router.post('/', requireAuth(['DOCTOR', 'MASTER']), async (req, res) => {
  try {
    const { patientId, primaryComplaint, diagnosis, notes, rxMode, followUpDate } = req.body;
    const mode = rxMode === 'WRITTEN' ? 'WRITTEN' : 'PRINTED';
    const historyStatus = mode === 'WRITTEN' ? 'VISIT_NOTED — AWAITING_RX_PHOTO' : 'FINALIZED';
    const { rows } = await pool.query(
      `INSERT INTO visits (patient_id, doctor_id, primary_complaint, diagnosis, notes, rx_mode, history_status, follow_up_date)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *`,
      [patientId, req.user.doctorId || null, primaryComplaint || '', diagnosis || '', notes || '', mode, historyStatus, followUpDate || null]
    );
    res.status(201).json(rows[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/visits/:id/photo — Attach base64 compressed written Rx photo
router.post('/:id/photo', requireAuth(['HELPER', 'DOCTOR', 'MASTER']), async (req, res) => {
  try {
    const { imageBase64 } = req.body;
    if (!imageBase64) return res.status(400).json({ error: 'imageBase64 is required' });
    const base64Data = imageBase64.replace(/^data:image\/\w+;base64,/, '');
    const uploadDir = path.join(__dirname, '..', 'uploads');
    if (!fs.existsSync(uploadDir)) fs.mkdirSync(uploadDir, { recursive: true });
    const filename = `rx_${req.params.id}_${Date.now()}.jpg`;
    const filePath = path.join(uploadDir, filename);
    fs.writeFileSync(filePath, Buffer.from(base64Data, 'base64'));

    const { rows } = await pool.query(
      `UPDATE visits SET photo_path = $1, history_status = 'FINALIZED' WHERE id = $2 RETURNING *`,
      [`/uploads/${filename}`, req.params.id]
    );
    res.json(rows[0] || null);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;