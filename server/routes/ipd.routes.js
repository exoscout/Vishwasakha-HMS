const express = require('express');
const pool = require('../config/db');
const { requireAuth } = require('../middleware/auth');

const router = express.Router();

// GET /api/ipd/beds — Rooms & beds board with active admission info
router.get('/beds', requireAuth(['HELPER', 'DOCTOR', 'MASTER']), async (_req, res) => {
  try {
    const { rows } = await pool.query(
      `SELECT rb.*, a.id AS admission_id, a.patient_id, a.admitted_at, a.reason, a.advance_paid
       FROM rooms_beds rb
       LEFT JOIN admissions a ON a.bed_id = rb.id AND a.status = 'ADMITTED'
       ORDER BY rb.code`
    );
    res.json(rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/ipd/admit — Admit patient & lock bed atomically
router.post('/admit', requireAuth(['HELPER', 'MASTER']), async (req, res) => {
  const client = await pool.connect();
  try {
    const { patientId, bedId, doctorId, reason, advancePaid } = req.body;
    await client.query('BEGIN');

    const bedRes = await client.query('SELECT * FROM rooms_beds WHERE id = $1 FOR UPDATE', [bedId]);
    const bed = bedRes.rows[0];
    if (!bed || bed.status !== 'AVAILABLE') {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'Bed is not available' });
    }

    const admRes = await client.query(
      `INSERT INTO admissions (patient_id, bed_id, doctor_id, daily_rate_snapshot, reason, advance_paid, status)
       VALUES ($1, $2, $3, $4, $5, $6, 'ADMITTED') RETURNING *`,
      [patientId, bedId, doctorId || null, bed.daily_rate, reason || '', Number(advancePaid || 0)]
    );

    await client.query(`UPDATE rooms_beds SET status = 'OCCUPIED' WHERE id = $1`, [bedId]);

    if (Number(advancePaid || 0) > 0) {
      await client.query(
        `INSERT INTO payment_ledger (mode, reference_no, amount) VALUES ('UPI_QR', $1, $2)`,
        [`ADV-${admRes.rows[0].id.slice(0, 6)}`, Number(advancePaid)]
      );
    }

    await client.query('COMMIT');
    res.status(201).json(admRes.rows[0]);
  } catch (err) {
    await client.query('ROLLBACK');
    res.status(500).json({ error: err.message });
  } finally {
    client.release();
  }
});

// POST /api/ipd/beds/:bedId/ready — Flip CLEANING -> AVAILABLE
router.post('/beds/:bedId/ready', requireAuth(['HELPER', 'MASTER']), async (req, res) => {
  try {
    const { rows } = await pool.query(
      `UPDATE rooms_beds SET status = 'AVAILABLE' WHERE id = $1 RETURNING *`,
      [req.params.bedId]
    );
    res.json(rows[0] || null);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;