import type {
  AppSettings,
  AuditLog,
  BomItem,
  ColorMaster,
  DailyProduction,
  FactoryHoliday,
  ImportBatch,
  Machine,
  MachineGroup,
  Mold,
  PlanRevisionSnapshot,
  Product,
  ProductionOrder,
  RawMaterial,
  ResinFormula,
  RunMode,
  StockLedger,
  Warehouse,
  Workforce,
} from '../types/erp';
import {
  type ParsedFileDProduct,
  type ParsedIssueRow,
  type ParsedPlanOrder,
  type ParsedReceiptRow,
} from '../parsers/fileParsers';
import {
  MASTER_SHEET_DEPENDENCY_ORDER,
  parseAndValidateMasterWorkbook,
  type ExistingMasterContext,
  type MasterSheetName,
  type MasterWorkbookValidationResult,
  type SheetImportMode,
} from '../parsers/masterWorkbookParser';
import { buildSampleMasterWorkbookSheets } from '../parsers/masterTemplate';
import { buildLedgerDedupKey, computeBottleBomDeduction } from '../domain/stock';
import { cascadeMachineQueue, recalculateOrderEnd } from '../domain/scheduling';
import { getSupabaseClient, isSupabaseConfigured } from './supabaseClient';
import { pushDbNotification, trackDbOperation } from './dbEvents';

const CAMEL_TO_SNAKE_OVERRIDES: Record<string, string> = {
  capPerDay20h: 'cap_per_day_20h',
  isOT: 'is_ot',
  group: 'machine_group',
};

const SNAKE_TO_CAMEL_OVERRIDES: Record<string, string> = {
  cap_per_day_20h: 'capPerDay20h',
  is_ot: 'isOT',
  machine_group: 'group',
};

function toSnakeKey(key: string): string {
  if (CAMEL_TO_SNAKE_OVERRIDES[key]) return CAMEL_TO_SNAKE_OVERRIDES[key];
  return key.replace(/([A-Z0-9])/g, (m) => `_${m.toLowerCase()}`);
}

function toCamelKey(key: string): string {
  if (SNAKE_TO_CAMEL_OVERRIDES[key]) return SNAKE_TO_CAMEL_OVERRIDES[key];
  return key.replace(/_([a-z0-9])/g, (_, ch: string) => ch.toUpperCase());
}

function rowToDb(obj: Record<string, unknown>, allowedCols?: Set<string>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined) continue;
    const snake = toSnakeKey(k);
    if (allowedCols && !allowedCols.has(snake)) continue;
    out[snake] = v;
  }
  return out;
}

function dbToRow<T>(row: Record<string, unknown>): T {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row)) {
    const camel = toCamelKey(k);
    out[camel] = v;
  }
  return out as T;
}

function chunkArray<T>(items: T[], size = 200): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
}

function deduplicateById<T extends { id: string }>(items: T[]): T[] {
  const map = new Map<string, T>();
  for (const item of items) {
    map.set(item.id, item);
  }
  return Array.from(map.values());
}

export class SupabaseTable<T extends { id: string }> {
  readonly tableName: string;
  private readonly allowedCols?: Set<string>;
  private readonly defaultOrderCol?: string;

  constructor(tableName: string, allowedCols?: string[], defaultOrderCol?: string) {
    this.tableName = tableName;
    this.allowedCols = allowedCols ? new Set(allowedCols) : undefined;
    this.defaultOrderCol = defaultOrderCol;
  }

  async toArray(): Promise<T[]> {
    if (!isSupabaseConfigured()) return [];
    return trackDbOperation(`โหลดข้อมูล ${this.tableName}`, async () => {
      const client = getSupabaseClient();
      const all: T[] = [];
      const pageSize = 1000;
      let from = 0;
      while (true) {
        let query = client
          .from(this.tableName)
          .select('*')
          .range(from, from + pageSize - 1);
        if (this.defaultOrderCol) {
          query = query.order(this.defaultOrderCol, { ascending: true });
        }
        const { data, error } = await query;
        if (error) {
          throw new Error(`[${this.tableName}] ${error.message}`);
        }
        const rows = (data ?? []) as Record<string, unknown>[];
        for (const r of rows) {
          all.push(dbToRow<T>(r));
        }
        if (rows.length < pageSize) break;
        from += pageSize;
      }
      return all;
    });
  }

  async count(): Promise<number> {
    if (!isSupabaseConfigured()) return 0;
    return trackDbOperation(`นับจำนวน ${this.tableName}`, async () => {
      const client = getSupabaseClient();
      const { count, error } = await client
        .from(this.tableName)
        .select('id', { count: 'exact', head: true });
      if (error) {
        throw new Error(`[${this.tableName}] ${error.message}`);
      }
      return count ?? 0;
    });
  }

  async get(id: string): Promise<T | undefined> {
    if (!isSupabaseConfigured()) return undefined;
    return trackDbOperation(`อ่านข้อมูล ${this.tableName}`, async () => {
      const client = getSupabaseClient();
      const { data, error } = await client
        .from(this.tableName)
        .select('*')
        .eq('id', id)
        .maybeSingle();
      if (error) {
        throw new Error(`[${this.tableName}] ${error.message}`);
      }
      return data ? dbToRow<T>(data as Record<string, unknown>) : undefined;
    });
  }

  async put(item: T): Promise<string> {
    return trackDbOperation(`บันทึกข้อมูล ${this.tableName}`, async () => {
      const client = getSupabaseClient();
      const payload = rowToDb(item as unknown as Record<string, unknown>, this.allowedCols);
      const { error } = await client
        .from(this.tableName)
        .upsert(payload, { onConflict: 'id' });
      if (error) {
        throw new Error(`[${this.tableName}] ${error.message}`);
      }
      return item.id;
    });
  }

  async add(item: T): Promise<string> {
    return this.put(item);
  }

  async update(id: string, patch: Partial<T>): Promise<number> {
    return trackDbOperation(`อัปเดตข้อมูล ${this.tableName}`, async () => {
      const client = getSupabaseClient();
      const payload = rowToDb(patch as unknown as Record<string, unknown>, this.allowedCols);
      const { error } = await client
        .from(this.tableName)
        .update(payload)
        .eq('id', id);
      if (error) {
        throw new Error(`[${this.tableName}] ${error.message}`);
      }
      return 1;
    });
  }

  async bulkPut(items: T[]): Promise<void> {
    if (items.length === 0) return;
    const deduped = deduplicateById(items);
    return trackDbOperation(`บันทึกชุดข้อมูล ${this.tableName} (${deduped.length} รายการ)`, async () => {
      const client = getSupabaseClient();
      const chunks = chunkArray(deduped, 200);
      for (const chunk of chunks) {
        const rows = chunk.map((it) =>
          rowToDb(it as unknown as Record<string, unknown>, this.allowedCols)
        );
        const { error } = await client
          .from(this.tableName)
          .upsert(rows, { onConflict: 'id' });
        if (error) {
          throw new Error(`[${this.tableName}] ${error.message}`);
        }
      }
    });
  }

  async bulkAdd(items: T[]): Promise<void> {
    return this.bulkPut(items);
  }

  async delete(id: string): Promise<void> {
    return trackDbOperation(`ลบข้อมูล ${this.tableName}`, async () => {
      const client = getSupabaseClient();
      const { error } = await client
        .from(this.tableName)
        .delete()
        .eq('id', id);
      if (error) {
        throw new Error(`[${this.tableName}] ${error.message}`);
      }
    });
  }

  async bulkDelete(ids: string[]): Promise<void> {
    if (ids.length === 0) return;
    const uniqueIds = Array.from(new Set(ids));
    return trackDbOperation(`ลบข้อมูลหลายรายการ ${this.tableName}`, async () => {
      const client = getSupabaseClient();
      const chunks = chunkArray(uniqueIds, 200);
      for (const chunk of chunks) {
        const { error } = await client
          .from(this.tableName)
          .delete()
          .in('id', chunk);
        if (error) {
          throw new Error(`[${this.tableName}] ${error.message}`);
        }
      }
    });
  }

  async clear(): Promise<void> {
    return trackDbOperation(`ล้างข้อมูลตาราง ${this.tableName}`, async () => {
      const client = getSupabaseClient();
      const { error } = await client
        .from(this.tableName)
        .delete()
        .neq('id', '__kpac_never_id__');
      if (error) {
        throw new Error(`[${this.tableName}] ${error.message}`);
      }
    });
  }

  where(field: string) {
    const col = toSnakeKey(field);
    return {
      equals: (value: string | number | boolean) => ({
        toArray: async (): Promise<T[]> => {
          if (!isSupabaseConfigured()) return [];
          return trackDbOperation(`ค้นหาข้อมูล ${this.tableName}`, async () => {
            const client = getSupabaseClient();
            const { data, error } = await client
              .from(this.tableName)
              .select('*')
              .eq(col, value);
            if (error) {
              throw new Error(`[${this.tableName}] ${error.message}`);
            }
            return ((data ?? []) as Record<string, unknown>[]).map((r) => dbToRow<T>(r));
          });
        },
      }),
    };
  }
}

export class KpacSupabaseDatabase {
  products = new SupabaseTable<Product>(
    'products',
    [
      'id',
      'code',
      'name',
      'category',
      'type',
      'unit',
      'pack_qty',
      'volume_ml',
      'weight_g',
      'mold_code',
      'cavities',
      'cycle_time_sec',
      'cap_per_shift',
      'cap_per_day_20h',
      'preform_code',
      'paired_with',
      'color',
      'tis_standard',
      'standard_note',
      'min_stock',
      'is_active',
      'is_deleted',
      'created_at',
      'updated_at',
    ],
    'code'
  );
  rawMaterials = new SupabaseTable<RawMaterial>(
    'raw_materials',
    [
      'id',
      'code',
      'name',
      'category',
      'unit',
      'min_stock',
      'supplier',
      'note',
      'is_active',
      'is_deleted',
      'created_at',
      'updated_at',
    ],
    'code'
  );
  molds = new SupabaseTable<Mold>(
    'molds',
    [
      'id',
      'code',
      'product_or_group',
      'machine_type',
      'compatible_machines',
      'latest_cap_per_shift',
      'total_cavities',
      'active_cavities',
      'cycle_time_sec',
      'status',
      'note',
      'is_deleted',
      'created_at',
      'updated_at',
    ],
    'code'
  );
  bomItems = new SupabaseTable<BomItem>(
    'bom',
    [
      'id',
      'product_code',
      'product_name_ref',
      'material_or_preform_code',
      'raw_source_text',
      'qty_per_unit',
      'note',
      'is_deleted',
      'created_at',
      'updated_at',
    ],
    'product_code'
  );
  workforce = new SupabaseTable<Workforce>(
    'workforce',
    [
      'id',
      'code',
      'full_name',
      'nickname',
      'role',
      'department',
      'shift',
      'assigned_machines',
      'phone',
      'status',
      'note',
      'is_active',
      'is_deleted',
      'created_at',
      'updated_at',
    ],
    'code'
  );
  resinFormulas = new SupabaseTable<ResinFormula>('resin_formulas', [
    'id',
    'product_or_preform_code',
    'material_code',
    'percent',
    'color_name',
    'note',
    'is_deleted',
    'created_at',
    'updated_at',
  ]);
  colors = new SupabaseTable<ColorMaster>('colors', [
    'id',
    'name',
    'hex',
    'masterbatch_code',
    'is_deleted',
    'created_at',
    'updated_at',
  ]);
  runModes = new SupabaseTable<RunMode>('run_modes', [
    'id',
    'name',
    'hours_per_shift',
    'note',
    'is_deleted',
    'created_at',
    'updated_at',
  ]);
  factoryHolidays = new SupabaseTable<FactoryHoliday>('factory_holidays', [
    'id',
    'date',
    'name',
    'production_impact',
    'is_deleted',
    'created_at',
    'updated_at',
  ]);
  warehouses = new SupabaseTable<Warehouse>('warehouses', [
    'id',
    'code',
    'name',
    'short_name',
    'note',
    'is_active',
    'is_deleted',
    'created_at',
    'updated_at',
  ]);
  stockLedger = new SupabaseTable<StockLedger>('stock_movements', [
    'id',
    'date',
    'item_kind',
    'product_id',
    'product_code',
    'warehouse_id',
    'txn_type',
    'qty',
    'ct_actual',
    'ref_doc_no',
    'ref_job_no',
    'remark',
    'source',
    'import_batch_id',
    'dedup_key',
    'created_at',
    'updated_at',
  ]);
  machines = new SupabaseTable<Machine>(
    'machines',
    [
      'id',
      'code',
      'name',
      'machine_group',
      'machine_kind',
      'main_work',
      'tonnage',
      'status',
      'shift_hours',
      'note',
      'is_deleted',
      'created_at',
      'updated_at',
    ],
    'code'
  );
  productionOrders = new SupabaseTable<ProductionOrder>('production_orders', [
    'id',
    'job_no',
    'machine_id',
    'machine_code',
    'seq',
    'product_id',
    'product_code',
    'product_name',
    'mold_code',
    'color',
    'preform_or_color_raw',
    'cap_per_shift',
    'shift_hours',
    'target_qty',
    'setup_hours',
    'planned_start',
    'planned_end',
    'baseline_start',
    'baseline_end',
    'actual_start',
    'actual_end',
    'produced_qty',
    'remaining_qty',
    'status',
    'raw_status_text',
    'remark',
    'cut_reason',
    'is_ot',
    'is_trial',
    'is_insert',
    'insert_reason',
    'is_locked',
    'is_deleted',
    'rev_label',
    'created_at',
    'updated_at',
  ]);
  dailyProductions = new SupabaseTable<DailyProduction>('daily_productions', [
    'id',
    'date',
    'shift',
    'machine_id',
    'machine_code',
    'order_id',
    'job_no',
    'product_code',
    'produced_qty',
    'scrap_qty',
    'ct_actual',
    'note',
    'import_batch_id',
    'dedup_key',
    'is_deleted',
    'created_at',
    'updated_at',
  ]);
  importBatches = new SupabaseTable<ImportBatch>('import_batches', [
    'id',
    'file_type',
    'file_name',
    'doc_date_range',
    'record_count',
    'total_qty',
    'warnings_count',
    'status',
    'summary',
    'undo_snapshot',
    'created_at',
    'updated_at',
  ]);
  auditLogs = new SupabaseTable<AuditLog>('audit_logs', [
    'id',
    'actor',
    'action',
    'entity_type',
    'entity_id',
    'sheet_name',
    'field',
    'detail',
    'before_value',
    'after_value',
    'undo_payload',
    'is_undone',
    'batch_id',
    'created_at',
  ]);
  settings = new SupabaseTable<AppSettings>('app_settings', [
    'id',
    'default_shift_hours',
    'auto_deduct_preform_bom',
    'over_production_alert_pct',
    'last_backup_at',
    'active_plan_rev',
    'plan_period_label',
    'holidays',
    'updated_at',
  ]);
  planRevisions = new SupabaseTable<PlanRevisionSnapshot>('plan_revisions', [
    'id',
    'rev_label',
    'period_label',
    'orders',
    'created_at',
  ]);
}

export const db = new KpacSupabaseDatabase();

function uid(prefix = 'id'): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

export const DEFAULT_WAREHOUSES: Omit<Warehouse, 'createdAt' | 'updatedAt'>[] = [
  { id: 'wh-old', code: 'รง.เก่า', name: 'โรงเก่า (คลังเดิม)', shortName: 'รง.เก่า', isActive: true },
  { id: 'wh-new', code: 'รง.ใหม่', name: 'โรงใหม่ (คลังหลัก)', shortName: 'รง.ใหม่', isActive: true },
];

export const DEFAULT_MACHINES: { code: string; group: MachineGroup; tonnage: string }[] = [
  ...Array.from({ length: 10 }, (_, i) => ({ code: `IP${i + 1}`, group: 'IP' as MachineGroup, tonnage: '200T' })),
  ...Array.from({ length: 9 }, (_, i) => ({ code: `IO${i + 1}`, group: 'IO' as MachineGroup, tonnage: '180T' })),
  ...Array.from({ length: 8 }, (_, i) => ({ code: `AB${i + 1}`, group: 'AB' as MachineGroup, tonnage: 'Blow-A' })),
  { code: 'IB1', group: 'IB', tonnage: 'Blow-IB' },
  ...Array.from({ length: 8 }, (_, i) => ({ code: `B${i + 1}`, group: 'B' as MachineGroup, tonnage: 'Blow-B' })),
  { code: 'TF แก้ว', group: 'TF', tonnage: 'Thermoform' },
];

export async function ensureBaseSetup(): Promise<void> {
  if (!isSupabaseConfigured()) return;
  const now = new Date().toISOString();
  const whCount = await db.warehouses.count();
  if (whCount === 0) {
    await db.warehouses.bulkPut(
      DEFAULT_WAREHOUSES.map((w) => ({ ...w, createdAt: now, updatedAt: now }))
    );
  }
  const mCount = await db.machines.count();
  if (mCount === 0) {
    await db.machines.bulkPut(
      DEFAULT_MACHINES.map((m) => ({
        id: `m-${m.code.replace(/\s+/g, '_')}`,
        code: m.code,
        name: `เครื่อง ${m.code}`,
        group: m.group,
        tonnage: m.tonnage,
        status: 'ACTIVE',
        shiftHours: 12,
        createdAt: now,
        updatedAt: now,
      }))
    );
  }
  const sCount = await db.settings.count();
  if (sCount === 0) {
    await db.settings.put({
      id: 'default',
      defaultShiftHours: 12,
      autoDeductPreformBom: false,
      overProductionAlertPct: 10,
      lastBackupAt: null,
      activePlanRev: 'REV.02',
      planPeriodLabel: '30-06 ธันวาคม 2569',
      holidays: [],
      updatedAt: now,
    });
  }
}

export async function addAuditLog(entry: Omit<AuditLog, 'id' | 'createdAt'>): Promise<void> {
  if (!isSupabaseConfigured()) return;
  await db.auditLogs.add({
    ...entry,
    id: uid('aud'),
    createdAt: new Date().toISOString(),
  });
}

function matchProductForOrder(
  po: ParsedPlanOrder,
  products: Product[]
): Product | undefined {
  const moldUpper = po.moldCode.trim().toUpperCase();
  const nameUpper = po.productName.trim().toUpperCase();
  return (
    products.find(
      (p) =>
        p.moldCode.toUpperCase() === moldUpper &&
        (!po.preformOrColorRaw.startsWith('สี') || p.color.includes(po.preformOrColorRaw.replace('สี', '')))
    ) ??
    products.find((p) => p.moldCode.toUpperCase() === moldUpper) ??
    products.find((p) => p.name.toUpperCase().includes(nameUpper))
  );
}

export async function commitFileDImport(params: {
  parsedProducts: ParsedFileDProduct[];
  fileName: string;
  openingDateIso: string;
  importOpeningStock: boolean;
}): Promise<{ batchId: string; productsAdded: number; openingEntries: number }> {
  await ensureBaseSetup();
  const now = new Date().toISOString();
  const batchId = uid('batch-d');
  const existingProducts = await db.products.toArray();
  const byCode = new Map(existingProducts.map((p) => [p.code, p]));
  const existingKeys = new Set(
    (await db.stockLedger.toArray()).map((l) => l.dedupKey)
  );

  const productsToPut: Product[] = [];
  const ledgerToAdd: StockLedger[] = [];

  for (const row of params.parsedProducts) {
    const existing = byCode.get(row.code);
    const prodId = existing?.id ?? `prod-${row.code}`;
    const prod: Product = {
      id: prodId,
      code: row.code,
      name: row.name,
      category: row.category,
      type: row.inferredType,
      unit: row.unit || 'ชิ้น',
      packQty: row.packQty,
      volumeMl: row.volumeMl,
      weightG: row.weightG,
      moldCode: row.inferredMoldCode,
      cavities: row.cavities,
      cycleTimeSec: row.cycleTimeSec,
      capPerShift: row.inferredCapPerShift,
      capPerDay20h: row.capPerDay20h,
      preformCode: row.preformCode,
      pairedWith: row.pairedWith,
      color: existing?.color ?? '',
      standardNote: row.standardNote,
      minStock: existing?.minStock ?? 0,
      isActive: true,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
    productsToPut.push(prod);
    byCode.set(row.code, prod);

    if (params.importOpeningStock) {
      if (row.oldFactoryQty !== 0) {
        const keyOld = buildLedgerDedupKey({
          refDocNo: `OPEN-${params.openingDateIso}`,
          productId: prodId,
          warehouseId: 'wh-old',
          qty: row.oldFactoryQty,
          date: params.openingDateIso,
        });
        if (!existingKeys.has(keyOld)) {
          existingKeys.add(keyOld);
          ledgerToAdd.push({
            id: uid('led'),
            date: params.openingDateIso,
            productId: prodId,
            productCode: row.code,
            warehouseId: 'wh-old',
            txnType: 'OPENING',
            qty: row.oldFactoryQty,
            refDocNo: `OPEN-${params.openingDateIso}`,
            refJobNo: '',
            remark: 'ยอดยกมาจากไฟล์รายงานยอดสินค้า',
            source: 'IMPORT_MASTER',
            importBatchId: batchId,
            dedupKey: keyOld,
            createdAt: now,
            updatedAt: now,
          });
        }
      }
      if (row.newFactoryQty !== 0) {
        const keyNew = buildLedgerDedupKey({
          refDocNo: `OPEN-${params.openingDateIso}`,
          productId: prodId,
          warehouseId: 'wh-new',
          qty: row.newFactoryQty,
          date: params.openingDateIso,
        });
        if (!existingKeys.has(keyNew)) {
          existingKeys.add(keyNew);
          ledgerToAdd.push({
            id: uid('led'),
            date: params.openingDateIso,
            productId: prodId,
            productCode: row.code,
            warehouseId: 'wh-new',
            txnType: 'OPENING',
            qty: row.newFactoryQty,
            refDocNo: `OPEN-${params.openingDateIso}`,
            refJobNo: '',
            remark: 'ยอดยกมาจากไฟล์รายงานยอดสินค้า',
            source: 'IMPORT_MASTER',
            importBatchId: batchId,
            dedupKey: keyNew,
            createdAt: now,
            updatedAt: now,
          });
        }
      }
    }
  }

  if (productsToPut.length > 0) await db.products.bulkPut(productsToPut);
  if (ledgerToAdd.length > 0) await db.stockLedger.bulkAdd(ledgerToAdd);
  await db.importBatches.add({
    id: batchId,
    fileType: 'FILE_D',
    fileName: params.fileName,
    docDateRange: params.openingDateIso,
    recordCount: productsToPut.length,
    totalQty: ledgerToAdd.reduce((s, l) => s + l.qty, 0),
    warningsCount: 0,
    status: 'COMMITTED',
    summary: `นำเข้าสินค้าหลัก ${productsToPut.length} รายการ และยอดยกมา ${ledgerToAdd.length} รายการ`,
    createdAt: now,
    updatedAt: now,
  });
  await addAuditLog({
    actor: 'เจ้าหน้าที่วางแผนผลิต',
    action: 'IMPORT_FILE_D',
    entityType: 'ImportBatch',
    entityId: batchId,
    batchId,
    detail: `นำเข้าข้อมูลหลักสินค้า ${productsToPut.length} รายการ จาก ${params.fileName}`,
  });

  return { batchId, productsAdded: productsToPut.length, openingEntries: ledgerToAdd.length };
}

export async function commitFileAImport(params: {
  rows: ParsedReceiptRow[];
  fileName: string;
  dateRangeLabel: string;
  orderSelections: Record<number, string | null>;
  warningsCount: number;
}): Promise<{
  batchId: string;
  insertedCount: number;
  skippedDuplicates: number;
  updatedOrders: number;
}> {
  await ensureBaseSetup();
  const now = new Date().toISOString();
  const batchId = uid('batch-a');
  const products = await db.products.toArray();
  const prodByCode = new Map(products.map((p) => [p.code, p]));
  const warehouses = await db.warehouses.toArray();
  const whByCode = new Map(warehouses.map((w) => [w.code, w]));
  const existingKeys = new Set((await db.stockLedger.toArray()).map((l) => l.dedupKey));
  const settings = await db.settings.get('default');

  const orders = await db.productionOrders.toArray();
  const orderById = new Map(orders.map((o) => [o.id, o]));
  const touchedOrderIds = new Set<string>();
  const touchedMachines = new Set<string>();

  const newProductsToPut: Product[] = [];
  const ledgerToAdd: StockLedger[] = [];
  const dailyToAdd: DailyProduction[] = [];
  let skippedDuplicates = 0;

  for (const row of params.rows) {
    let prod = prodByCode.get(row.productCode);
    if (!prod) {
      prod = {
        id: `prod-${row.productCode}`,
        code: row.productCode,
        name: row.productName || row.productCode,
        category: 'นำเข้าอัตโนมัติ',
        type: row.productCode.startsWith('3') ? 'PREFORM' : 'OTHER',
        unit: row.unit || 'ชิ้น',
        packQty: null,
        volumeMl: null,
        weightG: null,
        moldCode: row.productCode,
        cavities: '',
        cycleTimeSec: null,
        capPerShift: null,
        capPerDay20h: null,
        preformCode: '',
        pairedWith: '',
        color: '',
        standardNote: '',
        minStock: 0,
        isActive: true,
        createdAt: now,
        updatedAt: now,
      };
      newProductsToPut.push(prod);
      prodByCode.set(row.productCode, prod);
    }

    const wh = whByCode.get(row.warehouseCode) ?? warehouses.find((w) => w.id === 'wh-new')!;
    const dedupKey = buildLedgerDedupKey({
      refDocNo: row.docNo,
      productId: prod.id,
      warehouseId: wh.id,
      qty: row.qty,
      date: row.date,
    });

    if (existingKeys.has(dedupKey)) {
      skippedDuplicates++;
      continue;
    }
    existingKeys.add(dedupKey);

    const matchedOrderId = params.orderSelections[row.row] ?? null;
    const matchedOrder = matchedOrderId ? orderById.get(matchedOrderId) : undefined;

    ledgerToAdd.push({
      id: uid('led'),
      date: row.date,
      productId: prod.id,
      productCode: row.productCode,
      warehouseId: wh.id,
      txnType: 'PRODUCED',
      qty: row.qty,
      refDocNo: row.docNo,
      refJobNo: matchedOrder?.jobNo ?? row.jobNo ?? '',
      remark: matchedOrder ? `รับเข้าจากแผน ${matchedOrder.machineCode} (${matchedOrder.jobNo})` : 'รับสินค้าผลิตเสร็จ',
      source: 'IMPORT_RECEIPT',
      importBatchId: batchId,
      dedupKey,
      createdAt: now,
      updatedAt: now,
    });

    if (matchedOrder) {
      matchedOrder.producedQty += row.qty;
      matchedOrder.remainingQty = matchedOrder.producedQty - matchedOrder.targetQty;
      if (matchedOrder.targetQty > 0 && matchedOrder.producedQty >= matchedOrder.targetQty) {
        matchedOrder.status = 'DONE';
      } else if (matchedOrder.status === 'PLANNED') {
        matchedOrder.status = 'RUNNING';
      }
      matchedOrder.updatedAt = now;
      touchedOrderIds.add(matchedOrder.id);
      touchedMachines.add(matchedOrder.machineCode);

      dailyToAdd.push({
        id: uid('dp'),
        date: row.date,
        shift: 'DAY',
        machineId: matchedOrder.machineId,
        machineCode: matchedOrder.machineCode,
        orderId: matchedOrder.id,
        jobNo: matchedOrder.jobNo,
        productCode: prod.code,
        producedQty: row.qty,
        ctActual: null,
        note: `นำเข้าจาก ${row.docNo}`,
        createdAt: now,
        updatedAt: now,
      });

      if (settings?.autoDeductPreformBom) {
        const bom = computeBottleBomDeduction(matchedOrder, row.qty, Array.from(prodByCode.values()));
        if (bom) {
          const bomKey = buildLedgerDedupKey({
            refDocNo: `BOM-${row.docNo}`,
            productId: bom.preformProduct.id,
            warehouseId: wh.id,
            qty: -bom.deductQty,
            date: row.date,
          });
          if (!existingKeys.has(bomKey)) {
            existingKeys.add(bomKey);
            ledgerToAdd.push({
              id: uid('led'),
              date: row.date,
              productId: bom.preformProduct.id,
              productCode: bom.preformProduct.code,
              warehouseId: wh.id,
              txnType: 'ISSUED',
              qty: -bom.deductQty,
              refDocNo: `BOM-${row.docNo}`,
              refJobNo: matchedOrder.jobNo,
              remark: `ตัดพรีฟอร์มอัตโนมัติสำหรับ ${matchedOrder.productName}`,
              source: 'BOM_AUTO',
              importBatchId: batchId,
              dedupKey: bomKey,
              createdAt: now,
              updatedAt: now,
            });
          }
        }
      }
    }
  }

  let allOrders = Array.from(orderById.values());
  const refNow = ledgerToAdd[0]?.date ? `${ledgerToAdd[0].date}T23:59` : undefined;
  for (const mCode of touchedMachines) {
    allOrders = cascadeMachineQueue(allOrders, mCode, refNow);
  }

  if (newProductsToPut.length > 0) await db.products.bulkPut(newProductsToPut);
  if (ledgerToAdd.length > 0) await db.stockLedger.bulkAdd(ledgerToAdd);
  if (dailyToAdd.length > 0) await db.dailyProductions.bulkAdd(dailyToAdd);
  if (touchedOrderIds.size > 0) await db.productionOrders.bulkPut(allOrders);

  await db.importBatches.add({
    id: batchId,
    fileType: 'FILE_A',
    fileName: params.fileName,
    docDateRange: params.dateRangeLabel || (ledgerToAdd[0]?.date ?? '-'),
    recordCount: ledgerToAdd.length,
    totalQty: ledgerToAdd.filter((l) => l.txnType === 'PRODUCED').reduce((s, l) => s + l.qty, 0),
    warningsCount: params.warningsCount,
    status: 'COMMITTED',
    summary: `นำเข้ารับผลิตเสร็จ ${ledgerToAdd.length} รายการ (ข้ามซ้ำ ${skippedDuplicates} รายการ, อัปเดตใบสั่ง ${touchedOrderIds.size} ใบ)`,
    createdAt: now,
    updatedAt: now,
  });

  await addAuditLog({
    actor: 'เจ้าหน้าที่วางแผนผลิต',
    action: 'IMPORT_FILE_A',
    entityType: 'ImportBatch',
    entityId: batchId,
    batchId,
    detail: `นำเข้าไฟล์รับผลิตเสร็จ ${params.fileName}: เพิ่ม ${ledgerToAdd.length} รายการ ข้ามซ้ำ ${skippedDuplicates} รายการ`,
  });

  return {
    batchId,
    insertedCount: ledgerToAdd.length,
    skippedDuplicates,
    updatedOrders: touchedOrderIds.size,
  };
}

export async function commitFileBImport(params: {
  rows: ParsedIssueRow[];
  fileName: string;
  dateRangeLabel: string;
  warningsCount: number;
}): Promise<{ batchId: string; insertedCount: number; skippedDuplicates: number }> {
  await ensureBaseSetup();
  const now = new Date().toISOString();
  const batchId = uid('batch-b');
  const products = await db.products.toArray();
  const prodByCode = new Map(products.map((p) => [p.code, p]));
  const warehouses = await db.warehouses.toArray();
  const whByCode = new Map(warehouses.map((w) => [w.code, w]));
  const existingKeys = new Set((await db.stockLedger.toArray()).map((l) => l.dedupKey));

  const newProductsToPut: Product[] = [];
  const ledgerToAdd: StockLedger[] = [];
  let skippedDuplicates = 0;

  for (const row of params.rows) {
    let prod = prodByCode.get(row.productCode);
    if (!prod) {
      prod = {
        id: `prod-${row.productCode}`,
        code: row.productCode,
        name: row.productName || row.productCode,
        category: 'นำเข้าอัตโนมัติ',
        type: 'OTHER',
        unit: row.unit || 'ชิ้น',
        packQty: null,
        volumeMl: null,
        weightG: null,
        moldCode: row.productCode,
        cavities: '',
        cycleTimeSec: null,
        capPerShift: null,
        capPerDay20h: null,
        preformCode: '',
        pairedWith: '',
        color: '',
        standardNote: '',
        minStock: 0,
        isActive: true,
        createdAt: now,
        updatedAt: now,
      };
      newProductsToPut.push(prod);
      prodByCode.set(row.productCode, prod);
    }

    const wh = whByCode.get(row.warehouseCode) ?? warehouses.find((w) => w.id === 'wh-new')!;
    const signedQty = -Math.abs(row.qty);
    const dedupKey = buildLedgerDedupKey({
      refDocNo: row.docNo,
      productId: prod.id,
      warehouseId: wh.id,
      qty: signedQty,
      date: row.date,
    });

    if (existingKeys.has(dedupKey)) {
      skippedDuplicates++;
      continue;
    }
    existingKeys.add(dedupKey);

    ledgerToAdd.push({
      id: uid('led'),
      date: row.date,
      productId: prod.id,
      productCode: row.productCode,
      warehouseId: wh.id,
      txnType: 'ISSUED',
      qty: signedQty,
      refDocNo: row.docNo,
      refJobNo: row.jobNo || '',
      remark: row.remark || row.docType,
      source: 'IMPORT_ISSUE',
      importBatchId: batchId,
      dedupKey,
      createdAt: now,
      updatedAt: now,
    });
  }

  if (newProductsToPut.length > 0) await db.products.bulkPut(newProductsToPut);
  if (ledgerToAdd.length > 0) await db.stockLedger.bulkAdd(ledgerToAdd);
  await db.importBatches.add({
    id: batchId,
    fileType: 'FILE_B',
    fileName: params.fileName,
    docDateRange: params.dateRangeLabel || (ledgerToAdd[0]?.date ?? '-'),
    recordCount: ledgerToAdd.length,
    totalQty: ledgerToAdd.reduce((s, l) => s + Math.abs(l.qty), 0),
    warningsCount: params.warningsCount,
    status: 'COMMITTED',
    summary: `นำเข้าใบเบิก ${ledgerToAdd.length} รายการ (ข้ามซ้ำ ${skippedDuplicates} รายการ)`,
    createdAt: now,
    updatedAt: now,
  });
  await addAuditLog({
    actor: 'เจ้าหน้าที่วางแผนผลิต',
    action: 'IMPORT_FILE_B',
    entityType: 'ImportBatch',
    entityId: batchId,
    batchId,
    detail: `นำเข้าไฟล์ใบเบิก ${params.fileName}: เพิ่ม ${ledgerToAdd.length} รายการ ข้ามซ้ำ ${skippedDuplicates} รายการ`,
  });

  return { batchId, insertedCount: ledgerToAdd.length, skippedDuplicates };
}

export async function commitFileCImport(params: {
  orders: ParsedPlanOrder[];
  fileName: string;
  periodLabel: string;
  revLabel: string;
  replaceExisting: boolean;
  warningsCount: number;
}): Promise<{ batchId: string; importedCount: number }> {
  await ensureBaseSetup();
  const now = new Date().toISOString();
  const batchId = uid('batch-c');
  const products = await db.products.toArray();
  const machines = await db.machines.toArray();
  const machineByCode = new Map(machines.map((m) => [m.code, m]));

  const existingOrders = await db.productionOrders.toArray();
  if (existingOrders.length > 0) {
    await db.planRevisions.add({
      id: uid('rev'),
      revLabel: existingOrders[0].revLabel || 'REV.01',
      periodLabel: params.periodLabel,
      orders: existingOrders,
      createdAt: now,
    });
  }

  const newMachines: Machine[] = [];
  const newOrders: ProductionOrder[] = [];
  for (const po of params.orders) {
    let machine = machineByCode.get(po.machineCode);
    if (!machine) {
      machine = {
        id: `m-${po.machineCode.replace(/\s+/g, '_')}`,
        code: po.machineCode,
        name: `เครื่อง ${po.machineCode}`,
        group: po.machineGroup,
        tonnage: '',
        status: 'ACTIVE',
        shiftHours: 12,
        createdAt: now,
        updatedAt: now,
      };
      newMachines.push(machine);
      machineByCode.set(po.machineCode, machine);
    }

    const matchedProd = matchProductForOrder(po, products);
    const shiftHours = po.remark.includes('เดินเครื่อง 10 ชม') ? 10 : 12;

    newOrders.push({
      id: `ord-${po.jobNo}-${po.seq}`,
      jobNo: po.jobNo,
      machineId: machine.id,
      machineCode: po.machineCode,
      seq: po.seq,
      productId: matchedProd?.id ?? '',
      productCode: matchedProd?.code ?? '',
      productName: po.productName,
      moldCode: po.moldCode,
      color: po.preformOrColorRaw.startsWith('สี') ? po.preformOrColorRaw : '',
      preformOrColorRaw: po.preformOrColorRaw,
      capPerShift: po.capPerShift,
      shiftHours,
      targetQty: po.targetQty,
      setupHours: 0,
      plannedStart: po.plannedStart,
      plannedEnd: po.plannedEnd,
      baselineStart: po.plannedStart,
      baselineEnd: po.plannedEnd,
      producedQty: po.producedQty,
      remainingQty: po.remainingQty,
      status: po.status,
      rawStatusText: po.rawStatusText,
      remark: po.remark,
      isOT: po.isOT,
      isTrial: po.isTrial,
      isInsert: po.isInsert,
      isLocked: false,
      revLabel: params.revLabel || 'REV.02',
      createdAt: now,
      updatedAt: now,
    });
  }

  if (newMachines.length > 0) await db.machines.bulkPut(newMachines);
  if (params.replaceExisting) {
    await db.productionOrders.clear();
  }
  await db.productionOrders.bulkPut(newOrders);
  await db.settings.update('default', {
    activePlanRev: params.revLabel || 'REV.02',
    planPeriodLabel: params.periodLabel,
    updatedAt: now,
  });
  await db.importBatches.add({
    id: batchId,
    fileType: 'FILE_C',
    fileName: params.fileName,
    docDateRange: params.periodLabel,
    recordCount: newOrders.length,
    totalQty: newOrders.reduce((s, o) => s + o.targetQty, 0),
    warningsCount: params.warningsCount,
    status: 'COMMITTED',
    summary: `นำเข้าแผนการผลิต ${params.revLabel} จำนวน ${newOrders.length} ใบสั่งผลิต`,
    createdAt: now,
    updatedAt: now,
  });
  await addAuditLog({
    actor: 'เจ้าหน้าที่วางแผนผลิต',
    action: 'IMPORT_FILE_C',
    entityType: 'ImportBatch',
    entityId: batchId,
    batchId,
    detail: `นำเข้าแผนการผลิต ${params.revLabel} (${newOrders.length} ใบ) จาก ${params.fileName}`,
  });

  return { batchId, importedCount: newOrders.length };
}

export async function getExistingMasterContext(): Promise<ExistingMasterContext> {
  if (!isSupabaseConfigured()) {
    return {
      products: [],
      rawMaterials: [],
      molds: [],
      machines: [],
      bomItems: [],
      workforce: [],
      resinFormulas: [],
      warehouses: [],
      colors: [],
      runModes: [],
      holidays: [],
      orders: [],
      dailyProductions: [],
      stockLedger: [],
    };
  }

  const [
    products,
    rawMaterials,
    molds,
    machines,
    bomItems,
    workforce,
    resinFormulas,
    warehouses,
    colors,
    runModes,
    holidays,
    orders,
    dailyProductions,
    stockLedger,
  ] = await Promise.all([
    db.products.toArray(),
    db.rawMaterials.toArray(),
    db.molds.toArray(),
    db.machines.toArray(),
    db.bomItems.toArray(),
    db.workforce.toArray(),
    db.resinFormulas.toArray(),
    db.warehouses.toArray(),
    db.colors.toArray(),
    db.runModes.toArray(),
    db.factoryHolidays.toArray(),
    db.productionOrders.toArray(),
    db.dailyProductions.toArray(),
    db.stockLedger.toArray(),
  ]);
  return {
    products,
    rawMaterials,
    molds,
    machines,
    bomItems,
    workforce,
    resinFormulas,
    warehouses,
    colors,
    runModes,
    holidays,
    orders,
    dailyProductions,
    stockLedger,
  };
}

export async function commitMasterWorkbookImport(params: {
  validation: MasterWorkbookValidationResult;
  fileName: string;
  modes: Partial<Record<MasterSheetName, SheetImportMode>>;
}): Promise<{ batchId: string; totalRecords: number; sheetsImported: number }> {
  await ensureBaseSetup();
  const now = new Date().toISOString();
  const batchId = uid('batch-master');
  const snapshotBefore = await getExistingMasterContext();

  const modeOf = (s: MasterSheetName): SheetImportMode => params.modes[s] ?? 'UPSERT';
  const { validation } = params;

  let totalRecords = 0;
  let sheetsImported = 0;

  async function applyTable<T extends { id: string }>(
    table: SupabaseTable<T>,
    sheet: MasterSheetName,
    validRows: T[],
    existingRows: T[],
    keyFn: (item: T) => string
  ) {
    if (!validation.sheetsPresent.includes(sheet)) return;
    const mode = modeOf(sheet);
    if (validRows.length === 0 && mode !== 'REPLACE') return;
    sheetsImported++;

    if (mode === 'REPLACE') {
      await table.clear();
      if (validRows.length > 0) {
        await table.bulkPut(validRows);
        totalRecords += validRows.length;
      }
      return;
    }

    const existingKeys = new Set(existingRows.map(keyFn));
    const toWrite =
      mode === 'ADD_ONLY'
        ? validRows.filter((row) => !existingKeys.has(keyFn(row)))
        : validRows;
    if (toWrite.length > 0) {
      await table.bulkPut(toWrite);
      totalRecords += toWrite.length;
    }
  }

  for (const sheet of MASTER_SHEET_DEPENDENCY_ORDER) {
    if (sheet === '12_คลัง') {
      await applyTable(
        db.warehouses,
        sheet,
        validation.warehouses.validRows,
        snapshotBefore.warehouses,
        (w) => w.code
      );
    } else if (sheet === '11_สี') {
      await applyTable(
        db.colors,
        sheet,
        validation.colors.validRows,
        snapshotBefore.colors,
        (c) => c.name
      );
    } else if (sheet === '13_โหมดเดินเครื่อง') {
      await applyTable(
        db.runModes,
        sheet,
        validation.runModes.validRows,
        snapshotBefore.runModes,
        (r) => r.name
      );
    } else if (sheet === '14_วันหยุด') {
      await applyTable(
        db.factoryHolidays,
        sheet,
        validation.holidays.validRows,
        snapshotBefore.holidays,
        (h) => h.date
      );
    } else if (sheet === '01_สินค้า') {
      await applyTable(
        db.products,
        sheet,
        validation.products.validRows,
        snapshotBefore.products,
        (p) => p.code
      );
    } else if (sheet === '02_วัตถุดิบ') {
      await applyTable(
        db.rawMaterials,
        sheet,
        validation.rawMaterials.validRows,
        snapshotBefore.rawMaterials,
        (m) => m.code
      );
    } else if (sheet === '04_เครื่องจักร') {
      await applyTable(
        db.machines,
        sheet,
        validation.machines.validRows,
        snapshotBefore.machines,
        (m) => m.code
      );
    } else if (sheet === '03_แม่พิมพ์') {
      await applyTable(
        db.molds,
        sheet,
        validation.molds.validRows,
        snapshotBefore.molds,
        (m) => m.code
      );
    } else if (sheet === '05_สูตรBOM') {
      await applyTable(
        db.bomItems,
        sheet,
        validation.bomItems.validRows,
        snapshotBefore.bomItems,
        (b) => `${b.productCode}||${b.materialOrPreformCode}`
      );
    } else if (sheet === '06_สูตรเม็ด') {
      await applyTable(
        db.resinFormulas,
        sheet,
        validation.resinFormulas.validRows,
        snapshotBefore.resinFormulas,
        (f) => `${f.productOrPreformCode}||${f.materialCode}||${f.colorName}`
      );
    } else if (sheet === '15_พนักงาน') {
      await applyTable(
        db.workforce,
        sheet,
        validation.workforce.validRows,
        snapshotBefore.workforce ?? [],
        (w) => w.code
      );
    } else if (sheet === '07_สต๊อกยกมา' || sheet === '08_สต๊อกวัตถุดิบยกมา') {
      const isMat = sheet === '08_สต๊อกวัตถุดิบยกมา';
      const valid = (isMat
        ? validation.openingMaterialStock.validRows
        : validation.openingProductStock.validRows
      ).map((l) => ({ ...l, importBatchId: batchId }));
      if (!validation.sheetsPresent.includes(sheet)) continue;
      sheetsImported++;
      const mode = modeOf(sheet);
      if (mode === 'REPLACE') {
        const toDelete = snapshotBefore.stockLedger
          .filter(
            (l) =>
              l.txnType === 'OPENING' &&
              (isMat ? l.itemKind === 'RAW_MATERIAL' : l.itemKind !== 'RAW_MATERIAL')
          )
          .map((l) => l.id);
        if (toDelete.length > 0) await db.stockLedger.bulkDelete(toDelete);
        if (valid.length > 0) {
          await db.stockLedger.bulkPut(valid);
          totalRecords += valid.length;
        }
      } else {
        const existingKeys = new Set(snapshotBefore.stockLedger.map((l) => l.dedupKey));
        const toWrite =
          mode === 'ADD_ONLY' ? valid.filter((l) => !existingKeys.has(l.dedupKey)) : valid;
        if (toWrite.length > 0) {
          await db.stockLedger.bulkPut(toWrite);
          totalRecords += toWrite.length;
        }
      }
    } else if (sheet === '09_ใบสั่งผลิต') {
      await applyTable(
        db.productionOrders,
        sheet,
        validation.orders.validRows,
        snapshotBefore.orders,
        (o) => `${o.jobNo}||${o.machineCode}||${o.moldCode}`
      );
    } else if (sheet === '10_ยอดผลิตรายวัน') {
      if (!validation.sheetsPresent.includes(sheet)) continue;
      const valid = validation.dailyProductions.validRows.map((d) => ({
        ...d,
        importBatchId: batchId,
      }));
      sheetsImported++;
      const mode = modeOf(sheet);
      if (mode === 'REPLACE') {
        await db.dailyProductions.clear();
      }
      const existingKeys = new Set(
        snapshotBefore.dailyProductions.map(
          (d) => d.dedupKey || `${d.date}|${d.shift}|${d.machineCode || d.machineId}|${d.jobNo}`
        )
      );
      const toWrite =
        mode === 'ADD_ONLY'
          ? valid.filter((d) => !existingKeys.has(d.dedupKey || ''))
          : valid;
      if (toWrite.length > 0) {
        await db.dailyProductions.bulkPut(toWrite);
        totalRecords += toWrite.length;

        const existingLedgerKeys = new Set(snapshotBefore.stockLedger.map((l) => l.dedupKey));
        const ledgerAdds: StockLedger[] = [];
        for (const dp of toWrite) {
          if (!dp.productCode || dp.producedQty <= 0) continue;
          const dedupKey = `DP-${dp.dedupKey}`;
          if (existingLedgerKeys.has(dedupKey)) continue;
          existingLedgerKeys.add(dedupKey);
          ledgerAdds.push({
            id: `led-${dp.id}`,
            date: dp.date,
            itemKind: 'PRODUCT',
            productId: `prod-${dp.productCode}`,
            productCode: dp.productCode,
            warehouseId: 'wh-new',
            txnType: 'PRODUCED',
            qty: dp.producedQty,
            ctActual: dp.ctActual,
            refDocNo: `DP-${dp.date}`,
            refJobNo: dp.jobNo,
            remark: dp.note || `ยอดผลิตรายวัน (${dp.machineCode})`,
            source: 'IMPORT_MASTER',
            importBatchId: batchId,
            dedupKey,
            createdAt: now,
            updatedAt: now,
          });
        }
        if (ledgerAdds.length > 0) await db.stockLedger.bulkPut(ledgerAdds);
      }
    }
  }

  await db.importBatches.add({
    id: batchId,
    fileType: 'MASTER_WORKBOOK',
    fileName: params.fileName,
    docDateRange: now.slice(0, 10),
    recordCount: totalRecords,
    totalQty: 0,
    warningsCount: validation.allErrors.length,
    status: 'COMMITTED',
    summary: `นำเข้าข้อมูลหลัก ${sheetsImported} ชีต รวม ${totalRecords.toLocaleString()} รายการ`,
    undoSnapshot: JSON.stringify(snapshotBefore),
    createdAt: now,
    updatedAt: now,
  });

  await addAuditLog({
    actor: 'เจ้าหน้าที่วางแผนผลิต',
    action: 'IMPORT_MASTER_WORKBOOK',
    entityType: 'ImportBatch',
    entityId: batchId,
    sheetName: 'แบบฟอร์ม Master Data',
    batchId,
    detail: `นำเข้าข้อมูลหลักจาก ${params.fileName} (${sheetsImported} ชีต, ${totalRecords.toLocaleString()} รายการ) ลง Supabase`,
  });

  pushDbNotification({
    type: 'success',
    title: 'ซิงค์ข้อมูลเข้า Supabase สำเร็จ',
    message: `บันทึก ${sheetsImported} ชีต (${totalRecords.toLocaleString()} รายการ) ลงฐานข้อมูลเรียบร้อย`,
  });

  return { batchId, totalRecords, sheetsImported };
}

export async function undoImportBatch(batchId: string): Promise<number> {
  const batch = await db.importBatches.get(batchId);
  if (!batch || batch.status === 'UNDONE') return 0;

  if (batch.fileType === 'MASTER_WORKBOOK' && batch.undoSnapshot) {
    const snap = JSON.parse(batch.undoSnapshot) as ExistingMasterContext;
    await Promise.all([
      db.products.clear(),
      db.rawMaterials.clear(),
      db.molds.clear(),
      db.machines.clear(),
      db.bomItems.clear(),
      db.workforce.clear(),
      db.resinFormulas.clear(),
      db.colors.clear(),
      db.runModes.clear(),
      db.factoryHolidays.clear(),
      db.warehouses.clear(),
      db.productionOrders.clear(),
      db.dailyProductions.clear(),
      db.stockLedger.clear(),
    ]);
    if (snap.products?.length) await db.products.bulkPut(snap.products);
    if (snap.rawMaterials?.length) await db.rawMaterials.bulkPut(snap.rawMaterials);
    if (snap.molds?.length) await db.molds.bulkPut(snap.molds);
    if (snap.machines?.length) await db.machines.bulkPut(snap.machines);
    if (snap.bomItems?.length) await db.bomItems.bulkPut(snap.bomItems);
    if (snap.workforce?.length) await db.workforce.bulkPut(snap.workforce);
    if (snap.resinFormulas?.length) await db.resinFormulas.bulkPut(snap.resinFormulas);
    if (snap.warehouses?.length) await db.warehouses.bulkPut(snap.warehouses);
    if (snap.colors?.length) await db.colors.bulkPut(snap.colors);
    if (snap.runModes?.length) await db.runModes.bulkPut(snap.runModes);
    if (snap.holidays?.length) await db.factoryHolidays.bulkPut(snap.holidays);
    if (snap.orders?.length) await db.productionOrders.bulkPut(snap.orders);
    if (snap.dailyProductions?.length) await db.dailyProductions.bulkPut(snap.dailyProductions);
    if (snap.stockLedger?.length) await db.stockLedger.bulkPut(snap.stockLedger);

    await db.importBatches.update(batchId, {
      status: 'UNDONE',
      updatedAt: new Date().toISOString(),
    });
    await addAuditLog({
      actor: 'เจ้าหน้าที่วางแผนผลิต',
      action: 'UNDO_IMPORT_BATCH',
      entityType: 'ImportBatch',
      entityId: batchId,
      batchId,
      detail: `ยกเลิกชุดนำเข้า Master Data "${batch.fileName}" และคืนค่าข้อมูลก่อนนำเข้าเรียบร้อย`,
    });
    return batch.recordCount;
  }

  const entries = await db.stockLedger.where('importBatchId').equals(batchId).toArray();
  const entryIds = entries.map((e) => e.id);

  if (batch.fileType === 'FILE_A' && entries.length > 0) {
    const orders = await db.productionOrders.toArray();
    const byJob = new Map(orders.map((o) => [o.jobNo, o]));
    const touched: ProductionOrder[] = [];
    for (const e of entries) {
      if (e.txnType === 'PRODUCED' && e.refJobNo && byJob.has(e.refJobNo)) {
        const ord = byJob.get(e.refJobNo)!;
        ord.producedQty = Math.max(0, ord.producedQty - e.qty);
        ord.remainingQty = ord.producedQty - ord.targetQty;
        if (ord.status === 'DONE' && ord.producedQty < ord.targetQty) {
          ord.status = ord.producedQty > 0 ? 'RUNNING' : 'PLANNED';
        }
        touched.push(ord);
      }
    }
    if (touched.length > 0) {
      await db.productionOrders.bulkPut(touched);
    }
  }

  if (entryIds.length > 0) await db.stockLedger.bulkDelete(entryIds);
  await db.importBatches.update(batchId, {
    status: 'UNDONE',
    updatedAt: new Date().toISOString(),
  });
  await addAuditLog({
    actor: 'เจ้าหน้าที่วางแผนผลิต',
    action: 'UNDO_IMPORT_BATCH',
    entityType: 'ImportBatch',
    entityId: batchId,
    batchId,
    detail: `ยกเลิกการนำเข้า ${batch.fileName} (ลบ ${entryIds.length} รายการในสมุดสต๊อก)`,
  });

  return entryIds.length;
}

export async function undoAuditLogEntry(auditId: string): Promise<boolean> {
  const entry = await db.auditLogs.get(auditId);
  if (!entry || entry.isUndone || !entry.undoPayload) return false;
  const payload = JSON.parse(entry.undoPayload) as {
    table: string;
    records: Record<string, unknown>[];
    deleteIds?: string[];
  };

  const tableMap: Record<string, SupabaseTable<{ id: string }>> = {
    products: db.products as unknown as SupabaseTable<{ id: string }>,
    rawMaterials: db.rawMaterials as unknown as SupabaseTable<{ id: string }>,
    molds: db.molds as unknown as SupabaseTable<{ id: string }>,
    machines: db.machines as unknown as SupabaseTable<{ id: string }>,
    bomItems: db.bomItems as unknown as SupabaseTable<{ id: string }>,
    workforce: db.workforce as unknown as SupabaseTable<{ id: string }>,
    resinFormulas: db.resinFormulas as unknown as SupabaseTable<{ id: string }>,
    warehouses: db.warehouses as unknown as SupabaseTable<{ id: string }>,
    colors: db.colors as unknown as SupabaseTable<{ id: string }>,
    runModes: db.runModes as unknown as SupabaseTable<{ id: string }>,
    factoryHolidays: db.factoryHolidays as unknown as SupabaseTable<{ id: string }>,
    productionOrders: db.productionOrders as unknown as SupabaseTable<{ id: string }>,
    dailyProductions: db.dailyProductions as unknown as SupabaseTable<{ id: string }>,
    stockLedger: db.stockLedger as unknown as SupabaseTable<{ id: string }>,
  };

  const targetTable = tableMap[payload.table];
  if (!targetTable) return false;

  if (payload.deleteIds?.length) {
    await targetTable.bulkDelete(payload.deleteIds);
  }
  if (payload.records?.length) {
    await targetTable.bulkPut(payload.records as { id: string }[]);
  }
  await db.auditLogs.update(auditId, { isUndone: true });
  await addAuditLog({
    actor: 'เจ้าหน้าที่วางแผนผลิต',
    action: 'UNDO_EDIT',
    entityType: entry.entityType,
    entityId: entry.entityId,
    sheetName: entry.sheetName,
    detail: `ย้อนกลับการแก้ไข: ${entry.detail}`,
  });

  return true;
}

export async function adjustStockEntry(params: {
  product: Product;
  warehouseId: string;
  deltaQty: number;
  date: string;
  reason: string;
}): Promise<void> {
  const now = new Date().toISOString();
  const docNo = `ADJ-${Date.now().toString().slice(-6)}`;
  const entry: StockLedger = {
    id: uid('led'),
    date: params.date,
    productId: params.product.id,
    productCode: params.product.code,
    warehouseId: params.warehouseId,
    txnType: 'ADJUST',
    qty: params.deltaQty,
    refDocNo: docNo,
    refJobNo: '',
    remark: params.reason,
    source: 'MANUAL',
    importBatchId: 'manual',
    dedupKey: `${docNo}|${params.product.id}|${params.warehouseId}|${params.deltaQty}|${now}`,
    createdAt: now,
    updatedAt: now,
  };
  await db.stockLedger.add(entry);
  await addAuditLog({
    actor: 'เจ้าหน้าที่วางแผนผลิต',
    action: 'STOCK_ADJUST',
    entityType: 'Product',
    entityId: params.product.id,
    detail: `ปรับยอดสต๊อก ${params.product.code} (${params.product.name}) ${params.deltaQty > 0 ? '+' : ''}${params.deltaQty} | เหตุผล: ${params.reason}`,
  });
}

export async function recordDailyProductionEntry(params: {
  orderId: string;
  date: string;
  shift: 'DAY' | 'NIGHT';
  producedQty: number;
  ctActual: number | null;
  warehouseId: string;
  note: string;
}): Promise<void> {
  const order = await db.productionOrders.get(params.orderId);
  if (!order) return;
  const now = new Date().toISOString();
  const allProducts = await db.products.toArray();
  const prod =
    allProducts.find((p) => p.id === order.productId || p.code === order.productCode) ??
    allProducts.find((p) => p.moldCode.toUpperCase() === order.moldCode.toUpperCase());

  const dpId = uid('dp');
  const docNo = `DP-${params.date.replace(/-/g, '')}-${dpId.slice(-4)}`;

  await db.dailyProductions.add({
    id: dpId,
    date: params.date,
    shift: params.shift,
    machineId: order.machineId,
    machineCode: order.machineCode,
    orderId: order.id,
    jobNo: order.jobNo,
    productCode: prod?.code ?? '',
    producedQty: params.producedQty,
    ctActual: params.ctActual,
    note: params.note,
    createdAt: now,
    updatedAt: now,
  });

  if (prod) {
    await db.stockLedger.add({
      id: uid('led'),
      date: params.date,
      productId: prod.id,
      productCode: prod.code,
      warehouseId: params.warehouseId,
      txnType: 'PRODUCED',
      qty: params.producedQty,
      ctActual: params.ctActual,
      refDocNo: docNo,
      refJobNo: order.jobNo,
      remark: params.note || `บันทึกผลิต ${order.machineCode} กะ${params.shift === 'DAY' ? 'เช้า' : 'ดึก'}`,
      source: 'MANUAL',
      importBatchId: 'manual',
      dedupKey: `${docNo}|${prod.id}|${params.warehouseId}|${params.producedQty}|${now}`,
      createdAt: now,
      updatedAt: now,
    });

    const settings = await db.settings.get('default');
    if (settings?.autoDeductPreformBom) {
      const bom = computeBottleBomDeduction(order, params.producedQty, allProducts);
      if (bom) {
        await db.stockLedger.add({
          id: uid('led'),
          date: params.date,
          productId: bom.preformProduct.id,
          productCode: bom.preformProduct.code,
          warehouseId: params.warehouseId,
          txnType: 'ISSUED',
          qty: -bom.deductQty,
          refDocNo: `BOM-${docNo}`,
          refJobNo: order.jobNo,
          remark: `ตัดสต๊อกพรีฟอร์มอัตโนมัติ (${order.jobNo})`,
          source: 'BOM_AUTO',
          importBatchId: 'manual',
          dedupKey: `BOM-${docNo}|${bom.preformProduct.id}|${params.warehouseId}|${-bom.deductQty}|${now}`,
          createdAt: now,
          updatedAt: now,
        });
      }
    }
  }

  const prevProduced = order.producedQty;
  const updatedOrder = recalculateOrderEnd(
    {
      ...order,
      producedQty: prevProduced + params.producedQty,
      updatedAt: now,
    },
    `${params.date}T${params.shift === 'DAY' ? '20:00' : '08:00'}`
  );

  const allOrders = await db.productionOrders.toArray();
  const nextOrders = cascadeMachineQueue(
    allOrders.map((o) => (o.id === order.id ? updatedOrder : o)),
    order.machineCode,
    `${params.date}T${params.shift === 'DAY' ? '20:00' : '08:00'}`
  );
  await db.productionOrders.bulkPut(nextOrders);

  await addAuditLog({
    actor: 'เจ้าหน้าที่วางแผนผลิต',
    action: 'LOG_DAILY_PRODUCTION',
    entityType: 'ProductionOrder',
    entityId: order.id,
    detail: `บันทึกยอดผลิต ${order.jobNo} (${order.machineCode}): +${params.producedQty.toLocaleString()} (รวม ${updatedOrder.producedQty.toLocaleString()})`,
    beforeValue: String(prevProduced),
    afterValue: String(updatedOrder.producedQty),
  });
}

export async function loadAppendixDemoData(): Promise<{
  productsCount: number;
  ordersCount: number;
}> {
  await ensureBaseSetup();

  await Promise.all([
    db.products.clear(),
    db.rawMaterials.clear(),
    db.molds.clear(),
    db.machines.clear(),
    db.bomItems.clear(),
    db.workforce.clear(),
    db.resinFormulas.clear(),
    db.colors.clear(),
    db.runModes.clear(),
    db.factoryHolidays.clear(),
    db.warehouses.clear(),
    db.stockLedger.clear(),
    db.productionOrders.clear(),
    db.dailyProductions.clear(),
    db.importBatches.clear(),
    db.auditLogs.clear(),
    db.planRevisions.clear(),
  ]);

  const sampleSheets = buildSampleMasterWorkbookSheets();
  const emptyCtx = await getExistingMasterContext();
  const validation = parseAndValidateMasterWorkbook(sampleSheets, emptyCtx, {});

  await commitMasterWorkbookImport({
    validation,
    fileName: 'ชุดข้อมูลตัวอย่าง_KPAC_MasterData_15ชีต.xlsx',
    modes: {},
  });

  const currentOrders = await db.productionOrders.toArray();
  const rev01Orders = currentOrders.map((o, idx) => {
    if (o.jobNo === 'B6911-151') {
      return {
        ...o,
        targetQty: 48000,
        plannedEnd: '2026-11-30T11:00',
        remark: '',
        isInsert: false,
      };
    }
    if (idx === 1) {
      return { ...o, targetQty: 90000, plannedEnd: '2026-12-04T15:00' };
    }
    return o;
  });
  await db.planRevisions.add({
    id: 'rev-01-baseline',
    revLabel: 'REV.01',
    periodLabel: '30-06 ธันวาคม 2569',
    orders: rev01Orders,
    createdAt: '2026-11-29T17:00:00Z',
  });

  return {
    productsCount: validation.products.validRows.length,
    ordersCount: validation.orders.validRows.length,
  };
}

export async function exportFullBackupJson(): Promise<string> {
  const payload = {
    version: 3,
    exportedAt: new Date().toISOString(),
    products: await db.products.toArray(),
    rawMaterials: await db.rawMaterials.toArray(),
    molds: await db.molds.toArray(),
    bomItems: await db.bomItems.toArray(),
    workforce: await db.workforce.toArray(),
    resinFormulas: await db.resinFormulas.toArray(),
    colors: await db.colors.toArray(),
    runModes: await db.runModes.toArray(),
    factoryHolidays: await db.factoryHolidays.toArray(),
    warehouses: await db.warehouses.toArray(),
    stockLedger: await db.stockLedger.toArray(),
    machines: await db.machines.toArray(),
    productionOrders: await db.productionOrders.toArray(),
    dailyProductions: await db.dailyProductions.toArray(),
    importBatches: await db.importBatches.toArray(),
    auditLogs: await db.auditLogs.toArray(),
    settings: await db.settings.toArray(),
    planRevisions: await db.planRevisions.toArray(),
  };
  if (isSupabaseConfigured()) {
    await db.settings.update('default', { lastBackupAt: payload.exportedAt });
    await addAuditLog({
      actor: 'เจ้าหน้าที่วางแผนผลิต',
      action: 'BACKUP_EXPORT',
      entityType: 'System',
      entityId: 'backup',
      detail: 'สำรองข้อมูลทั้งหมดเป็นไฟล์ JSON',
    });
  }
  return JSON.stringify(payload, null, 2);
}

export async function restoreFullBackupJson(jsonText: string): Promise<void> {
  const data = JSON.parse(jsonText);
  if (!data || !Array.isArray(data.products) || !Array.isArray(data.stockLedger)) {
    throw new Error('ไฟล์สำรองข้อมูลไม่ถูกต้องหรือไม่ครบถ้วน');
  }
  await Promise.all([
    db.products.clear(),
    db.rawMaterials.clear(),
    db.molds.clear(),
    db.bomItems.clear(),
    db.workforce.clear(),
    db.resinFormulas.clear(),
    db.colors.clear(),
    db.runModes.clear(),
    db.factoryHolidays.clear(),
    db.warehouses.clear(),
    db.stockLedger.clear(),
    db.machines.clear(),
    db.productionOrders.clear(),
    db.dailyProductions.clear(),
    db.importBatches.clear(),
    db.auditLogs.clear(),
    db.settings.clear(),
    db.planRevisions.clear(),
  ]);
  if (data.products?.length) await db.products.bulkPut(data.products);
  if (data.rawMaterials?.length) await db.rawMaterials.bulkPut(data.rawMaterials);
  if (data.molds?.length) await db.molds.bulkPut(data.molds);
  if (data.bomItems?.length) await db.bomItems.bulkPut(data.bomItems);
  if (data.workforce?.length) await db.workforce.bulkPut(data.workforce);
  if (data.resinFormulas?.length) await db.resinFormulas.bulkPut(data.resinFormulas);
  if (data.colors?.length) await db.colors.bulkPut(data.colors);
  if (data.runModes?.length) await db.runModes.bulkPut(data.runModes);
  if (data.factoryHolidays?.length) await db.factoryHolidays.bulkPut(data.factoryHolidays);
  if (data.warehouses?.length) await db.warehouses.bulkPut(data.warehouses);
  if (data.stockLedger?.length) await db.stockLedger.bulkPut(data.stockLedger);
  if (data.machines?.length) await db.machines.bulkPut(data.machines);
  if (data.productionOrders?.length) await db.productionOrders.bulkPut(data.productionOrders);
  if (data.dailyProductions?.length) await db.dailyProductions.bulkPut(data.dailyProductions);
  if (data.importBatches?.length) await db.importBatches.bulkPut(data.importBatches);
  if (data.auditLogs?.length) await db.auditLogs.bulkPut(data.auditLogs);
  if (data.settings?.length) await db.settings.bulkPut(data.settings);
  if (data.planRevisions?.length) await db.planRevisions.bulkPut(data.planRevisions);

  await addAuditLog({
    actor: 'เจ้าหน้าที่วางแผนผลิต',
    action: 'BACKUP_RESTORE',
    entityType: 'System',
    entityId: 'restore',
    detail: `กู้คืนข้อมูลจากไฟล์สำรอง (วันที่สำรอง: ${data.exportedAt ?? '-'})`,
  });
}
