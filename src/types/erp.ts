export type ProductType = 'PREFORM' | 'BOTTLE' | 'CAP' | 'CUP' | 'SET' | 'OTHER';

export interface Product {
  id: string;
  code: string;
  name: string;
  category: string;
  type: ProductType;
  unit: string;
  packQty: number | null;
  volumeMl: number | null;
  weightG: number | null;
  moldCode: string;
  cavities: string;
  cycleTimeSec: number | null;
  capPerShift: number | null;
  capPerDay20h: number | null;
  preformCode: string;
  pairedWith: string;
  color: string;
  tisStandard?: string;
  standardNote: string;
  minStock: number;
  dailyDemand?: number;
  scrapAllowancePct?: number;
  isActive: boolean;
  isDeleted?: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface RawMaterial {
  id: string;
  code: string;
  name: string;
  category: string; // เม็ดพลาสติก, แม่สี, Scrap, บรรจุภัณฑ์
  unit: string;
  minStock: number;
  leadTimeDays?: number;
  moq?: number;
  safetyBufferDays?: number;
  supplier: string;
  note: string;
  isActive: boolean;
  isDeleted?: boolean;
  createdAt: string;
  updatedAt: string;
}

export type MachineKind = 'ฉีด' | 'เป่า' | 'แก้ว';
export type MoldStatus = 'ใช้งาน' | 'ซ่อม' | 'เลิกใช้';

export interface Mold {
  id: string;
  code: string;
  productOrGroup: string;
  machineType: MachineKind;
  compatibleMachines: string[];
  latestCapPerShift: number | null;
  totalCavities: number | null;
  activeCavities: number | null;
  cycleTimeSec: number | null;
  status: MoldStatus;
  note: string;
  isDeleted?: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface BomItem {
  id: string;
  productCode: string;
  productNameRef: string;
  materialOrPreformCode: string;
  rawSourceText: string;
  qtyPerUnit: number;
  note: string;
  isDeleted?: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ResinFormula {
  id: string;
  productOrPreformCode: string;
  materialCode: string;
  percent: number;
  colorName: string;
  note: string;
  isDeleted?: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ColorMaster {
  id: string;
  name: string;
  hex: string;
  masterbatchCode: string;
  isDeleted?: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface RunMode {
  id: string;
  name: string;
  hoursPerShift: number;
  note: string;
  isDeleted?: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface FactoryHoliday {
  id: string;
  date: string; // YYYY-MM-DD (CE)
  name: string;
  productionImpact: string;
  isDeleted?: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface Warehouse {
  id: string;
  code: string;
  name: string;
  shortName: string;
  note?: string;
  isActive: boolean;
  isDeleted?: boolean;
  createdAt: string;
  updatedAt: string;
}

export type StockTxnType =
  | 'OPENING'
  | 'PRODUCED'
  | 'ISSUED'
  | 'ADJUST'
  | 'TRANSFER'
  | 'RESERVE'
  | 'RELEASE';
export type LedgerSource = 'IMPORT_RECEIPT' | 'IMPORT_ISSUE' | 'IMPORT_MASTER' | 'MANUAL' | 'BOM_AUTO';

export interface StockLedger {
  id: string;
  date: string; // YYYY-MM-DD (CE)
  itemKind?: 'PRODUCT' | 'RAW_MATERIAL';
  productId: string;
  productCode: string;
  warehouseId: string;
  txnType: StockTxnType;
  qty: number; // positive for in, negative for out
  ctActual?: number | null;
  refDocNo: string;
  refJobNo: string;
  remark: string;
  source: LedgerSource;
  importBatchId: string;
  dedupKey: string;
  createdAt: string;
  updatedAt: string;
}

export type MachineGroup = 'IP' | 'IO' | 'AB' | 'IB' | 'B' | 'TF';
export type MachineStatus = 'ACTIVE' | 'STOPPED' | 'MAINTENANCE';

export interface Machine {
  id: string;
  code: string;
  name: string;
  group: MachineGroup;
  machineKind?: MachineKind;
  mainWork?: string;
  tonnage: string;
  status: MachineStatus;
  shiftHours: number;
  note?: string;
  isDeleted?: boolean;
  createdAt: string;
  updatedAt: string;
}

export type OrderStatus =
  | 'DRAFT'
  | 'PLANNED'
  | 'RUNNING'
  | 'DONE'
  | 'CUT'
  | 'BUMPED'
  | 'FINISHED_EARLY'
  | 'REPAIR';

export interface ProductionOrder {
  id: string;
  jobNo: string;
  machineId: string;
  machineCode: string;
  seq: number;
  productId: string;
  productCode: string;
  productName: string;
  moldCode: string;
  color: string;
  preformOrColorRaw: string;
  capPerShift: number;
  shiftHours: number;
  targetQty: number;
  setupHours: number;
  plannedStart: string; // ISO YYYY-MM-DDTHH:mm
  plannedEnd: string;   // ISO YYYY-MM-DDTHH:mm
  baselineStart?: string; // Original imported plan start
  baselineEnd?: string;   // Original imported plan end
  actualStart?: string;
  actualEnd?: string;
  producedQty: number;
  remainingQty: number; // producedQty - targetQty
  status: OrderStatus;
  rawStatusText?: string;
  remark: string;
  cutReason?: string;
  isOT: boolean;
  isTrial: boolean;
  isInsert: boolean;
  insertReason?: string;
  isLocked: boolean;
  sourceWarehouseId?: string;
  destWarehouseId?: string;
  reservedConfirmed?: boolean;
  runModeId?: string;
  moldChangeoverMin?: number;
  assignedOperators?: string[];
  isDeleted?: boolean;
  revLabel: string;
  createdAt: string;
  updatedAt: string;
}

export interface DailyProduction {
  id: string;
  date: string; // YYYY-MM-DD
  shift: 'DAY' | 'NIGHT';
  machineId: string;
  machineCode?: string;
  orderId: string;
  jobNo: string;
  productCode?: string;
  producedQty: number;
  scrapQty?: number;
  ctActual: number | null;
  note: string;
  importBatchId?: string;
  dedupKey?: string;
  isDeleted?: boolean;
  createdAt: string;
  updatedAt: string;
}

export type ImportFileType = 'FILE_A' | 'FILE_B' | 'FILE_C' | 'FILE_D' | 'MASTER_WORKBOOK';

export interface ImportBatch {
  id: string;
  fileType: ImportFileType;
  fileName: string;
  docDateRange: string;
  recordCount: number;
  totalQty: number;
  warningsCount: number;
  status: 'COMMITTED' | 'UNDONE';
  summary: string;
  undoSnapshot?: string;
  createdAt: string;
  updatedAt: string;
}

export interface AuditLog {
  id: string;
  actor: string;
  action: string;
  entityType: string;
  entityId: string;
  sheetName?: string;
  field?: string;
  detail: string;
  beforeValue?: string;
  afterValue?: string;
  undoPayload?: string;
  isUndone?: boolean;
  batchId?: string;
  createdAt: string;
}

export interface AppSettings {
  id: string;
  defaultShiftHours: number;
  autoDeductPreformBom: boolean;
  overProductionAlertPct: number;
  lastBackupAt: string | null;
  activePlanRev: string;
  planPeriodLabel: string;
  holidays: string[]; // YYYY-MM-DD
  injMachinesPerOperator?: number;
  blowMachinesPerOperator?: number;
  tfMachinesPerOperator?: number;
  requireMoldSetterPerShift?: boolean;
  updatedAt: string;
}

export interface PlanRevisionSnapshot {
  id: string;
  revLabel: string;
  periodLabel: string;
  orders: ProductionOrder[];
  createdAt: string;
}

export interface Workforce {
  id: string;
  code: string;
  fullName: string;
  nickname: string;
  role: string;
  department: string;
  shift: 'DAY' | 'NIGHT' | 'BOTH';
  assignedMachines: string[];
  phone: string;
  status: 'ACTIVE' | 'LEAVE' | 'INACTIVE';
  note: string;
  isActive: boolean;
  isDeleted?: boolean;
  createdAt: string;
  updatedAt: string;
}

export type MasterTabKey =
  | 'PRODUCTS'
  | 'RAW_MATERIALS'
  | 'MOLDS'
  | 'MACHINES'
  | 'BOM'
  | 'WORKFORCE'
  | 'RESIN'
  | 'OPENING_STOCK'
  | 'ORDERS'
  | 'DAILY_PROD'
  | 'COLORS'
  | 'WAREHOUSES'
  | 'RUN_MODES'
  | 'HOLIDAYS'
  | 'SETTINGS';

export type DataHealthFilter =
  | 'NONE'
  | 'MISSING_PREFORM_BOM'
  | 'MISSING_MOLD_SPEC'
  | 'INVALID_RESIN_OR_RM'
  | 'MISSING_ORDER_MOLD';

export type NavTab =
  | 'dashboard'
  | 'schedule'
  | 'orders'
  | 'stock'
  | 'bom_mrp'
  | 'forecast'
  | 'workforce_roster'
  | 'import'
  | 'master'
  | 'reports';
