import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Calendar,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Download,
  Lock,
  Plus,
  Printer,
  RefreshCw,
  Scissors,
  Table2,
  Unlock,
} from 'lucide-react';
import { addDays, differenceInHours, format, parseISO } from 'date-fns';
import type {
  AppSettings,
  Machine,
  MachineGroup,
  Product,
  ProductionOrder,
  StockLedger,
  Warehouse,
} from '../types/erp';
import {
  cascadeMachineQueue,
  getOrderDiffHours,
  recalculateOrderEnd,
} from '../domain/scheduling';
import { computeMaterialShortages, computeStockBalances } from '../domain/stock';
import {
  addAuditLog,
  db,
  recordDailyProductionEntry,
} from '../db/database';
import { formatThaiDateTime, formatThaiShortDate } from '../utils/thaiDate';
import { exportKpacPlanExcel } from '../utils/excelExport';
import { formatNum, getGanttBarColor, ORDER_STATUS_META } from './ErpBadges';

interface ScheduleViewProps {
  machines: Machine[];
  orders: ProductionOrder[];
  products: Product[];
  warehouses: Warehouse[];
  ledger: StockLedger[];
  settings: AppSettings | null;
  onRefresh: () => Promise<void>;
}

const GROUP_LABELS: Record<MachineGroup, string> = {
  IP: 'เครื่องฉีดพรีฟอร์ม (IP1–IP10)',
  IO: 'เครื่องฉีดฝา/ชิ้นส่วน (IO1–IO9)',
  AB: 'เครื่องเป่าอัตโนมัติ (AB1–AB8)',
  IB: 'เครื่องเป่าฉีดเป่า (IB1)',
  B: 'เครื่องเป่ากึ่งอัตโนมัติ (B1–B8)',
  TF: 'เครื่องขึ้นรูปแก้ว/ถ้วย (TF)',
};

const GROUP_ORDER: MachineGroup[] = ['IP', 'IO', 'AB', 'IB', 'B', 'TF'];

export const ScheduleView: React.FC<ScheduleViewProps> = ({
  machines,
  orders,
  products,
  warehouses,
  ledger,
  settings,
  onRefresh,
}) => {
  const [viewMode, setViewMode] = useState<'GANTT' | 'TABLE'>('GANTT');
  const [groupFilter, setGroupFilter] = useState<'ALL' | MachineGroup>('ALL');
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({});
  const [ganttStartDate, setGanttStartDate] = useState('2026-11-29');
  const [selectedOrder, setSelectedOrder] = useState<ProductionOrder | null>(null);
  const [logModalOrder, setLogModalOrder] = useState<ProductionOrder | null>(null);
  const [cutModalOrder, setCutModalOrder] = useState<ProductionOrder | null>(null);

  // Daily production log form state
  const [logDate, setLogDate] = useState('2026-12-01');
  const [logShift, setLogShift] = useState<'DAY' | 'NIGHT'>('DAY');
  const [logQty, setLogQty] = useState('');
  const [logCt, setLogCt] = useState('');
  const [logWarehouse, setLogWarehouse] = useState('wh-new');
  const [logNote, setLogNote] = useState('');

  // Cut-off modal state
  const [cutReason, setCutReason] = useState('');
  const [createRemainderOrder, setCreateRemainderOrder] = useState(true);

  const balances = useMemo(
    () => computeStockBalances(products, warehouses, ledger),
    [products, warehouses, ledger]
  );

  const shortages = useMemo(
    () => computeMaterialShortages(orders, products, balances),
    [orders, products, balances]
  );
  const shortageByOrderId = useMemo(
    () => new Map(shortages.map((s) => [s.orderId, s])),
    [shortages]
  );

  const ganttDays = useMemo(() => {
    const start = parseISO(ganttStartDate);
    return Array.from({ length: 14 }, (_, i) => format(addDays(start, i), 'yyyy-MM-dd'));
  }, [ganttStartDate]);

  const ganttWindowStart = `${ganttDays[0]}T00:00`;
  const ganttTotalHours = ganttDays.length * 24;

  const visibleMachines = useMemo(() => {
    return machines.filter((m) => groupFilter === 'ALL' || m.group === groupFilter);
  }, [machines, groupFilter]);

  const ordersByMachine = useMemo(() => {
    const map = new Map<string, ProductionOrder[]>();
    for (const o of orders) {
      const arr = map.get(o.machineCode);
      if (arr) arr.push(o);
      else map.set(o.machineCode, [o]);
    }
    for (const arr of map.values()) {
      arr.sort((a, b) => a.seq - b.seq);
    }
    return map;
  }, [orders]);

  const handleToggleLock = async (order: ProductionOrder) => {
    const next = !order.isLocked;
    await db.productionOrders.update(order.id, {
      isLocked: next,
      updatedAt: new Date().toISOString(),
    });
    await addAuditLog({
      actor: 'เจ้าหน้าที่วางแผนผลิต',
      action: next ? 'LOCK_ORDER' : 'UNLOCK_ORDER',
      entityType: 'ProductionOrder',
      entityId: order.id,
      detail: `${next ? 'ล็อกเวลา' : 'ปลดล็อกเวลา'} ใบสั่ง ${order.jobNo}`,
    });
    await onRefresh();
  };

  const handleMoveSeq = async (order: ProductionOrder, direction: -1 | 1) => {
    const list = [...(ordersByMachine.get(order.machineCode) ?? [])];
    const idx = list.findIndex((x) => x.id === order.id);
    const swapIdx = idx + direction;
    if (idx < 0 || swapIdx < 0 || swapIdx >= list.length) return;

    const swapped = [...list];
    const temp = swapped[idx];
    swapped[idx] = swapped[swapIdx];
    swapped[swapIdx] = temp;

    const reseq = swapped.map((item, i) => ({ ...item, seq: i + 1 }));
    const reseqMap = new Map(reseq.map((x) => [x.id, x]));
    const updatedAll = cascadeMachineQueue(
      orders.map((o) => reseqMap.get(o.id) ?? o),
      order.machineCode
    );
    await db.productionOrders.bulkPut(updatedAll);
    await addAuditLog({
      actor: 'เจ้าหน้าที่วางแผนผลิต',
      action: 'REORDER_QUEUE',
      entityType: 'Machine',
      entityId: order.machineCode,
      detail: `สลับคิวใบสั่ง ${order.jobNo} บนเครื่อง ${order.machineCode} และเลื่อนคิวอัตโนมัติ`,
    });
    await onRefresh();
  };

  const handleCascadeAll = async () => {
    let next = [...orders];
    const machineCodes = Array.from(new Set(orders.map((o) => o.machineCode)));
    for (const mc of machineCodes) {
      next = cascadeMachineQueue(next, mc);
    }
    await db.productionOrders.bulkPut(next);
    await addAuditLog({
      actor: 'เจ้าหน้าที่วางแผนผลิต',
      action: 'CASCADE_ALL_QUEUES',
      entityType: 'System',
      entityId: 'schedule',
      detail: 'คำนวณกำหนดแล้วเสร็จและเลื่อนคิวอัตโนมัติทั้งโรงงาน',
    });
    await onRefresh();
  };

  const handleInlineFieldUpdate = async (
    order: ProductionOrder,
    patch: Partial<ProductionOrder>
  ) => {
    const merged = recalculateOrderEnd({
      ...order,
      ...patch,
      updatedAt: new Date().toISOString(),
    });
    const nextOrders = cascadeMachineQueue(
      orders.map((o) => (o.id === order.id ? merged : o)),
      order.machineCode
    );
    await db.productionOrders.bulkPut(nextOrders);
    await addAuditLog({
      actor: 'เจ้าหน้าที่วางแผนผลิต',
      action: 'EDIT_ORDER_INLINE',
      entityType: 'ProductionOrder',
      entityId: order.id,
      detail: `แก้ไขแผน ${order.jobNo} (${order.machineCode})`,
    });
    if (selectedOrder?.id === order.id) {
      setSelectedOrder(nextOrders.find((o) => o.id === order.id) ?? null);
    }
    await onRefresh();
  };

  const handleLogProductionSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!logModalOrder) return;
    const qty = Number(logQty);
    if (!Number.isFinite(qty) || qty <= 0) return;
    await recordDailyProductionEntry({
      orderId: logModalOrder.id,
      date: logDate,
      shift: logShift,
      producedQty: qty,
      ctActual: logCt ? Number(logCt) : null,
      warehouseId: logWarehouse,
      note: logNote,
    });
    setLogModalOrder(null);
    setLogQty('');
    setLogCt('');
    setLogNote('');
    await onRefresh();
  };

  const handleCutOrderSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!cutModalOrder || !cutReason.trim()) return;
    const now = new Date().toISOString();
    const cutOrd: ProductionOrder = {
      ...cutModalOrder,
      status: 'CUT',
      rawStatusText: 'ตัดจบ',
      cutReason: cutReason.trim(),
      remark: `${cutModalOrder.remark ? cutModalOrder.remark + ' | ' : ''}ตัดจบ: ${cutReason.trim()}`,
      updatedAt: now,
    };

    const nextOrders = [...orders.map((o) => (o.id === cutOrd.id ? cutOrd : o))];
    const shortfall = Math.max(0, cutModalOrder.targetQty - cutModalOrder.producedQty);
    if (createRemainderOrder && shortfall > 0) {
      const maxSeq = Math.max(
        0,
        ...orders.filter((o) => o.machineCode === cutModalOrder.machineCode).map((o) => o.seq)
      );
      nextOrders.push({
        ...cutModalOrder,
        id: `ord-rem-${Date.now().toString(36)}`,
        jobNo: `${cutModalOrder.jobNo}-R`,
        seq: maxSeq + 1,
        targetQty: shortfall,
        producedQty: 0,
        remainingQty: -shortfall,
        status: 'PLANNED',
        rawStatusText: '',
        plannedStart: cutModalOrder.plannedEnd,
        plannedEnd: cutModalOrder.plannedEnd,
        remark: `ผลิตยอดค้างต่อจาก ${cutModalOrder.jobNo} (${cutReason.trim()})`,
        isInsert: true,
        isLocked: false,
        createdAt: now,
        updatedAt: now,
      });
    }

    const cascaded = cascadeMachineQueue(nextOrders, cutModalOrder.machineCode);
    await db.productionOrders.bulkPut(cascaded);
    await addAuditLog({
      actor: 'เจ้าหน้าที่วางแผนผลิต',
      action: 'CUT_ORDER',
      entityType: 'ProductionOrder',
      entityId: cutModalOrder.id,
      detail: `ตัดจบใบสั่ง ${cutModalOrder.jobNo} (ค้าง ${formatNum(shortfall)}) เหตุผล: ${cutReason.trim()}`,
    });
    setCutModalOrder(null);
    setCutReason('');
    await onRefresh();
  };

  return (
    <div className="space-y-4">
      {/* Toolbar */}
      <div className="bg-white border border-slate-200 rounded-lg p-4 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3 no-print">
        <div className="flex flex-wrap items-center gap-3">
          <div>
            <h1 className="text-base font-bold text-slate-900">
              แผนการผลิต ({settings?.activePlanRev ?? 'REV.02'} · {settings?.planPeriodLabel ?? '30-06 ธ.ค. 2569'})
            </h1>
            <p className="text-xs text-slate-500">
              ลากหรือกดลูกศรเพื่อสลับคิวบนเครื่อง · คลิกรายการเพื่อแก้ไขหรือบันทึกยอดผลิตจริง
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* View Toggle */}
          <div className="inline-flex bg-slate-100 p-1 rounded-md border border-slate-200">
            <button
              type="button"
              onClick={() => setViewMode('GANTT')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded cursor-pointer ${
                viewMode === 'GANTT'
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Calendar className="w-3.5 h-3.5" />
              Gantt แผนผลิต
            </button>
            <button
              type="button"
              onClick={() => setViewMode('TABLE')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded cursor-pointer ${
                viewMode === 'TABLE'
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Table2 className="w-3.5 h-3.5" />
              ตารางแบบฟอร์มเดิม
            </button>
          </div>

          <select
            aria-label="กรองกลุ่มเครื่องจักร"
            value={groupFilter}
            onChange={(e) => setGroupFilter(e.target.value as 'ALL' | MachineGroup)}
            className="px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-md"
          >
            <option value="ALL">ทุกกลุ่มเครื่อง ({machines.length})</option>
            {GROUP_ORDER.map((g) => (
              <option key={g} value={g}>
                {GROUP_LABELS[g]}
              </option>
            ))}
          </select>

          <button
            type="button"
            onClick={handleCascadeAll}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-white border border-slate-300 hover:bg-slate-50 rounded-md text-slate-800 cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            เลื่อนคิวอัตโนมัติ
          </button>

          <button
            type="button"
            onClick={() =>
              exportKpacPlanExcel({
                orders:
                  groupFilter === 'ALL'
                    ? orders
                    : orders.filter((o) =>
                        visibleMachines.some((m) => m.code === o.machineCode)
                      ),
                periodLabel: settings?.planPeriodLabel ?? '30-06 ธันวาคม 2569',
                revLabel: settings?.activePlanRev ?? 'REV.02',
              })
            }
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold bg-red-800 hover:bg-red-900 text-white rounded-md cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            ส่งออก Excel ฟอร์ม KPAC
          </button>

          <button
            type="button"
            onClick={() => window.print()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-white border border-slate-300 hover:bg-slate-50 rounded-md text-slate-800 cursor-pointer"
          >
            <Printer className="w-3.5 h-3.5" />
            พิมพ์ A3
          </button>
        </div>
      </div>

      {/* Print-only KPAC Header */}
      <div className="hidden print-only mb-2">
        <div className="text-base font-bold">บริษัท เคแพค อินดัสทรี จำกัด (KPAC)</div>
        <div className="text-sm font-semibold">
          แผนการผลิตเครื่องฉีด / เครื่องเป่า / เครื่องแก้ว ประจำวันที่ {settings?.planPeriodLabel ?? '30-06 ธันวาคม 2569'} {settings?.activePlanRev ?? 'REV.02'}
        </div>
      </div>

      {/* GANTT VIEW */}
      {viewMode === 'GANTT' && (
        <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-4 py-2.5 border-b border-slate-200 bg-slate-50 flex flex-wrap items-center justify-between gap-3 text-xs">
            <div className="flex flex-wrap items-center gap-4 text-slate-600">
              <span>สีแถบ:</span>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-3 h-3 rounded-sm bg-emerald-600 inline-block" /> ครบ
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-3 h-3 rounded-sm bg-orange-600 inline-block" /> แทรกแผน/ใบใหม่
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-3 h-3 rounded-sm bg-red-600 inline-block" /> ยังไม่ยืนยัน
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-3 h-3 rounded-sm bg-slate-800 inline-block" /> OT / สีดำ
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-3 h-3 rounded-sm bg-amber-600 inline-block" /> ทอง/ทองแดง
              </span>
            </div>

            <div className="flex items-center gap-2">
              <label htmlFor="gantt-start" className="text-slate-600">เริ่มดูวันที่:</label>
              <input
                id="gantt-start"
                type="date"
                value={ganttStartDate}
                onChange={(e) => setGanttStartDate(e.target.value)}
                className="px-2 py-1 border border-slate-300 rounded bg-white font-mono-num"
              />
            </div>
          </div>

          <div className="overflow-x-auto">
            <div className="min-w-[1200px]">
              {/* Day Header */}
              <div className="flex border-b border-slate-200 kpac-yellow-th sticky top-0 z-10">
                <div className="w-36 shrink-0 px-3 py-2 text-xs font-bold border-r border-slate-300 sticky left-0 kpac-yellow-th z-20">
                  เครื่องจักร
                </div>
                <div className="flex-1 grid grid-cols-14">
                  {ganttDays.map((d) => (
                    <div
                      key={d}
                      className="px-1 py-2 text-center text-[11px] font-semibold border-r border-slate-300/70 font-mono-num"
                    >
                      {formatThaiShortDate(d)}
                    </div>
                  ))}
                </div>
              </div>

              {/* Machine Rows by Group */}
              {GROUP_ORDER.filter((g) => groupFilter === 'ALL' || g === groupFilter).map((group) => {
                const groupMachines = visibleMachines.filter((m) => m.group === group);
                if (groupMachines.length === 0) return null;
                const isCollapsed = !!collapsedGroups[group];
                return (
                  <div key={group}>
                    <button
                      type="button"
                      onClick={() =>
                        setCollapsedGroups((prev) => ({ ...prev, [group]: !prev[group] }))
                      }
                      className="w-full flex items-center gap-2 px-3 py-2 bg-slate-100 hover:bg-slate-200/70 border-b border-slate-200 text-xs font-bold text-slate-800 text-left cursor-pointer"
                    >
                      {isCollapsed ? (
                        <ChevronRight className="w-3.5 h-3.5" />
                      ) : (
                        <ChevronDown className="w-3.5 h-3.5" />
                      )}
                      {GROUP_LABELS[group]} ({groupMachines.length} เครื่อง)
                    </button>

                    {!isCollapsed &&
                      groupMachines.map((machine) => {
                        const mOrders = ordersByMachine.get(machine.code) ?? [];
                        const isStopped = machine.status === 'STOPPED';
                        return (
                          <div
                            key={machine.id}
                            className={`flex border-b border-slate-100 min-h-[44px] ${
                              isStopped ? 'bg-slate-200/60' : 'hover:bg-slate-50/70'
                            }`}
                          >
                            <div className="w-36 shrink-0 px-3 py-2 border-r border-slate-200 sticky left-0 bg-white z-10 flex items-center justify-between">
                              <div>
                                <div className="text-xs font-bold font-mono-num text-slate-900">
                                  {machine.code}
                                </div>
                                <div className="text-[10px] text-slate-500">
                                  {mOrders.length} งาน
                                </div>
                              </div>
                            </div>

                            <div className="flex-1 relative py-1.5">
                              {/* Vertical day grid lines */}
                              <div className="absolute inset-0 grid grid-cols-14 pointer-events-none">
                                {ganttDays.map((d) => (
                                  <div key={d} className="border-r border-slate-100 h-full" />
                                ))}
                              </div>

                              {/* Order Bars */}
                              <div className="relative h-8">
                                {mOrders.map((ord) => {
                                  const startHrs = differenceInHours(
                                    parseISO(ord.plannedStart),
                                    parseISO(ganttWindowStart)
                                  );
                                  const durHrs = Math.max(
                                    2,
                                    differenceInHours(
                                      parseISO(ord.plannedEnd),
                                      parseISO(ord.plannedStart)
                                    )
                                  );
                                  const leftPct = (startHrs / ganttTotalHours) * 100;
                                  const widthPct = (durHrs / ganttTotalHours) * 100;

                                  if (leftPct + widthPct < 0 || leftPct > 100) return null;

                                  const clampedLeft = Math.max(0, leftPct);
                                  const clampedRight = Math.min(100, leftPct + widthPct);
                                  const clampedWidth = Math.max(1.5, clampedRight - clampedLeft);

                                  const barBg = getGanttBarColor(
                                    ord.color || ord.preformOrColorRaw,
                                    ord.status,
                                    ord.isOT,
                                    ord.isInsert
                                  );
                                  const pctDone =
                                    ord.targetQty > 0
                                      ? Math.min(100, Math.round((ord.producedQty / ord.targetQty) * 100))
                                      : 0;
                                  const hasShortage = shortageByOrderId.has(ord.id);

                                  return (
                                    <button
                                      key={ord.id}
                                      type="button"
                                      onClick={() => setSelectedOrder(ord)}
                                      title={`${ord.jobNo} | ${ord.productName} | เป้า ${formatNum(ord.targetQty)} | ได้ ${formatNum(ord.producedQty)} (${pctDone}%)`}
                                      style={{
                                        left: `${clampedLeft}%`,
                                        width: `${clampedWidth}%`,
                                        backgroundColor: barBg,
                                      }}
                                      className="absolute top-0.5 h-7 rounded px-1.5 text-white text-[11px] font-medium flex items-center justify-between gap-1 overflow-hidden shadow-xs hover:ring-2 hover:ring-slate-900/40 cursor-pointer transition-shadow"
                                    >
                                      <span className="truncate">
                                        {hasShortage ? '⚠ ' : ''}
                                        {ord.isLocked ? '🔒 ' : ''}
                                        {ord.productName} ({ord.jobNo})
                                      </span>
                                      {clampedWidth > 6 && (
                                        <span className="font-mono-num text-[10px] opacity-90 shrink-0">
                                          {pctDone}%
                                        </span>
                                      )}
                                    </button>
                                  );
                                })}
                              </div>
                            </div>
                          </div>
                        );
                      })}
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* TABLE VIEW (Original KPAC Format) */}
      {viewMode === 'TABLE' && (
        <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="overflow-x-auto max-h-[68vh]">
            <table className="w-full text-xs text-left border-collapse">
              <thead className="kpac-yellow-th sticky top-0 z-20 border-b border-slate-300 whitespace-nowrap">
                <tr>
                  <th className="px-2 py-2 border-r border-slate-300 sticky left-0 kpac-yellow-th z-30">
                    เครื่อง
                  </th>
                  <th className="px-2 py-2 border-r border-slate-300">รายการสินค้า</th>
                  <th className="px-2 py-2 border-r border-slate-300">แม่พิมพ์</th>
                  <th className="px-2 py-2 border-r border-slate-300 text-right">Cap/กะ</th>
                  <th className="px-2 py-2 border-r border-slate-300 text-right">ยอดผลิต</th>
                  <th className="px-2 py-2 border-r border-slate-300">สี / พรีฟอร์ม</th>
                  <th className="px-2 py-2 border-r border-slate-300">เริ่มผลิต</th>
                  <th className="px-2 py-2 border-r border-slate-300">กำหนดเสร็จ</th>
                  <th className="px-2 py-2 border-r border-slate-300">Diff</th>
                  <th className="px-2 py-2 border-r border-slate-300">ใบสั่งผลิต</th>
                  <th className="px-2 py-2 border-r border-slate-300">สถานะ</th>
                  <th className="px-2 py-2 border-r border-slate-300 text-right">ผลิตได้</th>
                  <th className="px-2 py-2 border-r border-slate-300 text-right">คงเหลือ</th>
                  <th className="px-2 py-2 border-r border-slate-300">หมายเหตุ</th>
                  <th className="px-2 py-2 text-right no-print">จัดการ</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {visibleMachines.flatMap((m) => {
                  const list = ordersByMachine.get(m.code) ?? [];
                  return list.map((ord, idx) => {
                    const meta = ORDER_STATUS_META[ord.status];
                    const diffHrs = getOrderDiffHours(ord);
                    const shortage = shortageByOrderId.get(ord.id);

                    return (
                      <tr
                        key={ord.id}
                        className={`${
                          ord.isInsert ? 'bg-orange-50' : meta.rowClass
                        } hover:bg-amber-50/40`}
                      >
                        <td className="px-2 py-1.5 font-mono-num font-bold border-r border-slate-200 sticky left-0 bg-white z-10 whitespace-nowrap">
                          {idx === 0 ? ord.machineCode : ''}
                        </td>
                        <td className="px-2.5 py-2 border-r border-slate-200 font-medium text-slate-900 whitespace-nowrap">
                          {ord.productName}
                          {shortage && (
                            <span
                              title={shortage.message}
                              className="ml-1.5 text-amber-700 font-semibold"
                            >
                              ⚠ ขาด {shortage.preformCode}
                            </span>
                          )}
                        </td>
                        <td className="px-2.5 py-2 border-r border-slate-200 font-mono-num whitespace-nowrap">
                          {ord.moldCode}
                        </td>
                        <td className="px-2.5 py-2 border-r border-slate-200 text-right font-mono-num">
                          {formatNum(ord.capPerShift, 1)}
                        </td>
                        <td className="px-2.5 py-2 border-r border-slate-200 text-right font-mono-num font-semibold">
                          <input
                            type="number"
                            aria-label={`ยอดผลิตเป้า ${ord.jobNo}`}
                            defaultValue={ord.targetQty}
                            onBlur={(e) => {
                              const v = Number(e.target.value);
                              if (Number.isFinite(v) && v >= 0 && v !== ord.targetQty) {
                                void handleInlineFieldUpdate(ord, { targetQty: v });
                              }
                            }}
                            className="w-20 text-right bg-transparent hover:bg-white focus:bg-white border border-transparent focus:border-slate-300 rounded px-1 py-0.5 font-mono-num"
                          />
                        </td>
                        <td className="px-2.5 py-2 border-r border-slate-200 whitespace-nowrap">
                          {ord.preformOrColorRaw || ord.color || '-'}
                        </td>
                        <td className="px-2.5 py-2 border-r border-slate-200 font-mono-num whitespace-nowrap">
                          {formatThaiDateTime(ord.plannedStart, false)}
                        </td>
                        <td className="px-2.5 py-2 border-r border-slate-200 font-mono-num whitespace-nowrap">
                          {formatThaiDateTime(ord.plannedEnd, false)}
                        </td>
                        <td
                          className={`px-2.5 py-2 border-r border-slate-200 font-mono-num whitespace-nowrap ${
                            diffHrs > 0.5
                              ? 'text-red-700 font-semibold'
                              : diffHrs < -0.5
                                ? 'text-emerald-700 font-semibold'
                                : 'text-slate-400'
                          }`}
                        >
                          {Math.abs(diffHrs) < 0.5
                            ? '-'
                            : `${diffHrs > 0 ? '+' : ''}${diffHrs} ชม.`}
                        </td>
                        <td className="px-2.5 py-2 border-r border-slate-200 font-mono-num font-semibold whitespace-nowrap">
                          {ord.jobNo}
                        </td>
                        <td className={`px-2.5 py-2 border-r border-slate-200 whitespace-nowrap ${meta.textClass}`}>
                          {ord.rawStatusText || meta.label}
                        </td>
                        <td className="px-2.5 py-2 border-r border-slate-200 text-right font-mono-num">
                          {formatNum(ord.producedQty)}
                        </td>
                        <td
                          className={`px-2.5 py-2 border-r border-slate-200 text-right font-mono-num font-semibold ${
                            ord.remainingQty < 0 ? 'text-red-700' : 'text-emerald-700'
                          }`}
                        >
                          {formatNum(ord.remainingQty)}
                        </td>
                        <td className="px-2.5 py-2 border-r border-slate-200 max-w-[220px] truncate" title={ord.remark}>
                          {ord.remark}
                        </td>
                        <td className="px-2.5 py-2 text-right whitespace-nowrap no-print">
                          <div className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              title="เลื่อนคิวขึ้น"
                              onClick={() => handleMoveSeq(ord, -1)}
                              className="p-1 text-slate-500 hover:text-slate-900 cursor-pointer"
                            >
                              <ArrowUp className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              title="เลื่อนคิวลง"
                              onClick={() => handleMoveSeq(ord, 1)}
                              className="p-1 text-slate-500 hover:text-slate-900 cursor-pointer"
                            >
                              <ArrowDown className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              title={ord.isLocked ? 'ปลดล็อกเวลา' : 'ล็อกเวลา (ไม่เลื่อนอัตโนมัติ)'}
                              onClick={() => handleToggleLock(ord)}
                              className={`p-1 cursor-pointer ${
                                ord.isLocked ? 'text-red-700' : 'text-slate-400 hover:text-slate-700'
                              }`}
                            >
                              {ord.isLocked ? <Lock className="w-3.5 h-3.5" /> : <Unlock className="w-3.5 h-3.5" />}
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setLogModalOrder(ord);
                                setLogQty('');
                              }}
                              className="px-2 py-0.5 text-[11px] bg-slate-900 text-white rounded hover:bg-slate-700 cursor-pointer"
                            >
                              +ยอดผลิต
                            </button>
                            {ord.status !== 'DONE' && ord.status !== 'CUT' && (
                              <button
                                type="button"
                                onClick={() => setCutModalOrder(ord)}
                                className="px-2 py-0.5 text-[11px] bg-white border border-slate-300 text-slate-700 rounded hover:bg-slate-100 cursor-pointer"
                              >
                                ตัดจบ
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  });
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Order Detail Side Drawer / Modal when clicking Gantt bar */}
      {selectedOrder && (
        <div className="fixed inset-0 bg-slate-900/40 z-50 flex items-center justify-center p-4 no-print">
          <div className="bg-white border border-slate-200 rounded-lg max-w-xl w-full p-5 space-y-4 shadow-xl">
            <div className="flex items-start justify-between gap-3 border-b border-slate-200 pb-3">
              <div>
                <div className="text-xs font-mono-num text-slate-500">
                  {selectedOrder.machineCode} · คิวที่ {selectedOrder.seq} · {selectedOrder.jobNo}
                </div>
                <h2 className="text-lg font-bold text-slate-900">
                  {selectedOrder.productName} ({selectedOrder.moldCode})
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setSelectedOrder(null)}
                className="text-xs px-2.5 py-1 border border-slate-300 rounded hover:bg-slate-50 cursor-pointer"
              >
                ปิด
              </button>
            </div>

            {shortageByOrderId.has(selectedOrder.id) && (
              <div className="px-3 py-2 bg-amber-50 border border-amber-200 rounded text-xs text-amber-900 flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
                {shortageByOrderId.get(selectedOrder.id)?.message}
              </div>
            )}

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
              <div className="p-2.5 bg-slate-50 rounded border border-slate-200">
                <div className="text-slate-500">ยอดเป้า</div>
                <div className="font-mono-num font-bold text-sm text-slate-900">
                  {formatNum(selectedOrder.targetQty)}
                </div>
              </div>
              <div className="p-2.5 bg-slate-50 rounded border border-slate-200">
                <div className="text-slate-500">ผลิตได้สะสม</div>
                <div className="font-mono-num font-bold text-sm text-slate-900">
                  {formatNum(selectedOrder.producedQty)}
                </div>
              </div>
              <div className="p-2.5 bg-slate-50 rounded border border-slate-200">
                <div className="text-slate-500">ยอดคงเหลือ</div>
                <div
                  className={`font-mono-num font-bold text-sm ${
                    selectedOrder.remainingQty < 0 ? 'text-red-700' : 'text-emerald-700'
                  }`}
                >
                  {formatNum(selectedOrder.remainingQty)}
                </div>
              </div>
              <div className="p-2.5 bg-slate-50 rounded border border-slate-200">
                <div className="text-slate-500">Cap / ชม.กะ</div>
                <div className="font-mono-num font-bold text-sm text-slate-900">
                  {formatNum(selectedOrder.capPerShift, 1)} / {selectedOrder.shiftHours} ชม.
                </div>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3 text-xs">
              <div>
                <label className="block text-slate-600 mb-1">เริ่มผลิต</label>
                <div className="font-mono-num font-medium text-slate-900">
                  {formatThaiDateTime(selectedOrder.plannedStart)}
                </div>
              </div>
              <div>
                <label className="block text-slate-600 mb-1">กำหนดแล้วเสร็จ (คำนวณล่าสุด)</label>
                <div className="font-mono-num font-medium text-slate-900">
                  {formatThaiDateTime(selectedOrder.plannedEnd)}
                </div>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3 text-xs">
              <div>
                <label htmlFor="edit-shift-hrs" className="block text-slate-600 mb-1">
                  ชั่วโมงเดินเครื่อง/กะ (10 หรือ 12 ชม.)
                </label>
                <input
                  id="edit-shift-hrs"
                  type="number"
                  defaultValue={selectedOrder.shiftHours}
                  onBlur={(e) => {
                    const v = Number(e.target.value);
                    if (v > 0 && v <= 24 && v !== selectedOrder.shiftHours) {
                      void handleInlineFieldUpdate(selectedOrder, { shiftHours: v });
                    }
                  }}
                  className="w-full px-2.5 py-1.5 border border-slate-300 rounded font-mono-num"
                />
              </div>
              <div>
                <label htmlFor="edit-setup-hrs" className="block text-slate-600 mb-1">
                  เวลา Setup แม่พิมพ์ (ชม.)
                </label>
                <input
                  id="edit-setup-hrs"
                  type="number"
                  defaultValue={selectedOrder.setupHours}
                  onBlur={(e) => {
                    const v = Number(e.target.value);
                    if (v >= 0 && v !== selectedOrder.setupHours) {
                      void handleInlineFieldUpdate(selectedOrder, { setupHours: v });
                    }
                  }}
                  className="w-full px-2.5 py-1.5 border border-slate-300 rounded font-mono-num"
                />
              </div>
            </div>

            <div className="text-xs">
              <div className="text-slate-600 mb-1">หมายเหตุ</div>
              <div className="p-2 bg-slate-50 border border-slate-200 rounded text-slate-800">
                {selectedOrder.remark || '-'}
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-200">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => handleToggleLock(selectedOrder)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs border border-slate-300 rounded hover:bg-slate-50 cursor-pointer"
                >
                  {selectedOrder.isLocked ? (
                    <>
                      <Unlock className="w-3.5 h-3.5" /> ปลดล็อกเวลา
                    </>
                  ) : (
                    <>
                      <Lock className="w-3.5 h-3.5" /> ล็อกเวลา
                    </>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => handleMoveSeq(selectedOrder, -1)}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs border border-slate-300 rounded hover:bg-slate-50 cursor-pointer"
                >
                  <ArrowUp className="w-3.5 h-3.5" /> ขึ้นคิว
                </button>
                <button
                  type="button"
                  onClick={() => handleMoveSeq(selectedOrder, 1)}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs border border-slate-300 rounded hover:bg-slate-50 cursor-pointer"
                >
                  <ArrowDown className="w-3.5 h-3.5" /> ลงคิว
                </button>
              </div>

              <div className="flex items-center gap-2">
                {selectedOrder.status !== 'DONE' && selectedOrder.status !== 'CUT' && (
                  <button
                    type="button"
                    onClick={() => {
                      setCutModalOrder(selectedOrder);
                      setSelectedOrder(null);
                    }}
                    className="inline-flex items-center gap-1 px-3 py-1.5 text-xs border border-slate-300 text-slate-800 rounded hover:bg-slate-50 cursor-pointer"
                  >
                    <Scissors className="w-3.5 h-3.5" /> ตัดจบ
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setLogModalOrder(selectedOrder);
                    setSelectedOrder(null);
                  }}
                  className="inline-flex items-center gap-1 px-3.5 py-1.5 text-xs font-semibold bg-red-800 hover:bg-red-900 text-white rounded cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" /> บันทึกยอดผลิตจริง
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Daily Production Log Modal */}
      {logModalOrder && (
        <div className="fixed inset-0 bg-slate-900/40 z-50 flex items-center justify-center p-4 no-print">
          <form
            onSubmit={handleLogProductionSubmit}
            className="bg-white border border-slate-200 rounded-lg max-w-md w-full p-5 space-y-4 shadow-xl"
          >
            <h2 className="text-base font-bold text-slate-900">
              บันทึกยอดผลิตจริง · {logModalOrder.jobNo} ({logModalOrder.machineCode})
            </h2>
            <div className="text-xs text-slate-600">
              {logModalOrder.productName} · ค้างอีก {formatNum(Math.abs(Math.min(0, logModalOrder.remainingQty)))}
            </div>

            <div className="grid grid-cols-2 gap-3 text-xs">
              <div>
                <label htmlFor="dp-date" className="block font-medium text-slate-700 mb-1">
                  วันที่ผลิต
                </label>
                <input
                  id="dp-date"
                  type="date"
                  required
                  value={logDate}
                  onChange={(e) => setLogDate(e.target.value)}
                  className="w-full px-2.5 py-2 border border-slate-300 rounded font-mono-num"
                />
              </div>
              <div>
                <label htmlFor="dp-shift" className="block font-medium text-slate-700 mb-1">
                  กะ
                </label>
                <select
                  id="dp-shift"
                  value={logShift}
                  onChange={(e) => setLogShift(e.target.value as 'DAY' | 'NIGHT')}
                  className="w-full px-2.5 py-2 border border-slate-300 rounded"
                >
                  <option value="DAY">กะเช้า (08.00–20.00)</option>
                  <option value="NIGHT">กะดึก (20.00–08.00)</option>
                </select>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3 text-xs">
              <div>
                <label htmlFor="dp-qty" className="block font-medium text-slate-700 mb-1">
                  ยอดผลิตได้จริง (ชิ้น/ใบ)
                </label>
                <input
                  id="dp-qty"
                  type="number"
                  required
                  min={1}
                  value={logQty}
                  onChange={(e) => setLogQty(e.target.value)}
                  placeholder="เช่น 8500"
                  className="w-full px-2.5 py-2 border border-slate-300 rounded font-mono-num"
                />
              </div>
              <div>
                <label htmlFor="dp-ct" className="block font-medium text-slate-700 mb-1">
                  Cycle Time จริง (วินาที)
                </label>
                <input
                  id="dp-ct"
                  type="number"
                  step="0.1"
                  value={logCt}
                  onChange={(e) => setLogCt(e.target.value)}
                  placeholder="เช่น 25.0"
                  className="w-full px-2.5 py-2 border border-slate-300 rounded font-mono-num"
                />
              </div>
            </div>

            <div className="text-xs">
              <label htmlFor="dp-wh" className="block font-medium text-slate-700 mb-1">
                รับเข้าคลัง
              </label>
              <select
                id="dp-wh"
                value={logWarehouse}
                onChange={(e) => setLogWarehouse(e.target.value)}
                className="w-full px-2.5 py-2 border border-slate-300 rounded"
              >
                {warehouses.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.code} ({w.name})
                  </option>
                ))}
              </select>
            </div>

            <div className="text-xs">
              <label htmlFor="dp-note" className="block font-medium text-slate-700 mb-1">
                หมายเหตุเพิ่มเติม
              </label>
              <input
                id="dp-note"
                type="text"
                value={logNote}
                onChange={(e) => setLogNote(e.target.value)}
                className="w-full px-2.5 py-2 border border-slate-300 rounded"
              />
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setLogModalOrder(null)}
                className="px-3.5 py-2 text-xs border border-slate-300 rounded hover:bg-slate-50 cursor-pointer"
              >
                ยกเลิก
              </button>
              <button
                type="submit"
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold bg-red-800 hover:bg-red-900 text-white rounded cursor-pointer"
              >
                <CheckCircle2 className="w-3.5 h-3.5" />
                บันทึกและคำนวณแผนใหม่
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Cut-off Job Modal */}
      {cutModalOrder && (
        <div className="fixed inset-0 bg-slate-900/40 z-50 flex items-center justify-center p-4 no-print">
          <form
            onSubmit={handleCutOrderSubmit}
            className="bg-white border border-slate-200 rounded-lg max-w-md w-full p-5 space-y-4 shadow-xl"
          >
            <h2 className="text-base font-bold text-slate-900">
              ตัดจบใบสั่งผลิต · {cutModalOrder.jobNo}
            </h2>
            <p className="text-xs text-slate-600">
              ผลิตได้แล้ว {formatNum(cutModalOrder.producedQty)} จากเป้า {formatNum(cutModalOrder.targetQty)}
              (คงเหลือ {formatNum(cutModalOrder.remainingQty)})
            </p>
            <div className="text-xs">
              <label htmlFor="cut-reason" className="block font-medium text-slate-700 mb-1">
                เหตุผลการตัดจบ *
              </label>
              <input
                id="cut-reason"
                type="text"
                required
                value={cutReason}
                onChange={(e) => setCutReason(e.target.value)}
                placeholder="เช่น เปลี่ยนสี / แม่พิมพ์มีปัญหา / ลูกค้าลดยอด"
                className="w-full px-3 py-2 border border-slate-300 rounded"
              />
            </div>
            <label className="flex items-center gap-2 text-xs text-slate-800">
              <input
                type="checkbox"
                checked={createRemainderOrder}
                onChange={(e) => setCreateRemainderOrder(e.target.checked)}
              />
              สร้างใบสั่งใหม่ ({cutModalOrder.jobNo}-R) เพื่อผลิตยอดค้างต่อในคิวถัดไป
            </label>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setCutModalOrder(null)}
                className="px-3.5 py-2 text-xs border border-slate-300 rounded hover:bg-slate-50 cursor-pointer"
              >
                ยกเลิก
              </button>
              <button
                type="submit"
                className="px-4 py-2 text-xs font-semibold bg-red-800 hover:bg-red-900 text-white rounded cursor-pointer"
              >
                ยืนยันตัดจบ
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
