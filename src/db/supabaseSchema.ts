export const SUPABASE_SQL_SCHEMA = `-- ============================================================================
-- KPAC ERP — PostgreSQL Schema for Supabase
-- Copy and paste this entire script into the Supabase SQL Editor and click Run.
-- Covers all 6 Master Tables (machines, molds, raw_materials, products, bom, workforce),
-- Production & Stock Tables (production_orders, stock_movements),
-- and Supporting ERP Configuration / Audit Tables.
-- ============================================================================

-- 1. MASTER TABLE: machines (04_เครื่องจักร)
CREATE TABLE IF NOT EXISTS public.machines (
  id text PRIMARY KEY,
  code text UNIQUE NOT NULL,
  name text NOT NULL DEFAULT '',
  machine_group text NOT NULL DEFAULT 'IP',
  machine_kind text DEFAULT 'ฉีด',
  main_work text DEFAULT '',
  tonnage text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'ACTIVE',
  shift_hours numeric NOT NULL DEFAULT 12,
  note text DEFAULT '',
  is_deleted boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_machines_code ON public.machines (code);
CREATE INDEX IF NOT EXISTS idx_machines_group ON public.machines (machine_group);

-- 2. MASTER TABLE: molds (03_แม่พิมพ์)
CREATE TABLE IF NOT EXISTS public.molds (
  id text PRIMARY KEY,
  code text UNIQUE NOT NULL,
  product_or_group text NOT NULL DEFAULT '',
  machine_type text NOT NULL DEFAULT 'ฉีด',
  compatible_machines jsonb NOT NULL DEFAULT '[]'::jsonb,
  latest_cap_per_shift numeric,
  total_cavities integer,
  active_cavities integer,
  cycle_time_sec numeric,
  status text NOT NULL DEFAULT 'ใช้งาน',
  note text DEFAULT '',
  is_deleted boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_molds_code ON public.molds (code);

-- 3. MASTER TABLE: raw_materials (02_วัตถุดิบ)
CREATE TABLE IF NOT EXISTS public.raw_materials (
  id text PRIMARY KEY,
  code text UNIQUE NOT NULL,
  name text NOT NULL DEFAULT '',
  category text NOT NULL DEFAULT 'เม็ดพลาสติก',
  unit text NOT NULL DEFAULT 'กก.',
  min_stock numeric NOT NULL DEFAULT 0,
  lead_time_days integer NOT NULL DEFAULT 7,
  moq numeric NOT NULL DEFAULT 0,
  safety_buffer_days integer NOT NULL DEFAULT 2,
  supplier text NOT NULL DEFAULT '',
  note text NOT NULL DEFAULT '',
  is_active boolean NOT NULL DEFAULT true,
  is_deleted boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_raw_materials_code ON public.raw_materials (code);

-- 4. MASTER TABLE: products (01_สินค้า)
CREATE TABLE IF NOT EXISTS public.products (
  id text PRIMARY KEY,
  code text UNIQUE NOT NULL,
  name text NOT NULL DEFAULT '',
  category text NOT NULL DEFAULT 'ทั่วไป',
  type text NOT NULL DEFAULT 'OTHER',
  unit text NOT NULL DEFAULT 'ชิ้น',
  pack_qty numeric,
  volume_ml numeric,
  weight_g numeric,
  mold_code text NOT NULL DEFAULT '',
  cavities text NOT NULL DEFAULT '',
  cycle_time_sec numeric,
  cap_per_shift numeric,
  cap_per_day_20h numeric,
  preform_code text NOT NULL DEFAULT '',
  paired_with text NOT NULL DEFAULT '',
  color text NOT NULL DEFAULT '',
  tis_standard text DEFAULT '',
  standard_note text NOT NULL DEFAULT '',
  min_stock numeric NOT NULL DEFAULT 0,
  daily_demand numeric NOT NULL DEFAULT 0,
  scrap_allowance_pct numeric NOT NULL DEFAULT 0,
  is_active boolean NOT NULL DEFAULT true,
  is_deleted boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_products_code ON public.products (code);
CREATE INDEX IF NOT EXISTS idx_products_mold_code ON public.products (mold_code);

-- 5. MASTER TABLE: bom (05_สูตรBOM)
CREATE TABLE IF NOT EXISTS public.bom (
  id text PRIMARY KEY,
  product_code text NOT NULL DEFAULT '',
  product_name_ref text NOT NULL DEFAULT '',
  material_or_preform_code text NOT NULL DEFAULT '',
  raw_source_text text NOT NULL DEFAULT '',
  qty_per_unit numeric NOT NULL DEFAULT 1,
  note text NOT NULL DEFAULT '',
  is_deleted boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_bom_product_code ON public.bom (product_code);
CREATE INDEX IF NOT EXISTS idx_bom_material_code ON public.bom (material_or_preform_code);

-- 6. MASTER TABLE: workforce (15_พนักงาน)
CREATE TABLE IF NOT EXISTS public.workforce (
  id text PRIMARY KEY,
  code text UNIQUE NOT NULL,
  full_name text NOT NULL DEFAULT '',
  nickname text NOT NULL DEFAULT '',
  role text NOT NULL DEFAULT 'พนักงานฝ่ายผลิต',
  department text NOT NULL DEFAULT 'ฉีดพรีฟอร์ม',
  shift text NOT NULL DEFAULT 'DAY',
  assigned_machines jsonb NOT NULL DEFAULT '[]'::jsonb,
  phone text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'ACTIVE',
  note text NOT NULL DEFAULT '',
  is_active boolean NOT NULL DEFAULT true,
  is_deleted boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_workforce_code ON public.workforce (code);

-- 7. TRANSACTIONAL TABLE: production_orders (09_ใบสั่งผลิต)
CREATE TABLE IF NOT EXISTS public.production_orders (
  id text PRIMARY KEY,
  job_no text NOT NULL DEFAULT '',
  machine_id text NOT NULL DEFAULT '',
  machine_code text NOT NULL DEFAULT '',
  seq integer NOT NULL DEFAULT 1,
  product_id text NOT NULL DEFAULT '',
  product_code text NOT NULL DEFAULT '',
  product_name text NOT NULL DEFAULT '',
  mold_code text NOT NULL DEFAULT '',
  color text NOT NULL DEFAULT '',
  preform_or_color_raw text NOT NULL DEFAULT '',
  cap_per_shift numeric NOT NULL DEFAULT 0,
  shift_hours numeric NOT NULL DEFAULT 12,
  target_qty numeric NOT NULL DEFAULT 0,
  setup_hours numeric NOT NULL DEFAULT 0,
  planned_start text NOT NULL DEFAULT '',
  planned_end text NOT NULL DEFAULT '',
  baseline_start text DEFAULT '',
  baseline_end text DEFAULT '',
  actual_start text DEFAULT '',
  actual_end text DEFAULT '',
  produced_qty numeric NOT NULL DEFAULT 0,
  remaining_qty numeric NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'PLANNED',
  raw_status_text text DEFAULT '',
  remark text NOT NULL DEFAULT '',
  cut_reason text DEFAULT '',
  is_ot boolean NOT NULL DEFAULT false,
  is_trial boolean NOT NULL DEFAULT false,
  is_insert boolean NOT NULL DEFAULT false,
  insert_reason text DEFAULT '',
  is_locked boolean NOT NULL DEFAULT false,
  source_warehouse_id text DEFAULT 'wh-new',
  dest_warehouse_id text DEFAULT 'wh-new',
  reserved_confirmed boolean NOT NULL DEFAULT false,
  run_mode_id text DEFAULT '',
  mold_changeover_min numeric NOT NULL DEFAULT 0,
  assigned_operators jsonb NOT NULL DEFAULT '[]'::jsonb,
  is_deleted boolean NOT NULL DEFAULT false,
  rev_label text NOT NULL DEFAULT 'REV.02',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_orders_job_no ON public.production_orders (job_no);
CREATE INDEX IF NOT EXISTS idx_orders_machine_seq ON public.production_orders (machine_code, seq);

-- 8. TRANSACTIONAL TABLE: stock_movements (สมุดบัญชีสต๊อก / 07-08 สต๊อกยกมา)
CREATE TABLE IF NOT EXISTS public.stock_movements (
  id text PRIMARY KEY,
  date text NOT NULL DEFAULT '',
  item_kind text DEFAULT 'PRODUCT',
  product_id text NOT NULL DEFAULT '',
  product_code text NOT NULL DEFAULT '',
  warehouse_id text NOT NULL DEFAULT '',
  txn_type text NOT NULL DEFAULT 'OPENING',
  qty numeric NOT NULL DEFAULT 0,
  ct_actual numeric,
  ref_doc_no text NOT NULL DEFAULT '',
  ref_job_no text NOT NULL DEFAULT '',
  remark text NOT NULL DEFAULT '',
  source text NOT NULL DEFAULT 'MANUAL',
  import_batch_id text NOT NULL DEFAULT '',
  dedup_key text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_stock_movements_product ON public.stock_movements (product_id, date);
CREATE INDEX IF NOT EXISTS idx_stock_movements_dedup ON public.stock_movements (dedup_key);
CREATE INDEX IF NOT EXISTS idx_stock_movements_batch ON public.stock_movements (import_batch_id);

-- ============================================================================
-- SUPPORTING ERP TABLES (Formulas, Warehouses, Daily Production, Audit, Settings)
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.resin_formulas (
  id text PRIMARY KEY,
  product_or_preform_code text NOT NULL DEFAULT '',
  material_code text NOT NULL DEFAULT '',
  percent numeric NOT NULL DEFAULT 0,
  color_name text NOT NULL DEFAULT '',
  note text NOT NULL DEFAULT '',
  is_deleted boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.colors (
  id text PRIMARY KEY,
  name text NOT NULL DEFAULT '',
  hex text NOT NULL DEFAULT '#2563EB',
  masterbatch_code text NOT NULL DEFAULT '',
  is_deleted boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.run_modes (
  id text PRIMARY KEY,
  name text NOT NULL DEFAULT '',
  hours_per_shift numeric NOT NULL DEFAULT 12,
  note text NOT NULL DEFAULT '',
  is_deleted boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.factory_holidays (
  id text PRIMARY KEY,
  date text NOT NULL DEFAULT '',
  name text NOT NULL DEFAULT '',
  production_impact text NOT NULL DEFAULT '',
  is_deleted boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.warehouses (
  id text PRIMARY KEY,
  code text NOT NULL DEFAULT '',
  name text NOT NULL DEFAULT '',
  short_name text NOT NULL DEFAULT '',
  note text DEFAULT '',
  is_active boolean NOT NULL DEFAULT true,
  is_deleted boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.daily_productions (
  id text PRIMARY KEY,
  date text NOT NULL DEFAULT '',
  shift text NOT NULL DEFAULT 'DAY',
  machine_id text NOT NULL DEFAULT '',
  machine_code text DEFAULT '',
  order_id text NOT NULL DEFAULT '',
  job_no text NOT NULL DEFAULT '',
  product_code text DEFAULT '',
  produced_qty numeric NOT NULL DEFAULT 0,
  scrap_qty numeric DEFAULT 0,
  ct_actual numeric,
  note text NOT NULL DEFAULT '',
  import_batch_id text DEFAULT '',
  dedup_key text DEFAULT '',
  is_deleted boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.import_batches (
  id text PRIMARY KEY,
  file_type text NOT NULL DEFAULT '',
  file_name text NOT NULL DEFAULT '',
  doc_date_range text NOT NULL DEFAULT '',
  record_count integer NOT NULL DEFAULT 0,
  total_qty numeric NOT NULL DEFAULT 0,
  warnings_count integer NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'COMMITTED',
  summary text NOT NULL DEFAULT '',
  undo_snapshot text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.audit_logs (
  id text PRIMARY KEY,
  actor text NOT NULL DEFAULT '',
  action text NOT NULL DEFAULT '',
  entity_type text NOT NULL DEFAULT '',
  entity_id text NOT NULL DEFAULT '',
  sheet_name text DEFAULT '',
  field text DEFAULT '',
  detail text NOT NULL DEFAULT '',
  before_value text DEFAULT '',
  after_value text DEFAULT '',
  undo_payload text,
  is_undone boolean NOT NULL DEFAULT false,
  batch_id text DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_audit_logs_created_at ON public.audit_logs (created_at DESC);

CREATE TABLE IF NOT EXISTS public.app_settings (
  id text PRIMARY KEY,
  default_shift_hours numeric NOT NULL DEFAULT 12,
  auto_deduct_preform_bom boolean NOT NULL DEFAULT false,
  over_production_alert_pct numeric NOT NULL DEFAULT 10,
  last_backup_at text,
  active_plan_rev text NOT NULL DEFAULT 'REV.02',
  plan_period_label text NOT NULL DEFAULT '30-06 ธันวาคม 2569',
  holidays jsonb NOT NULL DEFAULT '[]'::jsonb,
  inj_machines_per_operator numeric NOT NULL DEFAULT 2,
  blow_machines_per_operator numeric NOT NULL DEFAULT 1,
  tf_machines_per_operator numeric NOT NULL DEFAULT 1,
  require_mold_setter_per_shift boolean NOT NULL DEFAULT true,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.plan_revisions (
  id text PRIMARY KEY,
  rev_label text NOT NULL DEFAULT '',
  period_label text NOT NULL DEFAULT '',
  orders jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- ============================================================================
-- ROW LEVEL SECURITY (RLS) POLICIES FOR ANON CLIENT ACCESS
-- Tighten these policies if you later enable Supabase Auth.
-- ============================================================================
DO $$
DECLARE
  tbl text;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'machines', 'molds', 'raw_materials', 'products', 'bom', 'workforce',
    'production_orders', 'stock_movements', 'resin_formulas', 'colors',
    'run_modes', 'factory_holidays', 'warehouses', 'daily_productions',
    'import_batches', 'audit_logs', 'app_settings', 'plan_revisions'
  ]
  LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY;', tbl);
    EXECUTE format('DROP POLICY IF EXISTS "kpac_erp_full_access" ON public.%I;', tbl);
    EXECUTE format('CREATE POLICY "kpac_erp_full_access" ON public.%I FOR ALL TO anon, authenticated USING (true) WITH CHECK (true);', tbl);
  END LOOP;
END $$;

-- ============================================================================
-- IDEMPOTENT UPGRADE MIGRATION (Safe to run on existing KPAC Supabase DB)
-- ============================================================================
ALTER TABLE public.raw_materials
  ADD COLUMN IF NOT EXISTS lead_time_days integer NOT NULL DEFAULT 7,
  ADD COLUMN IF NOT EXISTS moq numeric NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS safety_buffer_days integer NOT NULL DEFAULT 2;

ALTER TABLE public.products
  ADD COLUMN IF NOT EXISTS daily_demand numeric NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS scrap_allowance_pct numeric NOT NULL DEFAULT 0;

ALTER TABLE public.production_orders
  ADD COLUMN IF NOT EXISTS source_warehouse_id text DEFAULT 'wh-new',
  ADD COLUMN IF NOT EXISTS dest_warehouse_id text DEFAULT 'wh-new',
  ADD COLUMN IF NOT EXISTS reserved_confirmed boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS run_mode_id text DEFAULT '',
  ADD COLUMN IF NOT EXISTS mold_changeover_min numeric NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS assigned_operators jsonb NOT NULL DEFAULT '[]'::jsonb;

ALTER TABLE public.app_settings
  ADD COLUMN IF NOT EXISTS inj_machines_per_operator numeric NOT NULL DEFAULT 2,
  ADD COLUMN IF NOT EXISTS blow_machines_per_operator numeric NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS tf_machines_per_operator numeric NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS require_mold_setter_per_shift boolean NOT NULL DEFAULT true;
`;

export const SUPABASE_SQL_MIGRATION = `-- Safe upgrade script for existing KPAC Supabase databases
ALTER TABLE public.raw_materials
  ADD COLUMN IF NOT EXISTS lead_time_days integer NOT NULL DEFAULT 7,
  ADD COLUMN IF NOT EXISTS moq numeric NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS safety_buffer_days integer NOT NULL DEFAULT 2;

ALTER TABLE public.products
  ADD COLUMN IF NOT EXISTS daily_demand numeric NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS scrap_allowance_pct numeric NOT NULL DEFAULT 0;

ALTER TABLE public.production_orders
  ADD COLUMN IF NOT EXISTS source_warehouse_id text DEFAULT 'wh-new',
  ADD COLUMN IF NOT EXISTS dest_warehouse_id text DEFAULT 'wh-new',
  ADD COLUMN IF NOT EXISTS reserved_confirmed boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS run_mode_id text DEFAULT '',
  ADD COLUMN IF NOT EXISTS mold_changeover_min numeric NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS assigned_operators jsonb NOT NULL DEFAULT '[]'::jsonb;

ALTER TABLE public.app_settings
  ADD COLUMN IF NOT EXISTS inj_machines_per_operator numeric NOT NULL DEFAULT 2,
  ADD COLUMN IF NOT EXISTS blow_machines_per_operator numeric NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS tf_machines_per_operator numeric NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS require_mold_setter_per_shift boolean NOT NULL DEFAULT true;
`;
