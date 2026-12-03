import { addMinutes, format, isValid, parseISO } from 'date-fns';
import type {
  AppSettings,
  FactoryHoliday,
  Machine,
  Mold,
  Product,
  ProductionOrder,
  RunMode,
  Workforce,
} from '../types/erp';
import { addHoursToISO, diffHoursBetweenISO } from '../utils/thaiDate';
import type { ParsedReceiptRow } from '../parsers/fileParsers';

/**
 * Compute Shift Capacity from Mold active cavities, cycle time, and shift hours.
 */
export function computeMoldCapacityPerShift(params: {
  mold?: Mold | null;
  product?: Product | null;
  shiftHours?: number;
}): number | null {
  const { mold, product, shiftHours = 12 } = params;
  const activeCav = mold?.activeCavities ?? mold?.totalCavities ?? (product?.cavities ? Number(product.cavities) : null);
  const cycleSec = mold?.cycleTimeSec ?? product?.cycleTimeSec ?? null;
  if (activeCav && activeCav > 0 && cycleSec && cycleSec > 0) {
    return Math.round((3600 / cycleSec) * activeCav * shiftHours);
  }
  return mold?.latestCapPerShift ?? product?.capPerShift ?? null;
}

/**
 * Calculate required production hours from remaining quantity, capPerShift, shiftHours, setupHours, and moldChangeoverMin.
 */
export function calculateRequiredHours(params: {
  targetQty: number;
  producedQty: number;
  capPerShift: number;
  shiftHours?: number;
  setupHours?: number;
  moldChangeoverMin?: number;
}): number {
  const {
    targetQty,
    producedQty,
    capPerShift,
    shiftHours = 12,
    setupHours = 0,
    moldChangeoverMin = 0,
  } = params;
  const totalSetupHrs = setupHours + moldChangeoverMin / 60;
  const remaining = Math.max(0, targetQty - producedQty);
  if (remaining === 0) return Number(totalSetupHrs.toFixed(2));
  if (capPerShift <= 0) return Number((totalSetupHrs + shiftHours).toFixed(2));
  const runHours = (remaining / capPerShift) * shiftHours;
  return Number((runHours + totalSetupHrs).toFixed(2));
}

/**
 * Advance ISO datetime by working hours while skipping dates marked in 14_วันหยุด (factoryHolidays).
 */
export function addWorkingHoursSkippingHolidays(
  startIso: string,
  workingHours: number,
  holidayDates?: Set<string>
): string {
  if (!holidayDates || holidayDates.size === 0 || workingHours <= 0) {
    return addHoursToISO(startIso, workingHours);
  }

  let cursor = parseISO(startIso);
  if (!isValid(cursor)) return startIso;

  let remainingMin = Math.round(workingHours * 60);
  let guard = 0;

  while (remainingMin > 0 && guard < 365 * 4) {
    guard++;
    const dateKey = format(cursor, 'yyyy-MM-dd');
    if (holidayDates.has(dateKey)) {
      // Jump to next day 00:00
      cursor = new Date(cursor.getFullYear(), cursor.getMonth(), cursor.getDate() + 1, 0, 0);
      continue;
    }

    const endOfDay = new Date(cursor.getFullYear(), cursor.getMonth(), cursor.getDate() + 1, 0, 0);
    const minLeftToday = Math.max(1, Math.round((endOfDay.getTime() - cursor.getTime()) / 60_000));
    if (remainingMin <= minLeftToday) {
      cursor = addMinutes(cursor, remainingMin);
      remainingMin = 0;
    } else {
      remainingMin -= minLeftToday;
      cursor = endOfDay;
    }
  }

  return format(cursor, "yyyy-MM-dd'T'HH:mm");
}

/**
 * Recalculate plannedEnd for a single order factoring in RunMode, Mold Cavity/CT, Changeover, and Factory Holidays.
 */
export function recalculateOrderEnd(
  order: ProductionOrder,
  referenceNowIso?: string,
  options?: {
    holidays?: FactoryHoliday[];
    runModes?: RunMode[];
    molds?: Mold[];
    products?: Product[];
  }
): ProductionOrder {
  const remainingQty = order.producedQty - order.targetQty;

  if (order.status === 'DONE' || order.status === 'CUT') {
    return {
      ...order,
      remainingQty,
    };
  }

  const holidaySet = new Set((options?.holidays ?? []).filter((h) => !h.isDeleted).map((h) => h.date));
  const matchedRunMode = order.runModeId
    ? options?.runModes?.find((r) => !r.isDeleted && (r.id === order.runModeId || r.name === order.runModeId))
    : undefined;
  const effectiveShiftHours = matchedRunMode?.hoursPerShift ?? order.shiftHours ?? 12;

  const matchedMold = options?.molds?.find(
    (m) => !m.isDeleted && m.code.toUpperCase() === (order.moldCode || '').toUpperCase()
  );
  const matchedProd = options?.products?.find(
    (p) => !p.isDeleted && (p.id === order.productId || p.code === order.productCode)
  );
  const effectiveCap =
    order.capPerShift > 0
      ? order.capPerShift
      : computeMoldCapacityPerShift({
          mold: matchedMold,
          product: matchedProd,
          shiftHours: effectiveShiftHours,
        }) ?? 0;

  let newEnd = order.plannedEnd;
  if (effectiveCap > 0) {
    if (order.producedQty > 0 && referenceNowIso && referenceNowIso > order.plannedStart) {
      const hrsLeft = calculateRequiredHours({
        targetQty: order.targetQty,
        producedQty: order.producedQty,
        capPerShift: effectiveCap,
        shiftHours: effectiveShiftHours,
        setupHours: 0,
        moldChangeoverMin: 0,
      });
      newEnd = addWorkingHoursSkippingHolidays(referenceNowIso, hrsLeft, holidaySet);
    } else {
      const totalHrs = calculateRequiredHours({
        targetQty: order.targetQty,
        producedQty: 0,
        capPerShift: effectiveCap,
        shiftHours: effectiveShiftHours,
        setupHours: order.setupHours,
        moldChangeoverMin: order.moldChangeoverMin ?? 0,
      });
      newEnd = addWorkingHoursSkippingHolidays(order.plannedStart, totalHrs, holidaySet);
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
    shiftHours: effectiveShiftHours,
    capPerShift: effectiveCap,
    remainingQty,
    plannedEnd: newEnd,
    status: nextStatus,
  };
}

/**
 * Cascade schedule on a single machine:
 * - Sorts machine orders by `seq`
 * - Recalculates each order's plannedEnd (skipping holidays if supplied)
 * - For each subsequent order (if not `isLocked` and not DONE/CUT), sets plannedStart = prevOrder.plannedEnd
 */
export function cascadeMachineQueue(
  allOrders: ProductionOrder[],
  machineCode: string,
  referenceNowIso?: string,
  options?: {
    holidays?: FactoryHoliday[];
    runModes?: RunMode[];
    molds?: Mold[];
    products?: Product[];
  }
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

    curr = recalculateOrderEnd(curr, referenceNowIso, options);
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

export interface MoldConflict {
  id: string;
  moldCode: string;
  orderA: ProductionOrder;
  orderB: ProductionOrder;
  overlapHours: number;
  message: string;
}

/**
 * Detect overlapping mold_id / moldCode assignments across different machines in concurrent time windows.
 */
export function detectMoldConflicts(orders: ProductionOrder[]): MoldConflict[] {
  const conflicts: MoldConflict[] = [];
  const active = orders.filter(
    (o) =>
      !o.isDeleted &&
      o.moldCode?.trim() &&
      o.status !== 'DONE' &&
      o.status !== 'CUT' &&
      o.status !== 'BUMPED'
  );

  const byMold = new Map<string, ProductionOrder[]>();
  for (const o of active) {
    const key = o.moldCode.trim().toUpperCase();
    const list = byMold.get(key) ?? [];
    list.push(o);
    byMold.set(key, list);
  }

  for (const [moldCode, list] of byMold.entries()) {
    if (list.length < 2) continue;
    const sorted = [...list].sort((a, b) => a.plannedStart.localeCompare(b.plannedStart));
    for (let i = 0; i < sorted.length; i++) {
      for (let j = i + 1; j < sorted.length; j++) {
        const a = sorted[i];
        const b = sorted[j];
        if (a.machineCode === b.machineCode) continue;
        if (a.plannedStart < b.plannedEnd && b.plannedStart < a.plannedEnd) {
          const overlapStart = a.plannedStart > b.plannedStart ? a.plannedStart : b.plannedStart;
          const overlapEnd = a.plannedEnd < b.plannedEnd ? a.plannedEnd : b.plannedEnd;
          const overlapHours = Math.max(0.5, diffHoursBetweenISO(overlapStart, overlapEnd));
          conflicts.push({
            id: `mold-conflict-${a.id}-${b.id}`,
            moldCode,
            orderA: a,
            orderB: b,
            overlapHours,
            message: `แม่พิมพ์ ${moldCode} ชนกันระหว่าง ${a.machineCode} (${a.jobNo}) และ ${b.machineCode} (${b.jobNo}) ซ้อนกัน ${overlapHours} ชม.`,
          });
        }
      }
    }
  }

  return conflicts;
}

export function checkCandidateMoldConflict(
  candidate: Pick<ProductionOrder, 'id' | 'jobNo' | 'machineCode' | 'moldCode' | 'plannedStart' | 'plannedEnd'>,
  allOrders: ProductionOrder[]
): MoldConflict | null {
  const moldUpper = (candidate.moldCode || '').trim().toUpperCase();
  if (!moldUpper) return null;
  for (const other of allOrders) {
    if (
      other.id === candidate.id ||
      other.isDeleted ||
      other.status === 'DONE' ||
      other.status === 'CUT' ||
      other.status === 'BUMPED'
    ) {
      continue;
    }
    if (other.machineCode === candidate.machineCode) continue;
    if ((other.moldCode || '').trim().toUpperCase() !== moldUpper) continue;
    if (candidate.plannedStart < other.plannedEnd && other.plannedStart < candidate.plannedEnd) {
      const overlapStart = candidate.plannedStart > other.plannedStart ? candidate.plannedStart : other.plannedStart;
      const overlapEnd = candidate.plannedEnd < other.plannedEnd ? candidate.plannedEnd : other.plannedEnd;
      const overlapHours = Math.max(0.5, diffHoursBetweenISO(overlapStart, overlapEnd));
      return {
        id: `mold-conflict-${candidate.id}-${other.id}`,
        moldCode: moldUpper,
        orderA: candidate as ProductionOrder,
        orderB: other,
        overlapHours,
        message: `ไม่สามารถใช้แม่พิมพ์ ${moldUpper} บนเครื่อง ${candidate.machineCode} ได้ เพราะชนกับ ${other.machineCode} (${other.jobNo})`,
      };
    }
  }
  return null;
}

export interface ScheduleAnomaly {
  id: string;
  type: 'OVERLAP' | 'OVER_PRODUCED' | 'INVALID_TIME' | 'MISSING_PRODUCT' | 'MOLD_CONFLICT';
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

  // Mold cross-machine conflicts
  const moldConflicts = detectMoldConflicts(orders);
  for (const mc of moldConflicts) {
    anomalies.push({
      id: mc.id,
      type: 'MOLD_CONFLICT',
      severity: 'error',
      orderId: mc.orderB.id,
      jobNo: `${mc.orderA.jobNo} / ${mc.orderB.jobNo}`,
      machineCode: `${mc.orderA.machineCode}, ${mc.orderB.machineCode}`,
      message: mc.message,
    });
  }

  return anomalies;
}

// ============================================================================
// MODULE 5: SHIFT WORKFORCE ROSTER & OPERATOR RATIO ENFORCEMENT
// ============================================================================

export interface MachineStaffingStatus {
  machine: Machine;
  activeOrder: ProductionOrder | null;
  assignedStaff: Workforce[];
  requiredOperatorsShare: number;
  hasOperatorCoverage: boolean;
  shortageReason: string | null;
}

export interface ShiftWorkforceReport {
  dateIso: string;
  shift: 'DAY' | 'NIGHT';
  shiftLabel: string;
  isHoliday: boolean;
  holidayName: string | null;
  runningMachinesCount: number;
  injectionRunningCount: number;
  blowRunningCount: number;
  tfRunningCount: number;
  requiredOperators: number;
  availableOperators: number;
  operatorShortfall: number;
  moldSettersAvailable: number;
  moldSetterShortfall: number;
  leaveStaffCount: number;
  availableStaffList: Workforce[];
  leaveStaffList: Workforce[];
  machineStatuses: MachineStaffingStatus[];
  understaffedMachines: MachineStaffingStatus[];
  hasShortage: boolean;
  shortageBannerText: string;
}

export function isMoldSetterRole(role: string): boolean {
  const r = role.toLowerCase();
  return (
    r.includes('ตั้งแม่พิมพ์') ||
    r.includes('เปลี่ยนแม่พิมพ์') ||
    r.includes('ซ่อมบำรุง') ||
    r.includes('หัวหน้า') ||
    r.includes('setter')
  );
}

export function computeShiftWorkforceStatus(params: {
  dateIso: string;
  shift: 'DAY' | 'NIGHT';
  machines: Machine[];
  orders: ProductionOrder[];
  workforce: Workforce[];
  holidays: FactoryHoliday[];
  settings: AppSettings | null;
  ratiosOverride?: {
    injMachinesPerOperator?: number;
    blowMachinesPerOperator?: number;
    tfMachinesPerOperator?: number;
    requireMoldSetterPerShift?: boolean;
  };
}): ShiftWorkforceReport {
  const {
    dateIso,
    shift,
    machines,
    orders,
    workforce,
    holidays,
    settings,
    ratiosOverride,
  } = params;

  const injRatio = Math.max(1, ratiosOverride?.injMachinesPerOperator ?? settings?.injMachinesPerOperator ?? 2);
  const blowRatio = Math.max(1, ratiosOverride?.blowMachinesPerOperator ?? settings?.blowMachinesPerOperator ?? 1);
  const tfRatio = Math.max(1, ratiosOverride?.tfMachinesPerOperator ?? settings?.tfMachinesPerOperator ?? 1);
  const requireSetter = ratiosOverride?.requireMoldSetterPerShift ?? settings?.requireMoldSetterPerShift ?? true;

  const shiftStart = shift === 'DAY' ? `${dateIso}T08:00` : `${dateIso}T20:00`;
  const nextDate = format(addMinutes(parseISO(`${dateIso}T00:00`), 24 * 60), 'yyyy-MM-dd');
  const shiftEnd = shift === 'DAY' ? `${dateIso}T20:00` : `${nextDate}T08:00`;

  const matchedHoliday = holidays.find((h) => !h.isDeleted && h.date === dateIso);

  const activeOrdersInShift = new Map<string, ProductionOrder>();
  for (const ord of orders) {
    if (ord.isDeleted || ord.status === 'DONE' || ord.status === 'CUT' || ord.status === 'BUMPED' || ord.status === 'REPAIR') {
      continue;
    }
    if (ord.plannedStart < shiftEnd && ord.plannedEnd > shiftStart) {
      if (!activeOrdersInShift.has(ord.machineCode)) {
        activeOrdersInShift.set(ord.machineCode, ord);
      }
    }
  }

  const shiftStaffAll = workforce.filter(
    (w) => !w.isDeleted && w.isActive && (w.shift === shift || w.shift === 'BOTH')
  );
  const availableStaffList = shiftStaffAll.filter((w) => w.status === 'ACTIVE');
  const leaveStaffList = shiftStaffAll.filter((w) => w.status === 'LEAVE');

  const moldSetters = availableStaffList.filter((w) => isMoldSetterRole(w.role));
  const moldSettersAvailable = moldSetters.length;

  const runningMachines = machines.filter(
    (m) => !m.isDeleted && m.status === 'ACTIVE' && activeOrdersInShift.has(m.code)
  );

  let injectionRunningCount = 0;
  let blowRunningCount = 0;
  let tfRunningCount = 0;

  const machineStatuses: MachineStaffingStatus[] = runningMachines.map((m) => {
    const activeOrder = activeOrdersInShift.get(m.code) ?? null;
    const isInj = m.group === 'IP' || m.group === 'IO';
    const isTf = m.group === 'TF';
    if (isInj) injectionRunningCount++;
    else if (isTf) tfRunningCount++;
    else blowRunningCount++;

    const requiredOperatorsShare = isInj ? 1 / injRatio : isTf ? 1 / tfRatio : 1 / blowRatio;

    const assignedStaff = availableStaffList.filter(
      (w) =>
        w.assignedMachines.includes(m.code) ||
        (activeOrder?.assignedOperators ?? []).includes(w.code) ||
        (activeOrder?.assignedOperators ?? []).includes(w.id)
    );

    const hasOperatorCoverage = assignedStaff.length > 0;
    const shortageReason = !hasOperatorCoverage
      ? `ไม่มีพนักงานประจำเครื่อง ${m.code} ในกะนี้`
      : null;

    return {
      machine: m,
      activeOrder,
      assignedStaff,
      requiredOperatorsShare,
      hasOperatorCoverage,
      shortageReason,
    };
  });

  const requiredOperators =
    Math.ceil(injectionRunningCount / injRatio) +
    Math.ceil(blowRunningCount / blowRatio) +
    Math.ceil(tfRunningCount / tfRatio);

  const availableOperators = availableStaffList.length;
  const operatorShortfall = Math.max(0, requiredOperators - availableOperators);
  const moldSetterShortfall =
    requireSetter && runningMachines.length > 0 && moldSettersAvailable === 0 ? 1 : 0;

  const understaffedMachines = machineStatuses.filter((ms) => !ms.hasOperatorCoverage);
  const hasShortage = operatorShortfall > 0 || moldSetterShortfall > 0 || understaffedMachines.length > 0;

  const reasons: string[] = [];
  if (operatorShortfall > 0) {
    reasons.push(`ขาดพนักงานคุมเครื่อง ${operatorShortfall} คน (ต้องการ ${requiredOperators} คน / มี ${availableOperators} คน)`);
  }
  if (moldSetterShortfall > 0) {
    reasons.push('ไม่มีช่างตั้งแม่พิมพ์ประจำกะ');
  }
  if (understaffedMachines.length > 0) {
    const names = understaffedMachines.slice(0, 8).map((u) => u.machine.code).join(', ');
    const more = understaffedMachines.length > 8 ? ` และอีก ${understaffedMachines.length - 8} เครื่อง` : '';
    reasons.push(`เครื่องที่ยังไม่มีผู้รับผิดชอบ: ${names}${more}`);
  }

  return {
    dateIso,
    shift,
    shiftLabel: shift === 'DAY' ? 'กะเช้า (08.00–20.00)' : 'กะดึก (20.00–08.00)',
    isHoliday: Boolean(matchedHoliday),
    holidayName: matchedHoliday?.name ?? null,
    runningMachinesCount: runningMachines.length,
    injectionRunningCount,
    blowRunningCount,
    tfRunningCount,
    requiredOperators,
    availableOperators,
    operatorShortfall,
    moldSettersAvailable,
    moldSetterShortfall,
    leaveStaffCount: leaveStaffList.length,
    availableStaffList,
    leaveStaffList,
    machineStatuses,
    understaffedMachines,
    hasShortage,
    shortageBannerText: reasons.join(' · '),
  };
}

export interface ReceiptOrderMatch {
  receiptRow: ParsedReceiptRow;
  matchType: 'EXACT_JOB' | 'SINGLE_CANDIDATE' | 'AMBIGUOUS' | 'UNMATCHED';
  matchedOrderId: string | null;
  candidates: ProductionOrder[];
}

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
