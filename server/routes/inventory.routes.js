// server/routes/inventory.routes.js
const express = require('express');
const pool = require('../config/db');
const { requireAuth } = require('../middleware/auth');

const router = express.Router();

// GET /api/inventory — All items with live total stock
router.get('/', requireAuth(['HELPER', 'DOCTOR', 'MASTER']), async (_req, res) => {
  try {
    const { rows } = await pool.query(
      `SELECT i.*, COALESCE(SUM(b.qty_remaining), 0) AS total_stock
       FROM inventory_items i
       LEFT JOIN inventory_batches b ON b.item_id = i.id AND b.qty_remaining > 0
       WHERE i.is_active = TRUE
       GROUP BY i.id
       ORDER BY i.category, i.name`
    );
    res.json(rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /api/inventory/alerts — Dedicated Low & Finished stock alerts
router.get('/alerts', requireAuth(['HELPER', 'MASTER']), async (_req, res) => {
  try {
    const { rows } = await pool.query(
      `SELECT i.id, i.sku, i.name, i.category, i.unit, i.reorder_level,
              COALESCE(SUM(b.qty_remaining), 0) AS total_stock
       FROM inventory_items i
       LEFT JOIN inventory_batches b ON b.item_id = i.id AND b.qty_remaining > 0
       WHERE i.is_active = TRUE
       GROUP BY i.id
       HAVING COALESCE(SUM(b.qty_remaining), 0) <= i.reorder_level
       ORDER BY total_stock ASC`
    );
    const finished = rows.filter((r) => Number(r.total_stock) <= 0);
    const lowStock = rows.filter((r) => Number(r.total_stock) > 0);
    res.json({ finished, lowStock });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/inventory/items — Master adds a new product
router.post('/items', requireAuth(['MASTER']), async (req, res) => {
  try {
    const { sku, name, category, unit, reorderLevel, mrp } = req.body;
    const { rows } = await pool.query(
      `INSERT INTO inventory_items (sku, name, category, unit, reorder_level, mrp)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
      [sku, name, category, unit, reorderLevel || 5, mrp || 0]
    );
    res.status(201).json(rows[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/inventory/items/:id/restock — Quick restock batch + ledger entry
router.post('/items/:id/restock', requireAuth(['HELPER', 'MASTER']), async (req, res) => {
  const client = await pool.connect();
  try {
    const qty = Number(req.body.qty || 0);
    if (qty <= 0) return res.status(400).json({ error: 'qty must be greater than 0' });
    const batchNo = req.body.batchNo || `RST-${Date.now().toString().slice(-6)}`;
    const expiryDate = req.body.expiryDate || new Date(Date.now() + 365 * 86400000).toISOString().split('T')[0];

    await client.query('BEGIN');
    const batchRes = await client.query(
      `INSERT INTO inventory_batches (item_id, batch_no, source, vendor, expiry_date, qty_remaining, unit_cost)
       VALUES ($1, $2, 'PURCHASE', 'Direct Restock', $3, $4, 0) RETURNING *`,
      [req.params.id, batchNo, expiryDate, qty]
    );
    await client.query(
      `INSERT INTO inventory_ledger (item_id, batch_no, delta_qty, movement_type, actor_name, note)
       VALUES ($1, $2, $3, 'PURCHASE', $4, 'Quick restock from HMS')`,
      [req.params.id, batchNo, qty, req.user.name || req.user.role]
    );
    await client.query('COMMIT');
    res.status(201).json(batchRes.rows[0]);
  } catch (err) {
    await client.query('ROLLBACK');
    res.status(500).json({ error: err.message });
  } finally {
    client.release();
  }
});

// PATCH /api/inventory/items/:id/price — Master updates item MRP
router.patch('/items/:id/price', requireAuth(['MASTER']), async (req, res) => {
  try {
    const mrp = Number(req.body.mrp);
    if (Number.isNaN(mrp) || mrp < 0) return res.status(400).json({ error: 'Valid non-negative mrp required' });
    const { rows } = await pool.query(
      `UPDATE inventory_items SET mrp = $1 WHERE id = $2 RETURNING *`,
      [mrp, req.params.id]
    );
    if (!rows[0]) return res.status(404).json({ error: 'Item not found' });
    res.json(rows[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;