const express = require('express');
const pool = require('../config/db');
const { requireAuth } = require('../middleware/auth');

const router = express.Router();

// GET /api/billing/invoices — List all invoices (optional ?status=PARTIAL|UNPAID|PAID)
router.get('/invoices', requireAuth(['HELPER', 'MASTER']), async (req, res) => {
  try {
    const status = String(req.query.status || '').trim().toUpperCase();
    const params = [];
    let where = '';
    if (['UNPAID', 'PARTIAL', 'PAID'].includes(status)) {
      params.push(status);
      where = 'WHERE i.status = $1';
    }
    const { rows } = await pool.query(
      `SELECT i.*, p.full_name AS patient_name, p.phone AS patient_phone
       FROM invoices i
       JOIN patients p ON p.id = i.patient_id
       ${where}
       ORDER BY i.created_at DESC
       LIMIT 100`,
      params
    );
    res.json(rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /api/billing/dues — Pending dues (UNPAID or PARTIAL)
router.get('/dues', requireAuth(['HELPER', 'MASTER']), async (_req, res) => {
  try {
    const { rows } = await pool.query(
      `SELECT i.*, p.full_name AS patient_name, p.phone AS patient_phone
       FROM invoices i
       JOIN patients p ON p.id = i.patient_id
       WHERE i.balance_due > 0
       ORDER BY i.created_at ASC`
    );
    res.json(rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/billing/invoices — Create invoice & optional initial payment (supports partial)
router.post('/invoices', requireAuth(['HELPER', 'MASTER']), async (req, res) => {
  const client = await pool.connect();
  try {
    const { patientId, totalAmount, paidAmount = 0, mode = 'UPI_QR', referenceNo = '' } = req.body;
    const total = Number(totalAmount || 0);
    const paid = Math.max(0, Math.min(total, Number(paidAmount || 0)));
    const balance = Math.max(0, total - paid);
    const status = balance === 0 ? 'PAID' : paid > 0 ? 'PARTIAL' : 'UNPAID';
    const invoiceNo = 'INV-' + Date.now().toString().slice(-6);

    await client.query('BEGIN');

    const invRes = await client.query(
      `INSERT INTO invoices (invoice_no, patient_id, total_amount, paid_amount, balance_due, status)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
      [invoiceNo, patientId, total, paid, balance, status]
    );
    const invoice = invRes.rows[0];

    if (paid > 0) {
      await client.query(
        `INSERT INTO payment_ledger (invoice_id, mode, reference_no, amount)
         VALUES ($1, $2, $3, $4)`,
        [invoice.id, mode, referenceNo || null, paid]
      );
    }

    await client.query('COMMIT');
    res.status(201).json(invoice);
  } catch (err) {
    await client.query('ROLLBACK');
    res.status(500).json({ error: err.message });
  } finally {
    client.release();
  }
});

// POST /api/billing/invoices/:id/pay — Record additional/balance payment on an existing invoice
router.post('/invoices/:id/pay', requireAuth(['HELPER', 'MASTER']), async (req, res) => {
  const client = await pool.connect();
  try {
    const { amount, mode = 'UPI_QR', referenceNo = '' } = req.body;
    const payAmt = Number(amount || 0);
    if (payAmt <= 0) return res.status(400).json({ error: 'Payment amount must be greater than 0' });

    await client.query('BEGIN');
    const invRes = await client.query('SELECT * FROM invoices WHERE id = $1 FOR UPDATE', [req.params.id]);
    const inv = invRes.rows[0];
    if (!inv) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Invoice not found' });
    }

    const applied = Math.min(Number(inv.balance_due), payAmt);
    const newPaid = Number(inv.paid_amount) + applied;
    const newBal = Math.max(0, Number(inv.total_amount) - newPaid);
    const newStatus = newBal === 0 ? 'PAID' : 'PARTIAL';

    await client.query(
      `INSERT INTO payment_ledger (invoice_id, mode, reference_no, amount)
       VALUES ($1, $2, $3, $4)`,
      [inv.id, mode, referenceNo || null, applied]
    );
    const updRes = await client.query(
      `UPDATE invoices SET paid_amount = $1, balance_due = $2, status = $3 WHERE id = $4 RETURNING *`,
      [newPaid, newBal, newStatus, inv.id]
    );

    await client.query('COMMIT');
    res.json(updRes.rows[0]);
  } catch (err) {
    await client.query('ROLLBACK');
    res.status(500).json({ error: err.message });
  } finally {
    client.release();
  }
});

// GET /api/billing/ledger — Full immutable payment ledger
router.get('/ledger', requireAuth(['MASTER']), async (_req, res) => {
  try {
    const { rows } = await pool.query(
      `SELECT pl.*, i.invoice_no
       FROM payment_ledger pl
       LEFT JOIN invoices i ON i.id = pl.invoice_id
       ORDER BY pl.created_at DESC
       LIMIT 200`
    );
    res.json(rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;