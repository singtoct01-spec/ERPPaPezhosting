import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Copy,
  GitCompare,
  Lock,
  Plus,
  Scissors,
  Search,
  Zap,
} from 'lucide-react';
import type {
  BomItem,
  ColorMaster,
  FactoryHoliday,
  Machine,
  Mold,
  OrderStatus,
  PlanRevisionSnapshot,
  Product,
  ProductionOrder,
  RawMaterial,
  ResinFormula,
  RunMode,
  StockLedger,
  Warehouse,
} from '../types/erp';
import {
  addAuditLog,
  closeOrCutProductionOrder,
  confirmProductionOrderWithReservation,
  db,
} from '../db/database';
import {
  addWorkingHoursSkippingHolidays,
  calculateRequiredHours,
  cascadeMachineQueue,
  checkCandidateMoldConflict,
  computeMoldCapacityPerShift,
} from '../domain/scheduling';
import { computeUnifiedInventoryBalances } from '../domain/stock';
import { explodeMultiLevelBom } from '../domain/mrp';
import { formatThaiDateTime } from '../utils/thaiDate';
import { formatNum, ORDER_STATUS_META } from './ErpBadges';

interface OrdersViewProps {
  orders: ProductionOrder[];
  machines: Machine[];
  products: Product[];
  revisions: PlanRevisionSnapshot[];
  warehouses?: Warehouse[];
  rawMaterials?: RawMaterial[];
  bomItems?: BomItem[];
  resinFormulas?: ResinFormula[];
  colors?: ColorMaster[];
  molds?: Mold[];
  runModes?: RunMode[];
  holidays?: FactoryHoliday[];
  ledger?: StockLedger[];
  onRefresh: () => Promise<void>;
}

export const OrdersView: React.FC<OrdersViewProps> = ({
  orders,
  machines,
  products,
  revisions,
  warehouses = [],
  rawMaterials = [],
  bomItems = [],
  resinFormulas = [],
  colors = [],
  molds = [],
  runModes = [],
  holidays = [],
  ledger = [],
  onRefresh,
}) => {
  const [tab, setTab] = useState<'LIST' | 'REV_DIFF'>('LIST');
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'ALL' | OrderStatus>('ALL');
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [isInsertMode, setIsInsertMode] = useState(false);

  // Confirm & Reserve modal
  const [confirmOrder, setConfirmOrder] = useState<ProductionOrder | null>(null);
  const [confirmSourceWh, setConfirmSourceWh] = useState('wh-new');
  const [confirmDestWh, setConfirmDestWh] = useState('wh-new');
  const [confirmScrapPct, setConfirmScrapPct] = useState('0');
  const [allowShortageOverride, setAllowShortageOverride] = useState(true);
  const [isConfirming, setIsConfirming] = useState(false);

  // Close / Cut modal
  const [closeModal, setCloseModal] = useState<{
    order: ProductionOrder;
    mode: 'DONE' | 'CUT';
  } | null>(null);
  const [closeReason, setCloseReason] = useState('');
  const [createRemainder, setCreateRemainder] = useState(false);
  const [isClosing, setIsClosing] = useState(false);

  // Create / Insert form state
  const [jobNo, setJobNo] = useState('B6912-001');
  const [machineCode, setMachineCode] = useState('IP1');
  const [selectedProductCode, setSelectedProductCode] = useState('');
  const [productName, setProductName] = useState('');
  const [moldCode, setMoldCode] = useState('');
  const [runModeId, setRunModeId] = useState('');
  const [moldChangeoverMin, setMoldChangeoverMin] = useState('30');
  const [capPerShift, setCapPerShift] = useState('9850');
  const [targetQty, setTargetQty] = useState('30000');
  const [preformOrColor, setPreformOrColor] = useState('');
  const [plannedStart, setPlannedStart] = useState('2026-12-03T08:00');
  const [remark, setRemark] = useState('');
  const [insertReason, setInsertReason] = useState('');
  const [createError, setCreateError] = useState<string | null>(null);

  const holidayDates = useMemo(
    () => new Set(holidays.filter((h) => !h.isDeleted).map((h) => h.date)),
    [holidays]
  );

  const unifiedBalances = useMemo(
    () =>
      computeUnifiedInventoryBalances({
        products,
        rawMaterials,
        warehouses,
        ledger,
      }),
    [products, rawMaterials, warehouses, ledger]
  );

  const whLabelMap = useMemo(() => {
    const m = new Map<string, string>();
    for (const w of warehouses) m.set(w.id, w.shortName || w.code);
    return m;
  }, [warehouses]);

  const confirmBomPreview = useMemo(() => {
    if (!confirmOrder) return null;
    const prod =
      products.find(
        (p) => !p.isDeleted && (p.id === confirmOrder.productId || p.code === confirmOrder.productCode)
      ) ??
      products.find(
        (p) => !p.isDeleted && p.moldCode.toUpperCase() === confirmOrder.moldCode.toUpperCase()
      );
    if (!prod) return null;
    const remainingTarget = Math.max(0, confirmOrder.targetQty - confirmOrder.producedQty);
    return explodeMultiLevelBom({
      product: prod,
      targetQty: remainingTarget,
      colorOverride: confirmOrder.color || confirmOrder.preformOrColorRaw,
      scrapAllowancePct: Number(confirmScrapPct) || prod.scrapAllowancePct || 0,
      products,
      rawMaterials,
      bomItems,
      resinFormulas,
      colors,
      balancesByCode: unifiedBalances.byCode,
      warehouseFilterId: confirmSourceWh,
    });
  }, [
    confirmOrder,
    confirmSourceWh,
    confirmScrapPct,
    products,
    rawMaterials,
    bomItems,
    resinFormulas,
    colors,
    unifiedBalances.byCode,
  ]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return orders
      .filter((o) => {
        if (statusFilter !== 'ALL' && o.status !== statusFilter) return false;
        if (!q) return true;
        return (
          o.jobNo.toLowerCase().includes(q) ||
          o.machineCode.toLowerCase().includes(q) ||
          o.productName.toLowerCase().includes(q) ||
          o.moldCode.toLowerCase().includes(q) ||
          o.remark.toLowerCase().includes(q)
        );
      })
      .sort((a, b) => {
        if (a.machineCode !== b.machineCode) return a.machineCode.localeCompare(b.machineCode);
        return a.seq - b.seq;
      });
  }, [orders, search, statusFilter]);

  const revComparison = useMemo(() => {
    if (revisions.length === 0) return [];
    const baseline = revisions[revisions.length - 1];
    const baseById = new Map(baseline.orders.map((o) => [o.id, o]));
    const baseByJob = new Map(baseline.orders.map((o) => [o.jobNo, o]));
    const diffs: {
      id: string;
      jobNo: string;
      machineCode: string;
      productName: string;
      changeType: 'ADDED' | 'MODIFIED';
      detail: string;
    }[] = [];

    for (const curr of orders) {
      const prev = baseById.get(curr.id) ?? baseByJob.get(curr.jobNo);
      if (!prev) {
        diffs.push({
          id: curr.id,
          jobNo: curr.jobNo,
          machineCode: curr.machineCode,
          productName: curr.productName,
          changeType: 'ADDED',
          detail: `เพิ่มใบสั่งผลิตใหม่ (เป้า ${formatNum(curr.targetQty)})`,
        });
      } else {
        const changes: string[] = [];
        if (prev.targetQty !== curr.targetQty) {
          changes.push(`เป้า ${formatNum(prev.targetQty)} -> ${formatNum(curr.targetQty)}`);
        }
        if (prev.plannedEnd !== curr.plannedEnd) {
          changes.push(
            `กำหนดเสร็จ ${formatThaiDateTime(prev.plannedEnd, false)} -> ${formatThaiDateTime(curr.plannedEnd, false)}`
          );
        }
        if (prev.machineCode !== curr.machineCode) {
          changes.push(`ย้ายเครื่อง ${prev.machineCode} -> ${curr.machineCode}`);
        }
        if (changes.length > 0) {
          diffs.push({
            id: curr.id,
            jobNo: curr.jobNo,
            machineCode: curr.machineCode,
            productName: curr.productName,
            changeType: 'MODIFIED',
            detail: changes.join(' · '),
          });
        }
      }
    }
    return diffs;
  }, [orders, revisions]);

  const recalcCapFromMoldOrProduct = (nextMoldCode: string, nextProdCode: string, nextRunModeId: string) => {
    const mode = runModes.find((r) => !r.isDeleted && r.id === nextRunModeId);
    const machine = machines.find((m) => m.code === machineCode);
    const shiftHrs = mode?.hoursPerShift ?? machine?.shiftHours ?? 12;
    const matchedMold = molds.find(
      (m) => !m.isDeleted && m.code.toUpperCase() === nextMoldCode.trim().toUpperCase()
    );
    const matchedProd = products.find(
      (p) => !p.isDeleted && p.code.toUpperCase() === nextProdCode.trim().toUpperCase()
    );
    const computed = computeMoldCapacityPerShift({
      mold: matchedMold,
      product: matchedProd,
      shiftHours: shiftHrs,
    });
    if (computed && computed > 0) {
      setCapPerShift(String(computed));
    }
  };

  const openCreateModal = (insert: boolean, duplicateFrom?: ProductionOrder) => {
    setIsInsertMode(insert);
    setCreateError(null);
    const defaultMode = runModes.find((r) => !r.isDeleted)?.id ?? '';
    if (duplicateFrom) {
      setJobNo(`${duplicateFrom.jobNo}-COPY`);
      setMachineCode(duplicateFrom.machineCode);
      setSelectedProductCode(duplicateFrom.productCode);
      setProductName(duplicateFrom.productName);
      setMoldCode(duplicateFrom.moldCode);
      setRunModeId(duplicateFrom.runModeId ?? defaultMode);
      setMoldChangeoverMin(String(duplicateFrom.moldChangeoverMin ?? 30));
      setCapPerShift(String(duplicateFrom.capPerShift));
      setTargetQty(String(duplicateFrom.targetQty));
      setPreformOrColor(duplicateFrom.preformOrColorRaw);
      setRemark(duplicateFrom.remark);
    } else {
      const nextNum = orders.length + 1;
      setJobNo(`B6912-${String(nextNum).padStart(3, '0')}`);
      setSelectedProductCode('');
      setProductName('');
      setMoldCode('');
      setRunModeId(defaultMode);
      setMoldChangeoverMin('30');
      setRemark(insert ? 'แทรกแผน: ' : '');
      setInsertReason('');
    }
    setShowCreateModal(true);
  };

  const handleSelectProductPreset = (code: string) => {
    setSelectedProductCode(code);
    const prod = products.find((p) => !p.isDeleted && p.code === code);
    if (!prod) return;
    setProductName(prod.name);
    if (prod.moldCode) setMoldCode(prod.moldCode);
    setPreformOrColor(prod.preformCode || prod.color || '');
    recalcCapFromMoldOrProduct(prod.moldCode || moldCode, prod.code, runModeId);
  };

  const handleSaveOrder = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreateError(null);

    const machine = machines.find((m) => m.code === machineCode);
    const selectedMode = runModes.find((r) => !r.isDeleted && r.id === runModeId);
    const shiftHrs = selectedMode?.hoursPerShift ?? machine?.shiftHours ?? 12;
    const cap = Number(capPerShift) || 5000;
    const tgt = Number(targetQty) || 1000;
    const changeoverMin = Math.max(0, Number(moldChangeoverMin) || 0);

    const hrs = calculateRequiredHours({
      targetQty: tgt,
      producedQty: 0,
      capPerShift: cap,
      shiftHours: shiftHrs,
      setupHours: 0,
      moldChangeoverMin: changeoverMin,
    });
    const plannedEnd = addWorkingHoursSkippingHolidays(plannedStart, hrs, holidayDates);

    const matchedProd =
      products.find((p) => !p.isDeleted && p.code === selectedProductCode) ??
      products.find(
        (p) =>
          !p.isDeleted &&
          (p.moldCode.toUpperCase() === moldCode.toUpperCase() ||
            p.name.toUpperCase().includes(productName.toUpperCase()))
      );
    const finalMold = moldCode.trim() || matchedProd?.moldCode || productName.trim();
    const sameMachine = orders.filter((o) => o.machineCode === machineCode);
    const seq = isInsertMode ? 1 : sameMachine.length + 1;
    const now = new Date().toISOString();
    const newId = `ord-${Date.now().toString(36)}`;

    // Prevent overlapping mold assignment across different machines
    const conflict = checkCandidateMoldConflict(
      {
        id: newId,
        jobNo: jobNo.trim(),
        machineCode,
        moldCode: finalMold,
        plannedStart,
        plannedEnd,
      },
      orders
    );
    if (conflict) {
      setCreateError(conflict.message);
      return;
    }

    const newOrd: ProductionOrder = {
      id: newId,
      jobNo: jobNo.trim(),
      machineId: machine?.id ?? `m-${machineCode}`,
      machineCode,
      seq,
      productId: matchedProd?.id ?? '',
      productCode: matchedProd?.code ?? '',
      productName: productName.trim(),
      moldCode: finalMold,
      color: preformOrColor.startsWith('สี') ? preformOrColor : matchedProd?.color ?? '',
      preformOrColorRaw: preformOrColor.trim(),
      capPerShift: cap,
      shiftHours: shiftHrs,
      targetQty: tgt,
      setupHours: 0,
      moldChangeoverMin: changeoverMin,
      runModeId: selectedMode?.id,
      plannedStart,
      plannedEnd,
      baselineStart: plannedStart,
      baselineEnd: plannedEnd,
      producedQty: 0,
      remainingQty: -tgt,
      status: 'PLANNED',
      remark: isInsertMode && insertReason ? `แทรกแผน: ${insertReason} ${remark}` : remark,
      isOT: remark.includes('OT') || shiftHrs > 12,
      isTrial: remark.includes('ทดลอง'),
      isInsert: isInsertMode,
      insertReason: isInsertMode ? insertReason : undefined,
      isLocked: false,
      revLabel: 'REV.02',
      createdAt: now,
      updatedAt: now,
    };

    const bumpedOthers = orders.map((o) =>
      o.machineCode === machineCode && isInsertMode ? { ...o, seq: o.seq + 1 } : o
    );
    const cascaded = cascadeMachineQueue([...bumpedOthers, newOrd], machineCode, undefined, {
      holidays,
      runModes,
      molds,
      products,
    });
    await db.productionOrders.bulkPut(cascaded);
    await addAuditLog({
      actor: 'เจ้าหน้าที่วางแผนผลิต',
      action: isInsertMode ? 'INSERT_ORDER' : 'CREATE_ORDER',
      entityType: 'ProductionOrder',
      entityId: newOrd.id,
      detail: `${isInsertMode ? 'แทรกใบสั่งผลิต' : 'สร้างใบสั่งผลิต'} ${newOrd.jobNo} บน ${machineCode} (${newOrd.productName})`,
    });

    setShowCreateModal(false);
    await onRefresh();
  };

  const handleOpenConfirmModal = (o: ProductionOrder) => {
    setConfirmOrder(o);
    setConfirmSourceWh(o.sourceWarehouseId || 'wh-new');
    setConfirmDestWh(o.destWarehouseId || 'wh-new');
    const prod = products.find((p) => p.id === o.productId || p.code === o.productCode);
    setConfirmScrapPct(String(prod?.scrapAllowancePct ?? 0));
    setAllowShortageOverride(true);
  };

  const handleConfirmReserveSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!confirmOrder) return;
    setIsConfirming(true);
    try {
      await confirmProductionOrderWithReservation({
        orderId: confirmOrder.id,
        sourceWarehouseId: confirmSourceWh,
        destWarehouseId: confirmDestWh,
        scrapAllowancePct: Number(confirmScrapPct) || 0,
      });
      setConfirmOrder(null);
      await onRefresh();
    } finally {
      setIsConfirming(false);
    }
  };

  const handleCloseCutSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!closeModal) return;
    setIsClosing(true);
    try {
      await closeOrCutProductionOrder({
        orderId: closeModal.order.id,
        targetStatus: closeModal.mode,
        cutReason: closeReason,
        createRemainderOrder: closeModal.mode === 'CUT' && createRemainder,
      });
      setCloseModal(null);
      setCloseReason('');
      setCreateRemainder(false);
      await onRefresh();
    } finally {
      setIsClosing(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="bg-white border border-slate-200 rounded-lg p-4 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="inline-flex bg-slate-100 p-1 rounded-md border border-slate-200">
            <button
              type="button"
              onClick={() => setTab('LIST')}
              className={`px-3 py-1.5 text-xs font-medium rounded cursor-pointer whitespace-nowrap ${
                tab === 'LIST' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
              }`}
            >
              รายการใบสั่งผลิต ({orders.length})
            </button>
            <button
              type="button"
              onClick={() => setTab('REV_DIFF')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded cursor-pointer whitespace-nowrap ${
                tab === 'REV_DIFF' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
              }`}
            >
              <GitCompare className="w-3.5 h-3.5" />
              เทียบ REV ({revComparison.length} เปลี่ยนแปลง)
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-2.5" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="ค้นหา Job / เครื่อง / สินค้า..."
              className="pl-8 pr-3 py-1.5 text-xs border border-slate-300 rounded-md w-56"
            />
          </div>

          <select
            aria-label="กรองสถานะใบสั่ง"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as 'ALL' | OrderStatus)}
            className="px-2.5 py-1.5 text-xs border border-slate-300 rounded-md bg-white"
          >
            <option value="ALL">ทุกสถานะ</option>
            {Object.entries(ORDER_STATUS_META).map(([k, m]) => (
              <option key={k} value={k}>
                {m.label}
              </option>
            ))}
          </select>

          <button
            type="button"
            onClick={() => openCreateModal(true)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold bg-amber-600 hover:bg-amber-700 text-white rounded-md cursor-pointer whitespace-nowrap"
          >
            <Zap className="w-3.5 h-3.5" />
            แทรกแผนเร่งด่วน
          </button>

          <button
            type="button"
            onClick={() => openCreateModal(false)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold bg-[#991B1B] hover:bg-red-900 text-white rounded-md cursor-pointer whitespace-nowrap"
          >
            <Plus className="w-3.5 h-3.5" />
            สร้างใบสั่งผลิต
          </button>
        </div>
      </div>

      {tab === 'LIST' ? (
        <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="overflow-x-auto max-h-[70vh]">
            <table className="w-full text-xs text-left">
              <thead className="kpac-yellow-th sticky top-0 border-b border-slate-300 whitespace-nowrap">
                <tr>
                  <th className="px-3 py-2.5">เลขที่ใบสั่ง</th>
                  <th className="px-3 py-2.5">เครื่อง (คิว)</th>
                  <th className="px-3 py-2.5">สินค้า / แม่พิมพ์</th>
                  <th className="px-3 py-2.5">พรีฟอร์ม / สี</th>
                  <th className="px-3 py-2.5 text-right">เป้า</th>
                  <th className="px-3 py-2.5 text-right">ผลิตได้</th>
                  <th className="px-3 py-2.5 text-right">คงเหลือ</th>
                  <th className="px-3 py-2.5">กำหนดเริ่ม - เสร็จ</th>
                  <th className="px-3 py-2.5">จองวัตถุดิบ & คลัง</th>
                  <th className="px-3 py-2.5">สถานะ</th>
                  <th className="px-3 py-2.5 text-right">จัดการใบสั่ง</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filtered.map((o) => {
                  const meta = ORDER_STATUS_META[o.status];
                  const isActive = o.status !== 'DONE' && o.status !== 'CUT' && o.status !== 'BUMPED';
                  const srcLabel = whLabelMap.get(o.sourceWarehouseId || 'wh-new') ?? 'รง.ใหม่';
                  const dstLabel = whLabelMap.get(o.destWarehouseId || 'wh-new') ?? 'รง.ใหม่';
                  return (
                    <tr key={o.id} className={`${o.isInsert ? 'bg-orange-50/60' : ''} hover:bg-slate-50`}>
                      <td className="px-3 py-2 font-mono-num font-semibold text-slate-900 whitespace-nowrap">
                        {o.jobNo}
                        {o.isInsert && <span className="ml-1 text-orange-700 text-[10px]">(แทรก)</span>}
                      </td>
                      <td className="px-3 py-2 font-mono-num whitespace-nowrap">
                        {o.machineCode} <span className="text-slate-400">#{o.seq}</span>
                      </td>
                      <td className="px-3 py-2">
                        <div className="font-medium text-slate-900">{o.productName}</div>
                        <div className="text-slate-500 font-mono-num">{o.moldCode}</div>
                      </td>
                      <td className="px-3 py-2">{o.preformOrColorRaw || o.color || '-'}</td>
                      <td className="px-3 py-2 text-right font-mono-num tabular-nums">
                        {formatNum(o.targetQty)}
                      </td>
                      <td className="px-3 py-2 text-right font-mono-num tabular-nums">
                        {formatNum(o.producedQty)}
                      </td>
                      <td
                        className={`px-3 py-2 text-right font-mono-num tabular-nums font-semibold ${
                          o.remainingQty < 0 ? 'text-red-700' : 'text-emerald-700'
                        }`}
                      >
                        {formatNum(o.remainingQty)}
                      </td>
                      <td className="px-3 py-2 font-mono-num text-[11px] text-slate-600 whitespace-nowrap">
                        {formatThaiDateTime(o.plannedStart, false)} → {formatThaiDateTime(o.plannedEnd, false)}
                      </td>
                      <td className="px-3 py-2 whitespace-nowrap text-[11px]">
                        {o.reservedConfirmed ? (
                          <div className="text-emerald-800 font-medium">
                            <span className="inline-flex items-center gap-1">
                              <Lock className="w-3 h-3" /> จองแล้ว
                            </span>
                            <div className="text-slate-500">
                              เบิก {srcLabel} → รับ {dstLabel}
                            </div>
                          </div>
                        ) : (
                          <span className="text-slate-400">ยังไม่ยืนยันจอง</span>
                        )}
                      </td>
                      <td className={`px-3 py-2 whitespace-nowrap ${meta.textClass}`}>
                        {o.rawStatusText || meta.label}
                      </td>
                      <td className="px-3 py-2 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1">
                          {isActive && (
                            <>
                              <button
                                type="button"
                                onClick={() => handleOpenConfirmModal(o)}
                                className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium bg-[#991B1B] hover:bg-red-900 text-white rounded cursor-pointer"
                                title="ยืนยันใบสั่งและจองสต็อกวัตถุดิบ/พรีฟอร์ม"
                              >
                                <Lock className="w-3 h-3" />
                                {o.reservedConfirmed ? 'ปรับจอง' : 'ยืนยัน & จอง'}
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setCloseModal({ order: o, mode: 'DONE' });
                                  setCloseReason('ผลิตครบปิดงาน');
                                  setCreateRemainder(false);
                                }}
                                className="inline-flex items-center gap-1 px-2 py-1 text-[11px] border border-emerald-300 text-emerald-800 bg-emerald-50 hover:bg-emerald-100 rounded cursor-pointer"
                                title="ปิดจบงานครบและคืนยอดจองคงเหลือ"
                              >
                                <CheckCircle2 className="w-3 h-3" /> ครบ
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setCloseModal({ order: o, mode: 'CUT' });
                                  setCloseReason('');
                                  setCreateRemainder(false);
                                }}
                                className="inline-flex items-center gap-1 px-2 py-1 text-[11px] border border-slate-300 text-slate-700 hover:bg-slate-100 rounded cursor-pointer"
                                title="ตัดจบและคืนยอดจองคงเหลือ"
                              >
                                <Scissors className="w-3 h-3" /> ตัดจบ
                              </button>
                            </>
                          )}
                          <button
                            type="button"
                            onClick={() => openCreateModal(false, o)}
                            className="inline-flex items-center gap-1 px-2 py-1 text-[11px] border border-slate-300 rounded hover:bg-slate-100 cursor-pointer"
                          >
                            <Copy className="w-3 h-3" /> สำเนา
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      ) : (
        <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200">
            <h2 className="text-sm font-semibold text-slate-900">
              เปรียบเทียบแผนผลิตกับ Revision ก่อนหน้า ({revisions[revisions.length - 1]?.revLabel ?? 'REV.01'} → ปัจจุบัน)
            </h2>
          </div>
          {revComparison.length === 0 ? (
            <div className="p-6 text-sm text-slate-500">ไม่พบความแตกต่างจาก Revision ก่อนหน้า</div>
          ) : (
            <table className="w-full text-xs text-left">
              <thead className="bg-slate-50 border-b border-slate-200">
                <tr>
                  <th className="px-4 py-2.5">เลขที่ใบสั่ง</th>
                  <th className="px-4 py-2.5">เครื่อง</th>
                  <th className="px-4 py-2.5">สินค้า</th>
                  <th className="px-4 py-2.5">ประเภท</th>
                  <th className="px-4 py-2.5">รายละเอียดที่เปลี่ยน</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {revComparison.map((d, idx) => (
                  <tr key={`${d.id}-${idx}`}>
                    <td className="px-4 py-2.5 font-mono-num font-semibold">{d.jobNo}</td>
                    <td className="px-4 py-2.5 font-mono-num">{d.machineCode}</td>
                    <td className="px-4 py-2.5">{d.productName}</td>
                    <td className="px-4 py-2.5 font-semibold text-orange-700">
                      {d.changeType === 'ADDED' ? 'ใบใหม่' : 'แก้ไขแผน'}
                    </td>
                    <td className="px-4 py-2.5">{d.detail}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}

      {/* Confirm & Reserve Stock Modal */}
      {confirmOrder && (
        <div className="fixed inset-0 bg-slate-900/40 z-50 flex items-center justify-center p-4">
          <form
            onSubmit={handleConfirmReserveSubmit}
            className="bg-white border border-slate-200 rounded-lg max-w-2xl w-full p-5 space-y-4 shadow-xl max-h-[90vh] overflow-y-auto"
          >
            <div className="flex items-start justify-between gap-2 border-b border-slate-200 pb-3">
              <div>
                <h2 className="text-base font-bold text-slate-900">
                  ยืนยันใบสั่งผลิต & จองสต็อกวัตถุดิบ (Reserve Stock)
                </h2>
                <p className="text-xs text-slate-600 mt-0.5">
                  {confirmOrder.jobNo} · {confirmOrder.machineCode} · {confirmOrder.productName} (ค้างผลิต{' '}
                  {formatNum(Math.max(0, confirmOrder.targetQty - confirmOrder.producedQty))} ชิ้น)
                </p>
              </div>
              <button
                type="button"
                onClick={() => setConfirmOrder(null)}
                className="px-2.5 py-1 text-xs border border-slate-300 rounded hover:bg-slate-50 cursor-pointer"
              >
                ปิด
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
              <div>
                <label htmlFor="conf-src-wh" className="block font-medium text-slate-700 mb-1">
                  คลังเบิกวัตถุดิบ / พรีฟอร์ม (Source) *
                </label>
                <select
                  id="conf-src-wh"
                  value={confirmSourceWh}
                  onChange={(e) => setConfirmSourceWh(e.target.value)}
                  className="w-full px-2.5 py-2 border border-slate-300 rounded bg-white"
                >
                  {warehouses.map((w) => (
                    <option key={w.id} value={w.id}>
                      {w.code} ({w.name})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor="conf-dst-wh" className="block font-medium text-slate-700 mb-1">
                  คลังรับสินค้าสำเร็จรูป (Dest FG) *
                </label>
                <select
                  id="conf-dst-wh"
                  value={confirmDestWh}
                  onChange={(e) => setConfirmDestWh(e.target.value)}
                  className="w-full px-2.5 py-2 border border-slate-300 rounded bg-white"
                >
                  {warehouses.map((w) => (
                    <option key={w.id} value={w.id}>
                      {w.code} ({w.name})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor="conf-scrap" className="block font-medium text-slate-700 mb-1">
                  เผื่อหัวก้าน / ของเสียเม็ด (%)
                </label>
                <input
                  id="conf-scrap"
                  type="number"
                  min={0}
                  max={50}
                  step="0.5"
                  value={confirmScrapPct}
                  onChange={(e) => setConfirmScrapPct(e.target.value)}
                  className="w-full px-2.5 py-2 border border-slate-300 rounded font-mono-num"
                />
              </div>
            </div>

            {/* BOM Reservation Preview */}
            {confirmBomPreview && confirmBomPreview.allLines.length > 0 ? (
              <div className="border border-slate-200 rounded overflow-hidden">
                <div className="px-3 py-2 bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-800 flex items-center justify-between">
                  <span>รายการวัตถุดิบ / พรีฟอร์มที่จะล็อกยอดจองในคลัง {whLabelMap.get(confirmSourceWh) ?? confirmSourceWh}</span>
                  <span className={confirmBomPreview.hasAnyShortage ? 'text-red-700' : 'text-emerald-700'}>
                    {confirmBomPreview.hasAnyShortage ? 'พบรายการสต็อกพร้อมใช้ไม่พอ' : 'สต็อกเพียงพอทั้งหมด'}
                  </span>
                </div>
                <table className="w-full text-xs text-left">
                  <thead className="kpac-yellow-th border-b border-slate-200">
                    <tr>
                      <th className="px-2.5 py-1.5">ชั้น</th>
                      <th className="px-2.5 py-1.5">รหัส / รายการ</th>
                      <th className="px-2.5 py-1.5 text-right">ต้องจอง</th>
                      <th className="px-2.5 py-1.5 text-right">พร้อมใช้สุทธิ (คลังนี้)</th>
                      <th className="px-2.5 py-1.5 text-right">สถานะ</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {confirmBomPreview.allLines.map((line) => (
                      <tr key={line.key} className={line.status === 'ขาด' ? 'bg-red-50/50' : ''}>
                        <td className="px-2.5 py-1.5 font-mono-num text-slate-500">Tier {line.tier}</td>
                        <td className="px-2.5 py-1.5">
                          <span className="font-mono-num font-semibold text-slate-900 mr-1.5">
                            {line.itemCode}
                          </span>
                          <span className="text-slate-700">{line.itemName}</span>
                        </td>
                        <td className="px-2.5 py-1.5 text-right font-mono-num tabular-nums font-semibold">
                          {formatNum(line.requiredQty, line.unit === 'กก.' ? 2 : 0)} {line.unit}
                        </td>
                        <td className="px-2.5 py-1.5 text-right font-mono-num tabular-nums">
                          {formatNum(line.selectedWarehouseNet, line.unit === 'กก.' ? 2 : 0)} {line.unit}
                        </td>
                        <td
                          className={`px-2.5 py-1.5 text-right font-semibold ${
                            line.status === 'ขาด' ? 'text-red-700' : 'text-emerald-700'
                          }`}
                        >
                          {line.status === 'ขาด'
                            ? `ขาด ${formatNum(line.shortageQty, line.unit === 'กก.' ? 2 : 0)}`
                            : 'พอ'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className="p-3 bg-slate-50 border border-slate-200 rounded text-xs text-slate-600">
                ไม่พบสูตร BOM / สูตรเม็ดของสินค้านี้ — ระบบจะบันทึกคลังต้นทาง/ปลายทางและยืนยันใบสั่งให้
              </div>
            )}

            {confirmBomPreview?.hasAnyShortage && (
              <div className="p-3 bg-amber-50 border border-amber-300 rounded text-xs text-amber-950 space-y-2">
                <div className="flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
                  <div>
                    <strong>แจ้งเตือนสต็อกพร้อมใช้ไม่พอ:</strong> เมื่อกดยืนยัน ระบบจะล็อกยอดจองตาม BOM ทำให้ยอดพร้อมใช้งานสุทธิ
                    (Net Available) ของรายการที่ขาดติดลบเพื่อกันสต็อกล่วงหน้า
                  </div>
                </div>
                <label className="flex items-center gap-2 font-medium cursor-pointer">
                  <input
                    type="checkbox"
                    checked={allowShortageOverride}
                    onChange={(e) => setAllowShortageOverride(e.target.checked)}
                  />
                  ยืนยันการจองสต็อกแม้ยอดพร้อมใช้ติดลบ (Allow Negative Net Reservation)
                </label>
              </div>
            )}

            <div className="flex justify-end gap-2 pt-2 border-t border-slate-200">
              <button
                type="button"
                onClick={() => setConfirmOrder(null)}
                className="px-3.5 py-2 text-xs border border-slate-300 rounded hover:bg-slate-50 cursor-pointer"
              >
                ยกเลิก
              </button>
              <button
                type="submit"
                disabled={isConfirming || (Boolean(confirmBomPreview?.hasAnyShortage) && !allowShortageOverride)}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold bg-[#991B1B] hover:bg-red-900 text-white rounded cursor-pointer disabled:opacity-50"
              >
                <Lock className="w-3.5 h-3.5" />
                {isConfirming ? 'กำลังจองสต็อก...' : 'ยืนยันและจองสต็อก'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Close DONE / Cut CUT Modal (auto-releases remaining reserved stock) */}
      {closeModal && (
        <div className="fixed inset-0 bg-slate-900/40 z-50 flex items-center justify-center p-4">
          <form
            onSubmit={handleCloseCutSubmit}
            className="bg-white border border-slate-200 rounded-lg max-w-md w-full p-5 space-y-4 shadow-xl"
          >
            <h2 className="text-base font-bold text-slate-900">
              {closeModal.mode === 'DONE' ? 'ปิดจบใบสั่งผลิต (ครบ)' : 'ตัดจบใบสั่งผลิต'} · {closeModal.order.jobNo}
            </h2>
            <p className="text-xs text-slate-600">
              ผลิตได้แล้ว {formatNum(closeModal.order.producedQty)} / เป้า {formatNum(closeModal.order.targetQty)} ·
              ระบบจะคืนยอดวัตถุดิบที่ยังไม่ได้เบิกจริง (Reserved คงเหลือ) กลับเข้าสู่ยอดพร้อมใช้สุทธิอัตโนมัติ
            </p>
            <div className="text-xs">
              <label htmlFor="ord-close-reason" className="block font-medium text-slate-700 mb-1">
                เหตุผล / หมายเหตุปิดงาน *
              </label>
              <input
                id="ord-close-reason"
                type="text"
                required
                value={closeReason}
                onChange={(e) => setCloseReason(e.target.value)}
                placeholder={closeModal.mode === 'DONE' ? 'เช่น ผลิตครบส่งคลังแล้ว' : 'เช่น เปลี่ยนสี / แม่พิมพ์มีปัญหา'}
                className="w-full px-3 py-2 border border-slate-300 rounded"
              />
            </div>
            {closeModal.mode === 'CUT' && (
              <label className="flex items-center gap-2 text-xs text-slate-800 cursor-pointer">
                <input
                  type="checkbox"
                  checked={createRemainder}
                  onChange={(e) => setCreateRemainder(e.target.checked)}
                />
                สร้างใบสั่งใหม่ ({closeModal.order.jobNo}-R) เพื่อผลิตยอดค้างต่อในคิวถัดไป
              </label>
            )}
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setCloseModal(null)}
                className="px-3.5 py-2 text-xs border border-slate-300 rounded hover:bg-slate-50 cursor-pointer"
              >
                ยกเลิก
              </button>
              <button
                type="submit"
                disabled={isClosing}
                className="px-4 py-2 text-xs font-semibold bg-[#991B1B] hover:bg-red-900 text-white rounded cursor-pointer disabled:opacity-50"
              >
                {isClosing ? 'กำลังบันทึก...' : closeModal.mode === 'DONE' ? 'ยืนยันปิดจบ (ครบ)' : 'ยืนยันตัดจบ'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Create / Insert Modal */}
      {showCreateModal && (
        <div className="fixed inset-0 bg-slate-900/40 z-50 flex items-center justify-center p-4">
          <form
            onSubmit={handleSaveOrder}
            className="bg-white border border-slate-200 rounded-lg max-w-xl w-full p-5 space-y-4 shadow-xl max-h-[90vh] overflow-y-auto"
          >
            <h2 className="text-base font-bold text-slate-900">
              {isInsertMode ? 'แทรกแผนการผลิตเร่งด่วน (เลื่อนคิวถัดไปอัตโนมัติ)' : 'สร้างใบสั่งผลิตใหม่'}
            </h2>

            {createError && (
              <div className="p-3 bg-red-50 border border-red-300 rounded text-xs text-red-900 flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 text-red-700 shrink-0 mt-0.5" />
                <div>
                  <strong>พบปัญหาแม่พิมพ์ซ้อนทับหรือข้อมูลไม่ถูกต้อง:</strong> {createError}
                </div>
              </div>
            )}

            {isInsertMode && (
              <div className="text-xs">
                <label htmlFor="ord-insert-reason" className="block font-medium text-amber-900 mb-1">
                  เหตุผลในการแทรกแผน *
                </label>
                <input
                  id="ord-insert-reason"
                  type="text"
                  required
                  value={insertReason}
                  onChange={(e) => setInsertReason(e.target.value)}
                  placeholder="เช่น สต๊อก B07 ไม่ตรง / ออเดอร์ด่วนลูกค้า"
                  className="w-full px-3 py-2 border border-amber-300 bg-amber-50/40 rounded"
                />
              </div>
            )}

            <div className="grid grid-cols-2 gap-3 text-xs">
              <div>
                <label htmlFor="ord-job" className="block font-medium text-slate-700 mb-1">
                  เลขที่ใบสั่งผลิต *
                </label>
                <input
                  id="ord-job"
                  type="text"
                  required
                  value={jobNo}
                  onChange={(e) => setJobNo(e.target.value)}
                  className="w-full px-2.5 py-2 border border-slate-300 rounded font-mono-num"
                />
              </div>
              <div>
                <label htmlFor="ord-machine" className="block font-medium text-slate-700 mb-1">
                  เครื่องจักร *
                </label>
                <select
                  id="ord-machine"
                  value={machineCode}
                  onChange={(e) => {
                    setMachineCode(e.target.value);
                    setCreateError(null);
                  }}
                  className="w-full px-2.5 py-2 border border-slate-300 rounded"
                >
                  {machines.map((m) => (
                    <option key={m.id} value={m.code}>
                      {m.code} ({m.group})
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {products.length > 0 && (
              <div className="text-xs">
                <label htmlFor="ord-prod-preset" className="block font-medium text-slate-700 mb-1">
                  เลือกจากรายการสินค้าในระบบ (เติมรหัสแม่พิมพ์และ Cap อัตโนมัติ)
                </label>
                <select
                  id="ord-prod-preset"
                  value={selectedProductCode}
                  onChange={(e) => handleSelectProductPreset(e.target.value)}
                  className="w-full px-2.5 py-2 border border-slate-300 rounded bg-white"
                >
                  <option value="">-- พิมพ์เอง หรือเลือกจาก 01_สินค้า --</option>
                  {products
                    .filter((p) => !p.isDeleted)
                    .map((p) => (
                      <option key={p.id} value={p.code}>
                        {p.code} · {p.name} ({p.moldCode || p.type})
                      </option>
                    ))}
                </select>
              </div>
            )}

            <div className="grid grid-cols-2 gap-3 text-xs">
              <div>
                <label htmlFor="ord-prod" className="block font-medium text-slate-700 mb-1">
                  รายการสินค้า *
                </label>
                <input
                  id="ord-prod"
                  type="text"
                  required
                  value={productName}
                  onChange={(e) => setProductName(e.target.value)}
                  placeholder="เช่น P80-7 หรือ QE307-2"
                  className="w-full px-2.5 py-2 border border-slate-300 rounded"
                />
              </div>
              <div>
                <label htmlFor="ord-mold" className="block font-medium text-slate-700 mb-1">
                  รหัสแม่พิมพ์ (ตรวจชนอัตโนมัติ)
                </label>
                <input
                  id="ord-mold"
                  type="text"
                  value={moldCode}
                  onChange={(e) => {
                    setMoldCode(e.target.value);
                    setCreateError(null);
                    recalcCapFromMoldOrProduct(e.target.value, selectedProductCode, runModeId);
                  }}
                  placeholder="เช่น P80-7"
                  className="w-full px-2.5 py-2 border border-slate-300 rounded font-mono-num"
                />
              </div>
            </div>

            <div className="grid grid-cols-3 gap-3 text-xs">
              <div>
                <label htmlFor="ord-target" className="block font-medium text-slate-700 mb-1">
                  ยอดผลิตเป้า *
                </label>
                <input
                  id="ord-target"
                  type="number"
                  required
                  min={1}
                  value={targetQty}
                  onChange={(e) => setTargetQty(e.target.value)}
                  className="w-full px-2.5 py-2 border border-slate-300 rounded font-mono-num"
                />
              </div>
              <div>
                <label htmlFor="ord-cap" className="block font-medium text-slate-700 mb-1">
                  Cap ต่อกะ *
                </label>
                <input
                  id="ord-cap"
                  type="number"
                  required
                  min={1}
                  value={capPerShift}
                  onChange={(e) => setCapPerShift(e.target.value)}
                  className="w-full px-2.5 py-2 border border-slate-300 rounded font-mono-num"
                />
              </div>
              <div>
                <label htmlFor="ord-pf" className="block font-medium text-slate-700 mb-1">
                  สี / พรีฟอร์ม
                </label>
                <input
                  id="ord-pf"
                  type="text"
                  value={preformOrColor}
                  onChange={(e) => setPreformOrColor(e.target.value)}
                  placeholder="เช่น P44-5 / สีใส"
                  className="w-full px-2.5 py-2 border border-slate-300 rounded"
                />
              </div>
            </div>

            <div className="grid grid-cols-3 gap-3 text-xs">
              <div>
                <label htmlFor="ord-runmode" className="block font-medium text-slate-700 mb-1">
                  โหมดเดินเครื่อง (13_โหมด)
                </label>
                <select
                  id="ord-runmode"
                  value={runModeId}
                  onChange={(e) => {
                    setRunModeId(e.target.value);
                    recalcCapFromMoldOrProduct(moldCode, selectedProductCode, e.target.value);
                  }}
                  className="w-full px-2.5 py-2 border border-slate-300 rounded bg-white"
                >
                  <option value="">ตามเครื่อง (12 ชม./กะ)</option>
                  {runModes
                    .filter((r) => !r.isDeleted)
                    .map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.name} ({r.hoursPerShift} ชม.)
                      </option>
                    ))}
                </select>
              </div>
              <div>
                <label htmlFor="ord-changeover" className="block font-medium text-slate-700 mb-1">
                  เปลี่ยนโมลด์ (นาที)
                </label>
                <input
                  id="ord-changeover"
                  type="number"
                  min={0}
                  value={moldChangeoverMin}
                  onChange={(e) => setMoldChangeoverMin(e.target.value)}
                  className="w-full px-2.5 py-2 border border-slate-300 rounded font-mono-num"
                />
              </div>
              <div>
                <label htmlFor="ord-start" className="block font-medium text-slate-700 mb-1">
                  เริ่มผลิต (เวลา)
                </label>
                <input
                  id="ord-start"
                  type="datetime-local"
                  value={plannedStart}
                  onChange={(e) => setPlannedStart(e.target.value)}
                  className="w-full px-2.5 py-2 border border-slate-300 rounded font-mono-num"
                />
              </div>
            </div>

            <div className="text-xs">
              <label htmlFor="ord-remark" className="block font-medium text-slate-700 mb-1">
                หมายเหตุ
              </label>
              <input
                id="ord-remark"
                type="text"
                value={remark}
                onChange={(e) => setRemark(e.target.value)}
                className="w-full px-2.5 py-2 border border-slate-300 rounded"
              />
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowCreateModal(false)}
                className="px-3.5 py-2 text-xs border border-slate-300 rounded hover:bg-slate-50 cursor-pointer"
              >
                ยกเลิก
              </button>
              <button
                type="submit"
                className="px-4 py-2 text-xs font-semibold bg-[#991B1B] hover:bg-red-900 text-white rounded cursor-pointer"
              >
                บันทึกใบสั่งผลิต
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
