import test from 'node:test';
import assert from 'node:assert/strict';
import {
  APPENDIX_FILE_A,
  APPENDIX_FILE_B,
  APPENDIX_FILE_C,
  APPENDIX_FILE_D,
} from '../parsers/appendixData';
import {
  parseFileA,
  parseFileB,
  parseFileC,
  parseFileD,
  pipeTextToRows,
} from '../parsers/fileParsers';
import {
  buildLedgerDedupKey,
  computeMaterialShortages,
  computeStockBalances,
  computeUnifiedInventoryBalances,
  getJobOutstandingReservations,
} from './stock';
import {
  addWorkingHoursSkippingHolidays,
  calculateRequiredHours,
  cascadeMachineQueue,
  computeShiftWorkforceStatus,
  detectMoldConflicts,
  recalculateOrderEnd,
} from './scheduling';
import {
  computeStockRunwayProjections,
  computeTimePhasedMrp,
  explodeMultiLevelBom,
} from './mrp';
import { formatThaiDateTime, parseThaiDateToISO } from '../utils/thaiDate';
import type {
  BomItem,
  ColorMaster,
  FactoryHoliday,
  Machine,
  Product,
  ProductionOrder,
  RawMaterial,
  ResinFormula,
  StockLedger,
  Warehouse,
  Workforce,
} from '../types/erp';

test('Thai Buddhist Era date conversion handles 30/11/2569 and flags abnormal year 2566', () => {
  const normal = parseThaiDateToISO('30/11/2569');
  assert.equal(normal.isoDate, '2026-11-30');
  assert.equal(normal.warning, undefined);

  const abnormal = parseThaiDateToISO('03/10/2566');
  assert.equal(abnormal.isoDate, '2023-10-03');
  assert.ok(abnormal.warning && abnormal.warning.includes('2566'));
});

test('(ก) File A 30/11/2569: Pre-form P80-6 totals 15,120 pcs into รง.ใหม่ and matches grand total 936,230', () => {
  const res = parseFileA(pipeTextToRows(APPENDIX_FILE_A));
  assert.equal(res.warnings.filter((w) => w.severity === 'error').length, 0);

  const p806Rows = res.rows.filter((r) => r.productCode === '310001-12');
  assert.equal(p806Rows.length, 2);
  const sumP806 = p806Rows.reduce((s, r) => s + r.qty, 0);
  assert.equal(sumP806, 15120);
  assert.ok(p806Rows.every((r) => r.warehouseCode === 'รง.ใหม่'));
  assert.ok(p806Rows.every((r) => r.date === '2026-11-30'));
  assert.equal(res.computedGrandTotal, 936230);
});

test('(ข) File B 30/11/2569: ICII6911-00618 has 7 items totaling 16,126 and preserves LC remark', () => {
  const res = parseFileB(pipeTextToRows(APPENDIX_FILE_B));
  assert.equal(res.warnings.filter((w) => w.severity === 'error').length, 0);

  const doc618 = res.rows.filter((r) => r.docNo === 'ICII6911-00618');
  assert.equal(doc618.length, 7);
  const sum618 = doc618.reduce((s, r) => s + r.qty, 0);
  assert.equal(sum618, 16126);
  assert.ok(doc618.every((r) => r.remark === 'LC1860รอบ4'));
});

test('(ค) Duplicate import protection: dedupKey prevents double counting on re-import', () => {
  const res = parseFileA(pipeTextToRows(APPENDIX_FILE_A));
  const whId = 'wh-new';
  const existingKeys = new Set<string>();
  const ledger: StockLedger[] = [];

  const importOnce = () => {
    let added = 0;
    for (const row of res.rows) {
      const key = buildLedgerDedupKey({
        refDocNo: row.docNo,
        productId: row.productCode,
        warehouseId: whId,
        qty: row.qty,
        date: row.date,
      });
      if (!existingKeys.has(key)) {
        existingKeys.add(key);
        ledger.push({
          id: `${added}-${key}`,
          date: row.date,
          productId: row.productCode,
          productCode: row.productCode,
          warehouseId: whId,
          txnType: 'PRODUCED',
          qty: row.qty,
          refDocNo: row.docNo,
          refJobNo: row.jobNo,
          remark: '',
          source: 'IMPORT_RECEIPT',
          importBatchId: 'batch-1',
          dedupKey: key,
          createdAt: '2026-12-01T00:00:00Z',
          updatedAt: '2026-12-01T00:00:00Z',
        });
        added++;
      }
    }
    return added;
  };

  const firstCount = importOnce();
  const secondCount = importOnce();
  assert.ok(firstCount > 0);
  assert.equal(secondCount, 0);

  const warehouses: Warehouse[] = [
    { id: 'wh-old', code: 'รง.เก่า', name: 'โรงเก่า', shortName: 'รง.เก่า', isActive: true, createdAt: '', updatedAt: '' },
    { id: 'wh-new', code: 'รง.ใหม่', name: 'โรงใหม่', shortName: 'รง.ใหม่', isActive: true, createdAt: '', updatedAt: '' },
  ];
  const dummyProd: Product = {
    id: '310001-12',
    code: '310001-12',
    name: 'Pre-form P80-6',
    category: 'P44',
    type: 'PREFORM',
    unit: 'ชิ้น',
    packQty: 135,
    volumeMl: null,
    weightG: 80,
    moldCode: 'P80-6',
    cavities: '6',
    cycleTimeSec: 35,
    capPerShift: 7404,
    capPerDay20h: 14808,
    preformCode: '',
    pairedWith: '',
    color: '',
    standardNote: '',
    minStock: 0,
    isActive: true,
    createdAt: '',
    updatedAt: '',
  };
  const balances = computeStockBalances([dummyProd], warehouses, ledger);
  assert.equal(balances.get('310001-12')?.newFactoryQty, 15120);
});

test('(ง) Order B6911-151 (P80-7, IP7, target 54,000, produced 47,790) shows remaining -6,210 and recalculates completion time', () => {
  const res = parseFileC(pipeTextToRows(APPENDIX_FILE_C));
  const b151 = res.orders.find((o) => o.jobNo === 'B6911-151');
  assert.ok(b151);
  assert.equal(b151.machineCode, 'IP7');
  assert.equal(b151.targetQty, 54000);
  assert.equal(b151.producedQty, 47790);
  assert.equal(b151.remainingQty, -6210);

  const orderObj: ProductionOrder = {
    id: 'ord-b151',
    jobNo: b151.jobNo,
    machineId: 'm-ip7',
    machineCode: b151.machineCode,
    seq: b151.seq,
    productId: 'p-p807',
    productCode: '310001-14',
    productName: b151.productName,
    moldCode: b151.moldCode,
    color: '',
    preformOrColorRaw: '',
    capPerShift: b151.capPerShift,
    shiftHours: 12,
    targetQty: b151.targetQty,
    setupHours: 0,
    plannedStart: b151.plannedStart,
    plannedEnd: b151.plannedEnd,
    baselineStart: b151.plannedStart,
    baselineEnd: b151.plannedEnd,
    producedQty: b151.producedQty,
    remainingQty: b151.remainingQty,
    status: b151.status,
    remark: b151.remark,
    isOT: b151.isOT,
    isTrial: b151.isTrial,
    isInsert: b151.isInsert,
    isLocked: false,
    revLabel: 'REV.02',
    createdAt: '',
    updatedAt: '',
  };

  // Remaining 6,210 / 5,472 * 12 = 13.62 hrs from reference time 2026-12-01T00:00 -> 2026-12-01T13:37
  const updated = recalculateOrderEnd(orderObj, '2026-12-01T00:00');
  assert.equal(updated.remainingQty, -6210);
  assert.ok(updated.plannedEnd.startsWith('2026-12-01T13:'));
});

test('(จ) IP1 P20-2 target 96,000, cap 9,850/shift, start 30/11/2569 01.00 finishes near 04/12/2569 22.00', () => {
  const hrs = calculateRequiredHours({
    targetQty: 96000,
    producedQty: 0,
    capPerShift: 9849.6,
    shiftHours: 12,
    setupHours: 0,
  });
  assert.ok(hrs > 116 && hrs < 118);

  const res = parseFileC(pipeTextToRows(APPENDIX_FILE_C));
  const b164 = res.orders.find((o) => o.jobNo === 'B6911-164');
  assert.ok(b164);
  assert.equal(b164.machineCode, 'IP1');
  assert.equal(b164.plannedStart, '2026-11-30T01:00');

  const orderObj: ProductionOrder = {
    id: 'ord-b164',
    jobNo: b164.jobNo,
    machineId: 'm-ip1',
    machineCode: 'IP1',
    seq: 2,
    productId: 'p-p202',
    productCode: '310011-2',
    productName: b164.productName,
    moldCode: b164.moldCode,
    color: '',
    preformOrColorRaw: '',
    capPerShift: 9849.6,
    shiftHours: 12,
    targetQty: 96000,
    setupHours: 0,
    plannedStart: '2026-11-30T01:00',
    plannedEnd: '2026-12-04T22:00',
    producedQty: 0,
    remainingQty: -96000,
    status: 'PLANNED',
    remark: '',
    isOT: false,
    isTrial: false,
    isInsert: false,
    isLocked: false,
    revLabel: 'REV.02',
    createdAt: '',
    updatedAt: '',
  };

  const recalc = recalculateOrderEnd(orderObj);
  // 2026-11-30T01:00 + 116.96h = 2026-12-04T21:58 -> 04/12/2569 21.58 น. (~22.00 น.)
  assert.ok(recalc.plannedEnd.startsWith('2026-12-04T21:5') || recalc.plannedEnd.startsWith('2026-12-04T22:0'));
  assert.ok(formatThaiDateTime(recalc.plannedEnd).startsWith('04/12/2569'));
});

test('Queue cascading shifts unlocked downstream orders when upstream delays, and skips locked orders', () => {
  const baseOrders: ProductionOrder[] = [
    {
      id: '1',
      jobNo: 'B6911-001',
      machineId: 'm1',
      machineCode: 'IP1',
      seq: 1,
      productId: 'p1',
      productCode: '310011-2',
      productName: 'P20',
      moldCode: 'P20-2',
      color: '',
      preformOrColorRaw: '',
      capPerShift: 10000,
      shiftHours: 12,
      targetQty: 20000, // 24 hours
      setupHours: 0,
      plannedStart: '2026-12-01T08:00',
      plannedEnd: '2026-12-02T08:00',
      producedQty: 0,
      remainingQty: -20000,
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
    {
      id: '2',
      jobNo: 'B6911-002',
      machineId: 'm1',
      machineCode: 'IP1',
      seq: 2,
      productId: 'p1',
      productCode: '310011-2',
      productName: 'P20',
      moldCode: 'P20-2',
      color: '',
      preformOrColorRaw: '',
      capPerShift: 10000,
      shiftHours: 12,
      targetQty: 10000, // 12 hours
      setupHours: 0,
      plannedStart: '2026-12-02T08:00',
      plannedEnd: '2026-12-02T20:00',
      producedQty: 0,
      remainingQty: -10000,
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
    {
      id: '3',
      jobNo: 'B6911-003',
      machineId: 'm1',
      machineCode: 'IP1',
      seq: 3,
      productId: 'p1',
      productCode: '310011-2',
      productName: 'P20',
      moldCode: 'P20-2',
      color: '',
      preformOrColorRaw: '',
      capPerShift: 10000,
      shiftHours: 12,
      targetQty: 10000,
      setupHours: 0,
      plannedStart: '2026-12-05T08:00',
      plannedEnd: '2026-12-05T20:00',
      producedQty: 0,
      remainingQty: -10000,
      status: 'PLANNED',
      remark: '',
      isOT: false,
      isTrial: false,
      isInsert: false,
      isLocked: true, // locked!
      revLabel: 'REV.02',
      createdAt: '',
      updatedAt: '',
    },
  ];

  // Increase order 1 target to 30,000 (36 hrs -> ends 2026-12-02T20:00)
  baseOrders[0].targetQty = 30000;
  const cascaded = cascadeMachineQueue(baseOrders, 'IP1');
  assert.equal(cascaded[0].plannedEnd, '2026-12-02T20:00');
  assert.equal(cascaded[1].plannedStart, '2026-12-02T20:00');
  assert.equal(cascaded[1].plannedEnd, '2026-12-03T08:00');
  // Order 3 is locked so its start time stays 2026-12-05T08:00
  assert.equal(cascaded[2].plannedStart, '2026-12-05T08:00');
});

test('File D parses products & categories accurately, and Material Shortage flags preform deficit', () => {
  const parsedD = parseFileD(pipeTextToRows(APPENDIX_FILE_D));
  assert.ok(parsedD.products.length > 200);
  const p445 = parsedD.products.find((p) => p.code === '310024');
  assert.ok(p445);
  assert.equal(p445.inferredType, 'PREFORM');
  assert.equal(p445.inferredMoldCode, 'P44-5');

  const prodModel: Product = {
    id: 'prod-p445',
    code: '310024',
    name: 'Pre-form P44-5',
    category: 'P44',
    type: 'PREFORM',
    unit: 'ชิ้น',
    packQty: 480,
    volumeMl: null,
    weightG: 44,
    moldCode: 'P44-5',
    cavities: '8',
    cycleTimeSec: 30,
    capPerShift: 13824,
    capPerDay20h: 23040,
    preformCode: '',
    pairedWith: '',
    color: '',
    standardNote: '',
    minStock: 10000,
    isActive: true,
    createdAt: '',
    updatedAt: '',
  };

  const warehouses: Warehouse[] = [
    { id: 'wh-old', code: 'รง.เก่า', name: 'โรงเก่า', shortName: 'รง.เก่า', isActive: true, createdAt: '', updatedAt: '' },
    { id: 'wh-new', code: 'รง.ใหม่', name: 'โรงใหม่', shortName: 'รง.ใหม่', isActive: true, createdAt: '', updatedAt: '' },
  ];

  const ledger: StockLedger[] = [
    {
      id: 'l1',
      date: '2026-12-01',
      productId: 'prod-p445',
      productCode: '310024',
      warehouseId: 'wh-new',
      txnType: 'OPENING',
      qty: 5000,
      refDocNo: 'OPEN-1',
      refJobNo: '',
      remark: '',
      source: 'IMPORT_MASTER',
      importBatchId: 'b0',
      dedupKey: 'k1',
      createdAt: '',
      updatedAt: '',
    },
  ];

  const balances = computeStockBalances([prodModel], warehouses, ledger);
  const blowOrder: ProductionOrder = {
    id: 'ord-191',
    jobNo: 'B6911-191',
    machineId: 'm-ab5',
    machineCode: 'AB5',
    seq: 1,
    productId: 'prod-qe307',
    productCode: '4111700',
    productName: 'QE307-2',
    moldCode: 'QE307-6',
    color: '',
    preformOrColorRaw: 'P44-5',
    capPerShift: 10260,
    shiftHours: 12,
    targetQty: 280800,
    setupHours: 0,
    plannedStart: '2026-12-03T13:00',
    plannedEnd: '2026-12-17T06:00',
    producedQty: 0,
    remainingQty: -280800,
    status: 'PLANNED',
    remark: '',
    isOT: true,
    isTrial: false,
    isInsert: false,
    isLocked: false,
    revLabel: 'REV.02',
    createdAt: '',
    updatedAt: '',
  };

  const alerts = computeMaterialShortages([blowOrder], [prodModel], balances);
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0].preformCode, 'P44-5');
  assert.equal(alerts[0].shortageQty, 275800);
});

test('Module 1: 2-Tier BOM & Resin Calculator computes Tier 1 & Tier 2 kg with scrap allowance and warehouse net availability', () => {
  const warehouses: Warehouse[] = [
    { id: 'wh-old', code: 'รง.เก่า', name: 'โรงเก่า', shortName: 'รง.เก่า', isActive: true, createdAt: '', updatedAt: '' },
    { id: 'wh-new', code: 'รง.ใหม่', name: 'โรงใหม่', shortName: 'รง.ใหม่', isActive: true, createdAt: '', updatedAt: '' },
  ];
  const preformProd: Product = {
    id: 'prod-pf',
    code: 'PF-44',
    name: 'Pre-form P44',
    category: 'P44',
    type: 'PREFORM',
    unit: 'ชิ้น',
    packQty: null,
    volumeMl: null,
    weightG: 40, // 40g per preform
    moldCode: 'P44-5',
    cavities: '8',
    cycleTimeSec: 30,
    capPerShift: 10000,
    capPerDay20h: 20000,
    preformCode: '',
    pairedWith: '',
    color: 'ใส',
    standardNote: '',
    minStock: 0,
    isActive: true,
    createdAt: '',
    updatedAt: '',
  };
  const bottleProd: Product = {
    ...preformProd,
    id: 'prod-bt',
    code: 'FG-500',
    name: 'ขวด PET 500ml',
    type: 'BOTTLE',
    preformCode: 'PF-44',
    color: 'ใส',
  };
  const rmPet: RawMaterial = {
    id: 'rm-pet',
    code: 'RM-PET-01',
    name: 'เม็ด PET',
    category: 'เม็ดพลาสติก',
    unit: 'กก.',
    minStock: 100,
    leadTimeDays: 5,
    moq: 1000,
    safetyBufferDays: 2,
    supplier: 'Indorama',
    note: '',
    isActive: true,
    createdAt: '',
    updatedAt: '',
  };
  const rmMb: RawMaterial = {
    id: 'rm-mb',
    code: 'MB-BLUE',
    name: 'แม่สีฟ้า',
    category: 'แม่สี',
    unit: 'กก.',
    minStock: 5,
    leadTimeDays: 7,
    moq: 25,
    safetyBufferDays: 2,
    supplier: 'ColorTech',
    note: '',
    isActive: true,
    createdAt: '',
    updatedAt: '',
  };
  const bomItems: BomItem[] = [
    {
      id: 'b1',
      productCode: 'FG-500',
      productNameRef: 'ขวด PET 500ml',
      materialOrPreformCode: 'PF-44',
      rawSourceText: 'PF-44',
      qtyPerUnit: 1,
      note: '',
      createdAt: '',
      updatedAt: '',
    },
  ];
  const resinFormulas: ResinFormula[] = [
    { id: 'rf1', productOrPreformCode: 'PF-44', materialCode: 'RM-PET-01', percent: 98, colorName: 'ใส', note: '', createdAt: '', updatedAt: '' },
    { id: 'rf2', productOrPreformCode: 'PF-44', materialCode: 'MB-BLUE', percent: 2, colorName: 'ใส', note: '', createdAt: '', updatedAt: '' },
  ];
  const colors: ColorMaster[] = [
    { id: 'c1', name: 'ใส', hex: '#FFFFFF', masterbatchCode: '', createdAt: '', updatedAt: '' },
    { id: 'c2', name: 'ฟ้า', hex: '#3B82F6', masterbatchCode: 'MB-BLUE', createdAt: '', updatedAt: '' },
  ];
  const ledger: StockLedger[] = [
    {
      id: 'l-pet',
      date: '2026-12-01',
      itemKind: 'RAW_MATERIAL',
      productId: 'rm-pet',
      productCode: 'RM-PET-01',
      warehouseId: 'wh-new',
      txnType: 'OPENING',
      qty: 500,
      refDocNo: 'OPEN-1',
      refJobNo: '',
      remark: '',
      source: 'IMPORT_MASTER',
      importBatchId: 'b0',
      dedupKey: 'k-pet',
      createdAt: '',
      updatedAt: '',
    },
    {
      id: 'l-pet-res',
      date: '2026-12-01',
      itemKind: 'RAW_MATERIAL',
      productId: 'rm-pet',
      productCode: 'RM-PET-01',
      warehouseId: 'wh-new',
      txnType: 'RESERVE',
      qty: 200,
      refDocNo: 'RES-J1',
      refJobNo: 'J1',
      remark: '',
      source: 'BOM_AUTO',
      importBatchId: 'b0',
      dedupKey: 'k-pet-res',
      createdAt: '',
      updatedAt: '',
    },
  ];

  const { byCode } = computeUnifiedInventoryBalances({
    products: [preformProd, bottleProd],
    rawMaterials: [rmPet, rmMb],
    warehouses,
    ledger,
  });

  // 10,000 bottles * 40g = 400 kg resin; with 5% runner allowance -> 420 kg total (98% = 411.6 kg PET, 2% = 8.4 kg MB)
  const res = explodeMultiLevelBom({
    product: bottleProd,
    targetQty: 10000,
    scrapAllowancePct: 5,
    products: [preformProd, bottleProd],
    rawMaterials: [rmPet, rmMb],
    bomItems,
    resinFormulas,
    colors,
    balancesByCode: byCode,
  });

  assert.equal(res.tier1Lines.length, 1);
  assert.equal(res.tier1Lines[0].requiredQty, 10000);
  assert.equal(res.tier1Lines[0].status, 'ขาด');

  assert.equal(res.totalResinKg, 420);
  const petLine = res.tier2Lines.find((l) => l.itemCode === 'RM-PET-01');
  assert.ok(petLine);
  assert.equal(petLine.requiredQty, 411.6);
  assert.equal(petLine.onHandTotal, 500);
  assert.equal(petLine.reservedQty, 200);
  assert.equal(petLine.netAvailable, 300);
  assert.equal(petLine.shortageQty, 111.6);
  assert.equal(petLine.status, 'ขาด');
});

test('Module 2: Reservation allows negative net balance and release reconciles outstanding job lock', () => {
  const ledger: StockLedger[] = [
    {
      id: 'r1',
      date: '2026-12-01',
      itemKind: 'RAW_MATERIAL',
      productId: 'rm-pet',
      productCode: 'RM-PET-01',
      warehouseId: 'wh-new',
      txnType: 'RESERVE',
      qty: 100,
      refDocNo: 'RES-JOB1',
      refJobNo: 'JOB-1',
      remark: '',
      source: 'BOM_AUTO',
      importBatchId: 'auto',
      dedupKey: 'r1',
      createdAt: '',
      updatedAt: '',
    },
    {
      id: 'rel1',
      date: '2026-12-01',
      itemKind: 'RAW_MATERIAL',
      productId: 'rm-pet',
      productCode: 'RM-PET-01',
      warehouseId: 'wh-new',
      txnType: 'RELEASE',
      qty: -35,
      refDocNo: 'REL-JOB1',
      refJobNo: 'JOB-1',
      remark: '',
      source: 'BOM_AUTO',
      importBatchId: 'auto',
      dedupKey: 'rel1',
      createdAt: '',
      updatedAt: '',
    },
  ];
  const outstanding = getJobOutstandingReservations('JOB-1', ledger);
  assert.equal(outstanding.length, 1);
  assert.equal(outstanding[0].reservedRemaining, 65);
});

test('Module 3: Stock-Out Runway Projection flags 12.5 days of cover when On-Hand=500k, Prod=60k/day, Demand=100k/day and What-If extends cover', () => {
  const warehouses: Warehouse[] = [
    { id: 'wh-new', code: 'รง.ใหม่', name: 'โรงใหม่', shortName: 'รง.ใหม่', isActive: true, createdAt: '', updatedAt: '' },
  ];
  const sku: Product = {
    id: 'p-sku1',
    code: 'FG-100',
    name: 'ขวดน้ำดื่ม 600ml',
    category: 'BOTTLE',
    type: 'BOTTLE',
    unit: 'ขวด',
    packQty: null,
    volumeMl: 600,
    weightG: 15,
    moldCode: 'M-600',
    cavities: '8',
    cycleTimeSec: 10,
    capPerShift: 30000,
    capPerDay20h: 60000,
    preformCode: '',
    pairedWith: '',
    color: '',
    standardNote: '',
    minStock: 50000,
    dailyDemand: 100000,
    isActive: true,
    createdAt: '',
    updatedAt: '',
  };
  const ledger: StockLedger[] = [
    {
      id: 'op1',
      date: '2026-12-01',
      itemKind: 'PRODUCT',
      productId: 'p-sku1',
      productCode: 'FG-100',
      warehouseId: 'wh-new',
      txnType: 'OPENING',
      qty: 500000,
      refDocNo: 'OPEN-1',
      refJobNo: '',
      remark: '',
      source: 'IMPORT_MASTER',
      importBatchId: 'b0',
      dedupKey: 'op1',
      createdAt: '',
      updatedAt: '',
    },
  ];
  // 20 days * 60,000/day = 1,200,000 scheduled evenly across 20 days -> 60,000/day
  const order: ProductionOrder = {
    id: 'ord-runway',
    jobNo: 'J-RUN',
    machineId: 'm-ab1',
    machineCode: 'AB1',
    seq: 1,
    productId: 'p-sku1',
    productCode: 'FG-100',
    productName: 'ขวดน้ำดื่ม 600ml',
    moldCode: 'M-600',
    color: '',
    preformOrColorRaw: '',
    capPerShift: 30000,
    shiftHours: 12,
    targetQty: 1200000,
    setupHours: 0,
    plannedStart: '2026-12-01T00:00',
    plannedEnd: '2026-12-21T00:00',
    producedQty: 0,
    remainingQty: -1200000,
    status: 'RUNNING',
    remark: '',
    isOT: false,
    isTrial: false,
    isInsert: false,
    isLocked: false,
    revLabel: 'REV.02',
    createdAt: '',
    updatedAt: '',
  };

  const { byId } = computeUnifiedInventoryBalances({
    products: [sku],
    rawMaterials: [],
    warehouses,
    ledger,
  });

  const baseline = computeStockRunwayProjections({
    products: [sku],
    balancesById: byId,
    orders: [order],
    molds: [],
    machines: [],
    holidays: [],
    startDateIso: '2026-12-01',
    horizonDays: 30,
  });

  assert.equal(baseline.length, 1);
  assert.equal(baseline[0].daysOfCover, 12.5);
  assert.equal(baseline[0].stockOutDate, '2026-12-13');
  assert.equal(baseline[0].urgency, 'WARNING');

  // What-If: Add backup capacity of +50,000/day -> total 110,000/day > 100,000 demand => never stocks out!
  const sim = computeStockRunwayProjections({
    products: [sku],
    balancesById: byId,
    orders: [order],
    molds: [],
    machines: [],
    holidays: [],
    startDateIso: '2026-12-01',
    horizonDays: 30,
    whatIf: {
      backupProductCode: 'FG-100',
      backupExtraDailyQty: 50000,
    },
  });
  assert.equal(sim[0].stockOutDate, null);
  assert.equal(sim[0].urgency, 'SAFE');
});

test('Module 4: Time-Phased MRP computes backward Must-Order Date (Stock-Out - LeadTime - Buffer) and MOQ', () => {
  const warehouses: Warehouse[] = [
    { id: 'wh-new', code: 'รง.ใหม่', name: 'โรงใหม่', shortName: 'รง.ใหม่', isActive: true, createdAt: '', updatedAt: '' },
  ];
  const preform: Product = {
    id: 'p-pf',
    code: 'PF-10',
    name: 'Preform 10g',
    category: 'P',
    type: 'PREFORM',
    unit: 'ชิ้น',
    packQty: null,
    volumeMl: null,
    weightG: 100, // 100g each
    moldCode: 'PF-10',
    cavities: '4',
    cycleTimeSec: 20,
    capPerShift: 10000,
    capPerDay20h: 20000,
    preformCode: '',
    pairedWith: '',
    color: 'ใส',
    standardNote: '',
    minStock: 0,
    isActive: true,
    createdAt: '',
    updatedAt: '',
  };
  const rmPet: RawMaterial = {
    id: 'rm-pet',
    code: 'RM-PET',
    name: 'เม็ด PET',
    category: 'เม็ดพลาสติก',
    unit: 'กก.',
    minStock: 0,
    leadTimeDays: 5,
    moq: 1000,
    safetyBufferDays: 2,
    supplier: 'Supplier A',
    note: '',
    isActive: true,
    createdAt: '',
    updatedAt: '',
  };
  const formulas: ResinFormula[] = [
    { id: 'f1', productOrPreformCode: 'PF-10', materialCode: 'RM-PET', percent: 100, colorName: 'ใส', note: '', createdAt: '', updatedAt: '' },
  ];
  // On hand: 500 kg. Order needs 10,000 pcs * 100g = 1,000 kg across Dec 1 to Dec 11 (100 kg/day).
  // Runs out on Dec 5 (after 500 kg consumed over Dec 1..5). Must-order = Dec 5 - (5 + 2) = Nov 28 -> OVERDUE vs Dec 1.
  const ledger: StockLedger[] = [
    {
      id: 'l-open',
      date: '2026-12-01',
      itemKind: 'RAW_MATERIAL',
      productId: 'rm-pet',
      productCode: 'RM-PET',
      warehouseId: 'wh-new',
      txnType: 'OPENING',
      qty: 500,
      refDocNo: 'OPEN-RM',
      refJobNo: '',
      remark: '',
      source: 'IMPORT_MASTER',
      importBatchId: 'b0',
      dedupKey: 'l-open',
      createdAt: '',
      updatedAt: '',
    },
  ];
  const ord: ProductionOrder = {
    id: 'ord-mrp',
    jobNo: 'J-MRP',
    machineId: 'm-ip1',
    machineCode: 'IP1',
    seq: 1,
    productId: 'p-pf',
    productCode: 'PF-10',
    productName: 'Preform 10g',
    moldCode: 'PF-10',
    color: 'ใส',
    preformOrColorRaw: '',
    capPerShift: 1000,
    shiftHours: 12,
    targetQty: 10000,
    setupHours: 0,
    plannedStart: '2026-12-01T00:00',
    plannedEnd: '2026-12-11T00:00',
    producedQty: 0,
    remainingQty: -10000,
    status: 'PLANNED',
    remark: '',
    isOT: false,
    isTrial: false,
    isInsert: false,
    isLocked: false,
    revLabel: 'REV.02',
    createdAt: '',
    updatedAt: '',
  };

  const { byCode } = computeUnifiedInventoryBalances({
    products: [preform],
    rawMaterials: [rmPet],
    warehouses,
    ledger,
  });

  const alerts = computeTimePhasedMrp({
    rawMaterials: [rmPet],
    products: [preform],
    bomItems: [],
    resinFormulas: formulas,
    colors: [],
    orders: [ord],
    holidays: [],
    balancesByCode: byCode,
    startDateIso: '2026-12-01',
    horizonDays: 30,
  });

  assert.equal(alerts.length, 1);
  assert.equal(alerts[0].materialStockOutDate, '2026-12-05');
  assert.equal(alerts[0].mustOrderDate, '2026-11-28');
  assert.equal(alerts[0].netRequirement, 500);
  assert.equal(alerts[0].suggestedOrderQty, 1000); // MOQ enforced
  assert.equal(alerts[0].urgency, 'OVERDUE');
});

test('Module 5: Holidays skip scheduling, mold conflicts block cross-machine overlaps, and Shift Roster excludes LEAVE staff', () => {
  // 1. Holiday skip: 24 working hours starting Dec 4 08:00 when Dec 5 is holiday -> finishes Dec 6 08:00
  const endAfterHol = addWorkingHoursSkippingHolidays('2026-12-04T08:00', 24, new Set(['2026-12-05']));
  assert.equal(endAfterHol, '2026-12-06T08:00');

  // 2. Mold conflict detection across IP1 and IP2
  const ordA: ProductionOrder = {
    id: 'oa',
    jobNo: 'J-A',
    machineId: 'm1',
    machineCode: 'IP1',
    seq: 1,
    productId: '',
    productCode: '',
    productName: 'P44',
    moldCode: 'P44-5',
    color: '',
    preformOrColorRaw: '',
    capPerShift: 5000,
    shiftHours: 12,
    targetQty: 10000,
    setupHours: 0,
    plannedStart: '2026-12-01T08:00',
    plannedEnd: '2026-12-02T08:00',
    producedQty: 0,
    remainingQty: -10000,
    status: 'RUNNING',
    remark: '',
    isOT: false,
    isTrial: false,
    isInsert: false,
    isLocked: false,
    revLabel: 'REV.02',
    createdAt: '',
    updatedAt: '',
  };
  const ordB: ProductionOrder = {
    ...ordA,
    id: 'ob',
    jobNo: 'J-B',
    machineId: 'm2',
    machineCode: 'IP2',
    plannedStart: '2026-12-01T14:00',
    plannedEnd: '2026-12-02T14:00',
  };
  const conflicts = detectMoldConflicts([ordA, ordB]);
  assert.equal(conflicts.length, 1);
  assert.equal(conflicts[0].moldCode, 'P44-5');

  // 3. Shift Roster: 2 Injection machines + 1 Blow machine -> requires ceil(2/2) + ceil(1/1) = 2 operators
  // With 1 ACTIVE operator (assigned IP1, IP2), 1 LEAVE operator, and 0 Mold Setter -> shortage detected!
  const machines: Machine[] = [
    { id: 'm1', code: 'IP1', name: 'IP1', group: 'IP', tonnage: '200T', status: 'ACTIVE', shiftHours: 12, createdAt: '', updatedAt: '' },
    { id: 'm2', code: 'IP2', name: 'IP2', group: 'IP', tonnage: '200T', status: 'ACTIVE', shiftHours: 12, createdAt: '', updatedAt: '' },
    { id: 'm3', code: 'AB1', name: 'AB1', group: 'AB', tonnage: 'Blow', status: 'ACTIVE', shiftHours: 12, createdAt: '', updatedAt: '' },
  ];
  const ordAb: ProductionOrder = {
    ...ordA,
    id: 'oc',
    jobNo: 'J-C',
    machineId: 'm3',
    machineCode: 'AB1',
    moldCode: 'B-01',
  };
  const staff: Workforce[] = [
    {
      id: 'w1',
      code: 'EMP01',
      fullName: 'สมชาย ใจดี',
      nickname: 'ชาย',
      role: 'คุมเครื่องฉีด',
      department: 'ผลิต',
      shift: 'DAY',
      assignedMachines: ['IP1', 'IP2'],
      phone: '',
      status: 'ACTIVE',
      note: '',
      isActive: true,
      createdAt: '',
      updatedAt: '',
    },
    {
      id: 'w2',
      code: 'EMP02',
      fullName: 'สมหญิง ลาพัก',
      nickname: 'หญิง',
      role: 'คุมเครื่องเป่า',
      department: 'ผลิต',
      shift: 'DAY',
      assignedMachines: ['AB1'],
      phone: '',
      status: 'LEAVE', // Excluded!
      note: '',
      isActive: true,
      createdAt: '',
      updatedAt: '',
    },
  ];
  const hols: FactoryHoliday[] = [
    { id: 'h1', date: '2026-12-05', name: 'วันพ่อ', productionImpact: 'หยุดผลิต', createdAt: '', updatedAt: '' },
  ];

  const report = computeShiftWorkforceStatus({
    dateIso: '2026-12-01',
    shift: 'DAY',
    machines,
    orders: [ordA, ordB, ordAb],
    workforce: staff,
    holidays: hols,
    settings: null,
  });

  assert.equal(report.runningMachinesCount, 3);
  assert.equal(report.requiredOperators, 2);
  assert.equal(report.availableOperators, 1);
  assert.equal(report.operatorShortfall, 1);
  assert.equal(report.leaveStaffCount, 1);
  assert.equal(report.moldSetterShortfall, 1);
  assert.equal(report.understaffedMachines.length, 1);
  assert.equal(report.understaffedMachines[0].machine.code, 'AB1');
  assert.equal(report.hasShortage, true);
});

