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
} from './stock';
import {
  calculateRequiredHours,
  cascadeMachineQueue,
  recalculateOrderEnd,
} from './scheduling';
import { formatThaiDateTime, parseThaiDateToISO } from '../utils/thaiDate';
import type { Product, ProductionOrder, StockLedger, Warehouse } from '../types/erp';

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
