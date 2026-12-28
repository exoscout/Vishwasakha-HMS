const express = require('express');
const pool = require('../config/db');
const { requireAuth } = require('../middleware/auth');

const router = express.Router();

// GET /api/analytics/summary — High-level Master KPIs & payment mode split
router.get('/summary', requireAuth(['MASTER']), async (_req, res) => {
  try {
    const [revRes, modeRes, ipdRes, duesRes, lowRes, outboxRes] = await Promise.all([
      pool.query(`SELECT COALESCE(SUM(amount), 0) AS total_revenue FROM payment_ledger`),
      pool.query(`SELECT mode, COALESCE(SUM(amount), 0) AS total FROM payment_ledger GROUP BY mode`),
      pool.query(`SELECT COUNT(*)::int AS admitted_count FROM admissions WHERE status = 'ADMITTED'`),
      pool.query(`SELECT COALESCE(SUM(balance_due), 0) AS pending_dues FROM invoices WHERE balance_due > 0`),
      pool.query(
        `SELECT COUNT(*)::int AS low_count FROM (
           SELECT i.id, i.reorder_level, COALESCE(SUM(b.qty_remaining), 0) AS total_stock
           FROM inventory_items i
           LEFT JOIN inventory_batches b ON b.item_id = i.id AND b.qty_remaining > 0
           WHERE i.is_active = TRUE
           GROUP BY i.id
           HAVING COALESCE(SUM(b.qty_remaining), 0) <= i.reorder_level
         ) t`
      ),
      pool.query(`SELECT COUNT(*)::int AS queued_messages FROM notifications_outbox WHERE status = 'QUEUED'`)
    ]);

    res.json({
      totalRevenue: Number(revRes.rows[0].total_revenue || 0),
      paymentModeSplit: modeRes.rows.map((r) => ({ mode: r.mode, total: Number(r.total) })),
      admittedCount: ipdRes.rows[0].admitted_count,
      pendingDues: Number(duesRes.rows[0].pending_dues || 0),
      lowOrFinishedItems: lowRes.rows[0].low_count,
      queuedWhatsApp: outboxRes.rows[0].queued_messages
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;