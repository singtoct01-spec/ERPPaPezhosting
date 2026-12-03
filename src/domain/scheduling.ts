import type { ProductionOrder, Product } from '../types/erp';
import { addHoursToISO, diffHoursBetweenISO } from '../utils/thaiDate';
import type { ParsedReceiptRow } from '../parsers/fileParsers';

/**
 * Calculate required production hours from remaining quantity, capPerShift, shiftHours, and setupHours.
 * Example from spec: target 96,000, cap 9,850/shift, 12h shift -> 96000 / 9850 * 12 = 116.95 hours (~117 hrs).
 */
export function calculateRequiredHours(params: {
  targetQty: number;
  producedQty: number;
  capPerShift: number;
  shiftHours?: number;
  setupHours?: number;
}): number {
  const {
    targetQty,
    producedQty,
    capPerShift,
    shiftHours = 12,
    setupHours = 0,
  } = params;
  const remaining = Math.max(0, targetQty - producedQty);
  if (remaining === 0) return setupHours;
  if (capPerShift <= 0) return setupHours + shiftHours;
  const runHours = (remaining / capPerShift) * shiftHours;
  return Number((runHours + setupHours).toFixed(2));
}

/**
 * Recalculate plannedEnd for a single order based on its remaining qty (or full target if plannedStart is original).
 * If order already has producedQty > 0 and is RUNNING, remaining hours from referenceNow (or from plannedStart if not started).
 */
export function recalculateOrderEnd(
  order: ProductionOrder,
  referenceNowIso?: string
): ProductionOrder {
  const remainingQty = order.producedQty - order.targetQty;

  if (order.status === 'DONE' || order.status === 'CUT') {
    return {
      ...order,
      remainingQty,
    };
  }

  let newEnd = order.plannedEnd;
  if (order.capPerShift > 0) {
    if (order.producedQty > 0 && referenceNowIso && referenceNowIso > order.plannedStart) {
      const hrsLeft = calculateRequiredHours({
        targetQty: order.targetQty,
        producedQty: order.producedQty,
        capPerShift: order.capPerShift,
        shiftHours: order.shiftHours,
        setupHours: 0,
      });
      newEnd = addHoursToISO(referenceNowIso, hrsLeft);
    } else {
      const totalHrs = calculateRequiredHours({
        targetQty: order.targetQty,
        producedQty: 0,
        capPerShift: order.capPerShift,
        shiftHours: order.shiftHours,
        setupHours: order.setupHours,
      });
      newEnd = addHoursToISO(order.plannedStart, totalHrs);
    }
  }

  const nextStatus =
    order.targetQty > 0 && order.producedQty >= order.targetQty
      ? 'DONE'
      : order.producedQty > 0 && order.status === 'PLANNED'
        ? 'RUNNING'
        : order.status;

  return {
    ...order,
    remainingQty,
    plannedEnd: newEnd,
    status: nextStatus,
  };
}

/**
 * Cascade schedule on a single machine:
 * - Sorts machine orders by `seq`
 * - Recalculates each order's plannedEnd
 * - For each subsequent order (if not `isLocked` and not DONE/CUT), sets plannedStart = prevOrder.plannedEnd
 *   and shifts plannedEnd accordingly!
 */
export function cascadeMachineQueue(
  allOrders: ProductionOrder[],
  machineCode: string,
  referenceNowIso?: string
): ProductionOrder[] {
  const machineOrders = allOrders
    .filter((o) => o.machineCode === machineCode)
    .sort((a, b) => a.seq - b.seq);

  if (machineOrders.length === 0) return allOrders;

  const updatedMachineOrders: ProductionOrder[] = [];

  for (let i = 0; i < machineOrders.length; i++) {
    let curr = { ...machineOrders[i] };

    if (i > 0 && !curr.isLocked && curr.status !== 'DONE' && curr.status !== 'CUT') {
      const prev = updatedMachineOrders[i - 1];
      if (prev.plannedEnd) {
        curr.plannedStart = prev.plannedEnd;
      }
    }

    curr = recalculateOrderEnd(curr, referenceNowIso);
    updatedMachineOrders.push(curr);
  }

  const byId = new Map(updatedMachineOrders.map((o) => [o.id, o]));
  return allOrders.map((o) => byId.get(o.id) ?? o);
}

/**
 * Compute schedule delay/advance in hours vs original baselineEnd
 */
export function getOrderDiffHours(order: ProductionOrder): number {
  if (!order.baselineEnd) return 0;
  return diffHoursBetweenISO(order.baselineEnd, order.plannedEnd);
}

export interface ScheduleAnomaly {
  id: string;
  type: 'OVERLAP' | 'OVER_PRODUCED' | 'INVALID_TIME' | 'MISSING_PRODUCT';
  severity: 'warning' | 'error';
  orderId?: string;
  jobNo?: string;
  machineCode?: string;
  message: string;
}

export function detectScheduleAnomalies(
  orders: ProductionOrder[],
  products: Product[],
  overProdAlertPct = 10
): ScheduleAnomaly[] {
  const anomalies: ScheduleAnomaly[] = [];
  const productByCode = new Set(products.map((p) => p.code));
  const byMachine = new Map<string, ProductionOrder[]>();

  for (const o of orders) {
    const arr = byMachine.get(o.machineCode);
    if (arr) arr.push(o);
    else byMachine.set(o.machineCode, [o]);

    if (o.plannedEnd < o.plannedStart) {
      anomalies.push({
        id: `inv-time-${o.id}`,
        type: 'INVALID_TIME',
        severity: 'error',
        orderId: o.id,
        jobNo: o.jobNo,
        machineCode: o.machineCode,
        message: `${o.jobNo} (${o.machineCode}): เวลาเสร็จ (${o.plannedEnd}) น้อยกว่าเวลาเริ่ม`,
      });
    }

    if (o.targetQty > 0 && o.producedQty > o.targetQty * (1 + overProdAlertPct / 100)) {
      const pct = Math.round(((o.producedQty - o.targetQty) / o.targetQty) * 100);
      anomalies.push({
        id: `over-${o.id}`,
        type: 'OVER_PRODUCED',
        severity: 'warning',
        orderId: o.id,
        jobNo: o.jobNo,
        machineCode: o.machineCode,
        message: `${o.jobNo} (${o.productName}): ผลิตเกินเป้า +${pct}% (${o.producedQty.toLocaleString()} / ${o.targetQty.toLocaleString()})`,
      });
    }

    if (o.productCode && !productByCode.has(o.productCode)) {
      anomalies.push({
        id: `missing-prod-${o.id}`,
        type: 'MISSING_PRODUCT',
        severity: 'warning',
        orderId: o.id,
        jobNo: o.jobNo,
        machineCode: o.machineCode,
        message: `${o.jobNo}: รหัสสินค้า ${o.productCode} ไม่มีในข้อมูลหลัก`,
      });
    }
  }

  for (const [machineCode, list] of byMachine.entries()) {
    const active = list
      .filter((o) => o.status !== 'CUT' && o.status !== 'BUMPED' && o.status !== 'REPAIR')
      .sort((a, b) => a.plannedStart.localeCompare(b.plannedStart));

    for (let i = 0; i < active.length - 1; i++) {
      const a = active[i];
      const b = active[i + 1];
      if (a.plannedEnd > b.plannedStart) {
        const overlapHrs = diffHoursBetweenISO(b.plannedStart, a.plannedEnd);
        if (overlapHrs > 0.5) {
          anomalies.push({
            id: `overlap-${a.id}-${b.id}`,
            type: 'OVERLAP',
            severity: 'warning',
            orderId: b.id,
            jobNo: `${a.jobNo} / ${b.jobNo}`,
            machineCode,
            message: `เครื่อง ${machineCode}: ใบ ${a.jobNo} และ ${b.jobNo} เวลาซ้อนกัน ${overlapHrs} ชม.`,
          });
        }
      }
    }
  }

  return anomalies;
}

export interface ReceiptOrderMatch {
  receiptRow: ParsedReceiptRow;
  matchType: 'EXACT_JOB' | 'SINGLE_CANDIDATE' | 'AMBIGUOUS' | 'UNMATCHED';
  matchedOrderId: string | null;
  candidates: ProductionOrder[];
}

/**
 * Match a parsed File A receipt row to a ProductionOrder:
 * (a) By explicit Job No if present
 * (b) By product code / mold / name similarity + active time window
 * Never silently guess when multiple active orders match — mark AMBIGUOUS for user selection in Preview!
 */
export function matchReceiptToOrder(
  receipt: ParsedReceiptRow,
  orders: ProductionOrder[],
  products: Product[]
): ReceiptOrderMatch {
  if (receipt.jobNo) {
    const exact = orders.find(
      (o) => o.jobNo.toUpperCase() === receipt.jobNo.toUpperCase()
    );
    if (exact) {
      return {
        receiptRow: receipt,
        matchType: 'EXACT_JOB',
        matchedOrderId: exact.id,
        candidates: [exact],
      };
    }
  }

  const product = products.find((p) => p.code === receipt.productCode);
  const receiptMold = (product?.moldCode || '').toUpperCase();
  const receiptNameUpper = receipt.productName.toUpperCase();

  const candidates = orders.filter((o) => {
    if (o.status === 'CUT' || o.status === 'BUMPED') return false;
    if (o.productCode && o.productCode === receipt.productCode) return true;
    const oMold = o.moldCode.toUpperCase();
    const oName = o.productName.toUpperCase();
    if (receiptMold && oMold && (receiptMold === oMold || receiptMold.includes(oMold))) {
      return true;
    }
    if (oName && receiptNameUpper.includes(oName)) return true;
    return false;
  });

  if (candidates.length === 1) {
    return {
      receiptRow: receipt,
      matchType: 'SINGLE_CANDIDATE',
      matchedOrderId: candidates[0].id,
      candidates,
    };
  }

  if (candidates.length > 1) {
    // Filter by date window (receipt.date overlaps plannedStart..plannedEnd +- 2 days)
    const inWindow = candidates.filter((o) => {
      const startDay = o.plannedStart.slice(0, 10);
      const endDay = o.plannedEnd.slice(0, 10);
      return receipt.date >= startDay && receipt.date <= endDay;
    });
    if (inWindow.length === 1) {
      return {
        receiptRow: receipt,
        matchType: 'SINGLE_CANDIDATE',
        matchedOrderId: inWindow[0].id,
        candidates: inWindow,
      };
    }
    return {
      receiptRow: receipt,
      matchType: 'AMBIGUOUS',
      matchedOrderId: null,
      candidates: inWindow.length > 0 ? inWindow : candidates,
    };
  }

  return {
    receiptRow: receipt,
    matchType: 'UNMATCHED',
    matchedOrderId: null,
    candidates: [],
  };
}
