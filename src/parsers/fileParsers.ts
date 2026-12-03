import * as XLSX from 'xlsx';
import type {
  ImportFileType,
  MachineGroup,
  OrderStatus,
  ProductType,
} from '../types/erp';
import { parseThaiDateTimeToISO, parseThaiDateToISO } from '../utils/thaiDate';

export interface ParseWarning {
  row: number;
  fileType: ImportFileType;
  code?: string;
  message: string;
  severity: 'warning' | 'error';
}

export interface ParsedFileDProduct {
  row: number;
  category: string;
  pairedWith: string;
  volumeMl: number | null;
  capPerDay20h: number | null;
  cycleTimeSec: number | null;
  cavities: string;
  weightG: number | null;
  packQty: number | null;
  preformCode: string;
  unit: string;
  code: string;
  standardNote: string;
  name: string;
  yesterdayQty: number;
  oldFactoryQty: number;
  newFactoryQty: number;
  inferredType: ProductType;
  inferredMoldCode: string;
  inferredCapPerShift: number | null;
}

export interface ParsedFileDResult {
  fileType: 'FILE_D';
  products: ParsedFileDProduct[];
  warnings: ParseWarning[];
}

export interface ParsedReceiptRow {
  row: number;
  date: string; // YYYY-MM-DD
  rawDate: string;
  docNo: string;
  productCode: string;
  productName: string;
  unit: string;
  branch: string;
  jobNo: string;
  warehouseCode: string;
  locationCode: string;
  qty: number;
}

export interface ParsedFileAResult {
  fileType: 'FILE_A';
  dateRangeLabel: string;
  rows: ParsedReceiptRow[];
  declaredGrandTotal: number | null;
  computedGrandTotal: number;
  warnings: ParseWarning[];
}

export interface ParsedIssueRow {
  row: number;
  date: string; // YYYY-MM-DD
  rawDate: string;
  docNo: string;
  docType: string;
  branch: string;
  remark: string; // e.g., LC1860รอบ4
  productCode: string;
  productName: string;
  unit: string;
  jobNo: string;
  warehouseCode: string;
  locationCode: string;
  qty: number;
}

export interface ParsedFileBResult {
  fileType: 'FILE_B';
  dateRangeLabel: string;
  rows: ParsedIssueRow[];
  declaredGrandTotal: number | null;
  computedGrandTotal: number;
  warnings: ParseWarning[];
}

export interface ParsedPlanOrder {
  row: number;
  machineCode: string;
  machineGroup: MachineGroup;
  seq: number;
  productName: string;
  moldCode: string;
  capPerShift: number;
  targetQty: number;
  preformOrColorRaw: string;
  plannedStart: string;
  plannedEnd: string;
  jobNo: string;
  remark: string;
  status: OrderStatus;
  rawStatusText: string;
  producedQty: number;
  remainingQty: number;
  isOT: boolean;
  isTrial: boolean;
  isInsert: boolean;
}

export interface ParsedFileCResult {
  fileType: 'FILE_C';
  periodLabel: string;
  revLabel: string;
  orders: ParsedPlanOrder[];
  warnings: ParseWarning[];
}

function cleanCell(v: unknown): string {
  if (v === null || v === undefined) return '';
  return String(v).trim();
}

function parseNum(v: unknown): number | null {
  const s = cleanCell(v).replace(/,/g, '');
  if (!s || s === '-') return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

export function pipeTextToRows(text: string): string[][] {
  return text
    .split(/\r?\n/)
    .map((line) => line.trimEnd())
    .filter((line) => line.trim().length > 0)
    .map((line) => line.split('|').map((cell) => cell.trim()));
}

export function workbookToRows(buffer: ArrayBuffer): { sheetName: string; rows: string[][] }[] {
  const wb = XLSX.read(buffer, { type: 'array', cellDates: false });
  return wb.SheetNames.map((sheetName) => {
    const ws = wb.Sheets[sheetName];
    const rawRows = XLSX.utils.sheet_to_json<unknown[]>(ws, { header: 1, raw: false, defval: '' });
    const rows = rawRows
      .map((r) => (Array.isArray(r) ? r.map((c) => cleanCell(c)) : []))
      .filter((r) => r.some((c) => c.length > 0));
    return { sheetName, rows };
  });
}

export function detectFileType(rows: string[][], fileName = ''): ImportFileType {
  const headText = rows
    .slice(0, 12)
    .map((r) => r.join(' '))
    .join('\n');

  if (headText.includes('รายงานแผนรับสินค้าผลิตเสร็จ') || headText.includes('ICCP')) {
    return 'FILE_A';
  }
  if (headText.includes('รายงานใบเบิก') || headText.includes('ICII')) {
    return 'FILE_B';
  }
  if (
    headText.includes('รหัสแม่พิมพ์') ||
    headText.includes('Cap ต่อกะ') ||
    headText.includes('เลขที่ใบสั่งผลิต') ||
    /^(IP|IO|AB|IB|B)\d+/.test(rows[0]?.[0] ?? '')
  ) {
    return 'FILE_C';
  }
  if (
    headText.includes('ยอดเมื่อวาน') ||
    headText.includes('โรงเก่า') ||
    headText.includes('โรงใหม่') ||
    headText.includes('ใช้คู่กับ')
  ) {
    return 'FILE_D';
  }

  const lower = fileName.toLowerCase();
  if (lower.includes('รับ') || lower.includes('receipt')) return 'FILE_A';
  if (lower.includes('เบิก') || lower.includes('issue')) return 'FILE_B';
  if (lower.includes('แผน') || lower.includes('plan')) return 'FILE_C';
  return 'FILE_D';
}

export function inferProductType(code: string, name: string, category: string): ProductType {
  const upperName = name.toUpperCase();
  const upperCat = category.toUpperCase();
  if (code.startsWith('3') || upperName.includes('PRE-FORM') || upperCat.includes('PRE-FORM')) {
    return 'PREFORM';
  }
  if (name.includes('ถ้วย') || upperName.includes('CUP')) {
    return 'CUP';
  }
  if (
    name.includes('ฝา') &&
    !name.includes('กระปุกฝาเกลียว') &&
    !name.includes('ชุดกระปุก')
  ) {
    return 'CAP';
  }
  if (
    name.includes('กระปุก') ||
    upperName.startsWith('QE') ||
    code.startsWith('410') ||
    code.startsWith('411')
  ) {
    return 'BOTTLE';
  }
  if (name.includes('ก้านหูหิ้ว') || name.includes('แผ่นโฟม') || name.includes('ฟอยล์') || name.includes('หลอด')) {
    return 'OTHER';
  }
  return 'OTHER';
}

export function inferMoldCode(code: string, name: string): string {
  const pf = name.match(/Pre-form\s+([A-Za-z0-9.\-]+)/i);
  if (pf) return pf[1];
  const cap = name.match(/(C\d+(?:-\d+)?|307[AB](?:-\d+)?|211[AB])/i);
  if (cap) return cap[1];
  const qe = name.match(/(QE\d+(?:-\d+)?)/i);
  if (qe) return qe[1];
  const jar = name.match(/(A\d{2}|B\d{2}(?:-\d+)?|S01|SC\d+-\d+)/i);
  if (jar) return jar[1];
  return code;
}

export function inferMachineGroup(machineCode: string): MachineGroup {
  const c = machineCode.toUpperCase().trim();
  if (c.startsWith('IP')) return 'IP';
  if (c.startsWith('IO')) return 'IO';
  if (c.startsWith('AB')) return 'AB';
  if (c.startsWith('IB')) return 'IB';
  if (c.startsWith('TF')) return 'TF';
  return 'B';
}

function normalizeWarehouseCode(raw: string): string {
  const s = raw.replace(/\.+$/, '').trim();
  if (s.includes('เก่า') || s.toUpperCase() === 'OLD') return 'รง.เก่า';
  if (s.includes('ใหม่') || s.toUpperCase() === 'NEW') return 'รง.ใหม่';
  return s || 'รง.ใหม่';
}

// ============================================================
// PARSER D: รายงานยอดสินค้า (รวมทุกยอด) -> Product Master + Opening
// ============================================================
export function parseFileD(rows: string[][]): ParsedFileDResult {
  const warnings: ParseWarning[] = [];
  const products: ParsedFileDProduct[] = [];
  const seenCodes = new Set<string>();

  if (rows.length === 0) {
    warnings.push({
      row: 1,
      fileType: 'FILE_D',
      message: 'ไม่พบข้อมูลในไฟล์รายงานยอดสินค้า',
      severity: 'error',
    });
    return { fileType: 'FILE_D', products, warnings };
  }

  // Locate header row
  let headerIdx = rows.findIndex(
    (r) =>
      r.some((c) => c.includes('รหัสสินค้า')) &&
      (r.some((c) => c.includes('ชื่อสินค้า')) || r.some((c) => c.includes('โรงใหม่')))
  );
  if (headerIdx === -1) headerIdx = 0;

  const header = rows[headerIdx].map((h) => h.trim());
  const findCol = (preds: ((h: string) => boolean)[]) => {
    for (const p of preds) {
      const idx = header.findIndex(p);
      if (idx !== -1) return idx;
    }
    return -1;
  };

  const colCat = findCol([(h) => h === 'หมวด']);
  const colPaired = findCol([(h) => h.includes('ใช้คู่กับ')]);
  const colMl = findCol([(h) => h === 'ml' || h.includes('ความจุ')]);
  const colCap20 = findCol([(h) => h.includes('แคป/วัน')]);
  const colCt = findCol([(h) => h === 'CT' || h.toLowerCase().includes('cycle')]);
  const colCav = findCol([(h) => h.startsWith('Cav')]);
  const colWeight = findCol([(h) => h.includes('น้ำหนัก')]);
  const colPack = findCol([(h) => h.includes('แพค') || h.includes('แพ็ค')]);
  const colPreform = findCol([(h) => h.includes('พรีฟอร์ม')]);
  const colUnit = findCol([(h) => h.includes('หน่วย')]);
  const colCode = findCol([(h) => h.includes('รหัสสินค้า')]);
  const colStd = findCol([(h) => h.includes('มอก')]);
  const colName = findCol([(h) => h.includes('ชื่อสินค้า')]);
  const colYest = findCol([(h) => h.includes('ยอดเมื่อวาน')]);
  const colOld = findCol([(h) => h.includes('โรงเก่า')]);
  const colNew = findCol([(h) => h.includes('โรงใหม่')]);

  // Fallback indices matching appendix D when header uses exact 15 columns
  const idxCat = colCat !== -1 ? colCat : 0;
  const idxPaired = colPaired !== -1 ? colPaired : 1;
  const idxMl = colMl !== -1 ? colMl : 2;
  const idxCap20 = colCap20 !== -1 ? colCap20 : 3;
  const idxCt = colCt !== -1 ? colCt : 4;
  const idxCav = colCav !== -1 ? colCav : 5;
  const idxWeight = colWeight !== -1 ? colWeight : 6;
  const idxPack = colPack !== -1 ? colPack : 7;
  const idxPreform = colPreform !== -1 ? colPreform : 8;
  const idxUnit = colUnit !== -1 ? colUnit : 9;
  const idxCode = colCode !== -1 ? colCode : 10;
  const idxName = colName !== -1 ? colName : 11;
  const idxYest = colYest !== -1 ? colYest : 12;
  const idxOld = colOld !== -1 ? colOld : 13;
  const idxNew = colNew !== -1 ? colNew : 14;

  let currentCategory = 'ทั่วไป';

  for (let i = headerIdx + 1; i < rows.length; i++) {
    const r = rows[i];
    const rowNum = i + 1;
    const rawCat = cleanCell(r[idxCat]);
    const code = cleanCell(r[idxCode]);
    const name = cleanCell(r[idxName]);

    if (rawCat) {
      currentCategory = rawCat;
    }

    // Group header row with no product code
    if (!code && !name) continue;
    if (!code && name) {
      currentCategory = name;
      continue;
    }

    if (!code) {
      warnings.push({
        row: rowNum,
        fileType: 'FILE_D',
        message: `แถวที่ ${rowNum} ไม่มีรหัสสินค้า (ชื่อสินค้า: "${name}") ข้ามรายการนี้`,
        severity: 'warning',
      });
      continue;
    }

    if (seenCodes.has(code)) {
      warnings.push({
        row: rowNum,
        fileType: 'FILE_D',
        code,
        message: `แถวที่ ${rowNum} พบรหัสสินค้าซ้ำ "${code}" (${name}) — ใช้รายการแรกและรวมยอดไม่ได้อัตโนมัติ กรุณาตรวจสอบ`,
        severity: 'warning',
      });
      continue;
    }
    seenCodes.add(code);

    const cap20 = parseNum(r[idxCap20]);
    const yest = parseNum(r[idxYest]) ?? 0;
    const oldQty = parseNum(r[idxOld]) ?? 0;
    const newQty = parseNum(r[idxNew]) ?? 0;
    const inferredType = inferProductType(code, name, currentCategory);

    products.push({
      row: rowNum,
      category: currentCategory,
      pairedWith: cleanCell(r[idxPaired]),
      volumeMl: parseNum(r[idxMl]),
      capPerDay20h: cap20,
      cycleTimeSec: parseNum(r[idxCt]),
      cavities: cleanCell(r[idxCav]),
      weightG: parseNum(r[idxWeight]),
      packQty: parseNum(r[idxPack]),
      preformCode: cleanCell(r[idxPreform]),
      unit: cleanCell(r[idxUnit]) || 'ชิ้น',
      code,
      standardNote: colStd !== -1 ? cleanCell(r[colStd]) : '',
      name: name || code,
      yesterdayQty: yest,
      oldFactoryQty: oldQty,
      newFactoryQty: newQty,
      inferredType,
      inferredMoldCode: inferMoldCode(code, name),
      inferredCapPerShift: cap20 ? Math.round((cap20 * 12) / 20) : null,
    });
  }

  return { fileType: 'FILE_D', products, warnings };
}

// ============================================================
// PARSER A: รายงานแผนรับสินค้าผลิตเสร็จ (แบบสรุป) -> PRODUCED
// ============================================================
export function parseFileA(rows: string[][]): ParsedFileAResult {
  const warnings: ParseWarning[] = [];
  const parsedRows: ParsedReceiptRow[] = [];
  let dateRangeLabel = '';
  let declaredGrandTotal: number | null = null;

  let currentCode = '';
  let currentName = '';
  let groupItems: ParsedReceiptRow[] = [];

  for (let i = 0; i < rows.length; i++) {
    const r = rows[i].filter((c) => c !== '');
    const rowNum = i + 1;
    if (r.length === 0) continue;

    const first = r[0];
    const joined = r.join(' ');

    // Skip repeated report page headers
    if (
      first.includes('บริษัท เคแพค') ||
      first.includes('รายงานแผนรับสินค้าผลิตเสร็จ') ||
      first.startsWith('พิมพ์วันที่') ||
      first.startsWith('รหัสสินค้า') ||
      first.startsWith('วันที่เอกสาร') ||
      joined.includes('หน้า ') && joined.includes(' / ')
    ) {
      continue;
    }

    if (first.startsWith('จากวันที่เอกสาร')) {
      dateRangeLabel = first;
      continue;
    }

    // Grand total row
    if (first === 'รวมทั้งสิ้น') {
      const gt = parseNum(r[r.length - 1]);
      if (gt !== null) declaredGrandTotal = gt;
      continue;
    }

    // Group subtotal row: รวม | 2 | รายการ | 15120
    if (first === 'รวม') {
      const expectedCount = parseNum(r[1]);
      const expectedSum = parseNum(r[r.length - 1]);
      const actualSum = groupItems.reduce((acc, it) => acc + it.qty, 0);
      if (expectedCount !== null && expectedCount !== groupItems.length) {
        warnings.push({
          row: rowNum,
          fileType: 'FILE_A',
          code: currentCode,
          message: `แถวที่ ${rowNum} กลุ่ม ${currentCode}: จำนวนรายการไม่ตรงกับหัวสรุป (อ่านได้ ${groupItems.length} รายการ แต่รายงานระบุ ${expectedCount} รายการ)`,
          severity: 'warning',
        });
      }
      if (expectedSum !== null && Math.abs(expectedSum - actualSum) > 0.001) {
        warnings.push({
          row: rowNum,
          fileType: 'FILE_A',
          code: currentCode,
          message: `แถวที่ ${rowNum} กลุ่ม ${currentCode}: ยอดรวมไม่ตรง (อ่านได้ ${actualSum.toLocaleString()} แต่รายงานระบุ ${expectedSum.toLocaleString()})`,
          severity: 'error',
        });
      }
      groupItems = [];
      continue;
    }

    // Check if detail row (starts with date like 30/11/2569)
    const isDateLike = /^\d{1,2}[\/\-]\d{1,2}[\/\-]\d{2,4}$/.test(first);
    if (isDateLike) {
      if (!currentCode) {
        warnings.push({
          row: rowNum,
          fileType: 'FILE_A',
          message: `แถวที่ ${rowNum} พบรายการวันที่ ${first} แต่ไม่มีหัวกลุ่มรหัสสินค้า`,
          severity: 'error',
        });
        continue;
      }

      const dateRes = parseThaiDateToISO(first);
      if (!dateRes.isoDate) {
        warnings.push({
          row: rowNum,
          fileType: 'FILE_A',
          code: currentCode,
          message: `แถวที่ ${rowNum}: ${dateRes.warning ?? 'อ่านวันที่ไม่สำเร็จ'}`,
          severity: 'error',
        });
        continue;
      }
      if (dateRes.warning) {
        warnings.push({
          row: rowNum,
          fileType: 'FILE_A',
          code: currentCode,
          message: `แถวที่ ${rowNum}: ${dateRes.warning}`,
          severity: 'warning',
        });
      }

      const docNo = r[1] ?? '';
      const unit = r[2] ?? 'ชิ้น';
      const branch = r[3] ?? '';
      const qty = parseNum(r[r.length - 1]);

      // Find warehouse & job dynamically across middle columns
      let warehouseCode = 'รง.ใหม่';
      let locationCode = '#รง.ใหม่';
      let jobNo = '';
      for (let c = 4; c < r.length - 1; c++) {
        const val = r[c];
        if (val.startsWith('#')) {
          locationCode = val;
        } else if (val.includes('รง.')) {
          warehouseCode = normalizeWarehouseCode(val);
        } else if (/^B\d{4}-\d+/i.test(val)) {
          jobNo = val.toUpperCase();
        }
      }

      if (qty === null || qty < 0) {
        warnings.push({
          row: rowNum,
          fileType: 'FILE_A',
          code: currentCode,
          message: `แถวที่ ${rowNum} (${currentCode} / ${docNo}): จำนวนรับผลิตผิดปกติ ("${r[r.length - 1]}")`,
          severity: 'error',
        });
        continue;
      }

      const item: ParsedReceiptRow = {
        row: rowNum,
        date: dateRes.isoDate,
        rawDate: first,
        docNo,
        productCode: currentCode,
        productName: currentName,
        unit,
        branch,
        jobNo,
        warehouseCode,
        locationCode,
        qty,
      };
      parsedRows.push(item);
      groupItems.push(item);
      continue;
    }

    // Otherwise this is a Product Group Header: [productCode, productName]
    if (r.length >= 2) {
      currentCode = r[0];
      currentName = r[1];
      groupItems = [];
    } else {
      warnings.push({
        row: rowNum,
        fileType: 'FILE_A',
        message: `แถวที่ ${rowNum} รูปแบบไม่รู้จัก: "${joined}"`,
        severity: 'warning',
      });
    }
  }

  const computedGrandTotal = parsedRows.reduce((s, r) => s + r.qty, 0);
  if (declaredGrandTotal !== null && Math.abs(declaredGrandTotal - computedGrandTotal) > 0.001) {
    warnings.push({
      row: rows.length,
      fileType: 'FILE_A',
      message: `ยอดรวมทั้งสิ้นไม่ตรงกัน: อ่านได้ ${computedGrandTotal.toLocaleString()} แต่ท้ายรายงานระบุ ${declaredGrandTotal.toLocaleString()}`,
      severity: 'error',
    });
  }

  return {
    fileType: 'FILE_A',
    dateRangeLabel,
    rows: parsedRows,
    declaredGrandTotal,
    computedGrandTotal,
    warnings,
  };
}

// ============================================================
// PARSER B: รายงานใบเบิก (แบบแจกแจง) -> ISSUED
// ============================================================
export function parseFileB(rows: string[][]): ParsedFileBResult {
  const warnings: ParseWarning[] = [];
  const parsedRows: ParsedIssueRow[] = [];
  let dateRangeLabel = '';
  let declaredGrandTotal: number | null = null;

  let currentDocDate = '';
  let currentRawDate = '';
  let currentDocNo = '';
  let currentDocType = 'เบิกใช้';
  let currentBranch = '';
  let currentRemark = '';
  let docItems: ParsedIssueRow[] = [];

  for (let i = 0; i < rows.length; i++) {
    const r = rows[i].filter((c) => c !== '');
    const rowNum = i + 1;
    if (r.length === 0) continue;

    const first = r[0];
    const joined = r.join(' ');

    // Skip repeated page headers
    if (
      first.includes('บริษัท เคแพค') ||
      first.includes('รายงานใบเบิก') ||
      first.startsWith('พิมพ์วันที่') ||
      first.startsWith('วันที่เอกสาร') ||
      first.startsWith('รหัสสินค้า') ||
      (joined.includes('หน้า ') && joined.includes(' / '))
    ) {
      continue;
    }

    if (first.startsWith('จากวันที่เอกสาร')) {
      dateRangeLabel = first;
      continue;
    }

    if (first === 'รวมทั้งสิ้น') {
      const gt = parseNum(r[r.length - 1]);
      if (gt !== null) declaredGrandTotal = gt;
      continue;
    }

    if (first === 'รวม') {
      const expectedCount = parseNum(r[1]);
      const expectedSum = parseNum(r[r.length - 1]);
      const actualSum = docItems.reduce((acc, it) => acc + it.qty, 0);
      if (expectedCount !== null && expectedCount !== docItems.length) {
        warnings.push({
          row: rowNum,
          fileType: 'FILE_B',
          code: currentDocNo,
          message: `แถวที่ ${rowNum} เอกสาร ${currentDocNo}: จำนวนรายการไม่ตรง (อ่านได้ ${docItems.length} แต่รายงานระบุ ${expectedCount})`,
          severity: 'warning',
        });
      }
      if (expectedSum !== null && Math.abs(expectedSum - actualSum) > 0.001) {
        warnings.push({
          row: rowNum,
          fileType: 'FILE_B',
          code: currentDocNo,
          message: `แถวที่ ${rowNum} เอกสาร ${currentDocNo}: ยอดรวมไม่ตรง (อ่านได้ ${actualSum.toLocaleString()} แต่รายงานระบุ ${expectedSum.toLocaleString()})`,
          severity: 'error',
        });
      }
      docItems = [];
      continue;
    }

    // Document Header row: starts with Thai date dd/mm/yyyy
    if (/^\d{1,2}[\/\-]\d{1,2}[\/\-]\d{2,4}$/.test(first)) {
      const dateRes = parseThaiDateToISO(first);
      if (!dateRes.isoDate) {
        warnings.push({
          row: rowNum,
          fileType: 'FILE_B',
          message: `แถวที่ ${rowNum}: ${dateRes.warning ?? 'อ่านวันที่เอกสารไม่สำเร็จ'}`,
          severity: 'error',
        });
        continue;
      }
      if (dateRes.warning) {
        warnings.push({
          row: rowNum,
          fileType: 'FILE_B',
          message: `แถวที่ ${rowNum}: ${dateRes.warning}`,
          severity: 'warning',
        });
      }

      currentDocDate = dateRes.isoDate;
      currentRawDate = first;
      currentDocNo = r[1] ?? '';
      currentDocType = r[2] ?? 'เบิกใช้';
      currentBranch = r[3] ?? '';
      // Remark like LC1860รอบ4 is typically last column
      currentRemark = r.length >= 5 ? r[r.length - 1] : '';
      docItems = [];
      continue;
    }

    // Item line under current document
    if (!currentDocNo) {
      warnings.push({
        row: rowNum,
        fileType: 'FILE_B',
        message: `แถวที่ ${rowNum} พบรายการสินค้า "${first}" แต่ไม่พบหัวใบเบิก`,
        severity: 'error',
      });
      continue;
    }

    const productCode = r[0];
    const productName = r[1] ?? '';
    const unit = r[2] ?? 'ชิ้น';

    // Handle Excel export with optional cost columns at the end
    // In pipe appendix: code | name | unit | warehouse | location | qty
    let warehouseCode = 'รง.ใหม่';
    let locationCode = '#รง.ใหม่';
    let jobNo = '';
    let qty: number | null = null;

    // Search for warehouse and qty
    for (let c = 3; c < r.length; c++) {
      const val = r[c];
      if (val.startsWith('#')) {
        locationCode = val;
      } else if (val.includes('รง.')) {
        warehouseCode = normalizeWarehouseCode(val);
      } else if (/^B\d{4}-\d+/i.test(val)) {
        jobNo = val.toUpperCase();
      }
    }

    // If there are cost columns in Excel (ต้นทุน/หน่วย, จำนวนเงิน), qty is right after #location
    const locIdx = r.findIndex((c, idx) => idx >= 3 && c.startsWith('#'));
    if (locIdx !== -1 && r[locIdx + 1]) {
      qty = parseNum(r[locIdx + 1]);
    }
    if (qty === null) {
      qty = parseNum(r[r.length - 1]);
    }

    if (qty === null || qty < 0) {
      warnings.push({
        row: rowNum,
        fileType: 'FILE_B',
        code: productCode,
        message: `แถวที่ ${rowNum} (${currentDocNo} / ${productCode}): จำนวนเบิกไม่ถูกต้อง`,
        severity: 'error',
      });
      continue;
    }

    const item: ParsedIssueRow = {
      row: rowNum,
      date: currentDocDate,
      rawDate: currentRawDate,
      docNo: currentDocNo,
      docType: currentDocType,
      branch: currentBranch,
      remark: currentRemark,
      productCode,
      productName,
      unit,
      jobNo,
      warehouseCode,
      locationCode,
      qty,
    };
    parsedRows.push(item);
    docItems.push(item);
  }

  const computedGrandTotal = parsedRows.reduce((s, r) => s + r.qty, 0);
  if (declaredGrandTotal !== null && Math.abs(declaredGrandTotal - computedGrandTotal) > 0.001) {
    warnings.push({
      row: rows.length,
      fileType: 'FILE_B',
      message: `ยอดรวมใบเบิกไม่ตรงกัน: อ่านได้ ${computedGrandTotal.toLocaleString()} แต่ท้ายรายงานระบุ ${declaredGrandTotal.toLocaleString()}`,
      severity: 'error',
    });
  }

  return {
    fileType: 'FILE_B',
    dateRangeLabel,
    rows: parsedRows,
    declaredGrandTotal,
    computedGrandTotal,
    warnings,
  };
}

// ============================================================
// PARSER C: แผนการผลิต -> ProductionOrder[]
// ============================================================
export function parseFileC(rows: string[][]): ParsedFileCResult {
  const warnings: ParseWarning[] = [];
  const orders: ParsedPlanOrder[] = [];

  let periodLabel = '30 พ.ย. - 06 ธ.ค. 2569';
  let revLabel = 'REV.02';

  // Detect whether rows come from raw Excel (with header rows & extra left/right cols) or 13-col appendix format
  let startRow = 0;
  let isFullExcel = false;
  let colMap = {
    machine: 0,
    productName: 1,
    moldCode: 2,
    capPerShift: 3,
    targetQty: 4,
    preformOrColor: 5,
    start: 6,
    end: 7,
    jobNo: 8,
    remark: 9,
    status: 10,
    producedQty: 11,
    remainingQty: 12,
  };

  for (let i = 0; i < Math.min(rows.length, 6); i++) {
    const line = rows[i].join(' ');
    const revM = line.match(/REV\.?\s*\d+/i);
    if (revM) revLabel = revM[0].toUpperCase().replace(/\s+/g, '');
    if (line.includes('ประจำวันที่')) {
      periodLabel = line.replace(/.*ประจำวันที่\s*/, '').trim();
    }
    if (rows[i].some((c) => c.includes('เลขที่ใบสั่งผลิต') || c.includes('Cap ต่อกะ'))) {
      isFullExcel = true;
      startRow = i + 1;
      const hdr = rows[i];
      const find = (k: string) => hdr.findIndex((h) => h.includes(k));
      colMap = {
        machine: find('เครื่อง') !== -1 ? find('เครื่อง') : 6,
        productName: find('รายการสินค้า') !== -1 ? find('รายการสินค้า') : 7,
        moldCode: find('รหัสแม่พิมพ์') !== -1 ? find('รหัสแม่พิมพ์') : 8,
        capPerShift: find('Cap ต่อกะ') !== -1 ? find('Cap ต่อกะ') : 9,
        targetQty: find('ยอดผลิต') !== -1 ? find('ยอดผลิต') : 10,
        preformOrColor: find('สี') !== -1 ? find('สี') : 11,
        start: find('เริ่มผลิต') !== -1 ? find('เริ่มผลิต') : 12,
        end: find('กำหนดแล้วเสร็จ') !== -1 ? find('กำหนดแล้วเสร็จ') : 13,
        jobNo: find('เลขที่ใบสั่งผลิต') !== -1 ? find('เลขที่ใบสั่งผลิต') : 14,
        remark: find('หมายเหตุ') !== -1 ? find('หมายเหตุ') : 15,
        status: find('สถานะ') !== -1 ? find('สถานะ') : 16,
        producedQty: find('ยอดการผลิตได้') !== -1 ? find('ยอดการผลิตได้') : 17,
        remainingQty: find('ยอดคงเหลือ') !== -1 ? find('ยอดคงเหลือ') : 18,
      };
      break;
    }
  }

  let lastMachine = '';
  const machineSeqCounter = new Map<string, number>();

  for (let i = startRow; i < rows.length; i++) {
    const r = rows[i];
    const rowNum = i + 1;
    // Skip empty or #REF! lines
    if (r.every((c) => !c || c === '#REF!')) continue;
    if (isFullExcel && r[colMap.productName] === '#REF!') continue;

    const rawMachine = cleanCell(r[colMap.machine]);
    const machineCode = rawMachine || lastMachine;
    if (rawMachine) lastMachine = rawMachine;

    const productName = cleanCell(r[colMap.productName]);
    if (!productName) continue;

    // Marker rows for previous order: ตกแผน / จบเร็วกว่าแผน
    if (productName === 'ตกแผน' || productName === 'จบเร็วกว่าแผน') {
      const prev = orders[orders.length - 1];
      if (prev) {
        prev.status = productName === 'ตกแผน' ? 'BUMPED' : 'FINISHED_EARLY';
        prev.rawStatusText = productName;
      }
      continue;
    }

    const moldCode = cleanCell(r[colMap.moldCode]);
    const capPerShift = parseNum(r[colMap.capPerShift]) ?? 0;
    const targetQty = parseNum(r[colMap.targetQty]) ?? 0;
    const preformOrColorRaw = cleanCell(r[colMap.preformOrColor]);
    const rawStart = cleanCell(r[colMap.start]);
    const rawEnd = cleanCell(r[colMap.end]);
    const jobNo = cleanCell(r[colMap.jobNo]);
    const remark = cleanCell(r[colMap.remark]);
    const rawStatus = cleanCell(r[colMap.status]);
    const producedQty = parseNum(r[colMap.producedQty]) ?? 0;
    const remainingQty = producedQty - targetQty;

    const parsedStart = parseThaiDateTimeToISO(rawStart);
    const parsedEnd = parseThaiDateTimeToISO(rawEnd);

    if (parsedStart.warning) {
      warnings.push({
        row: rowNum,
        fileType: 'FILE_C',
        code: jobNo || productName,
        message: `แถวที่ ${rowNum} (${jobNo || machineCode}): ${parsedStart.warning}`,
        severity: 'warning',
      });
    }
    if (parsedEnd.warning) {
      warnings.push({
        row: rowNum,
        fileType: 'FILE_C',
        code: jobNo || productName,
        message: `แถวที่ ${rowNum} (${jobNo || machineCode}): ${parsedEnd.warning}`,
        severity: 'warning',
      });
    }

    if (!parsedStart.isoDateTime || !parsedEnd.isoDateTime) {
      warnings.push({
        row: rowNum,
        fileType: 'FILE_C',
        code: jobNo || productName,
        message: `แถวที่ ${rowNum} (${jobNo || machineCode}): อ่านวัน-เวลาเริ่มหรือเสร็จไม่สมบูรณ์ ("${rawStart}" - "${rawEnd}")`,
        severity: 'warning',
      });
    }

    if (
      parsedStart.isoDateTime &&
      parsedEnd.isoDateTime &&
      parsedEnd.isoDateTime < parsedStart.isoDateTime
    ) {
      warnings.push({
        row: rowNum,
        fileType: 'FILE_C',
        code: jobNo || productName,
        message: `แถวที่ ${rowNum} (${jobNo} บน ${machineCode}): เวลาเสร็จ (${rawEnd}) อยู่ก่อนเวลาเริ่ม (${rawStart}) กรุณาตรวจสอบ`,
        severity: 'warning',
      });
    }

    if (jobNo && !/^B\d{4}-\d+$/i.test(jobNo)) {
      warnings.push({
        row: rowNum,
        fileType: 'FILE_C',
        code: jobNo,
        message: `แถวที่ ${rowNum} (${machineCode} ${productName}): เลขที่ใบสั่งผลิต "${jobNo}" ไม่ตรงรูปแบบ B{ปี}{เดือน}-{เลขรัน}`,
        severity: 'warning',
      });
    }

    let status: OrderStatus = 'PLANNED';
    if (rawStatus === 'ครบ' || (targetQty > 0 && producedQty >= targetQty)) {
      status = 'DONE';
    } else if (rawStatus === 'ตัดจบ') {
      status = 'CUT';
    } else if (rawStatus === 'ซ่อม') {
      status = 'REPAIR';
    } else if (rawStatus === 'ตกแผน') {
      status = 'BUMPED';
    } else if (rawStatus === 'จบเร็วกว่าแผน') {
      status = 'FINISHED_EARLY';
    } else if (producedQty > 0 || rawStatus === 'ค้างยอด') {
      status = 'RUNNING';
    }

    const seq = (machineSeqCounter.get(machineCode) ?? 0) + 1;
    machineSeqCounter.set(machineCode, seq);

    const isOT = remark.includes('OT') || remark.includes('ไม่จอดพัก');
    const isTrial = remark.includes('ทดลอง') || targetQty <= 100;
    const isInsert = remark.includes('แทรก');

    orders.push({
      row: rowNum,
      machineCode,
      machineGroup: inferMachineGroup(machineCode),
      seq,
      productName,
      moldCode,
      capPerShift,
      targetQty,
      preformOrColorRaw,
      plannedStart: parsedStart.isoDateTime ?? '2026-11-30T08:00',
      plannedEnd: parsedEnd.isoDateTime ?? '2026-12-01T08:00',
      jobNo: jobNo || `TEMP-${rowNum}`,
      remark,
      status,
      rawStatusText: rawStatus,
      producedQty,
      remainingQty,
      isOT,
      isTrial,
      isInsert,
    });
  }

  return {
    fileType: 'FILE_C',
    periodLabel,
    revLabel,
    orders,
    warnings,
  };
}
