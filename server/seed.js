require('dotenv').config();
const bcrypt = require('bcryptjs');
const pool = require('./config/db');

async function seed() {
  try {
    console.log('Seeding Vishwasakha Ayurveda database...');

    // 1. Seed Doctors
    const doc1Res = await pool.query(
      `INSERT INTO doctors (full_name, specialty, consult_fee, shift_start, shift_end)
       VALUES ('Dr. Rajesh Deshmukh', 'Kayachikitsa & Panchakarma', 500, '10:00', '18:00')
       ON CONFLICT DO NOTHING RETURNING id`
    );
    const doc1Id = doc1Res.rows[0]?.id || null;

    // 2. Hash default passwords & PINs (CHANGE THESE AFTER FIRST LOGIN!)
    const passHash = await bcrypt.hash('Vishwasakha@2026', 12);
    const pinHash = await bcrypt.hash('1234', 10);

    await pool.query(
      `INSERT INTO users (username, password_hash, pin_hash, role, full_name, doctor_id)
       VALUES
         ('master', $1, $2, 'MASTER', 'Dr. Anand Kulkarni (Master)', NULL),
         ('dr.deshmukh', $1, $2, 'DOCTOR', 'Dr. Rajesh Deshmukh', $3),
         ('helper', $1, $2, 'HELPER', 'Reception Desk', NULL)
       ON CONFLICT (username) DO NOTHING`,
      [passHash, pinHash, doc1Id]
    );

    // 3. Seed Rooms & Beds
    await pool.query(
      `INSERT INTO rooms_beds (code, room_type, daily_rate, status)
       VALUES
         ('PK-101', 'Panchakarma Deluxe', 2500, 'AVAILABLE'),
         ('PK-102', 'Panchakarma Deluxe', 2500, 'AVAILABLE'),
         ('GW-201', 'General Ward', 1200, 'AVAILABLE'),
         ('GW-202', 'General Ward', 1200, 'AVAILABLE')
       ON CONFLICT (code) DO NOTHING`
    );

    // 4. Seed Payment Terminals (Smart POS + Manual Backup Failover)
    await pool.query(
      `INSERT INTO payment_terminals (label, terminal_type, priority, health_status)
       VALUES
         ('Desk-1 Smart POS', 'SMART_CLOUD_API', 1, 'ONLINE'),
         ('Backup 4G Standalone POS', 'MANUAL_STANDALONE', 2, 'ONLINE')
       ON CONFLICT DO NOTHING`
    );

    console.log('Seed complete! Default login: master / helper / dr.deshmukh | Password: Vishwasakha@2026 | PIN: 1234');
  } catch (err) {
    console.error('Seed error:', err);
  } finally {
    await pool.end();
  }
}

seed();