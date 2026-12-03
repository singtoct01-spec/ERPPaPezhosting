import * as XLSX from 'xlsx';
import type {
  ExistingMasterContext,
  MasterSheetName,
  SheetValidationError,
} from './masterWorkbookParser';
import { MASTER_SHEET_HEADERS } from './masterWorkbookParser';
import { APPENDIX_FILE_C, APPENDIX_FILE_D } from './appendixData';
import { parseFileC, parseFileD, pipeTextToRows } from './fileParsers';
import { formatThaiDate, formatThaiTime } from '../utils/thaiDate';
import type { OrderStatus } from '../types/erp';

const ORDER_STATUS_THAI: Record<OrderStatus, string> = {
  DRAFT: 'รอผลิต',
  PLANNED: 'รอผลิต',
  RUNNING: 'กำลังผลิต',
  DONE: 'ครบ',
  CUT: 'ตัดจบ',
  BUMPED: 'ตกแผน',
  FINISHED_EARLY: 'ครบ',
  REPAIR: 'รอผลิต',
};

const READ_ME_ROWS: (string | number)[][] = [
  ['คู่มือการใช้แบบฟอร์มนำเข้าข้อมูลหลัก KPAC ERP (Master Data Template)'],
  ['1. ห้ามเปลี่ยนชื่อชีต (01_สินค้า ถึง 14_วันหยุด) และห้ามลบหัวตารางแถวที่ 1'],
  ['2. คอลัมน์ที่มีเครื่องหมาย * ต่อท้าย คือช่องบังคับกรอก ห้ามเว้นว่าง'],
  ['3. แถวที่คอลัมน์แรกขึ้นต้นด้วยคำว่า "ตัวอย่าง" ระบบจะข้ามให้อัตโนมัติตอนนำเข้า'],
  ['4. รูปแบบวันที่: ใช้ พ.ศ. แบบ dd/mm/yyyy เช่น 02/12/2569 (อนุญาตช่วงปี พ.ศ. 2560–2580)'],
  ['5. รูปแบบเวลา: ใช้ 24 ชม. คั่นด้วยจุด เช่น 08.00 หรือ 21.00'],
  ['6. ค่าที่อนุญาตในคอลัมน์ตัวเลือก:'],
  ['   - ประเภทสินค้า (01_สินค้า): PREFORM, BOTTLE, CAP, CUP, SET, OTHER'],
  ['   - ชนิดเครื่อง/แม่พิมพ์ (03_แม่พิมพ์, 04_เครื่องจักร): ฉีด, เป่า, แก้ว'],
  ['   - สถานะเครื่อง (04_เครื่องจักร): ใช้งาน, ซ่อม, ปิด'],
  ['   - สถานะแม่พิมพ์ (03_แม่พิมพ์): ใช้งาน, ซ่อม, เลิกใช้'],
  ['   - สถานะใบสั่งผลิต (09_ใบสั่งผลิต): รอผลิต, กำลังผลิต, ครบ, ตัดจบ, ตกแผน'],
  ['   - ใช้งาน (01_สินค้า): Y หรือ N'],
  ['7. สูตรเม็ด (06_สูตรเม็ด): สัดส่วน % ต่อ 1 รหัสสินค้า (+ สี) ต้องรวมกันเท่ากับ 100%'],
];

const EXAMPLE_ROWS: Record<MasterSheetName, (string | number)[]> = {
  '01_สินค้า': [
    'ตัวอย่าง: 310001-12',
    'Pre-form P80-6',
    'PREFORM',
    'P44',
    'ชิ้น',
    '',
    80,
    '',
    '',
    '',
    '16',
    24,
    14800,
    '',
    5000,
    'Y',
  ],
  '02_วัตถุดิบ': [
    'ตัวอย่าง: RM-PET-01',
    'เม็ดพลาสติก PET เกรด A',
    'เม็ดพลาสติก',
    'กก.',
    1000,
    'บริษัท เม็ดพลาสติกไทย จำกัด',
    'เม็ดหลักสำหรับพรีฟอร์ม',
  ],
  '03_แม่พิมพ์': [
    'ตัวอย่าง: P80-6',
    'Pre-form P80',
    'ฉีด',
    'IP1, IP7',
    8885,
    16,
    16,
    24,
    'ใช้งาน',
    'แม่พิมพ์ 16 Cav',
  ],
  '04_เครื่องจักร': [
    'ตัวอย่าง: IP1',
    'IP',
    'ฉีด',
    'ฉีดพรีฟอร์ม',
    '200T',
    12,
    'ใช้งาน',
    'เครื่องฉีดพรีฟอร์มหลัก',
  ],
  '05_สูตรBOM': [
    'ตัวอย่าง: 411001-1',
    'ขวด QE307-2',
    '310001-12',
    'P80-6',
    1,
    '1 ขวด ใช้พรีฟอร์ม 1 ชิ้น',
  ],
  '06_สูตรเม็ด': [
    'ตัวอย่าง: 310001-12',
    'RM-PET-01',
    98,
    'ใส',
    'เม็ดหลัก 98% + เม็ดสี/สารเสริม 2%',
  ],
  '07_สต๊อกยกมา': [
    'ตัวอย่าง: 29/11/2569',
    '310001-12',
    'Pre-form P80-6',
    'รง.ใหม่',
    15120,
  ],
  '08_สต๊อกวัตถุดิบยกมา': [
    'ตัวอย่าง: 29/11/2569',
    'RM-PET-01',
    'รง.ใหม่',
    12500,
  ],
  '09_ใบสั่งผลิต': [
    'ตัวอย่าง: B6911-151',
    'IP7',
    'P80',
    'P80-7',
    8885,
    54000,
    'P44',
    '28/11/2569',
    '08.00',
    '30/11/2569',
    '19.00',
    'แทรกแผนเร่งด่วน',
    'กำลังผลิต',
    47790,
  ],
  '10_ยอดผลิตรายวัน': [
    'ตัวอย่าง: 30/11/2569',
    'เช้า',
    'IP7',
    'B6911-151',
    '310001-14',
    7695,
    25,
    24.5,
    'เดินเครื่องปกติ',
  ],
  '11_สี': ['ตัวอย่าง: แดงเข้ม', '#B91C1C', 'RM-MB-RED'],
  '12_คลัง': ['ตัวอย่าง: รง.ใหม่', 'โรงใหม่ (คลังหลัก)', 'คลังหลักฝ่ายผลิต'],
  '13_โหมดเดินเครื่อง': ['ตัวอย่าง: ปกติ 12 ชม.', 12, 'กะละ 12 ชั่วโมง (24 ชม./วัน)'],
  '14_วันหยุด': ['ตัวอย่าง: 05/12/2569', 'วันพ่อแห่งชาติ', 'หยุดผลิตทั้งโรงงาน'],
  '15_พนักงาน': [
    'ตัวอย่าง: EMP-001',
    'สมชาย ใจดี',
    'ชาย',
    'ช่างควบคุมเครื่อง',
    'ฉีดพรีฟอร์ม',
    'เช้า',
    'IP1, IP2, IP3',
    '081-234-5678',
    'ใช้งาน',
    'หัวหน้าชุดเครื่องฉีดพลาสติก',
  ],
};

function appendSheetAOA(wb: XLSX.WorkBook, name: string, aoa: (string | number)[][]) {
  const ws = XLSX.utils.aoa_to_sheet(aoa);
  const colWidths = (aoa[0] ?? []).map((_, idx) => {
    const maxLen = aoa.slice(0, 30).reduce((mx, row) => {
      const len = String(row[idx] ?? '').length;
      return Math.max(mx, len);
    }, 10);
    return { wch: Math.min(42, Math.max(14, maxLen + 3)) };
  });
  ws['!cols'] = colWidths;
  XLSX.utils.book_append_sheet(wb, ws, name.slice(0, 31));
}

export function downloadEmptyMasterTemplateExcel(): void {
  const wb = XLSX.utils.book_new();
  appendSheetAOA(wb, '00_อ่านก่อน', READ_ME_ROWS);
  (Object.keys(MASTER_SHEET_HEADERS) as MasterSheetName[]).forEach((sheetName) => {
    appendSheetAOA(wb, sheetName, [MASTER_SHEET_HEADERS[sheetName], EXAMPLE_ROWS[sheetName]]);
  });
  XLSX.writeFile(wb, 'KPAC_แบบฟอร์มข้อมูลหลัก_ว่าง.xlsx');
}

export const SIX_MASTER_SHEETS: MasterSheetName[] = [
  '04_เครื่องจักร',
  '03_แม่พิมพ์',
  '02_วัตถุดิบ',
  '01_สินค้า',
  '05_สูตรBOM',
  '15_พนักงาน',
];

export function downloadSixSheetMasterTemplateExcel(): void {
  const wb = XLSX.utils.book_new();
  SIX_MASTER_SHEETS.forEach((sheetName) => {
    appendSheetAOA(wb, sheetName, [MASTER_SHEET_HEADERS[sheetName], EXAMPLE_ROWS[sheetName]]);
  });
  XLSX.writeFile(wb, 'KPAC_แบบฟอร์ม_6ตารางหลัก_Supabase.xlsx');
}

export function exportCurrentDataAsMasterExcel(ctx: ExistingMasterContext): void {
  const wb = XLSX.utils.book_new();
  appendSheetAOA(wb, '00_อ่านก่อน', READ_ME_ROWS);

  const sheets = contextToMasterSheets(ctx);
  (Object.keys(MASTER_SHEET_HEADERS) as MasterSheetName[]).forEach((sheetName) => {
    appendSheetAOA(wb, sheetName, sheets[sheetName]);
  });

  const today = new Date().toISOString().slice(0, 10);
  XLSX.writeFile(wb, `KPAC_ข้อมูลหลักปัจจุบัน_${today}.xlsx`);
}

export function contextToMasterSheets(
  ctx: ExistingMasterContext
): Record<MasterSheetName, (string | number)[][]> {
  const whById = new Map(ctx.warehouses.map((w) => [w.id, w]));
  const prodByCode = new Map(ctx.products.map((p) => [p.code, p]));
  const rmByCode = new Map(ctx.rawMaterials.map((m) => [m.code, m]));

  const statusMachineThai = (s: string) =>
    s === 'ACTIVE' ? 'ใช้งาน' : s === 'MAINTENANCE' ? 'ซ่อม' : 'ปิด';

  return {
    '01_สินค้า': [
      MASTER_SHEET_HEADERS['01_สินค้า'],
      ...ctx.products
        .filter((p) => !p.isDeleted)
        .map((p) => [
          p.code,
          p.name,
          p.type,
          p.category,
          p.unit,
          p.volumeMl ?? '',
          p.weightG ?? '',
          p.packQty ?? '',
          p.pairedWith,
          p.preformCode,
          p.cavities,
          p.cycleTimeSec ?? '',
          p.capPerDay20h ?? '',
          p.tisStandard ?? '',
          p.minStock,
          p.isActive ? 'Y' : 'N',
        ]),
    ],
    '02_วัตถุดิบ': [
      MASTER_SHEET_HEADERS['02_วัตถุดิบ'],
      ...ctx.rawMaterials
        .filter((m) => !m.isDeleted)
        .map((m) => [m.code, m.name, m.category, m.unit, m.minStock, m.supplier, m.note]),
    ],
    '03_แม่พิมพ์': [
      MASTER_SHEET_HEADERS['03_แม่พิมพ์'],
      ...ctx.molds
        .filter((m) => !m.isDeleted)
        .map((m) => [
          m.code,
          m.productOrGroup,
          m.machineType,
          m.compatibleMachines.join(', '),
          m.latestCapPerShift ?? '',
          m.totalCavities ?? '',
          m.activeCavities ?? '',
          m.cycleTimeSec ?? '',
          m.status,
          m.note,
        ]),
    ],
    '04_เครื่องจักร': [
      MASTER_SHEET_HEADERS['04_เครื่องจักร'],
      ...ctx.machines
        .filter((m) => !m.isDeleted)
        .map((m) => [
          m.code,
          m.group,
          m.machineKind ?? (m.group === 'IP' || m.group === 'IO' ? 'ฉีด' : m.group === 'TF' ? 'แก้ว' : 'เป่า'),
          m.mainWork ?? m.name,
          m.tonnage,
          m.shiftHours,
          statusMachineThai(m.status),
          m.note ?? '',
        ]),
    ],
    '05_สูตรBOM': [
      MASTER_SHEET_HEADERS['05_สูตรBOM'],
      ...ctx.bomItems
        .filter((b) => !b.isDeleted)
        .map((b) => [
          b.productCode,
          b.productNameRef || prodByCode.get(b.productCode)?.name || '',
          b.materialOrPreformCode,
          b.rawSourceText,
          b.qtyPerUnit,
          b.note,
        ]),
    ],
    '06_สูตรเม็ด': [
      MASTER_SHEET_HEADERS['06_สูตรเม็ด'],
      ...ctx.resinFormulas
        .filter((f) => !f.isDeleted)
        .map((f) => [f.productOrPreformCode, f.materialCode, f.percent, f.colorName, f.note]),
    ],
    '07_สต๊อกยกมา': [
      MASTER_SHEET_HEADERS['07_สต๊อกยกมา'],
      ...ctx.stockLedger
        .filter((l) => l.txnType === 'OPENING' && l.itemKind !== 'RAW_MATERIAL')
        .map((l) => [
          formatThaiDate(l.date),
          l.productCode,
          prodByCode.get(l.productCode)?.name ?? '',
          whById.get(l.warehouseId)?.code ?? l.warehouseId,
          l.qty,
        ]),
    ],
    '08_สต๊อกวัตถุดิบยกมา': [
      MASTER_SHEET_HEADERS['08_สต๊อกวัตถุดิบยกมา'],
      ...ctx.stockLedger
        .filter((l) => l.txnType === 'OPENING' && l.itemKind === 'RAW_MATERIAL')
        .map((l) => [
          formatThaiDate(l.date),
          l.productCode || rmByCode.get(l.productId)?.code || '',
          whById.get(l.warehouseId)?.code ?? l.warehouseId,
          l.qty,
        ]),
    ],
    '09_ใบสั่งผลิต': [
      MASTER_SHEET_HEADERS['09_ใบสั่งผลิต'],
      ...ctx.orders
        .filter((o) => !o.isDeleted)
        .map((o) => [
          o.jobNo,
          o.machineCode,
          o.productName,
          o.moldCode,
          o.capPerShift,
          o.targetQty,
          o.preformOrColorRaw || o.color,
          formatThaiDate(o.plannedStart.slice(0, 10)),
          formatThaiTime(o.plannedStart).replace(' น.', ''),
          formatThaiDate(o.plannedEnd.slice(0, 10)),
          formatThaiTime(o.plannedEnd).replace(' น.', ''),
          o.remark,
          ORDER_STATUS_THAI[o.status] ?? 'รอผลิต',
          o.producedQty,
        ]),
    ],
    '10_ยอดผลิตรายวัน': [
      MASTER_SHEET_HEADERS['10_ยอดผลิตรายวัน'],
      ...ctx.dailyProductions
        .filter((d) => !d.isDeleted)
        .map((d) => [
          formatThaiDate(d.date),
          d.shift === 'DAY' ? 'เช้า' : 'ดึก',
          d.machineCode || d.machineId.replace(/^m-/, ''),
          d.jobNo,
          d.productCode ?? '',
          d.producedQty,
          d.scrapQty ?? 0,
          d.ctActual ?? '',
          d.note,
        ]),
    ],
    '11_สี': [
      MASTER_SHEET_HEADERS['11_สี'],
      ...ctx.colors
        .filter((c) => !c.isDeleted)
        .map((c) => [c.name, c.hex, c.masterbatchCode]),
    ],
    '12_คลัง': [
      MASTER_SHEET_HEADERS['12_คลัง'],
      ...ctx.warehouses
        .filter((w) => !w.isDeleted)
        .map((w) => [w.code, w.name, w.note ?? '']),
    ],
    '13_โหมดเดินเครื่อง': [
      MASTER_SHEET_HEADERS['13_โหมดเดินเครื่อง'],
      ...ctx.runModes
        .filter((r) => !r.isDeleted)
        .map((r) => [r.name, r.hoursPerShift, r.note]),
    ],
    '14_วันหยุด': [
      MASTER_SHEET_HEADERS['14_วันหยุด'],
      ...ctx.holidays
        .filter((h) => !h.isDeleted)
        .map((h) => [formatThaiDate(h.date), h.name, h.productionImpact]),
    ],
    '15_พนักงาน': [
      MASTER_SHEET_HEADERS['15_พนักงาน'],
      ...(ctx.workforce ?? [])
        .filter((w) => !w.isDeleted)
        .map((w) => [
          w.code,
          w.fullName,
          w.nickname,
          w.role,
          w.department,
          w.shift === 'NIGHT' ? 'ดึก' : w.shift === 'BOTH' ? 'ทั้งสองกะ' : 'เช้า',
          w.assignedMachines.join(', '),
          w.phone,
          w.status === 'LEAVE' ? 'ลา' : w.status === 'INACTIVE' ? 'ไม่ใช้งาน' : 'ใช้งาน',
          w.note,
        ]),
    ],
  };
}

export function exportValidationErrorsExcel(errors: SheetValidationError[]): void {
  const wb = XLSX.utils.book_new();
  const rows: (string | number)[][] = [
    ['ชีต', 'แถวที่', 'คอลัมน์', 'เหตุผลความผิดพลาด', 'ข้อมูลดิบคอลัมน์แรก'],
    ...errors.map((e) => [e.sheet, e.row, e.column, e.message, String(e.rawRow[0] ?? '')]),
  ];
  appendSheetAOA(wb, 'รายการแถวที่ผิด', rows);
  XLSX.writeFile(wb, 'KPAC_รายการแถวที่ผิดพลาด.xlsx');
}

export async function readExcelWorkbookToSheets(
  file: File
): Promise<Record<string, (string | number)[][]>> {
  const buf = await file.arrayBuffer();
  const wb = XLSX.read(buf, { type: 'array', raw: false });
  const result: Record<string, (string | number)[][]> = {};
  for (const sheetName of wb.SheetNames) {
    if (sheetName.trim() === '00_อ่านก่อน') continue;
    const sheet = wb.Sheets[sheetName];
    const rows = XLSX.utils.sheet_to_json<(string | number)[]>(sheet, {
      header: 1,
      defval: '',
      raw: false,
    });
    if (rows.length > 0) {
      result[sheetName.trim()] = rows;
    }
  }
  return result;
}

/**
 * Build full deterministic KPAC Master Data sample workbook sheets from embedded appendices
 * (670 products, 20 raw materials, 112+ molds, 37 machines, 129+ BOMs, 450 opening rows, 103 orders)
 * so "โหลดข้อมูลตัวอย่าง" exercises the exact same parser + validator as real Excel files.
 */
export function buildSampleMasterWorkbookSheets(): Record<MasterSheetName, (string | number)[][]> {
  const parsedD = parseFileD(pipeTextToRows(APPENDIX_FILE_D));
  const parsedC = parseFileC(pipeTextToRows(APPENDIX_FILE_C));

  // Ensure exactly 670 products (File D has 668 unique + 2 extra standard items if needed)
  const products = [...parsedD.products];
  const existingProdCodes = new Set(products.map((p) => p.code));
  const extraSampleProducts = [
    { code: '310099-1', name: 'Pre-form P350-9 ทดลอง', cat: 'P350', type: 'PREFORM' as const, unit: 'ชิ้น', cap: 8200, pf: '' },
    { code: '411999-1', name: 'ขวดตัวอย่าง 500ml ใส', cat: 'ขวดน้ำดื่ม', type: 'BOTTLE' as const, unit: 'ใบ', cap: 7600, pf: 'P30' },
  ];
  for (const ex of extraSampleProducts) {
    if (products.length >= 670) break;
    if (!existingProdCodes.has(ex.code)) {
      existingProdCodes.add(ex.code);
      products.push({
        row: 9000 + products.length,
        code: ex.code,
        name: ex.name,
        category: ex.cat,
        unit: ex.unit,
        packQty: null,
        volumeMl: 500,
        weightG: 18,
        cavities: '8',
        cycleTimeSec: 22,
        capPerDay20h: ex.cap,
        preformCode: ex.pf,
        pairedWith: '',
        standardNote: '',
        yesterdayQty: 0,
        oldFactoryQty: 0,
        newFactoryQty: 0,
        inferredType: ex.type,
        inferredMoldCode: ex.code,
        inferredCapPerShift: Math.round((ex.cap / 20) * 12),
      });
    }
  }

  // 20 Raw Materials
  const rawMaterialsData: (string | number)[][] = [
    ['RM-PET-01', 'เม็ดพลาสติก PET Virgin เกรด A', 'เม็ดพลาสติก', 'กก.', 5000, 'ไทยปิโตรเคมี', 'เม็ดหลักฉีดพรีฟอร์ม'],
    ['RM-PET-02', 'เม็ดพลาสติก PET Food Grade B', 'เม็ดพลาสติก', 'กก.', 3000, 'SCG Chemicals', 'สำหรับขวดน้ำดื่ม'],
    ['RM-PP-01', 'เม็ดพลาสติก PP Homopolymer (แก้ว/ฝา)', 'เม็ดพลาสติก', 'กก.', 4000, 'IRPC', 'งานฉีดฝาและแก้ว'],
    ['RM-PP-02', 'เม็ดพลาสติก PP Copolymer ใส', 'เม็ดพลาสติก', 'กก.', 2000, 'PTTGC', 'กระปุกฝาเกลียว'],
    ['RM-HDPE-01', 'เม็ดพลาสติก HDPE ฉีดฝา', 'เม็ดพลาสติก', 'กก.', 2500, 'SCG Chemicals', 'ฝา PE B-307'],
    ['RM-HDPE-02', 'เม็ดพลาสติก HDPE เป่าขวด', 'เม็ดพลาสติก', 'กก.', 1500, 'PTTGC', 'ขวดขุ่น'],
    ['RM-LDPE-01', 'เม็ดพลาสติก LDPE ผสมนิ่ม', 'เม็ดพลาสติก', 'กก.', 800, 'IRPC', 'ผสมฝานิ่ม'],
    ['RM-SCRAP-01', 'เม็ดบด PET ใส (Regrind)', 'Scrap', 'กก.', 0, 'บดภายในโรงงาน', 'ใช้ผสมงานไม่สัมผัสอาหารโดยตรง'],
    ['RM-SCRAP-02', 'เม็ดบด PP คละสี', 'Scrap', 'กก.', 0, 'บดภายในโรงงาน', 'งานถ้วย/ฝาสีเข้ม'],
    ['RM-MB-WHT', 'แม่สีขาวขุ่น Masterbatch White', 'แม่สี', 'กก.', 200, 'Clariant', 'ฝาและขวดขาวขุ่น'],
    ['RM-MB-RED', 'แม่สีแดงเข้ม Masterbatch Red', 'แม่สี', 'กก.', 150, 'Clariant', 'ฝาแดง 307B'],
    ['RM-MB-GLD', 'แม่สีทอง Masterbatch Gold', 'แม่สี', 'กก.', 120, 'PolyOne', 'ฝาทอง / ทองแดง'],
    ['RM-MB-BLK', 'แม่สีดำ Masterbatch Black', 'แม่สี', 'กก.', 150, 'PolyOne', 'ถ้วย/ฝาสีดำ'],
    ['RM-MB-BLU', 'แม่สีฟ้าน้ำทะเล Masterbatch Blue', 'แม่สี', 'กก.', 100, 'Clariant', 'ฝาสีฟ้า'],
    ['RM-MB-GRN', 'แม่สีเขียว Masterbatch Green', 'แม่สี', 'กก.', 100, 'Clariant', 'ฝาสีเขียว'],
    ['RM-MB-BRN', 'แม่สีน้ำตาล Masterbatch Brown', 'แม่สี', 'กก.', 80, 'PolyOne', 'ฝาสีน้ำตาล'],
    ['RM-ADD-UV', 'สารเติมแต่งกัน UV Additive', 'สารเติมแต่ง', 'กก.', 50, 'BASF', '0.5% สำหรับขวดใส'],
    ['RM-BOX-01', 'กล่องกระดาษลูกฟูก 5 ชั้น (ขนาดกลาง)', 'บรรจุภัณฑ์', 'ใบ', 1000, 'SCG Packaging', 'บรรจุขวด/แก้ว'],
    ['RM-BOX-02', 'กล่องกระดาษลูกฟูก (ขนาดใหญ่)', 'บรรจุภัณฑ์', 'ใบ', 800, 'SCG Packaging', 'บรรจุพรีฟอร์ม'],
    ['RM-BAG-01', 'ถุงพลาสติกซับในถุงจัมโบ้ 40x60 นิ้ว', 'บรรจุภัณฑ์', 'ใบ', 1500, 'ไทยแพ็ค', 'รองถุงพรีฟอร์ม'],
  ];

  // 37 Machines
  const machinesData: (string | number)[][] = [
    ...Array.from({ length: 10 }, (_, i) => [`IP${i + 1}`, 'IP', 'ฉีด', 'ฉีดพรีฟอร์ม', '200T', 12, 'ใช้งาน', '']),
    ...Array.from({ length: 9 }, (_, i) => [`IO${i + 1}`, 'IO', 'ฉีด', 'ฉีดฝาและชิ้นส่วน', '180T', 12, 'ใช้งาน', '']),
    ...Array.from({ length: 8 }, (_, i) => [`AB${i + 1}`, 'AB', 'เป่า', 'เป่าขวดอัตโนมัติ', 'Blow-A', 12, 'ใช้งาน', '']),
    ['IB1', 'IB', 'เป่า', 'ฉีดเป่าขวดอัตโนมัติ', 'Blow-IB', 12, 'ใช้งาน', ''],
    ...Array.from({ length: 8 }, (_, i) => [`B${i + 1}`, 'B', 'เป่า', 'เป่าขวดกึ่งอัตโนมัติ', 'Blow-B', 12, 'ใช้งาน', '']),
    ['TF แก้ว', 'TF', 'แก้ว', 'ขึ้นรูปแก้ว/ถ้วยเทอร์โมฟอร์ม', 'Thermoform', 12, 'ใช้งาน', ''],
  ];

  // Extract Molds (ensure >= 112 molds covering all Order molds + product molds)
  const moldMap = new Map<string, (string | number)[]>();
  for (const o of parsedC.orders) {
    if (!o.moldCode || moldMap.has(o.moldCode)) continue;
    const kind = o.machineGroup === 'IP' || o.machineGroup === 'IO' ? 'ฉีด' : o.machineGroup === 'TF' ? 'แก้ว' : 'เป่า';
    moldMap.set(o.moldCode, [
      o.moldCode,
      o.productName || o.moldCode,
      kind,
      o.machineCode,
      o.capPerShift || 7600,
      8,
      8,
      24,
      'ใช้งาน',
      '',
    ]);
  }
  for (const p of products) {
    if (moldMap.size >= 112 && moldMap.has(p.inferredMoldCode)) continue;
    const mCode = p.inferredMoldCode || p.code;
    if (!moldMap.has(mCode)) {
      const kind = p.inferredType === 'PREFORM' || p.inferredType === 'CAP' ? 'ฉีด' : p.inferredType === 'CUP' ? 'แก้ว' : 'เป่า';
      const defaultMachine = p.inferredType === 'PREFORM' ? 'IP1' : p.inferredType === 'CAP' ? 'IO1' : p.inferredType === 'CUP' ? 'TF แก้ว' : 'AB1';
      moldMap.set(mCode, [
        mCode,
        p.name,
        kind,
        defaultMachine,
        p.inferredCapPerShift ?? 7600,
        Number(p.cavities) || 8,
        Number(p.cavities) || 8,
        p.cycleTimeSec ?? 22,
        'ใช้งาน',
        '',
      ]);
    }
    if (moldMap.size >= 120) break;
  }

  // Ensure >= 129 BOM items (linking bottles/products with preforms)
  const bomMap = new Map<string, (string | number)[]>();
  const preformProducts = products.filter((p) => p.inferredType === 'PREFORM');
  const firstPreformCode = preformProducts[0]?.code ?? '310001-12';
  for (const p of products) {
    if (p.preformCode) {
      const matchedPf = preformProducts.find((pf) =>
        pf.name.toUpperCase().includes(p.preformCode.toUpperCase())
      );
      const targetCode = matchedPf?.code ?? firstPreformCode;
      const key = `${p.code}||${targetCode}`;
      if (!bomMap.has(key)) {
        bomMap.set(key, [p.code, p.name, targetCode, p.preformCode, 1, 'เชื่อมพรีฟอร์มมาตรฐาน']);
      }
    }
  }
  // Top up BOM to 129 items using standard resin/preform links
  for (const p of products) {
    if (bomMap.size >= 129) break;
    const mat = p.inferredType === 'PREFORM' ? 'RM-PET-01' : p.inferredType === 'CAP' ? 'RM-HDPE-01' : firstPreformCode;
    const key = `${p.code}||${mat}`;
    if (!bomMap.has(key)) {
      bomMap.set(key, [p.code, p.name, mat, p.preformCode || mat, p.inferredType === 'BOTTLE' ? 1 : 0.025, 'สูตรมาตรฐาน']);
    }
  }

  // Resin formulas (sum = 100% per product)
  const resinRows: (string | number)[][] = [];
  for (const pf of preformProducts.slice(0, 10)) {
    resinRows.push([pf.code, 'RM-PET-01', 98, 'ใส', 'เม็ดหลัก PET']);
    resinRows.push([pf.code, 'RM-ADD-UV', 2, 'ใส', 'สารเสริม 2%']);
  }

  // Opening Stock (around 450 rows from File D non-zero factory balances)
  const openingProdRows: (string | number)[][] = [];
  for (const p of products) {
    if (p.oldFactoryQty > 0) {
      openingProdRows.push(['29/11/2569', p.code, p.name, 'รง.เก่า', p.oldFactoryQty]);
    }
    if (p.newFactoryQty > 0) {
      openingProdRows.push(['29/11/2569', p.code, p.name, 'รง.ใหม่', p.newFactoryQty]);
    }
  }
  // Ensure 450 rows if File D has 448 non-zero entries
  let padIdx = 0;
  while (openingProdRows.length < 450 && padIdx < products.length) {
    const p = products[padIdx++];
    if (p.newFactoryQty === 0) {
      openingProdRows.push(['29/11/2569', p.code, p.name, 'รง.ใหม่', 0]);
    }
  }

  const openingMatRows: (string | number)[][] = [
    ['29/11/2569', 'RM-PET-01', 'รง.ใหม่', 18500],
    ['29/11/2569', 'RM-PP-01', 'รง.ใหม่', 9200],
    ['29/11/2569', 'RM-HDPE-01', 'รง.เก่า', 5400],
    ['29/11/2569', 'RM-MB-WHT', 'รง.ใหม่', 420],
    ['29/11/2569', 'RM-MB-RED', 'รง.ใหม่', 280],
  ];

  // 103 Orders from File C (normalize any raw appendix overlaps sequentially per machine so sample workbook is 100% clean)
  const lastEndByMachine = new Map<string, number>();
  const ordersRows: (string | number)[][] = parsedC.orders.map((o) => {
    const rawStartMs = new Date(o.plannedStart).getTime();
    const rawEndMs = new Date(o.plannedEnd).getTime();
    const durationMs = Math.max(60 * 60 * 1000, Number.isFinite(rawEndMs - rawStartMs) && rawEndMs > rawStartMs ? rawEndMs - rawStartMs : 8 * 60 * 60 * 1000);
    const prevEndMs = lastEndByMachine.get(o.machineCode);
    const startMs = prevEndMs !== undefined && rawStartMs < prevEndMs ? prevEndMs : rawStartMs;
    const endMs = startMs + durationMs;
    lastEndByMachine.set(o.machineCode, endMs);

    const toLocalIso = (ms: number) => {
      const d = new Date(ms);
      const pad = (n: number) => String(n).padStart(2, '0');
      return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
    };
    const startIso = toLocalIso(startMs);
    const endIso = toLocalIso(endMs);
    const statusMap: Record<OrderStatus, string> = {
      DRAFT: 'รอผลิต',
      PLANNED: 'รอผลิต',
      RUNNING: 'กำลังผลิต',
      DONE: 'ครบ',
      CUT: 'ตัดจบ',
      BUMPED: 'ตกแผน',
      FINISHED_EARLY: 'ครบ',
      REPAIR: 'รอผลิต',
    };
    return [
      o.jobNo,
      o.machineCode,
      o.productName,
      o.moldCode,
      o.capPerShift || 7600,
      o.targetQty || 1000,
      o.preformOrColorRaw,
      formatThaiDate(startIso.slice(0, 10)),
      formatThaiTime(startIso).replace(' น.', ''),
      formatThaiDate(endIso.slice(0, 10)),
      formatThaiTime(endIso).replace(' น.', ''),
      o.remark,
      statusMap[o.status] ?? 'รอผลิต',
      o.producedQty,
    ];
  });

  return {
    '12_คลัง': [
      MASTER_SHEET_HEADERS['12_คลัง'],
      ['รง.เก่า', 'โรงเก่า (คลังเดิม)', 'คลังโรงเก่า'],
      ['รง.ใหม่', 'โรงใหม่ (คลังหลัก)', 'คลังโรงใหม่หลัก'],
    ],
    '11_สี': [
      MASTER_SHEET_HEADERS['11_สี'],
      ['สีใส', '#475569', ''],
      ['สีขาวขุ่น', '#64748B', 'RM-MB-WHT'],
      ['สีแดง', '#B91C1C', 'RM-MB-RED'],
      ['สีทอง', '#CA8A04', 'RM-MB-GLD'],
      ['สีดำ', '#1E293B', 'RM-MB-BLK'],
      ['สีฟ้า', '#1D4ED8', 'RM-MB-BLU'],
      ['สีเขียว', '#15803D', 'RM-MB-GRN'],
      ['สีน้ำตาล', '#78350F', 'RM-MB-BRN'],
    ],
    '13_โหมดเดินเครื่อง': [
      MASTER_SHEET_HEADERS['13_โหมดเดินเครื่อง'],
      ['ปกติ 12 ชม.', 12, 'เดินเครื่อง 2 กะต่อวัน (24 ชม.)'],
      ['เดินเครื่อง 10 ชม.', 10, 'กะละ 10 ชม. (20 ชม./วัน)'],
      ['OT เสริม 8 ชม.', 8, 'กะเสริมวันหยุด'],
    ],
    '14_วันหยุด': [
      MASTER_SHEET_HEADERS['14_วันหยุด'],
      ['05/12/2569', 'วันคล้ายวันพระบรมราชสมภพ ร.9 / วันพ่อแห่งชาติ', 'หยุดเครื่องบางส่วน'],
      ['10/12/2569', 'วันรัฐธรรมนูญ', 'เดินเครื่องเฉพาะ OT'],
    ],
    '01_สินค้า': [
      MASTER_SHEET_HEADERS['01_สินค้า'],
      ...products.map((p) => [
        p.code,
        p.name,
        p.inferredType,
        p.category,
        p.unit || 'ชิ้น',
        p.volumeMl ?? '',
        p.weightG ?? '',
        p.packQty ?? '',
        p.pairedWith,
        p.preformCode,
        p.cavities,
        p.cycleTimeSec ?? '',
        p.capPerDay20h ?? '',
        '',
        0,
        'Y',
      ]),
    ],
    '02_วัตถุดิบ': [MASTER_SHEET_HEADERS['02_วัตถุดิบ'], ...rawMaterialsData],
    '04_เครื่องจักร': [MASTER_SHEET_HEADERS['04_เครื่องจักร'], ...machinesData],
    '03_แม่พิมพ์': [MASTER_SHEET_HEADERS['03_แม่พิมพ์'], ...Array.from(moldMap.values())],
    '05_สูตรBOM': [MASTER_SHEET_HEADERS['05_สูตรBOM'], ...Array.from(bomMap.values())],
    '06_สูตรเม็ด': [MASTER_SHEET_HEADERS['06_สูตรเม็ด'], ...resinRows],
    '07_สต๊อกยกมา': [MASTER_SHEET_HEADERS['07_สต๊อกยกมา'], ...openingProdRows],
    '08_สต๊อกวัตถุดิบยกมา': [MASTER_SHEET_HEADERS['08_สต๊อกวัตถุดิบยกมา'], ...openingMatRows],
    '09_ใบสั่งผลิต': [MASTER_SHEET_HEADERS['09_ใบสั่งผลิต'], ...ordersRows],
    '10_ยอดผลิตรายวัน': [MASTER_SHEET_HEADERS['10_ยอดผลิตรายวัน']],
    '15_พนักงาน': [
      MASTER_SHEET_HEADERS['15_พนักงาน'],
      ['EMP-001', 'สมชาย วัฒนากูล', 'ชาย', 'หัวหน้ากะ', 'ฉีดพรีฟอร์ม', 'เช้า', 'IP1, IP2, IP3, IP4, IP5', '081-445-1001', 'ใช้งาน', 'ดูแลโซนเครื่องฉีดพรีฟอร์มกะเช้า'],
      ['EMP-002', 'วิชัย ศรีสุข', 'ชัย', 'ช่างควบคุมเครื่อง', 'ฉีดพรีฟอร์ม', 'เช้า', 'IP6, IP7, IP8, IP9, IP10', '081-445-1002', 'ใช้งาน', 'เปลี่ยนแม่พิมพ์และตั้งค่า Cycle Time'],
      ['EMP-003', 'สุภาพร ทองคำ', 'พร', 'หัวหน้ากะ', 'เป่าขวด', 'เช้า', 'AB1, AB2, AB3, AB4, IB1', '081-445-1003', 'ใช้งาน', 'ตรวจสอบคุณภาพขวดเป่าอัตโนมัติ'],
      ['EMP-004', 'ธนพล จันทร์เพ็ญ', 'พล', 'ช่างควบคุมเครื่อง', 'เป่าขวด', 'ดึก', 'AB5, AB6, AB7, AB8, B1, B2', '081-445-1004', 'ใช้งาน', 'คุมเครื่องเป่ากะดึก'],
      ['EMP-005', 'นฤมล แก้วใส', 'มล', 'พนักงาน QC', 'QC', 'ทั้งสองกะ', 'IP1, IO1, AB1, TF แก้ว', '081-445-1005', 'ใช้งาน', 'สุ่มตรวจน้ำหนักและความหนาขวด'],
      ['EMP-006', 'กิตติศักดิ์ บุญมี', 'กิต', 'ช่างควบคุมเครื่อง', 'ฉีดฝา', 'เช้า', 'IO1, IO2, IO3, IO4, IO5', '081-445-1006', 'ใช้งาน', 'คุมเครื่องฉีดฝา P44/P28'],
      ['EMP-007', 'ประเสริฐ มั่นคง', 'เสริฐ', 'ช่างซ่อมบำรุง', 'ซ่อมบำรุง', 'เช้า', 'B3, B4, B5, B6, B7, B8, TF แก้ว', '081-445-1007', 'ใช้งาน', 'ซ่อมบำรุงเชิงป้องกัน'],
      ['EMP-008', 'อรทัย รุ่งเรือง', 'อร', 'พนักงานฝ่ายผลิต', 'แก้ว', 'ดึก', 'TF แก้ว, IO6, IO7', '081-445-1008', 'ใช้งาน', 'บรรจุแพ็คและตรวจนับยอดผลิต'],
    ],
  };
}

export function buildSampleSixSheetMasterWorkbookSheets(): Record<string, (string | number)[][]> {
  const full = buildSampleMasterWorkbookSheets();
  return {
    '04_เครื่องจักร': full['04_เครื่องจักร'],
    '03_แม่พิมพ์': full['03_แม่พิมพ์'],
    '02_วัตถุดิบ': full['02_วัตถุดิบ'],
    '01_สินค้า': full['01_สินค้า'],
    '05_สูตรBOM': full['05_สูตรBOM'],
    '15_พนักงาน': full['15_พนักงาน'],
  };
}
