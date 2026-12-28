-- Vishwasakha Ayurveda — Complete Production PostgreSQL Schema
CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- 1. Users, Doctors & 2FA
CREATE TABLE IF NOT EXISTS users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  username TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  pin_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('HELPER', 'DOCTOR', 'MASTER')),
  full_name TEXT NOT NULL,
  doctor_id UUID,
  totp_secret TEXT,
  totp_enabled BOOLEAN DEFAULT FALSE,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS doctors (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  full_name TEXT NOT NULL,
  specialty TEXT NOT NULL,
  consult_fee NUMERIC(10,2) NOT NULL DEFAULT 500,
  shift_start TIME NOT NULL DEFAULT '10:00',
  shift_end TIME NOT NULL DEFAULT '18:00',
  is_active BOOLEAN DEFAULT TRUE
);

CREATE TABLE IF NOT EXISTS doctor_attendance (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id),
  att_date DATE NOT NULL DEFAULT CURRENT_DATE,
  check_in_at TIMESTAMPTZ,
  check_out_at TIMESTAMPTZ,
  wifi_verified BOOLEAN DEFAULT FALSE,
  network_ip TEXT,
  status TEXT DEFAULT 'NOT_ARRIVED',
  UNIQUE(user_id, att_date)
);

-- 2. Patients (with DOB for Birthday Wishes)
CREATE TABLE IF NOT EXISTS patients (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  patient_code TEXT UNIQUE NOT NULL,
  full_name TEXT NOT NULL,
  age INT,
  gender TEXT,
  phone TEXT NOT NULL,
  dob DATE,
  allergies TEXT DEFAULT 'None',
  prakriti TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

-- 3. Inventory, Batches (FEFO) & In-House Prep
CREATE TABLE IF NOT EXISTS inventory_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  sku TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL,
  category TEXT NOT NULL CHECK (category IN ('RAW_MATERIAL', 'MEDICINE', 'COSMETIC')),
  unit TEXT NOT NULL,
  reorder_level NUMERIC(10,2) NOT NULL DEFAULT 5,
  mrp NUMERIC(10,2) NOT NULL DEFAULT 0,
  is_active BOOLEAN DEFAULT TRUE
);

CREATE TABLE IF NOT EXISTS inventory_batches (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  item_id UUID NOT NULL REFERENCES inventory_items(id),
  batch_no TEXT NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('PURCHASE', 'IN_HOUSE')),
  vendor TEXT,
  expiry_date DATE NOT NULL,
  qty_remaining NUMERIC(12,2) NOT NULL DEFAULT 0,
  unit_cost NUMERIC(10,2) NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS inventory_ledger (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  sync_uuid UUID UNIQUE DEFAULT gen_random_uuid(),
  item_id UUID NOT NULL REFERENCES inventory_items(id),
  batch_no TEXT,
  delta_qty NUMERIC(12,2) NOT NULL,
  movement_type TEXT NOT NULL,
  actor_name TEXT NOT NULL,
  note TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

-- 4. IPD Rooms, Beds & Admissions
CREATE TABLE IF NOT EXISTS rooms_beds (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code TEXT UNIQUE NOT NULL,
  room_type TEXT NOT NULL,
  daily_rate NUMERIC(10,2) NOT NULL,
  status TEXT NOT NULL DEFAULT 'AVAILABLE' CHECK (status IN ('AVAILABLE', 'OCCUPIED', 'CLEANING', 'MAINTENANCE'))
);

CREATE TABLE IF NOT EXISTS admissions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  patient_id UUID NOT NULL REFERENCES patients(id),
  bed_id UUID NOT NULL REFERENCES rooms_beds(id),
  doctor_id UUID REFERENCES doctors(id),
  admitted_at TIMESTAMPTZ DEFAULT NOW(),
  discharged_at TIMESTAMPTZ,
  daily_rate_snapshot NUMERIC(10,2) NOT NULL,
  reason TEXT,
  advance_paid NUMERIC(10,2) DEFAULT 0,
  status TEXT DEFAULT 'ADMITTED' CHECK (status IN ('ADMITTED', 'DISCHARGED'))
);

-- 5. Billing, Partial/Split Payments & Terminal Registry
CREATE TABLE IF NOT EXISTS invoices (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_no TEXT UNIQUE NOT NULL,
  patient_id UUID NOT NULL REFERENCES patients(id),
  total_amount NUMERIC(10,2) NOT NULL,
  paid_amount NUMERIC(10,2) NOT NULL DEFAULT 0,
  balance_due NUMERIC(10,2) NOT NULL,
  status TEXT NOT NULL DEFAULT 'UNPAID' CHECK (status IN ('UNPAID', 'PARTIAL', 'PAID')),
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS payment_ledger (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  sync_uuid UUID UNIQUE DEFAULT gen_random_uuid(),
  invoice_id UUID REFERENCES invoices(id),
  mode TEXT NOT NULL CHECK (mode IN ('UPI_QR', 'POS_CARD', 'RAZORPAY', 'CASH', 'SPLIT')),
  reference_no TEXT,
  amount NUMERIC(10,2) NOT NULL,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS payment_terminals (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  label TEXT NOT NULL,
  terminal_type TEXT NOT NULL CHECK (terminal_type IN ('SMART_CLOUD_API', 'USB_SERIAL_LOCAL', 'MANUAL_STANDALONE')),
  priority INT NOT NULL DEFAULT 1,
  health_status TEXT NOT NULL DEFAULT 'ONLINE'
);

-- 6. WhatsApp Outbox (Direct Meta Cloud API + Manual wa.me fallback)
CREATE TABLE IF NOT EXISTS notifications_outbox (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  phone TEXT NOT NULL,
  trigger_type TEXT NOT NULL,
  template_name TEXT NOT NULL,
  message_text TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'QUEUED' CHECK (status IN ('QUEUED', 'SENT', 'FAILED', 'MANUAL_SENT')),
  meta_message_id TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

-- 7. Split-Brain Conflict Alerts (Leader-Election Sync)
CREATE TABLE IF NOT EXISTS sync_conflicts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  entity_type TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  summary TEXT NOT NULL,
  resolved BOOLEAN DEFAULT FALSE,
  created_at TIMESTAMPTZ DEFAULT NOW()
);