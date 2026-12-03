import type {
  BomItem,
  ColorMaster,
  DailyProduction,
  FactoryHoliday,
  Machine,
  MachineGroup,
  MachineKind,
  MachineStatus,
  Mold,
  MoldStatus,
  OrderStatus,
  Product,
  ProductionOrder,
  ProductType,
  RawMaterial,
  ResinFormula,
  RunMode,
  StockLedger,
  Warehouse,
  Workforce,
} from '../types/erp';
import { parseThaiDateTimeToISO, parseThaiDateToISO } from '../utils/thaiDate';

export type MasterSheetName =
  | '01_สินค้า'
  | '02_วัตถุดิบ'
  | '03_แม่พิมพ์'
  | '04_เครื่องจักร'
  | '05_สูตรBOM'
  | '06_สูตรเม็ด'
  | '07_สต๊อกยกมา'
  | '08_สต๊อกวัตถุดิบยกมา'
  | '09_ใบสั่งผลิต'
  | '10_ยอดผลิตรายวัน'
  | '11_สี'
  | '12_คลัง'
  | '13_โหมดเดินเครื่อง'
  | '14_วันหยุด'
  | '15_พนักงาน';

export type SheetImportMode = 'ADD_ONLY' | 'UPSERT' | 'REPLACE';

export const MASTER_SHEET_DEPENDENCY_ORDER: MasterSheetName[] = [
  '12_คลัง',
  '11_สี',
  '13_โหมดเดินเครื่อง',
  '14_วันหยุด',
  '01_สินค้า',
  '02_วัตถุดิบ',
  '04_เครื่องจักร',
  '03_แม่พิมพ์',
  '05_สูตรBOM',
  '06_สูตรเม็ด',
  '15_พนักงาน',
  '07_สต๊อกยกมา',
  '08_สต๊อกวัตถุดิบยกมา',
  '09_ใบสั่งผลิต',
  '10_ยอดผลิตรายวัน',
];

export const MASTER_SHEET_HEADERS: Record<MasterSheetName, string[]> = {
  '01_สินค้า': [
    'รหัสสินค้า *',
    'ชื่อสินค้า *',
    'ประเภท *',
    'หมวด',
    'หน่วยนับ',
    'ความจุ ML',
    'น้ำหนัก (g)',
    'จำนวน/แพ็ค',
    'ใช้คู่กับ',
    'พรีฟอร์มที่ใช้ (ตามไฟล์เดิม)',
    'Cavity',
    'Cycle Time (วินาที)',
    'แคป/วัน 20 ชม.',
    'มอก.',
    'สต๊อกขั้นต่ำ (Min)',
    'ใช้งาน (Y/N)',
  ],
  '02_วัตถุดิบ': [
    'รหัสวัตถุดิบ *',
    'ชื่อวัตถุดิบ *',
    'ประเภท *',
    'หน่วยนับ',
    'สต๊อกขั้นต่ำ',
    'ผู้จำหน่าย',
    'หมายเหตุ',
  ],
  '03_แม่พิมพ์': [
    'รหัสแม่พิมพ์ *',
    'ผลิตสินค้า/กลุ่ม *',
    'ชนิดเครื่อง *',
    'เครื่องที่ใช้ได้',
    'Cap ต่อกะ (ล่าสุด)',
    'Cavity ทั้งหมด',
    'Cavity ที่ใช้งาน',
    'Cycle Time (วินาที)',
    'สถานะ',
    'หมายเหตุ',
  ],
  '04_เครื่องจักร': [
    'รหัสเครื่อง *',
    'กลุ่มเครื่อง *',
    'ชนิด *',
    'งานหลัก',
    'ขนาดตัน (T)',
    'ชม.เดินเครื่อง/กะ ปกติ',
    'สถานะ',
    'หมายเหตุ',
  ],
  '05_สูตรBOM': [
    'รหัสสินค้าที่ผลิต *',
    'ชื่อสินค้า (อ้างอิง)',
    'รหัสพรีฟอร์ม/วัตถุดิบที่ใช้ *',
    'ข้อความเดิมในไฟล์',
    'จำนวนต่อ 1 หน่วย *',
    'หมายเหตุ',
  ],
  '06_สูตรเม็ด': [
    'รหัสสินค้า/พรีฟอร์มที่ผลิต *',
    'รหัสวัตถุดิบ *',
    'สัดส่วน % *',
    'ใช้กับสี',
    'หมายเหตุ',
  ],
  '07_สต๊อกยกมา': [
    'วันที่ยกมา *',
    'รหัสสินค้า *',
    'ชื่อสินค้า (อ้างอิง)',
    'คลัง *',
    'จำนวน *',
  ],
  '08_สต๊อกวัตถุดิบยกมา': [
    'วันที่ยกมา *',
    'รหัสวัตถุดิบ *',
    'คลัง *',
    'จำนวน *',
  ],
  '09_ใบสั่งผลิต': [
    'เลขที่ใบสั่งผลิต *',
    'เครื่อง *',
    'รายการสินค้า *',
    'รหัสแม่พิมพ์ *',
    'Cap ต่อกะ *',
    'ยอดผลิต (เป้า) *',
    'สี/พรีฟอร์มที่ใช้',
    'เริ่มผลิต (วันที่) *',
    'เริ่มผลิต (เวลา) *',
    'กำหนดเสร็จ (วันที่) *',
    'กำหนดเสร็จ (เวลา) *',
    'หมายเหตุ',
    'สถานะ *',
    'ยอดผลิตได้สะสม',
  ],
  '10_ยอดผลิตรายวัน': [
    'วันที่ *',
    'กะ',
    'เครื่อง *',
    'เลขที่ใบสั่งผลิต *',
    'รหัสสินค้า',
    'ยอดผลิตได้ *',
    'ของเสีย/Scrap',
    'CT จริง (วินาที)',
    'หมายเหตุ',
  ],
  '11_สี': [
    'ชื่อสี *',
    'รหัสสี (hex) สำหรับแสดงในแผน',
    'แม่สีที่ใช้ (รหัสวัตถุดิบ)',
  ],
  '12_คลัง': [
    'ชื่อคลัง *',
    'ชื่อในรายงานบัญชี *',
    'หมายเหตุ',
  ],
  '13_โหมดเดินเครื่อง': [
    'ชื่อโหมด *',
    'ชม.เดินเครื่องต่อกะ *',
    'หมายเหตุ',
  ],
  '14_วันหยุด': [
    'วันที่ *',
    'ชื่อวันหยุด *',
    'ผลต่อการผลิต',
  ],
  '15_พนักงาน': [
    'รหัสพนักงาน *',
    'ชื่อ-นามสกุล *',
    'ชื่อเล่น',
    'ตำแหน่ง',
    'แผนก',
    'กะ',
    'เครื่องจักรที่รับผิดชอบ',
    'เบอร์โทร',
    'สถานะ',
    'หมายเหตุ',
  ],
};

export interface SheetValidationError {
  sheet: MasterSheetName;
  row: number; // 1-indexed Excel row number
  column: string;
  message: string;
  rawRow: (string | number)[];
}

export interface ParsedSheetResult<T> {
  sheet: MasterSheetName;
  totalDataRows: number;
  newCount: number;
  updateCount: number;
  errorCount: number;
  validRows: T[];
  errors: SheetValidationError[];
}

export interface ExistingMasterContext {
  products: Product[];
  rawMaterials: RawMaterial[];
  molds: Mold[];
  machines: Machine[];
  bomItems: BomItem[];
  workforce?: Workforce[];
  resinFormulas: ResinFormula[];
  warehouses: Warehouse[];
  colors: ColorMaster[];
  runModes: RunMode[];
  holidays: FactoryHoliday[];
  orders: ProductionOrder[];
  dailyProductions: DailyProduction[];
  stockLedger: StockLedger[];
}

export interface MasterWorkbookValidationResult {
  sheetsPresent: MasterSheetName[];
  products: ParsedSheetResult<Product>;
  rawMaterials: ParsedSheetResult<RawMaterial>;
  molds: ParsedSheetResult<Mold>;
  machines: ParsedSheetResult<Machine>;
  bomItems: ParsedSheetResult<BomItem>;
  workforce: ParsedSheetResult<Workforce>;
  resinFormulas: ParsedSheetResult<ResinFormula>;
  openingProductStock: ParsedSheetResult<StockLedger>;
  openingMaterialStock: ParsedSheetResult<StockLedger>;
  orders: ParsedSheetResult<ProductionOrder>;
  dailyProductions: ParsedSheetResult<DailyProduction>;
  colors: ParsedSheetResult<ColorMaster>;
  warehouses: ParsedSheetResult<Warehouse>;
  runModes: ParsedSheetResult<RunMode>;
  holidays: ParsedSheetResult<FactoryHoliday>;
  allErrors: SheetValidationError[];
}

const ALLOWED_PRODUCT_TYPES = new Set<ProductType>([
  'PREFORM',
  'BOTTLE',
  'CAP',
  'CUP',
  'SET',
  'OTHER',
]);
const ALLOWED_MACHINE_KINDS = new Set<MachineKind>(['ฉีด', 'เป่า', 'แก้ว']);
const ALLOWED_MACHINE_STATUSES: Record<string, MachineStatus> = {
  ใช้งาน: 'ACTIVE',
  ซ่อม: 'MAINTENANCE',
  ปิด: 'STOPPED',
};
const ALLOWED_MOLD_STATUSES = new Set<MoldStatus>(['ใช้งาน', 'ซ่อม', 'เลิกใช้']);
const ALLOWED_ORDER_STATUSES: Record<string, OrderStatus> = {
  รอผลิต: 'PLANNED',
  กำลังผลิต: 'RUNNING',
  ครบ: 'DONE',
  ตัดจบ: 'CUT',
  ตกแผน: 'BUMPED',
};

export function normalizeHeader(h: unknown): string {
  return String(h ?? '')
    .trim()
    .replace(/\s*\*$/, '')
    .trim();
}

function cellStr(row: (string | number)[], idx: number): string {
  if (idx < 0 || idx >= row.length) return '';
  return String(row[idx] ?? '').trim();
}

function parseOptionalNumber(raw: string): { valid: boolean; value: number | null } {
  const cleaned = raw.replace(/,/g, '').trim();
  if (!cleaned || cleaned === '-') return { valid: true, value: null };
  const n = Number(cleaned);
  if (!Number.isFinite(n)) return { valid: false, value: null };
  return { valid: true, value: n };
}

function validateThaiBeDateRange(raw: string): {
  isoDate: string | null;
  error?: string;
} {
  const res = parseThaiDateToISO(raw);
  if (!res.isoDate) {
    return { isoDate: null, error: res.warning ?? `รูปแบบวันที่ไม่ถูกต้อง "${raw}" (ต้องเป็น dd/mm/yyyy พ.ศ.)` };
  }
  const be = res.beYear ?? 0;
  if (be < 2560 || be > 2580) {
    return { isoDate: null, error: `ปี พ.ศ. "${be}" นอกช่วงที่อนุญาต (2560–2580)` };
  }
  return { isoDate: res.isoDate };
}

function formatDateTimeRangeCheck(dateRaw: string, timeRaw: string): {
  isoDateTime: string | null;
  error?: string;
} {
  const dCheck = validateThaiBeDateRange(dateRaw);
  if (!dCheck.isoDate) return { isoDateTime: null, error: dCheck.error };
  const normalizedTime = timeRaw ? timeRaw.replace(':', '.') : '00.00';
  const dt = parseThaiDateTimeToISO(`${dateRaw} ${normalizedTime}`);
  if (!dt.isoDateTime) {
    return { isoDateTime: null, error: dt.warning ?? `รูปแบบเวลาไม่ถูกต้อง "${timeRaw}"` };
  }
  return { isoDateTime: dt.isoDateTime };
}

function inferMachineGroup(code: string, groupRaw: string): MachineGroup {
  const up = (groupRaw || code).toUpperCase().trim();
  if (up.startsWith('IP')) return 'IP';
  if (up.startsWith('IO') || up.startsWith('I0')) return 'IO';
  if (up.startsWith('AB')) return 'AB';
  if (up.startsWith('IB')) return 'IB';
  if (up.startsWith('TF') || up.includes('แก้ว')) return 'TF';
  return 'B';
}

function isRowSkippable(row: (string | number)[]): boolean {
  const firstNonEmpty = row.find((c) => String(c ?? '').trim() !== '');
  if (firstNonEmpty === undefined) return true;
  const firstCell = String(row[0] ?? '').trim();
  if (firstCell.startsWith('ตัวอย่าง')) return true;
  return false;
}

function buildColumnMap(headerRow: (string | number)[], expectedHeaders: string[]): Record<string, number> {
  const map: Record<string, number> = {};
  const normalizedIncoming = headerRow.map(normalizeHeader);
  expectedHeaders.forEach((exp, fallbackIdx) => {
    const cleanExp = normalizeHeader(exp);
    const foundIdx = normalizedIncoming.indexOf(cleanExp);
    map[cleanExp] = foundIdx >= 0 ? foundIdx : fallbackIdx;
  });
  return map;
}

function emptyResult<T>(sheet: MasterSheetName): ParsedSheetResult<T> {
  return {
    sheet,
    totalDataRows: 0,
    newCount: 0,
    updateCount: 0,
    errorCount: 0,
    validRows: [],
    errors: [],
  };
}

const SHEET_ALIASES: Record<string, MasterSheetName> = {
  '01_สินค้า': '01_สินค้า',
  สินค้า: '01_สินค้า',
  products: '01_สินค้า',
  product: '01_สินค้า',
  '02_วัตถุดิบ': '02_วัตถุดิบ',
  วัตถุดิบ: '02_วัตถุดิบ',
  raw_materials: '02_วัตถุดิบ',
  rawmaterials: '02_วัตถุดิบ',
  '03_แม่พิมพ์': '03_แม่พิมพ์',
  แม่พิมพ์: '03_แม่พิมพ์',
  molds: '03_แม่พิมพ์',
  mold: '03_แม่พิมพ์',
  '04_เครื่องจักร': '04_เครื่องจักร',
  เครื่องจักร: '04_เครื่องจักร',
  machines: '04_เครื่องจักร',
  machine: '04_เครื่องจักร',
  '05_สูตรbom': '05_สูตรBOM',
  สูตรbom: '05_สูตรBOM',
  bom: '05_สูตรBOM',
  '06_สูตรเม็ด': '06_สูตรเม็ด',
  สูตรเม็ด: '06_สูตรเม็ด',
  resin_formulas: '06_สูตรเม็ด',
  '07_สต๊อกยกมา': '07_สต๊อกยกมา',
  stock_movements: '07_สต๊อกยกมา',
  '08_สต๊อกวัตถุดิบยกมา': '08_สต๊อกวัตถุดิบยกมา',
  '09_ใบสั่งผลิต': '09_ใบสั่งผลิต',
  production_orders: '09_ใบสั่งผลิต',
  '10_ยอดผลิตรายวัน': '10_ยอดผลิตรายวัน',
  daily_productions: '10_ยอดผลิตรายวัน',
  '11_สี': '11_สี',
  colors: '11_สี',
  '12_คลัง': '12_คลัง',
  warehouses: '12_คลัง',
  '13_โหมดเดินเครื่อง': '13_โหมดเดินเครื่อง',
  run_modes: '13_โหมดเดินเครื่อง',
  '14_วันหยุด': '14_วันหยุด',
  factory_holidays: '14_วันหยุด',
  '15_พนักงาน': '15_พนักงาน',
  พนักงาน: '15_พนักงาน',
  workforce: '15_พนักงาน',
  staff: '15_พนักงาน',
};

export function normalizeMasterSheetMap(
  rawSheets: Record<string, (string | number)[][]>
): Record<string, (string | number)[][]> {
  const out: Record<string, (string | number)[][]> = {};
  for (const [key, rows] of Object.entries(rawSheets)) {
    const cleanKey = key.trim().toLowerCase();
    const mapped = SHEET_ALIASES[cleanKey] ?? SHEET_ALIASES[key.trim()];
    if (mapped) {
      out[mapped] = rows;
    } else {
      out[key] = rows;
    }
  }
  return out;
}

export function isMasterWorkbookSheets(sheetNames: string[]): boolean {
  const normalized = sheetNames.map((s) => {
    const k = s.trim().toLowerCase();
    return SHEET_ALIASES[k] ?? SHEET_ALIASES[s.trim()] ?? s.trim();
  });
  const set = new Set(normalized);
  return (
    set.has('01_สินค้า') ||
    set.has('02_วัตถุดิบ') ||
    set.has('03_แม่พิมพ์') ||
    set.has('04_เครื่องจักร') ||
    set.has('05_สูตรBOM') ||
    set.has('15_พนักงาน') ||
    set.has('09_ใบสั่งผลิต')
  );
}

/**
 * Pure parser & validator across KPAC Master Data Excel sheets (6-sheet or 15-sheet).
 */
export function parseAndValidateMasterWorkbook(
  rawSheets: Record<string, (string | number)[][]>,
  existing: ExistingMasterContext,
  modes: Partial<Record<MasterSheetName, SheetImportMode>> = {}
): MasterWorkbookValidationResult {
  const sheets = normalizeMasterSheetMap(rawSheets);
  const now = new Date().toISOString();
  const sheetsPresent = MASTER_SHEET_DEPENDENCY_ORDER.filter((s) => Boolean(sheets[s]?.length));
  const modeOf = (s: MasterSheetName): SheetImportMode => modes[s] ?? 'UPSERT';

  const allErrors: SheetValidationError[] = [];
  const pushErr = <T>(
    res: ParsedSheetResult<T>,
    rowNum: number,
    column: string,
    message: string,
    rawRow: (string | number)[]
  ) => {
    const err: SheetValidationError = {
      sheet: res.sheet,
      row: rowNum,
      column,
      message: `${res.sheet} แถว ${rowNum} (${column}): ${message}`,
      rawRow,
    };
    res.errors.push(err);
    allErrors.push(err);
  };

  // --- 12_คลัง ---
  const warehousesRes = emptyResult<Warehouse>('12_คลัง');
  const existingWhByCode = new Map(existing.warehouses.filter((w) => !w.isDeleted).map((w) => [w.code, w]));
  if (sheets['12_คลัง']?.length) {
    const rows = sheets['12_คลัง'];
    const col = buildColumnMap(rows[0], MASTER_SHEET_HEADERS['12_คลัง']);
    const seen = new Map<string, number>();
    for (let i = 1; i < rows.length; i++) {
      const r = rows[i];
      if (isRowSkippable(r)) continue;
      warehousesRes.totalDataRows++;
      const rowNum = i + 1;
      const code = cellStr(r, col['ชื่อคลัง']);
      const name = cellStr(r, col['ชื่อในรายงานบัญชี']);
      const note = cellStr(r, col['หมายเหตุ']);
      let hasErr = false;
      if (!code) { pushErr(warehousesRes, rowNum, 'ชื่อคลัง', 'ห้ามเว้นว่าง', r); hasErr = true; }
      if (!name) { pushErr(warehousesRes, rowNum, 'ชื่อในรายงานบัญชี', 'ห้ามเว้นว่าง', r); hasErr = true; }
      if (code && seen.has(code)) {
        pushErr(warehousesRes, rowNum, 'ชื่อคลัง', `ชื่อคลังซ้ำกับแถว ${seen.get(code)}`, r);
        hasErr = true;
      }
      if (hasErr) continue;
      seen.set(code, rowNum);
      const prev = modeOf('12_คลัง') === 'REPLACE' ? undefined : existingWhByCode.get(code);
      if (prev) warehousesRes.updateCount++;
      else warehousesRes.newCount++;
      warehousesRes.validRows.push({
        id: prev?.id ?? (code === 'รง.เก่า' ? 'wh-old' : code === 'รง.ใหม่' ? 'wh-new' : `wh-${code}`),
        code,
        name,
        shortName: code,
        note,
        isActive: true,
        isDeleted: false,
        createdAt: prev?.createdAt ?? now,
        updatedAt: now,
      });
    }
    warehousesRes.errorCount = warehousesRes.errors.length;
  }

  // Known warehouse codes (support both code "รง.เก่า" and name "โรงเก่า")
  const activeWhList =
    modeOf('12_คลัง') === 'REPLACE' && warehousesRes.validRows.length > 0
      ? warehousesRes.validRows
      : [
          ...existing.warehouses.filter((w) => !w.isDeleted),
          ...warehousesRes.validRows,
        ];
  const validWarehouseLookup = new Map<string, Warehouse>();
  for (const w of activeWhList) {
    validWarehouseLookup.set(w.code, w);
    validWarehouseLookup.set(w.name, w);
    validWarehouseLookup.set(w.shortName, w);
    if (w.code === 'รง.เก่า' || w.name.includes('โรงเก่า')) validWarehouseLookup.set('โรงเก่า', w);
    if (w.code === 'รง.ใหม่' || w.name.includes('โรงใหม่')) validWarehouseLookup.set('โรงใหม่', w);
  }

  // --- 02_วัตถุดิบ ---
  const rawMatRes = emptyResult<RawMaterial>('02_วัตถุดิบ');
  const existingRmByCode = new Map(existing.rawMaterials.filter((m) => !m.isDeleted).map((m) => [m.code, m]));
  if (sheets['02_วัตถุดิบ']?.length) {
    const rows = sheets['02_วัตถุดิบ'];
    const col = buildColumnMap(rows[0], MASTER_SHEET_HEADERS['02_วัตถุดิบ']);
    const seen = new Map<string, number>();
    for (let i = 1; i < rows.length; i++) {
      const r = rows[i];
      if (isRowSkippable(r)) continue;
      rawMatRes.totalDataRows++;
      const rowNum = i + 1;
      const code = cellStr(r, col['รหัสวัตถุดิบ']);
      const name = cellStr(r, col['ชื่อวัตถุดิบ']);
      const category = cellStr(r, col['ประเภท']);
      const unit = cellStr(r, col['หน่วยนับ']) || 'กก.';
      const minRaw = cellStr(r, col['สต๊อกขั้นต่ำ']);
      const supplier = cellStr(r, col['ผู้จำหน่าย']);
      const note = cellStr(r, col['หมายเหตุ']);

      let hasErr = false;
      if (!code) { pushErr(rawMatRes, rowNum, 'รหัสวัตถุดิบ', 'ห้ามเว้นว่าง', r); hasErr = true; }
      if (!name) { pushErr(rawMatRes, rowNum, 'ชื่อวัตถุดิบ', 'ห้ามเว้นว่าง', r); hasErr = true; }
      if (!category) { pushErr(rawMatRes, rowNum, 'ประเภท', 'ห้ามเว้นว่าง', r); hasErr = true; }
      if (code && seen.has(code)) {
        pushErr(rawMatRes, rowNum, 'รหัสวัตถุดิบ', `รหัสวัตถุดิบซ้ำกับแถว ${seen.get(code)}`, r);
        hasErr = true;
      }
      const minNum = parseOptionalNumber(minRaw);
      if (!minNum.valid || (minNum.value !== null && minNum.value < 0)) {
        pushErr(rawMatRes, rowNum, 'สต๊อกขั้นต่ำ', 'ต้องเป็นตัวเลขที่ไม่ติดลบ', r);
        hasErr = true;
      }
      if (hasErr) continue;
      seen.set(code, rowNum);
      const prev = modeOf('02_วัตถุดิบ') === 'REPLACE' ? undefined : existingRmByCode.get(code);
      if (prev) rawMatRes.updateCount++;
      else rawMatRes.newCount++;
      rawMatRes.validRows.push({
        id: prev?.id ?? `rm-${code}`,
        code,
        name,
        category,
        unit,
        minStock: minNum.value ?? 0,
        supplier,
        note,
        isActive: true,
        isDeleted: false,
        createdAt: prev?.createdAt ?? now,
        updatedAt: now,
      });
    }
    rawMatRes.errorCount = rawMatRes.errors.length;
  }

  const knownMaterialCodes = new Set<string>([
    ...(modeOf('02_วัตถุดิบ') === 'REPLACE'
      ? []
      : existing.rawMaterials.filter((m) => !m.isDeleted).map((m) => m.code)),
    ...rawMatRes.validRows.map((m) => m.code),
  ]);

  // --- 11_สี ---
  const colorsRes = emptyResult<ColorMaster>('11_สี');
  const existingColorByName = new Map(existing.colors.filter((c) => !c.isDeleted).map((c) => [c.name, c]));
  if (sheets['11_สี']?.length) {
    const rows = sheets['11_สี'];
    const col = buildColumnMap(rows[0], MASTER_SHEET_HEADERS['11_สี']);
    const seen = new Map<string, number>();
    for (let i = 1; i < rows.length; i++) {
      const r = rows[i];
      if (isRowSkippable(r)) continue;
      colorsRes.totalDataRows++;
      const rowNum = i + 1;
      const name = cellStr(r, col['ชื่อสี']);
      const hex = cellStr(r, col['รหัสสี (hex) สำหรับแสดงในแผน']) || '#475569';
      const mb = cellStr(r, col['แม่สีที่ใช้ (รหัสวัตถุดิบ)']);
      let hasErr = false;
      if (!name) { pushErr(colorsRes, rowNum, 'ชื่อสี', 'ห้ามเว้นว่าง', r); hasErr = true; }
      if (name && seen.has(name)) {
        pushErr(colorsRes, rowNum, 'ชื่อสี', `ชื่อสีซ้ำกับแถว ${seen.get(name)}`, r);
        hasErr = true;
      }
      if (mb && knownMaterialCodes.size > 0 && !knownMaterialCodes.has(mb)) {
        pushErr(colorsRes, rowNum, 'แม่สีที่ใช้ (รหัสวัตถุดิบ)', `ไม่พบรหัสวัตถุดิบ "${mb}" ในชีต 02_วัตถุดิบ`, r);
        hasErr = true;
      }
      if (hasErr) continue;
      seen.set(name, rowNum);
      const prev = modeOf('11_สี') === 'REPLACE' ? undefined : existingColorByName.get(name);
      if (prev) colorsRes.updateCount++;
      else colorsRes.newCount++;
      colorsRes.validRows.push({
        id: prev?.id ?? `col-${name}`,
        name,
        hex,
        masterbatchCode: mb,
        isDeleted: false,
        createdAt: prev?.createdAt ?? now,
        updatedAt: now,
      });
    }
    colorsRes.errorCount = colorsRes.errors.length;
  }

  // --- 13_โหมดเดินเครื่อง ---
  const runModesRes = emptyResult<RunMode>('13_โหมดเดินเครื่อง');
  const existingModeByName = new Map(existing.runModes.filter((m) => !m.isDeleted).map((m) => [m.name, m]));
  if (sheets['13_โหมดเดินเครื่อง']?.length) {
    const rows = sheets['13_โหมดเดินเครื่อง'];
    const col = buildColumnMap(rows[0], MASTER_SHEET_HEADERS['13_โหมดเดินเครื่อง']);
    const seen = new Map<string, number>();
    for (let i = 1; i < rows.length; i++) {
      const r = rows[i];
      if (isRowSkippable(r)) continue;
      runModesRes.totalDataRows++;
      const rowNum = i + 1;
      const name = cellStr(r, col['ชื่อโหมด']);
      const hrsRaw = cellStr(r, col['ชม.เดินเครื่องต่อกะ']);
      const note = cellStr(r, col['หมายเหตุ']);
      let hasErr = false;
      if (!name) { pushErr(runModesRes, rowNum, 'ชื่อโหมด', 'ห้ามเว้นว่าง', r); hasErr = true; }
      if (name && seen.has(name)) {
        pushErr(runModesRes, rowNum, 'ชื่อโหมด', `ชื่อโหมดซ้ำกับแถว ${seen.get(name)}`, r);
        hasErr = true;
      }
      const hrs = parseOptionalNumber(hrsRaw);
      if (!hrsRaw || !hrs.valid || hrs.value === null || hrs.value <= 0 || hrs.value > 24) {
        pushErr(runModesRes, rowNum, 'ชม.เดินเครื่องต่อกะ', 'ต้องเป็นตัวเลขระหว่าง 1 ถึง 24', r);
        hasErr = true;
      }
      if (hasErr) continue;
      seen.set(name, rowNum);
      const prev = modeOf('13_โหมดเดินเครื่อง') === 'REPLACE' ? undefined : existingModeByName.get(name);
      if (prev) runModesRes.updateCount++;
      else runModesRes.newCount++;
      runModesRes.validRows.push({
        id: prev?.id ?? `mode-${name}`,
        name,
        hoursPerShift: hrs.value!,
        note,
        isDeleted: false,
        createdAt: prev?.createdAt ?? now,
        updatedAt: now,
      });
    }
    runModesRes.errorCount = runModesRes.errors.length;
  }

  // --- 14_วันหยุด ---
  const holidaysRes = emptyResult<FactoryHoliday>('14_วันหยุด');
  const existingHolByDate = new Map(existing.holidays.filter((h) => !h.isDeleted).map((h) => [h.date, h]));
  if (sheets['14_วันหยุด']?.length) {
    const rows = sheets['14_วันหยุด'];
    const col = buildColumnMap(rows[0], MASTER_SHEET_HEADERS['14_วันหยุด']);
    const seen = new Map<string, number>();
    for (let i = 1; i < rows.length; i++) {
      const r = rows[i];
      if (isRowSkippable(r)) continue;
      holidaysRes.totalDataRows++;
      const rowNum = i + 1;
      const dateRaw = cellStr(r, col['วันที่']);
      const name = cellStr(r, col['ชื่อวันหยุด']);
      const impact = cellStr(r, col['ผลต่อการผลิต']);
      let hasErr = false;
      const d = validateThaiBeDateRange(dateRaw);
      if (!dateRaw || !d.isoDate) {
        pushErr(holidaysRes, rowNum, 'วันที่', d.error ?? 'ห้ามเว้นว่าง', r);
        hasErr = true;
      }
      if (!name) { pushErr(holidaysRes, rowNum, 'ชื่อวันหยุด', 'ห้ามเว้นว่าง', r); hasErr = true; }
      if (d.isoDate && seen.has(d.isoDate)) {
        pushErr(holidaysRes, rowNum, 'วันที่', `วันที่ซ้ำกับแถว ${seen.get(d.isoDate)}`, r);
        hasErr = true;
      }
      if (hasErr) continue;
      seen.set(d.isoDate!, rowNum);
      const prev = modeOf('14_วันหยุด') === 'REPLACE' ? undefined : existingHolByDate.get(d.isoDate!);
      if (prev) holidaysRes.updateCount++;
      else holidaysRes.newCount++;
      holidaysRes.validRows.push({
        id: prev?.id ?? `hol-${d.isoDate}`,
        date: d.isoDate!,
        name,
        productionImpact: impact || 'หยุดเดินเครื่อง',
        isDeleted: false,
        createdAt: prev?.createdAt ?? now,
        updatedAt: now,
      });
    }
    holidaysRes.errorCount = holidaysRes.errors.length;
  }

  // --- 01_สินค้า ---
  const productsRes = emptyResult<Product>('01_สินค้า');
  const existingProdByCode = new Map(existing.products.filter((p) => !p.isDeleted).map((p) => [p.code, p]));
  if (sheets['01_สินค้า']?.length) {
    const rows = sheets['01_สินค้า'];
    const col = buildColumnMap(rows[0], MASTER_SHEET_HEADERS['01_สินค้า']);
    const seen = new Map<string, number>();
    for (let i = 1; i < rows.length; i++) {
      const r = rows[i];
      if (isRowSkippable(r)) continue;
      productsRes.totalDataRows++;
      const rowNum = i + 1;
      const code = cellStr(r, col['รหัสสินค้า']);
      const name = cellStr(r, col['ชื่อสินค้า']);
      const typeRaw = cellStr(r, col['ประเภท']).toUpperCase() as ProductType;
      const category = cellStr(r, col['หมวด']) || 'ทั่วไป';
      const unit = cellStr(r, col['หน่วยนับ']) || 'ชิ้น';
      const mlRaw = cellStr(r, col['ความจุ ML']);
      const wtRaw = cellStr(r, col['น้ำหนัก (g)']);
      const packRaw = cellStr(r, col['จำนวน/แพ็ค']);
      const pairedWith = cellStr(r, col['ใช้คู่กับ']);
      const preformCode = cellStr(r, col['พรีฟอร์มที่ใช้ (ตามไฟล์เดิม)']);
      const cavities = cellStr(r, col['Cavity']);
      const ctRaw = cellStr(r, col['Cycle Time (วินาที)']);
      const cap20Raw = cellStr(r, col['แคป/วัน 20 ชม.']);
      const tis = cellStr(r, col['มอก.']);
      const minRaw = cellStr(r, col['สต๊อกขั้นต่ำ (Min)']);
      const activeRaw = (cellStr(r, col['ใช้งาน (Y/N)']) || 'Y').toUpperCase();

      let hasErr = false;
      if (!code) { pushErr(productsRes, rowNum, 'รหัสสินค้า', 'ห้ามเว้นว่าง', r); hasErr = true; }
      if (!name) { pushErr(productsRes, rowNum, 'ชื่อสินค้า', 'ห้ามเว้นว่าง', r); hasErr = true; }
      if (!ALLOWED_PRODUCT_TYPES.has(typeRaw)) {
        pushErr(
          productsRes,
          rowNum,
          'ประเภท',
          `ค่า "${typeRaw || '(ว่าง)'}" ไม่ถูกต้อง (ต้องเป็น PREFORM, BOTTLE, CAP, CUP, SET หรือ OTHER)`,
          r
        );
        hasErr = true;
      }
      if (activeRaw !== 'Y' && activeRaw !== 'N') {
        pushErr(productsRes, rowNum, 'ใช้งาน (Y/N)', `ค่า "${activeRaw}" ไม่ถูกต้อง (ต้องเป็น Y หรือ N)`, r);
        hasErr = true;
      }
      if (code && seen.has(code)) {
        pushErr(productsRes, rowNum, 'รหัสสินค้า', `รหัสสินค้าซ้ำกับแถว ${seen.get(code)}`, r);
        hasErr = true;
      }

      const ml = parseOptionalNumber(mlRaw);
      const wt = parseOptionalNumber(wtRaw);
      const pack = parseOptionalNumber(packRaw);
      const ct = parseOptionalNumber(ctRaw);
      const cap20 = parseOptionalNumber(cap20Raw);
      const minStock = parseOptionalNumber(minRaw);

      for (const [label, parsed] of [
        ['ความจุ ML', ml],
        ['น้ำหนัก (g)', wt],
        ['จำนวน/แพ็ค', pack],
        ['Cycle Time (วินาที)', ct],
        ['แคป/วัน 20 ชม.', cap20],
        ['สต๊อกขั้นต่ำ (Min)', minStock],
      ] as const) {
        if (!parsed.valid || (parsed.value !== null && parsed.value < 0)) {
          pushErr(productsRes, rowNum, label, 'ต้องเป็นตัวเลขที่ไม่ติดลบ', r);
          hasErr = true;
        }
      }

      if (hasErr) continue;
      seen.set(code, rowNum);
      const prev = modeOf('01_สินค้า') === 'REPLACE' ? undefined : existingProdByCode.get(code);
      if (prev) productsRes.updateCount++;
      else productsRes.newCount++;

      const capPerDay20h = cap20.value;
      const capPerShift = capPerDay20h ? Math.round((capPerDay20h / 20) * 12) : prev?.capPerShift ?? null;

      productsRes.validRows.push({
        id: prev?.id ?? `prod-${code}`,
        code,
        name,
        category,
        type: typeRaw,
        unit,
        packQty: pack.value,
        volumeMl: ml.value,
        weightG: wt.value,
        moldCode: prev?.moldCode ?? code,
        cavities,
        cycleTimeSec: ct.value,
        capPerShift,
        capPerDay20h,
        preformCode,
        pairedWith,
        color: prev?.color ?? '',
        tisStandard: tis,
        standardNote: prev?.standardNote ?? '',
        minStock: minStock.value ?? 0,
        isActive: activeRaw === 'Y',
        isDeleted: false,
        createdAt: prev?.createdAt ?? now,
        updatedAt: now,
      });
    }
    productsRes.errorCount = productsRes.errors.length;
  }

  const knownProductCodes = new Set<string>([
    ...(modeOf('01_สินค้า') === 'REPLACE'
      ? []
      : existing.products.filter((p) => !p.isDeleted).map((p) => p.code)),
    ...productsRes.validRows.map((p) => p.code),
  ]);

  // --- 04_เครื่องจักร ---
  const machinesRes = emptyResult<Machine>('04_เครื่องจักร');
  const existingMachineByCode = new Map(existing.machines.filter((m) => !m.isDeleted).map((m) => [m.code, m]));
  if (sheets['04_เครื่องจักร']?.length) {
    const rows = sheets['04_เครื่องจักร'];
    const col = buildColumnMap(rows[0], MASTER_SHEET_HEADERS['04_เครื่องจักร']);
    const seen = new Map<string, number>();
    for (let i = 1; i < rows.length; i++) {
      const r = rows[i];
      if (isRowSkippable(r)) continue;
      machinesRes.totalDataRows++;
      const rowNum = i + 1;
      const code = cellStr(r, col['รหัสเครื่อง']);
      const groupRaw = cellStr(r, col['กลุ่มเครื่อง']);
      const kindRaw = cellStr(r, col['ชนิด']) as MachineKind;
      const mainWork = cellStr(r, col['งานหลัก']);
      const tonnage = cellStr(r, col['ขนาดตัน (T)']);
      const shiftHrsRaw = cellStr(r, col['ชม.เดินเครื่อง/กะ ปกติ']) || '12';
      const statusRaw = cellStr(r, col['สถานะ']) || 'ใช้งาน';
      const note = cellStr(r, col['หมายเหตุ']);

      let hasErr = false;
      if (!code) { pushErr(machinesRes, rowNum, 'รหัสเครื่อง', 'ห้ามเว้นว่าง', r); hasErr = true; }
      if (!groupRaw) { pushErr(machinesRes, rowNum, 'กลุ่มเครื่อง', 'ห้ามเว้นว่าง', r); hasErr = true; }
      if (!ALLOWED_MACHINE_KINDS.has(kindRaw)) {
        pushErr(machinesRes, rowNum, 'ชนิด', `ค่า "${kindRaw || '(ว่าง)'}" ไม่ถูกต้อง (ต้องเป็น ฉีด, เป่า หรือ แก้ว)`, r);
        hasErr = true;
      }
      const mappedStatus = ALLOWED_MACHINE_STATUSES[statusRaw];
      if (!mappedStatus) {
        pushErr(machinesRes, rowNum, 'สถานะ', `ค่า "${statusRaw}" ไม่ถูกต้อง (ต้องเป็น ใช้งาน, ซ่อม หรือ ปิด)`, r);
        hasErr = true;
      }
      const hrs = parseOptionalNumber(shiftHrsRaw);
      if (!hrs.valid || hrs.value === null || hrs.value <= 0 || hrs.value > 24) {
        pushErr(machinesRes, rowNum, 'ชม.เดินเครื่อง/กะ ปกติ', 'ต้องเป็นตัวเลขระหว่าง 1 ถึง 24', r);
        hasErr = true;
      }
      if (code && seen.has(code)) {
        pushErr(machinesRes, rowNum, 'รหัสเครื่อง', `รหัสเครื่องซ้ำกับแถว ${seen.get(code)}`, r);
        hasErr = true;
      }
      if (hasErr) continue;
      seen.set(code, rowNum);
      const prev = modeOf('04_เครื่องจักร') === 'REPLACE' ? undefined : existingMachineByCode.get(code);
      if (prev) machinesRes.updateCount++;
      else machinesRes.newCount++;

      machinesRes.validRows.push({
        id: prev?.id ?? `m-${code.replace(/\s+/g, '_')}`,
        code,
        name: prev?.name ?? `เครื่อง ${code}`,
        group: inferMachineGroup(code, groupRaw),
        machineKind: kindRaw,
        mainWork,
        tonnage,
        status: mappedStatus,
        shiftHours: hrs.value!,
        note,
        isDeleted: false,
        createdAt: prev?.createdAt ?? now,
        updatedAt: now,
      });
    }
    machinesRes.errorCount = machinesRes.errors.length;
  }

  const knownMachineCodes = new Set<string>([
    ...(modeOf('04_เครื่องจักร') === 'REPLACE'
      ? []
      : existing.machines.filter((m) => !m.isDeleted).map((m) => m.code)),
    ...machinesRes.validRows.map((m) => m.code),
  ]);

  // --- 03_แม่พิมพ์ ---
  const moldsRes = emptyResult<Mold>('03_แม่พิมพ์');
  const existingMoldByCode = new Map(existing.molds.filter((m) => !m.isDeleted).map((m) => [m.code, m]));
  if (sheets['03_แม่พิมพ์']?.length) {
    const rows = sheets['03_แม่พิมพ์'];
    const col = buildColumnMap(rows[0], MASTER_SHEET_HEADERS['03_แม่พิมพ์']);
    const seen = new Map<string, number>();
    for (let i = 1; i < rows.length; i++) {
      const r = rows[i];
      if (isRowSkippable(r)) continue;
      moldsRes.totalDataRows++;
      const rowNum = i + 1;
      const code = cellStr(r, col['รหัสแม่พิมพ์']);
      const productOrGroup = cellStr(r, col['ผลิตสินค้า/กลุ่ม']);
      const kindRaw = cellStr(r, col['ชนิดเครื่อง']) as MachineKind;
      const compatRaw = cellStr(r, col['เครื่องที่ใช้ได้']);
      const capRaw = cellStr(r, col['Cap ต่อกะ (ล่าสุด)']);
      const totCavRaw = cellStr(r, col['Cavity ทั้งหมด']);
      const actCavRaw = cellStr(r, col['Cavity ที่ใช้งาน']);
      const ctRaw = cellStr(r, col['Cycle Time (วินาที)']);
      const statusRaw = (cellStr(r, col['สถานะ']) || 'ใช้งาน') as MoldStatus;
      const note = cellStr(r, col['หมายเหตุ']);

      let hasErr = false;
      if (!code) { pushErr(moldsRes, rowNum, 'รหัสแม่พิมพ์', 'ห้ามเว้นว่าง', r); hasErr = true; }
      if (!productOrGroup) { pushErr(moldsRes, rowNum, 'ผลิตสินค้า/กลุ่ม', 'ห้ามเว้นว่าง', r); hasErr = true; }
      if (!ALLOWED_MACHINE_KINDS.has(kindRaw)) {
        pushErr(moldsRes, rowNum, 'ชนิดเครื่อง', `ค่า "${kindRaw || '(ว่าง)'}" ไม่ถูกต้อง (ต้องเป็น ฉีด, เป่า หรือ แก้ว)`, r);
        hasErr = true;
      }
      if (!ALLOWED_MOLD_STATUSES.has(statusRaw)) {
        pushErr(moldsRes, rowNum, 'สถานะ', `ค่า "${statusRaw}" ไม่ถูกต้อง (ต้องเป็น ใช้งาน, ซ่อม หรือ เลิกใช้)`, r);
        hasErr = true;
      }
      if (code && seen.has(code)) {
        pushErr(moldsRes, rowNum, 'รหัสแม่พิมพ์', `รหัสแม่พิมพ์ซ้ำกับแถว ${seen.get(code)}`, r);
        hasErr = true;
      }

      const compatList = compatRaw
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      if (knownMachineCodes.size > 0) {
        const missingMachines = compatList.filter((mc) => !knownMachineCodes.has(mc));
        if (missingMachines.length > 0) {
          pushErr(
            moldsRes,
            rowNum,
            'เครื่องที่ใช้ได้',
            `ไม่พบรหัสเครื่องจักร "${missingMachines.join(', ')}" ในชีต 04_เครื่องจักร`,
            r
          );
          hasErr = true;
        }
      }

      const cap = parseOptionalNumber(capRaw);
      const totCav = parseOptionalNumber(totCavRaw);
      const actCav = parseOptionalNumber(actCavRaw);
      const ct = parseOptionalNumber(ctRaw);
      for (const [label, parsed] of [
        ['Cap ต่อกะ (ล่าสุด)', cap],
        ['Cavity ทั้งหมด', totCav],
        ['Cavity ที่ใช้งาน', actCav],
        ['Cycle Time (วินาที)', ct],
      ] as const) {
        if (!parsed.valid || (parsed.value !== null && parsed.value < 0)) {
          pushErr(moldsRes, rowNum, label, 'ต้องเป็นตัวเลขที่ไม่ติดลบ', r);
          hasErr = true;
        }
      }

      if (hasErr) continue;
      seen.set(code, rowNum);
      const prev = modeOf('03_แม่พิมพ์') === 'REPLACE' ? undefined : existingMoldByCode.get(code);
      if (prev) moldsRes.updateCount++;
      else moldsRes.newCount++;

      moldsRes.validRows.push({
        id: prev?.id ?? `mold-${code}`,
        code,
        productOrGroup,
        machineType: kindRaw,
        compatibleMachines: compatList,
        latestCapPerShift: cap.value,
        totalCavities: totCav.value,
        activeCavities: actCav.value,
        cycleTimeSec: ct.value,
        status: statusRaw,
        note,
        isDeleted: false,
        createdAt: prev?.createdAt ?? now,
        updatedAt: now,
      });
    }
    moldsRes.errorCount = moldsRes.errors.length;
  }

  const knownMoldCodes = new Set<string>([
    ...(modeOf('03_แม่พิมพ์') === 'REPLACE'
      ? []
      : existing.molds.filter((m) => !m.isDeleted).map((m) => m.code)),
    ...moldsRes.validRows.map((m) => m.code),
  ]);

  // --- 05_สูตรBOM ---
  const bomRes = emptyResult<BomItem>('05_สูตรBOM');
  const existingBomByKey = new Map(
    existing.bomItems.filter((b) => !b.isDeleted).map((b) => [`${b.productCode}||${b.materialOrPreformCode}`, b])
  );
  if (sheets['05_สูตรBOM']?.length) {
    const rows = sheets['05_สูตรBOM'];
    const col = buildColumnMap(rows[0], MASTER_SHEET_HEADERS['05_สูตรBOM']);
    const seen = new Map<string, number>();
    for (let i = 1; i < rows.length; i++) {
      const r = rows[i];
      if (isRowSkippable(r)) continue;
      bomRes.totalDataRows++;
      const rowNum = i + 1;
      const pCode = cellStr(r, col['รหัสสินค้าที่ผลิต']);
      const pNameRef = cellStr(r, col['ชื่อสินค้า (อ้างอิง)']);
      const matCode = cellStr(r, col['รหัสพรีฟอร์ม/วัตถุดิบที่ใช้']);
      const rawText = cellStr(r, col['ข้อความเดิมในไฟล์']);
      const qtyRaw = cellStr(r, col['จำนวนต่อ 1 หน่วย']);
      const note = cellStr(r, col['หมายเหตุ']);

      let hasErr = false;
      if (!pCode) { pushErr(bomRes, rowNum, 'รหัสสินค้าที่ผลิต', 'ห้ามเว้นว่าง', r); hasErr = true; }
      if (!matCode) { pushErr(bomRes, rowNum, 'รหัสพรีฟอร์ม/วัตถุดิบที่ใช้', 'ห้ามเว้นว่าง', r); hasErr = true; }
      const qty = parseOptionalNumber(qtyRaw);
      if (!qtyRaw || !qty.valid || qty.value === null || qty.value <= 0) {
        pushErr(bomRes, rowNum, 'จำนวนต่อ 1 หน่วย', 'ต้องเป็นตัวเลขมากกว่า 0', r);
        hasErr = true;
      }
      if (pCode && knownProductCodes.size > 0 && !knownProductCodes.has(pCode)) {
        pushErr(bomRes, rowNum, 'รหัสสินค้าที่ผลิต', `ไม่พบรหัสสินค้า "${pCode}" ในชีต 01_สินค้า`, r);
        hasErr = true;
      }
      if (matCode && (knownProductCodes.size > 0 || knownMaterialCodes.size > 0)) {
        if (!knownProductCodes.has(matCode) && !knownMaterialCodes.has(matCode)) {
          pushErr(
            bomRes,
            rowNum,
            'รหัสพรีฟอร์ม/วัตถุดิบที่ใช้',
            `ไม่พบรหัส "${matCode}" ในชีต 01_สินค้า หรือ 02_วัตถุดิบ`,
            r
          );
          hasErr = true;
        }
      }
      const key = `${pCode}||${matCode}`;
      if (pCode && matCode && seen.has(key)) {
        pushErr(bomRes, rowNum, 'รหัสพรีฟอร์ม/วัตถุดิบที่ใช้', `รายการ BOM ซ้ำกับแถว ${seen.get(key)}`, r);
        hasErr = true;
      }
      if (hasErr) continue;
      seen.set(key, rowNum);
      const prev = modeOf('05_สูตรBOM') === 'REPLACE' ? undefined : existingBomByKey.get(key);
      if (prev) bomRes.updateCount++;
      else bomRes.newCount++;

      bomRes.validRows.push({
        id: prev?.id ?? `bom-${pCode}-${matCode}`,
        productCode: pCode,
        productNameRef: pNameRef,
        materialOrPreformCode: matCode,
        rawSourceText: rawText,
        qtyPerUnit: qty.value!,
        note,
        isDeleted: false,
        createdAt: prev?.createdAt ?? now,
        updatedAt: now,
      });
    }
    bomRes.errorCount = bomRes.errors.length;
  }

  // --- 06_สูตรเม็ด ---
  const resinRes = emptyResult<ResinFormula>('06_สูตรเม็ด');
  const existingResinByKey = new Map(
    existing.resinFormulas
      .filter((f) => !f.isDeleted)
      .map((f) => [`${f.productOrPreformCode}||${f.materialCode}||${f.colorName}`, f])
  );
  if (sheets['06_สูตรเม็ด']?.length) {
    const rows = sheets['06_สูตรเม็ด'];
    const col = buildColumnMap(rows[0], MASTER_SHEET_HEADERS['06_สูตรเม็ด']);
    const pendingResin: { rowNum: number; rawRow: (string | number)[]; item: ResinFormula; groupKey: string }[] = [];

    for (let i = 1; i < rows.length; i++) {
      const r = rows[i];
      if (isRowSkippable(r)) continue;
      resinRes.totalDataRows++;
      const rowNum = i + 1;
      const prodCode = cellStr(r, col['รหัสสินค้า/พรีฟอร์มที่ผลิต']);
      const matCode = cellStr(r, col['รหัสวัตถุดิบ']);
      const pctRaw = cellStr(r, col['สัดส่วน %']);
      const colorName = cellStr(r, col['ใช้กับสี']);
      const note = cellStr(r, col['หมายเหตุ']);

      let hasErr = false;
      if (!prodCode) { pushErr(resinRes, rowNum, 'รหัสสินค้า/พรีฟอร์มที่ผลิต', 'ห้ามเว้นว่าง', r); hasErr = true; }
      if (!matCode) { pushErr(resinRes, rowNum, 'รหัสวัตถุดิบ', 'ห้ามเว้นว่าง', r); hasErr = true; }
      const pct = parseOptionalNumber(pctRaw);
      if (!pctRaw || !pct.valid || pct.value === null || pct.value <= 0 || pct.value > 100) {
        pushErr(resinRes, rowNum, 'สัดส่วน %', 'ต้องเป็นตัวเลขระหว่าง 0.01 ถึง 100', r);
        hasErr = true;
      }
      if (prodCode && knownProductCodes.size > 0 && !knownProductCodes.has(prodCode)) {
        pushErr(resinRes, rowNum, 'รหัสสินค้า/พรีฟอร์มที่ผลิต', `ไม่พบรหัส "${prodCode}" ในชีต 01_สินค้า`, r);
        hasErr = true;
      }
      if (matCode && knownMaterialCodes.size > 0 && !knownMaterialCodes.has(matCode)) {
        pushErr(resinRes, rowNum, 'รหัสวัตถุดิบ', `ไม่พบรหัส "${matCode}" ในชีต 02_วัตถุดิบ`, r);
        hasErr = true;
      }
      if (hasErr) continue;

      const key = `${prodCode}||${matCode}||${colorName}`;
      const prev = modeOf('06_สูตรเม็ด') === 'REPLACE' ? undefined : existingResinByKey.get(key);
      pendingResin.push({
        rowNum,
        rawRow: r,
        groupKey: `${prodCode}||${colorName}`,
        item: {
          id: prev?.id ?? `resin-${prodCode}-${matCode}-${colorName || 'STD'}`,
          productOrPreformCode: prodCode,
          materialCode: matCode,
          percent: pct.value!,
          colorName,
          note,
          isDeleted: false,
          createdAt: prev?.createdAt ?? now,
          updatedAt: now,
        },
      });
    }

    // Group sum check = 100%
    const sumByGroup = new Map<string, number>();
    for (const p of pendingResin) {
      sumByGroup.set(p.groupKey, (sumByGroup.get(p.groupKey) ?? 0) + p.item.percent);
    }
    for (const p of pendingResin) {
      const totalPct = Number((sumByGroup.get(p.groupKey) ?? 0).toFixed(2));
      if (Math.abs(totalPct - 100) > 0.05) {
        pushErr(
          resinRes,
          p.rowNum,
          'สัดส่วน %',
          `ผลรวมสัดส่วนเม็ดของ ${p.item.productOrPreformCode}${p.item.colorName ? ` (${p.item.colorName})` : ''} เท่ากับ ${totalPct}% (ต้องรวมเป็น 100%)`,
          p.rawRow
        );
        continue;
      }
      const key = `${p.item.productOrPreformCode}||${p.item.materialCode}||${p.item.colorName}`;
      const prev = modeOf('06_สูตรเม็ด') === 'REPLACE' ? undefined : existingResinByKey.get(key);
      if (prev) resinRes.updateCount++;
      else resinRes.newCount++;
      resinRes.validRows.push(p.item);
    }
    resinRes.errorCount = resinRes.errors.length;
  }

  // --- 07_สต๊อกยกมา ---
  const openingProdRes = emptyResult<StockLedger>('07_สต๊อกยกมา');
  const existingOpenKeys = new Map(
    existing.stockLedger
      .filter((l) => l.txnType === 'OPENING' && l.itemKind !== 'RAW_MATERIAL')
      .map((l) => [l.dedupKey, l])
  );
  if (sheets['07_สต๊อกยกมา']?.length) {
    const rows = sheets['07_สต๊อกยกมา'];
    const col = buildColumnMap(rows[0], MASTER_SHEET_HEADERS['07_สต๊อกยกมา']);
    const seen = new Map<string, number>();
    for (let i = 1; i < rows.length; i++) {
      const r = rows[i];
      if (isRowSkippable(r)) continue;
      openingProdRes.totalDataRows++;
      const rowNum = i + 1;
      const dateRaw = cellStr(r, col['วันที่ยกมา']);
      const prodCode = cellStr(r, col['รหัสสินค้า']);
      const whRaw = cellStr(r, col['คลัง']);
      const qtyRaw = cellStr(r, col['จำนวน']);

      let hasErr = false;
      const d = validateThaiBeDateRange(dateRaw);
      if (!dateRaw || !d.isoDate) {
        pushErr(openingProdRes, rowNum, 'วันที่ยกมา', d.error ?? 'ห้ามเว้นว่าง', r);
        hasErr = true;
      }
      if (!prodCode) {
        pushErr(openingProdRes, rowNum, 'รหัสสินค้า', 'ห้ามเว้นว่าง', r);
        hasErr = true;
      } else if (knownProductCodes.size > 0 && !knownProductCodes.has(prodCode)) {
        pushErr(openingProdRes, rowNum, 'รหัสสินค้า', `ไม่พบรหัสสินค้า "${prodCode}" ในชีต 01_สินค้า`, r);
        hasErr = true;
      }
      const wh = validWarehouseLookup.get(whRaw);
      if (!whRaw) {
        pushErr(openingProdRes, rowNum, 'คลัง', 'ห้ามเว้นว่าง', r);
        hasErr = true;
      } else if (!wh) {
        pushErr(openingProdRes, rowNum, 'คลัง', `ไม่พบคลัง "${whRaw}" ในชีต 12_คลัง`, r);
        hasErr = true;
      }
      const qty = parseOptionalNumber(qtyRaw);
      if (!qtyRaw || !qty.valid || qty.value === null || qty.value < 0) {
        pushErr(openingProdRes, rowNum, 'จำนวน', 'ต้องเป็นตัวเลขที่ไม่ติดลบ', r);
        hasErr = true;
      }

      if (hasErr) continue;
      const dedupKey = `OPEN-PROD-${d.isoDate}|prod-${prodCode}|${wh!.id}`;
      if (seen.has(dedupKey)) {
        pushErr(openingProdRes, rowNum, 'รหัสสินค้า', `ยอดยกมาซ้ำกับแถว ${seen.get(dedupKey)} (วันที่+สินค้า+คลังเดียวกัน)`, r);
        continue;
      }
      seen.set(dedupKey, rowNum);

      const prev = modeOf('07_สต๊อกยกมา') === 'REPLACE' ? undefined : existingOpenKeys.get(dedupKey);
      if (prev) openingProdRes.updateCount++;
      else openingProdRes.newCount++;

      openingProdRes.validRows.push({
        id: prev?.id ?? `open-prod-${d.isoDate}-${prodCode}-${wh!.id}`,
        date: d.isoDate!,
        itemKind: 'PRODUCT',
        productId: `prod-${prodCode}`,
        productCode: prodCode,
        warehouseId: wh!.id,
        txnType: 'OPENING',
        qty: qty.value!,
        refDocNo: `OPEN-${d.isoDate}`,
        refJobNo: '',
        remark: 'ยอดยกมาจากแบบฟอร์ม Master Data',
        source: 'IMPORT_MASTER',
        importBatchId: '',
        dedupKey,
        createdAt: prev?.createdAt ?? now,
        updatedAt: now,
      });
    }
    openingProdRes.errorCount = openingProdRes.errors.length;
  }

  // --- 08_สต๊อกวัตถุดิบยกมา ---
  const openingMatRes = emptyResult<StockLedger>('08_สต๊อกวัตถุดิบยกมา');
  const existingOpenMatKeys = new Map(
    existing.stockLedger
      .filter((l) => l.txnType === 'OPENING' && l.itemKind === 'RAW_MATERIAL')
      .map((l) => [l.dedupKey, l])
  );
  if (sheets['08_สต๊อกวัตถุดิบยกมา']?.length) {
    const rows = sheets['08_สต๊อกวัตถุดิบยกมา'];
    const col = buildColumnMap(rows[0], MASTER_SHEET_HEADERS['08_สต๊อกวัตถุดิบยกมา']);
    const seen = new Map<string, number>();
    for (let i = 1; i < rows.length; i++) {
      const r = rows[i];
      if (isRowSkippable(r)) continue;
      openingMatRes.totalDataRows++;
      const rowNum = i + 1;
      const dateRaw = cellStr(r, col['วันที่ยกมา']);
      const matCode = cellStr(r, col['รหัสวัตถุดิบ']);
      const whRaw = cellStr(r, col['คลัง']);
      const qtyRaw = cellStr(r, col['จำนวน']);

      let hasErr = false;
      const d = validateThaiBeDateRange(dateRaw);
      if (!dateRaw || !d.isoDate) {
        pushErr(openingMatRes, rowNum, 'วันที่ยกมา', d.error ?? 'ห้ามเว้นว่าง', r);
        hasErr = true;
      }
      if (!matCode) {
        pushErr(openingMatRes, rowNum, 'รหัสวัตถุดิบ', 'ห้ามเว้นว่าง', r);
        hasErr = true;
      } else if (knownMaterialCodes.size > 0 && !knownMaterialCodes.has(matCode)) {
        pushErr(openingMatRes, rowNum, 'รหัสวัตถุดิบ', `ไม่พบรหัสวัตถุดิบ "${matCode}" ในชีต 02_วัตถุดิบ`, r);
        hasErr = true;
      }
      const wh = validWarehouseLookup.get(whRaw);
      if (!whRaw) {
        pushErr(openingMatRes, rowNum, 'คลัง', 'ห้ามเว้นว่าง', r);
        hasErr = true;
      } else if (!wh) {
        pushErr(openingMatRes, rowNum, 'คลัง', `ไม่พบคลัง "${whRaw}" ในชีต 12_คลัง`, r);
        hasErr = true;
      }
      const qty = parseOptionalNumber(qtyRaw);
      if (!qtyRaw || !qty.valid || qty.value === null || qty.value < 0) {
        pushErr(openingMatRes, rowNum, 'จำนวน', 'ต้องเป็นตัวเลขที่ไม่ติดลบ', r);
        hasErr = true;
      }
      if (hasErr) continue;

      const dedupKey = `OPEN-MAT-${d.isoDate}|rm-${matCode}|${wh!.id}`;
      if (seen.has(dedupKey)) {
        pushErr(openingMatRes, rowNum, 'รหัสวัตถุดิบ', `ยอดยกมาซ้ำกับแถว ${seen.get(dedupKey)}`, r);
        continue;
      }
      seen.set(dedupKey, rowNum);
      const prev = modeOf('08_สต๊อกวัตถุดิบยกมา') === 'REPLACE' ? undefined : existingOpenMatKeys.get(dedupKey);
      if (prev) openingMatRes.updateCount++;
      else openingMatRes.newCount++;

      openingMatRes.validRows.push({
        id: prev?.id ?? `open-mat-${d.isoDate}-${matCode}-${wh!.id}`,
        date: d.isoDate!,
        itemKind: 'RAW_MATERIAL',
        productId: `rm-${matCode}`,
        productCode: matCode,
        warehouseId: wh!.id,
        txnType: 'OPENING',
        qty: qty.value!,
        refDocNo: `OPEN-RM-${d.isoDate}`,
        refJobNo: '',
        remark: 'ยอดยกมาวัตถุดิบจากแบบฟอร์ม Master Data',
        source: 'IMPORT_MASTER',
        importBatchId: '',
        dedupKey,
        createdAt: prev?.createdAt ?? now,
        updatedAt: now,
      });
    }
    openingMatRes.errorCount = openingMatRes.errors.length;
  }

  // --- 09_ใบสั่งผลิต ---
  const ordersRes = emptyResult<ProductionOrder>('09_ใบสั่งผลิต');
  const existingOrdByJob = new Map(
    existing.orders.filter((o) => !o.isDeleted).map((o) => [`${o.jobNo}||${o.machineCode}||${o.moldCode}`, o])
  );
  if (sheets['09_ใบสั่งผลิต']?.length) {
    const rows = sheets['09_ใบสั่งผลิต'];
    const col = buildColumnMap(rows[0], MASTER_SHEET_HEADERS['09_ใบสั่งผลิต']);
    const seqByMachine = new Map<string, number>();
    const machineIntervals = new Map<string, { start: string; end: string; jobNo: string; rowNum: number }[]>();
    const seenOrderKeys = new Map<string, number>();

    for (let i = 1; i < rows.length; i++) {
      const r = rows[i];
      if (isRowSkippable(r)) continue;
      ordersRes.totalDataRows++;
      const rowNum = i + 1;
      const jobNo = cellStr(r, col['เลขที่ใบสั่งผลิต']);
      const machineCode = cellStr(r, col['เครื่อง']);
      const productName = cellStr(r, col['รายการสินค้า']);
      const moldCode = cellStr(r, col['รหัสแม่พิมพ์']);
      const capRaw = cellStr(r, col['Cap ต่อกะ']);
      const targetRaw = cellStr(r, col['ยอดผลิต (เป้า)']);
      const preformOrColor = cellStr(r, col['สี/พรีฟอร์มที่ใช้']);
      const startDateRaw = cellStr(r, col['เริ่มผลิต (วันที่)']);
      const startTimeRaw = cellStr(r, col['เริ่มผลิต (เวลา)']);
      const endDateRaw = cellStr(r, col['กำหนดเสร็จ (วันที่)']);
      const endTimeRaw = cellStr(r, col['กำหนดเสร็จ (เวลา)']);
      const remark = cellStr(r, col['หมายเหตุ']);
      const statusRaw = cellStr(r, col['สถานะ']);
      const producedRaw = cellStr(r, col['ยอดผลิตได้สะสม']) || '0';

      let hasErr = false;
      if (!jobNo) { pushErr(ordersRes, rowNum, 'เลขที่ใบสั่งผลิต', 'ห้ามเว้นว่าง', r); hasErr = true; }
      if (!machineCode) {
        pushErr(ordersRes, rowNum, 'เครื่อง', 'ห้ามเว้นว่าง', r);
        hasErr = true;
      } else if (knownMachineCodes.size > 0 && !knownMachineCodes.has(machineCode)) {
        pushErr(ordersRes, rowNum, 'เครื่อง', `ไม่พบรหัสเครื่อง "${machineCode}" ในชีต 04_เครื่องจักร`, r);
        hasErr = true;
      }
      if (!productName) { pushErr(ordersRes, rowNum, 'รายการสินค้า', 'ห้ามเว้นว่าง', r); hasErr = true; }
      if (!moldCode) {
        pushErr(ordersRes, rowNum, 'รหัสแม่พิมพ์', 'ห้ามเว้นว่าง', r);
        hasErr = true;
      } else if (knownMoldCodes.size > 0 && !knownMoldCodes.has(moldCode)) {
        pushErr(ordersRes, rowNum, 'รหัสแม่พิมพ์', `ไม่พบรหัสแม่พิมพ์ ${moldCode} ในชีต 03_แม่พิมพ์`, r);
        hasErr = true;
      }

      const cap = parseOptionalNumber(capRaw);
      if (!capRaw || !cap.valid || cap.value === null || cap.value <= 0) {
        pushErr(ordersRes, rowNum, 'Cap ต่อกะ', 'ต้องเป็นตัวเลขมากกว่า 0', r);
        hasErr = true;
      }
      const target = parseOptionalNumber(targetRaw);
      if (!targetRaw || !target.valid || target.value === null || target.value <= 0) {
        pushErr(ordersRes, rowNum, 'ยอดผลิต (เป้า)', 'ต้องเป็นตัวเลขมากกว่า 0', r);
        hasErr = true;
      }
      const produced = parseOptionalNumber(producedRaw);
      if (!produced.valid || (produced.value !== null && produced.value < 0)) {
        pushErr(ordersRes, rowNum, 'ยอดผลิตได้สะสม', 'ต้องเป็นตัวเลขที่ไม่ติดลบ', r);
        hasErr = true;
      }

      const startDt = formatDateTimeRangeCheck(startDateRaw, startTimeRaw);
      if (!startDateRaw || !startDt.isoDateTime) {
        pushErr(ordersRes, rowNum, 'เริ่มผลิต (วันที่)', startDt.error ?? 'ห้ามเว้นว่าง', r);
        hasErr = true;
      }
      const endDt = formatDateTimeRangeCheck(endDateRaw, endTimeRaw);
      if (!endDateRaw || !endDt.isoDateTime) {
        pushErr(ordersRes, rowNum, 'กำหนดเสร็จ (วันที่)', endDt.error ?? 'ห้ามเว้นว่าง', r);
        hasErr = true;
      }

      if (startDt.isoDateTime && endDt.isoDateTime && endDt.isoDateTime < startDt.isoDateTime) {
        pushErr(ordersRes, rowNum, 'กำหนดเสร็จ (วันที่)', 'วัน-เวลาเสร็จต้องไม่น้อยกว่าวัน-เวลาเริ่ม', r);
        hasErr = true;
      }

      const mappedStatus = ALLOWED_ORDER_STATUSES[statusRaw];
      if (!mappedStatus) {
        pushErr(
          ordersRes,
          rowNum,
          'สถานะ',
          `ค่า "${statusRaw || '(ว่าง)'}" ไม่ถูกต้อง (ต้องเป็น รอผลิต, กำลังผลิต, ครบ, ตัดจบ หรือ ตกแผน)`,
          r
        );
        hasErr = true;
      }

      const uniqueOrdKey = `${jobNo}||${machineCode}||${moldCode}`;
      if (jobNo && seenOrderKeys.has(uniqueOrdKey)) {
        pushErr(ordersRes, rowNum, 'เลขที่ใบสั่งผลิต', `ใบสั่งผลิตซ้ำกับแถว ${seenOrderKeys.get(uniqueOrdKey)}`, r);
        hasErr = true;
      }

      if (startDt.isoDateTime && endDt.isoDateTime && machineCode) {
        const list = machineIntervals.get(machineCode) ?? [];
        const overlap = list.find(
          (iv) => startDt.isoDateTime! < iv.end && endDt.isoDateTime! > iv.start
        );
        if (overlap) {
          pushErr(
            ordersRes,
            rowNum,
            'เริ่มผลิต (เวลา)',
            `เวลาผลิตบนเครื่อง ${machineCode} ซ้อนทับกับใบสั่ง ${overlap.jobNo} (แถว ${overlap.rowNum})`,
            r
          );
          hasErr = true;
        }
      }

      if (hasErr) continue;
      seenOrderKeys.set(uniqueOrdKey, rowNum);

      const list = machineIntervals.get(machineCode) ?? [];
      list.push({ start: startDt.isoDateTime!, end: endDt.isoDateTime!, jobNo, rowNum });
      machineIntervals.set(machineCode, list);

      const nextSeq = (seqByMachine.get(machineCode) ?? 0) + 1;
      seqByMachine.set(machineCode, nextSeq);

      const prev = modeOf('09_ใบสั่งผลิต') === 'REPLACE' ? undefined : existingOrdByJob.get(uniqueOrdKey);
      if (prev) ordersRes.updateCount++;
      else ordersRes.newCount++;

      const prodVal = produced.value ?? 0;
      const tgtVal = target.value!;
      ordersRes.validRows.push({
        id: prev?.id ?? `ord-${jobNo}-${machineCode}-${nextSeq}`,
        jobNo,
        machineId: `m-${machineCode.replace(/\s+/g, '_')}`,
        machineCode,
        seq: nextSeq,
        productId: prev?.productId ?? '',
        productCode: prev?.productCode ?? '',
        productName,
        moldCode,
        color: preformOrColor.startsWith('สี') ? preformOrColor : '',
        preformOrColorRaw: preformOrColor,
        capPerShift: cap.value!,
        shiftHours: remark.includes('10 ชม') ? 10 : 12,
        targetQty: tgtVal,
        setupHours: 0,
        plannedStart: startDt.isoDateTime!,
        plannedEnd: endDt.isoDateTime!,
        baselineStart: prev?.baselineStart ?? startDt.isoDateTime!,
        baselineEnd: prev?.baselineEnd ?? endDt.isoDateTime!,
        producedQty: prodVal,
        remainingQty: prodVal - tgtVal,
        status: mappedStatus,
        rawStatusText: statusRaw,
        remark,
        isOT: remark.includes('OT'),
        isTrial: remark.includes('ทดลอง'),
        isInsert: remark.includes('แทรก'),
        isLocked: prev?.isLocked ?? false,
        isDeleted: false,
        revLabel: prev?.revLabel ?? 'REV.02',
        createdAt: prev?.createdAt ?? now,
        updatedAt: now,
      });
    }
    ordersRes.errorCount = ordersRes.errors.length;
  }

  const knownOrderJobs = new Set<string>([
    ...(modeOf('09_ใบสั่งผลิต') === 'REPLACE'
      ? []
      : existing.orders.filter((o) => !o.isDeleted).map((o) => o.jobNo)),
    ...ordersRes.validRows.map((o) => o.jobNo),
  ]);

  // --- 10_ยอดผลิตรายวัน ---
  const dailyRes = emptyResult<DailyProduction>('10_ยอดผลิตรายวัน');
  const existingDailyByKey = new Map(
    existing.dailyProductions
      .filter((d) => !d.isDeleted)
      .map((d) => [d.dedupKey || `${d.date}|${d.shift}|${d.machineCode || d.machineId}|${d.jobNo}`, d])
  );
  if (sheets['10_ยอดผลิตรายวัน']?.length) {
    const rows = sheets['10_ยอดผลิตรายวัน'];
    const col = buildColumnMap(rows[0], MASTER_SHEET_HEADERS['10_ยอดผลิตรายวัน']);
    const seen = new Map<string, number>();

    for (let i = 1; i < rows.length; i++) {
      const r = rows[i];
      if (isRowSkippable(r)) continue;
      dailyRes.totalDataRows++;
      const rowNum = i + 1;
      const dateRaw = cellStr(r, col['วันที่']);
      const shiftRaw = cellStr(r, col['กะ']) || 'เช้า';
      const machineCode = cellStr(r, col['เครื่อง']);
      const jobNo = cellStr(r, col['เลขที่ใบสั่งผลิต']);
      const prodCode = cellStr(r, col['รหัสสินค้า']);
      const qtyRaw = cellStr(r, col['ยอดผลิตได้']);
      const scrapRaw = cellStr(r, col['ของเสีย/Scrap']);
      const ctRaw = cellStr(r, col['CT จริง (วินาที)']);
      const note = cellStr(r, col['หมายเหตุ']);

      let hasErr = false;
      const d = validateThaiBeDateRange(dateRaw);
      if (!dateRaw || !d.isoDate) {
        pushErr(dailyRes, rowNum, 'วันที่', d.error ?? 'ห้ามเว้นว่าง', r);
        hasErr = true;
      }
      if (!machineCode) {
        pushErr(dailyRes, rowNum, 'เครื่อง', 'ห้ามเว้นว่าง', r);
        hasErr = true;
      } else if (knownMachineCodes.size > 0 && !knownMachineCodes.has(machineCode)) {
        pushErr(dailyRes, rowNum, 'เครื่อง', `ไม่พบรหัสเครื่อง "${machineCode}" ในชีต 04_เครื่องจักร`, r);
        hasErr = true;
      }
      if (!jobNo) {
        pushErr(dailyRes, rowNum, 'เลขที่ใบสั่งผลิต', 'ห้ามเว้นว่าง', r);
        hasErr = true;
      } else if (knownOrderJobs.size > 0 && !knownOrderJobs.has(jobNo)) {
        pushErr(dailyRes, rowNum, 'เลขที่ใบสั่งผลิต', `ไม่พบเลขที่ใบสั่งผลิต "${jobNo}" ในชีต 09_ใบสั่งผลิต`, r);
        hasErr = true;
      }
      if (prodCode && knownProductCodes.size > 0 && !knownProductCodes.has(prodCode)) {
        pushErr(dailyRes, rowNum, 'รหัสสินค้า', `ไม่พบรหัสสินค้า "${prodCode}" ในชีต 01_สินค้า`, r);
        hasErr = true;
      }

      const qty = parseOptionalNumber(qtyRaw);
      if (!qtyRaw || !qty.valid || qty.value === null || qty.value < 0) {
        pushErr(dailyRes, rowNum, 'ยอดผลิตได้', 'ต้องเป็นตัวเลขที่ไม่ติดลบ', r);
        hasErr = true;
      }
      const scrap = parseOptionalNumber(scrapRaw);
      if (!scrap.valid || (scrap.value !== null && scrap.value < 0)) {
        pushErr(dailyRes, rowNum, 'ของเสีย/Scrap', 'ต้องเป็นตัวเลขที่ไม่ติดลบ', r);
        hasErr = true;
      }
      const ct = parseOptionalNumber(ctRaw);
      if (!ct.valid || (ct.value !== null && ct.value < 0)) {
        pushErr(dailyRes, rowNum, 'CT จริง (วินาที)', 'ต้องเป็นตัวเลขที่ไม่ติดลบ', r);
        hasErr = true;
      }

      const shift: 'DAY' | 'NIGHT' =
        shiftRaw.includes('ดึก') || shiftRaw.toUpperCase() === 'NIGHT' ? 'NIGHT' : 'DAY';
      const dedupKey = `${d.isoDate}|${shift}|${machineCode}|${jobNo}`;
      if (!hasErr && seen.has(dedupKey)) {
        pushErr(dailyRes, rowNum, 'เลขที่ใบสั่งผลิต', `ยอดผลิตรายวันซ้ำกับแถว ${seen.get(dedupKey)} (วันที่+กะ+เครื่อง+ใบสั่งเดียวกัน)`, r);
        hasErr = true;
      }
      if (hasErr) continue;

      seen.set(dedupKey, rowNum);
      const prev = modeOf('10_ยอดผลิตรายวัน') === 'REPLACE' ? undefined : existingDailyByKey.get(dedupKey);
      if (prev) dailyRes.updateCount++;
      else dailyRes.newCount++;

      dailyRes.validRows.push({
        id: prev?.id ?? `dp-${d.isoDate}-${shift}-${machineCode}-${jobNo}`,
        date: d.isoDate!,
        shift,
        machineId: `m-${machineCode.replace(/\s+/g, '_')}`,
        machineCode,
        orderId: prev?.orderId ?? '',
        jobNo,
        productCode: prodCode,
        producedQty: qty.value!,
        scrapQty: scrap.value ?? 0,
        ctActual: ct.value,
        note,
        dedupKey,
        isDeleted: false,
        createdAt: prev?.createdAt ?? now,
        updatedAt: now,
      });
    }
    dailyRes.errorCount = dailyRes.errors.length;
  }

  // --- 15_พนักงาน (workforce) ---
  const workforceRes = emptyResult<Workforce>('15_พนักงาน');
  const existingWfByCode = new Map(
    (existing.workforce ?? []).filter((w) => !w.isDeleted).map((w) => [w.code, w])
  );
  if (sheets['15_พนักงาน']?.length) {
    const rows = sheets['15_พนักงาน'];
    const col = buildColumnMap(rows[0], MASTER_SHEET_HEADERS['15_พนักงาน']);
    const seen = new Map<string, number>();

    for (let i = 1; i < rows.length; i++) {
      const r = rows[i];
      if (isRowSkippable(r)) continue;
      workforceRes.totalDataRows++;
      const rowNum = i + 1;
      const code = cellStr(r, col['รหัสพนักงาน']);
      const fullName = cellStr(r, col['ชื่อ-นามสกุล']);
      const nickname = cellStr(r, col['ชื่อเล่น']);
      const role = cellStr(r, col['ตำแหน่ง']) || 'พนักงานฝ่ายผลิต';
      const department = cellStr(r, col['แผนก']) || 'ฉีดพรีฟอร์ม';
      const shiftRaw = cellStr(r, col['กะ']) || 'เช้า';
      const machinesRaw = cellStr(r, col['เครื่องจักรที่รับผิดชอบ']);
      const phone = cellStr(r, col['เบอร์โทร']);
      const statusRaw = cellStr(r, col['สถานะ']) || 'ใช้งาน';
      const note = cellStr(r, col['หมายเหตุ']);

      let hasErr = false;
      if (!code) {
        pushErr(workforceRes, rowNum, 'รหัสพนักงาน', 'ห้ามเว้นว่าง', r);
        hasErr = true;
      }
      if (!fullName) {
        pushErr(workforceRes, rowNum, 'ชื่อ-นามสกุล', 'ห้ามเว้นว่าง', r);
        hasErr = true;
      }
      if (code && seen.has(code)) {
        pushErr(workforceRes, rowNum, 'รหัสพนักงาน', `รหัสพนักงานซ้ำกับแถว ${seen.get(code)}`, r);
        hasErr = true;
      }
      if (hasErr) continue;

      seen.set(code, rowNum);
      const assignedMachines = machinesRaw
        ? machinesRaw
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean)
        : [];
      const shiftUpper = shiftRaw.toUpperCase();
      const shift: 'DAY' | 'NIGHT' | 'BOTH' =
        shiftUpper === 'NIGHT' || shiftRaw.includes('ดึก')
          ? 'NIGHT'
          : shiftUpper === 'BOTH' || shiftRaw.includes('ทั้ง')
            ? 'BOTH'
            : 'DAY';
      const statusUpper = statusRaw.toUpperCase();
      const status: 'ACTIVE' | 'LEAVE' | 'INACTIVE' =
        statusUpper === 'LEAVE' || statusRaw.includes('ลา')
          ? 'LEAVE'
          : statusUpper === 'INACTIVE' || statusRaw.includes('ไม่') || statusRaw.includes('ออก')
            ? 'INACTIVE'
            : 'ACTIVE';

      const prev = modeOf('15_พนักงาน') === 'REPLACE' ? undefined : existingWfByCode.get(code);
      if (prev) workforceRes.updateCount++;
      else workforceRes.newCount++;

      workforceRes.validRows.push({
        id: prev?.id ?? `wf-${code}`,
        code,
        fullName,
        nickname,
        role,
        department,
        shift,
        assignedMachines,
        phone,
        status,
        note,
        isActive: status !== 'INACTIVE',
        isDeleted: false,
        createdAt: prev?.createdAt ?? now,
        updatedAt: now,
      });
    }
    workforceRes.errorCount = workforceRes.errors.length;
  }

  return {
    sheetsPresent,
    products: productsRes,
    rawMaterials: rawMatRes,
    molds: moldsRes,
    machines: machinesRes,
    bomItems: bomRes,
    workforce: workforceRes,
    resinFormulas: resinRes,
    openingProductStock: openingProdRes,
    openingMaterialStock: openingMatRes,
    orders: ordersRes,
    dailyProductions: dailyRes,
    colors: colorsRes,
    warehouses: warehousesRes,
    runModes: runModesRes,
    holidays: holidaysRes,
    allErrors,
  };
}

/**
 * Pure inline-edit validators for MasterDataView so inline web edits enforce the exact same rules.
 */
export function validateInlineOrderEdit(
  order: ProductionOrder,
  knownMoldCodes: Set<string>,
  knownMachineCodes: Set<string>
): string | null {
  if (!order.jobNo.trim()) return 'เลขที่ใบสั่งผลิตห้ามว่าง';
  if (!order.machineCode.trim()) return 'รหัสเครื่องห้ามว่าง';
  if (knownMachineCodes.size > 0 && !knownMachineCodes.has(order.machineCode.trim())) {
    return `ไม่พบรหัสเครื่องจักร "${order.machineCode}" ในระบบ`;
  }
  if (!order.moldCode.trim()) return 'รหัสแม่พิมพ์ห้ามว่าง';
  if (knownMoldCodes.size > 0 && !knownMoldCodes.has(order.moldCode.trim())) {
    return `ไม่พบรหัสแม่พิมพ์ ${order.moldCode} ในข้อมูลแม่พิมพ์ (03_แม่พิมพ์)`;
  }
  if (order.capPerShift <= 0) return 'Cap ต่อกะต้องมากกว่า 0';
  if (order.targetQty <= 0) return 'ยอดผลิตเป้าต้องมากกว่า 0';
  if (order.producedQty < 0) return 'ยอดผลิตได้สะสมต้องไม่ติดลบ';
  if (order.plannedEnd < order.plannedStart) return 'กำหนดเสร็จต้องไม่น้อยกว่าเวลาเริ่มผลิต';
  return null;
}

export function validateInlineResinGroupSum(
  formulas: ResinFormula[],
  productOrPreformCode: string,
  colorName: string
): string | null {
  const group = formulas.filter(
    (f) =>
      !f.isDeleted &&
      f.productOrPreformCode === productOrPreformCode &&
      f.colorName === colorName
  );
  if (group.length === 0) return null;
  const sum = Number(group.reduce((s, f) => s + f.percent, 0).toFixed(2));
  if (Math.abs(sum - 100) > 0.05) {
    return `สัดส่วนสูตรเม็ดของ ${productOrPreformCode}${colorName ? ` (${colorName})` : ''} รวมเป็น ${sum}% (ต้องเท่ากับ 100%)`;
  }
  return null;
}
