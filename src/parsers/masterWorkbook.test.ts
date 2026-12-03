import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseAndValidateMasterWorkbook,
  validateInlineOrderEdit,
  validateInlineResinGroupSum,
  type ExistingMasterContext,
} from './masterWorkbookParser';
import { buildSampleMasterWorkbookSheets } from './masterTemplate';

const EMPTY_CTX: ExistingMasterContext = {
  products: [],
  rawMaterials: [],
  molds: [],
  machines: [],
  bomItems: [],
  resinFormulas: [],
  warehouses: [],
  colors: [],
  runModes: [],
  holidays: [],
  orders: [],
  dailyProductions: [],
  stockLedger: [],
};

test('Sample Master Data workbook parses cleanly and hits target counts', () => {
  const sheets = buildSampleMasterWorkbookSheets();
  const res = parseAndValidateMasterWorkbook(sheets, EMPTY_CTX, {});

  assert.equal(
    res.allErrors.length,
    0,
    `Expected 0 validation errors in sample workbook, got: ${res.allErrors.map((e) => e.message).join(' | ')}`
  );
  assert.equal(res.products.validRows.length, 670);
  assert.equal(res.rawMaterials.validRows.length, 20);
  assert.ok(res.molds.validRows.length >= 112, `molds >= 112, got ${res.molds.validRows.length}`);
  assert.equal(res.machines.validRows.length, 37);
  assert.ok(res.bomItems.validRows.length >= 129, `bom >= 129, got ${res.bomItems.validRows.length}`);
  assert.equal(res.openingProductStock.validRows.length, 450);
  assert.equal(res.orders.validRows.length, 103);
});

test('Re-importing same Master Data workbook marks all rows as updates (0 new, 0 errors)', () => {
  const sheets = buildSampleMasterWorkbookSheets();
  const first = parseAndValidateMasterWorkbook(sheets, EMPTY_CTX, {});
  const ctxAfterFirst: ExistingMasterContext = {
    products: first.products.validRows,
    rawMaterials: first.rawMaterials.validRows,
    molds: first.molds.validRows,
    machines: first.machines.validRows,
    bomItems: first.bomItems.validRows,
    resinFormulas: first.resinFormulas.validRows,
    warehouses: first.warehouses.validRows,
    colors: first.colors.validRows,
    runModes: first.runModes.validRows,
    holidays: first.holidays.validRows,
    orders: first.orders.validRows,
    dailyProductions: first.dailyProductions.validRows,
    stockLedger: [
      ...first.openingProductStock.validRows,
      ...first.openingMaterialStock.validRows,
    ],
  };

  const second = parseAndValidateMasterWorkbook(sheets, ctxAfterFirst, {});
  assert.equal(second.allErrors.length, 0);
  assert.equal(second.products.newCount, 0);
  assert.equal(second.products.updateCount, 670);
  assert.equal(second.orders.newCount, 0);
  assert.equal(second.orders.updateCount, 103);
});

test('Validation catches duplicate product codes, invalid mold reference, resin != 100%, abnormal BE year, and skips ตัวอย่าง rows', () => {
  const sheets: Record<string, (string | number)[][]> = {
    '12_คลัง': [
      ['ชื่อคลัง *', 'ชื่อในรายงานบัญชี *', 'หมายเหตุ'],
      ['รง.ใหม่', 'โรงใหม่', ''],
    ],
    '01_สินค้า': [
      ['รหัสสินค้า *', 'ชื่อสินค้า *', 'ประเภท *', 'หมวด', 'หน่วยนับ', 'ความจุ ML', 'น้ำหนัก (g)', 'จำนวน/แพ็ค', 'ใช้คู่กับ', 'พรีฟอร์มที่ใช้ (ตามไฟล์เดิม)', 'Cavity', 'Cycle Time (วินาที)', 'แคป/วัน 20 ชม.', 'มอก.', 'สต๊อกขั้นต่ำ (Min)', 'ใช้งาน (Y/N)'],
      ['ตัวอย่าง: 310001-1', 'แถวตัวอย่างต้องข้าม', 'PREFORM', 'P44', 'ชิ้น', '', '', '', '', '', '', '', '', '', '', 'Y'],
      ['310001-12', 'Pre-form P80-6', 'PREFORM', 'P44', 'ชิ้น', '', '', '', '', '', '', '', '', '', '0', 'Y'],
      ['310001-12', 'ซ้ำ', 'PREFORM', 'P44', 'ชิ้น', '', '', '', '', '', '', '', '', '', '0', 'Y'],
    ],
    '02_วัตถุดิบ': [
      ['รหัสวัตถุดิบ *', 'ชื่อวัตถุดิบ *', 'ประเภท *', 'หน่วยนับ', 'สต๊อกขั้นต่ำ', 'ผู้จำหน่าย', 'หมายเหตุ'],
      ['RM-PET-01', 'เม็ด PET', 'เม็ดพลาสติก', 'กก.', 100, '', ''],
    ],
    '04_เครื่องจักร': [
      ['รหัสเครื่อง *', 'กลุ่มเครื่อง *', 'ชนิด *', 'งานหลัก', 'ขนาดตัน (T)', 'ชม.เดินเครื่อง/กะ ปกติ', 'สถานะ', 'หมายเหตุ'],
      ['IP7', 'IP', 'ฉีด', '', '200T', 12, 'ใช้งาน', ''],
    ],
    '03_แม่พิมพ์': [
      ['รหัสแม่พิมพ์ *', 'ผลิตสินค้า/กลุ่ม *', 'ชนิดเครื่อง *', 'เครื่องที่ใช้ได้', 'Cap ต่อกะ (ล่าสุด)', 'Cavity ทั้งหมด', 'Cavity ที่ใช้งาน', 'Cycle Time (วินาที)', 'สถานะ', 'หมายเหตุ'],
      ['P80-7', 'P80', 'ฉีด', 'IP7', 8885, 16, 16, 24, 'ใช้งาน', ''],
    ],
    '06_สูตรเม็ด': [
      ['รหัสสินค้า/พรีฟอร์มที่ผลิต *', 'รหัสวัตถุดิบ *', 'สัดส่วน % *', 'ใช้กับสี', 'หมายเหตุ'],
      ['310001-12', 'RM-PET-01', 80, 'ใส', 'รวมแค่ 80%'],
    ],
    '09_ใบสั่งผลิต': [
      ['เลขที่ใบสั่งผลิต *', 'เครื่อง *', 'รายการสินค้า *', 'รหัสแม่พิมพ์ *', 'Cap ต่อกะ *', 'ยอดผลิต (เป้า) *', 'สี/พรีฟอร์มที่ใช้', 'เริ่มผลิต (วันที่) *', 'เริ่มผลิต (เวลา) *', 'กำหนดเสร็จ (วันที่) *', 'กำหนดเสร็จ (เวลา) *', 'หมายเหตุ', 'สถานะ *', 'ยอดผลิตได้สะสม'],
      ['B6911-999', 'IP7', 'P99', 'P99', 8885, 5000, '', '30/11/2555', '08.00', '01/12/2569', '12.00', '', 'รอผลิต', 0],
    ],
  };

  const res = parseAndValidateMasterWorkbook(sheets, EMPTY_CTX, {});
  assert.equal(res.products.totalDataRows, 2); // skipped ตัวอย่าง row
  assert.equal(res.products.validRows.length, 1);
  assert.ok(res.products.errors.some((e) => e.message.includes('ซ้ำกับแถว')));
  assert.ok(res.resinFormulas.errors.some((e) => e.message.includes('80%')));
  assert.ok(res.orders.errors.some((e) => e.message.includes('ไม่พบรหัสแม่พิมพ์ P99')));
  assert.ok(res.orders.errors.some((e) => e.message.includes('2560–2580')));
});

test('Inline order validator catches non-existent mold code P99', () => {
  const err = validateInlineOrderEdit(
    {
      id: '1',
      jobNo: 'B6911-151',
      machineId: 'm-IP7',
      machineCode: 'IP7',
      seq: 1,
      productId: '',
      productCode: '',
      productName: 'P80',
      moldCode: 'P99',
      color: '',
      preformOrColorRaw: '',
      capPerShift: 8885,
      shiftHours: 12,
      targetQty: 54000,
      setupHours: 0,
      plannedStart: '2026-11-30T08:00',
      plannedEnd: '2026-12-01T12:00',
      producedQty: 0,
      remainingQty: -54000,
      status: 'PLANNED',
      remark: '',
      isOT: false,
      isTrial: false,
      isInsert: false,
      isLocked: false,
      revLabel: 'REV.02',
      createdAt: '',
      updatedAt: '',
    },
    new Set(['P80-7']),
    new Set(['IP7'])
  );
  assert.ok(err && err.includes('P99'));

  const resinErr = validateInlineResinGroupSum(
    [
      {
        id: 'r1',
        productOrPreformCode: '310001-12',
        materialCode: 'RM-PET-01',
        percent: 90,
        colorName: 'ใส',
        note: '',
        createdAt: '',
        updatedAt: '',
      },
    ],
    '310001-12',
    'ใส'
  );
  assert.ok(resinErr && resinErr.includes('90%'));
});
