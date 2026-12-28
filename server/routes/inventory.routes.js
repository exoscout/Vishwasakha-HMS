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

module.exports = router;