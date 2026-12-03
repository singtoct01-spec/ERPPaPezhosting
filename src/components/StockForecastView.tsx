import React, { useMemo, useState } from 'react';
import { AlertTriangle, RotateCcw, Search, Sliders, TrendingDown } from 'lucide-react';
import type {
  FactoryHoliday,
  Machine,
  Mold,
  Product,
  ProductionOrder,
  RawMaterial,
  RunMode,
  StockLedger,
  Warehouse,
} from '../types/erp';
import { computeUnifiedInventoryBalances } from '../domain/stock';
import { computeStockRunwayProjections, type WhatIfSimulationOptions } from '../domain/mrp';
import { updateProductDailyDemand } from '../db/database';
import { formatThaiDate, formatThaiShortDate } from '../utils/thaiDate';
import { formatNum } from './ErpBadges';

interface StockForecastViewProps {
  products: Product[];
  rawMaterials: RawMaterial[];
  warehouses: Warehouse[];
  ledger: StockLedger[];
  orders: ProductionOrder[];
  molds: Mold[];
  machines: Machine[];
  runModes: RunMode[];
  holidays: FactoryHoliday[];
  onRefresh: () => Promise<void>;
}

const URGENCY_LABELS = {
  CRITICAL: { label: 'วิกฤต (<=7 วัน)', className: 'text-red-800 font-bold', rowClass: 'bg-red-50/70' },
  WARNING: { label: 'เฝ้าระวัง (<=14 วัน)', className: 'text-amber-800 font-bold', rowClass: 'bg-amber-50/50' },
  SAFE: { label: 'ปลอดภัย', className: 'text-emerald-700 font-medium', rowClass: '' },
};

export const StockForecastView: React.FC<StockForecastViewProps> = ({
  products,
  rawMaterials,
  warehouses,
  ledger,
  orders,
  molds,
  machines,
  runModes,
  holidays,
  onRefresh,
}) => {
  const [startDate, setStartDate] = useState('2026-12-01');
  const [search, setSearch] = useState('');
  const [typeFilter, setTypeFilter] = useState<'FG_ONLY' | 'ALL'>('FG_ONLY');
  const [selectedProdId, setSelectedProdId] = useState<string>('');
  const [savingId, setSavingId] = useState<string | null>(null);

  // What-If Simulator Controls
  const [otExtraHours, setOtExtraHours] = useState<number>(0);
  const [simRunModeId, setSimRunModeId] = useState<string>('');
  const [backupMachineCode, setBackupMachineCode] = useState<string>('');
  const [backupMoldCode, setBackupMoldCode] = useState<string>('');
  const [backupProductCode, setBackupProductCode] = useState<string>('');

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

  const forecastProducts = useMemo(() => {
    return products.filter((p) => {
      if (p.isDeleted) return false;
      if (typeFilter === 'FG_ONLY' && p.type === 'PREFORM') return false;
      return true;
    });
  }, [products, typeFilter]);

  const baselineProjections = useMemo(
    () =>
      computeStockRunwayProjections({
        products: forecastProducts,
        balancesById: unifiedBalances.byId,
        orders,
        molds,
        machines,
        holidays,
        startDateIso: startDate,
        horizonDays: 30,
      }),
    [forecastProducts, unifiedBalances.byId, orders, molds, machines, holidays, startDate]
  );

  const selectedRunMode = useMemo(
    () => runModes.find((r) => !r.isDeleted && r.id === simRunModeId),
    [runModes, simRunModeId]
  );

  const isWhatIfActive = Boolean(
    otExtraHours > 0 || selectedRunMode || (backupProductCode && (backupMoldCode || backupMachineCode))
  );

  const whatIfOptions: WhatIfSimulationOptions = useMemo(
    () => ({
      otExtraHoursPerShift: otExtraHours,
      runModeHoursPerShift: selectedRunMode?.hoursPerShift ?? null,
      backupMachineCode: backupMachineCode || undefined,
      backupMoldCode: backupMoldCode || undefined,
      backupProductCode: backupProductCode || undefined,
    }),
    [otExtraHours, selectedRunMode, backupMachineCode, backupMoldCode, backupProductCode]
  );

  const simProjections = useMemo(() => {
    if (!isWhatIfActive) return baselineProjections;
    return computeStockRunwayProjections({
      products: forecastProducts,
      balancesById: unifiedBalances.byId,
      orders,
      molds,
      machines,
      holidays,
      startDateIso: startDate,
      horizonDays: 30,
      whatIf: whatIfOptions,
    });
  }, [
    isWhatIfActive,
    baselineProjections,
    forecastProducts,
    unifiedBalances.byId,
    orders,
    molds,
    machines,
    holidays,
    startDate,
    whatIfOptions,
  ]);

  const simByProdId = useMemo(
    () => new Map(simProjections.map((s) => [s.product.id, s])),
    [simProjections]
  );

  const alertCards = useMemo(
    () =>
      baselineProjections
        .filter((p) => p.dailyDemand > 0 && (p.urgency !== 'SAFE' || p.stockOutDate !== null))
        .slice(0, 6),
    [baselineProjections]
  );

  const filteredRows = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return baselineProjections;
    return baselineProjections.filter(
      (r) =>
        r.product.code.toLowerCase().includes(q) ||
        r.product.name.toLowerCase().includes(q) ||
        r.product.moldCode.toLowerCase().includes(q)
    );
  }, [baselineProjections, search]);

  const activeSku = useMemo(() => {
    return (
      baselineProjections.find((p) => p.product.id === selectedProdId) ??
      alertCards[0] ??
      filteredRows[0] ??
      null
    );
  }, [baselineProjections, selectedProdId, alertCards, filteredRows]);

  const activeSkuSim = activeSku ? simByProdId.get(activeSku.product.id) ?? activeSku : null;

  const handleSaveDemand = async (productId: string, val: number) => {
    if (!Number.isFinite(val) || val < 0) return;
    setSavingId(productId);
    try {
      await updateProductDailyDemand(productId, val);
      await onRefresh();
    } finally {
      setSavingId(null);
    }
  };

  const resetWhatIf = () => {
    setOtExtraHours(0);
    setSimRunModeId('');
    setBackupMachineCode('');
    setBackupMoldCode('');
    setBackupProductCode('');
  };

  return (
    <div className="space-y-4">
      {/* Header & Controls */}
      <div className="bg-white border border-slate-200 rounded-lg p-4 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
        <div>
          <h1 className="text-base font-bold text-slate-900">
            พยากรณ์วันสต็อกหมด & แผนส่งมอบ 30 วัน (Stock-Out Projection)
          </h1>
          <p className="text-xs text-slate-500">
            คำนวณยอดคงเหลือสิ้นวัน = คงเหลือต้นวัน + แผนผลิต - ยอดส่งลูกค้าต่อวัน พร้อมจำลอง What-If (OT / โหมดเดินเครื่อง / เครื่องสำรอง)
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-2.5" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="ค้นหารหัส / ชื่อสินค้า..."
              className="pl-8 pr-3 py-1.5 border border-slate-300 rounded w-48"
            />
          </div>

          <select
            aria-label="กลุ่มสินค้า"
            value={typeFilter}
            onChange={(e) => setTypeFilter(e.target.value as 'FG_ONLY' | 'ALL')}
            className="px-2.5 py-1.5 border border-slate-300 rounded bg-white"
          >
            <option value="FG_ONLY">เฉพาะสินค้าสำเร็จรูป (FG)</option>
            <option value="ALL">ทุก SKU (รวมพรีฟอร์ม)</option>
          </select>

          <input
            type="date"
            aria-label="วันที่เริ่มต้นพยากรณ์"
            value={startDate}
            onChange={(e) => setStartDate(e.target.value)}
            className="px-2.5 py-1.5 border border-slate-300 rounded font-mono-num"
          />
        </div>
      </div>

      {/* What-If Simulator Panel */}
      <section className="bg-white border border-slate-200 rounded-lg p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-xs font-bold text-slate-900">
            <Sliders className="w-4 h-4 text-[#991B1B]" />
            <span>จำลองสถานการณ์ What-If Simulator (ดูวันสต็อกหมดเปลี่ยนแบบเรียลไทม์)</span>
          </div>
          {isWhatIfActive && (
            <button
              type="button"
              onClick={resetWhatIf}
              className="inline-flex items-center gap-1 px-2.5 py-1 text-xs border border-slate-300 rounded hover:bg-slate-50 cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" /> ล้างค่าจำลอง
            </button>
          )}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 text-xs">
          <div>
            <label htmlFor="sim-ot" className="block text-slate-600 mb-1">
              เพิ่ม OT ต่อกะ
            </label>
            <select
              id="sim-ot"
              value={otExtraHours}
              onChange={(e) => setOtExtraHours(Number(e.target.value))}
              className="w-full px-2.5 py-1.5 border border-slate-300 rounded bg-white"
            >
              <option value={0}>ไม่เพิ่ม OT (0 ชม.)</option>
              <option value={2}>เพิ่ม OT +2 ชม./กะ</option>
              <option value={4}>เพิ่ม OT +4 ชม./กะ</option>
            </select>
          </div>

          <div>
            <label htmlFor="sim-mode" className="block text-slate-600 mb-1">
              ปรับโหมดเดินเครื่อง (13_โหมด)
            </label>
            <select
              id="sim-mode"
              value={simRunModeId}
              onChange={(e) => setSimRunModeId(e.target.value)}
              className="w-full px-2.5 py-1.5 border border-slate-300 rounded bg-white"
            >
              <option value="">ตามแผนปกติ</option>
              {runModes
                .filter((r) => !r.isDeleted)
                .map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name} ({r.hoursPerShift} ชม./กะ)
                  </option>
                ))}
            </select>
          </div>

          <div>
            <label htmlFor="sim-prod" className="block text-slate-600 mb-1">
              เดินเครื่องสำรองให้สินค้า (SKU)
            </label>
            <select
              id="sim-prod"
              value={backupProductCode}
              onChange={(e) => setBackupProductCode(e.target.value)}
              className="w-full px-2.5 py-1.5 border border-slate-300 rounded bg-white"
            >
              <option value="">-- ไม่เปิดเครื่องสำรอง --</option>
              {forecastProducts.map((p) => (
                <option key={p.id} value={p.code}>
                  {p.code} · {p.name}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor="sim-mach" className="block text-slate-600 mb-1">
              เครื่องจักรสำรอง
            </label>
            <select
              id="sim-mach"
              value={backupMachineCode}
              onChange={(e) => setBackupMachineCode(e.target.value)}
              className="w-full px-2.5 py-1.5 border border-slate-300 rounded bg-white"
            >
              <option value="">เลือกเครื่องสำรอง...</option>
              {machines
                .filter((m) => !m.isDeleted)
                .map((m) => (
                  <option key={m.id} value={m.code}>
                    {m.code} ({m.group})
                  </option>
                ))}
            </select>
          </div>

          <div>
            <label htmlFor="sim-mold" className="block text-slate-600 mb-1">
              แม่พิมพ์สำรอง (คำนวณ Cap อัตโนมัติ)
            </label>
            <select
              id="sim-mold"
              value={backupMoldCode}
              onChange={(e) => setBackupMoldCode(e.target.value)}
              className="w-full px-2.5 py-1.5 border border-slate-300 rounded bg-white"
            >
              <option value="">ตามสินค้าที่เลือก</option>
              {molds
                .filter((m) => !m.isDeleted)
                .map((m) => (
                  <option key={m.id} value={m.code}>
                    {m.code} ({m.latestCapPerShift ? `${formatNum(m.latestCapPerShift)}/กะ` : m.productOrGroup})
                  </option>
                ))}
            </select>
          </div>
        </div>
      </section>

      {/* Critical & Warning Stock-Out Alert Cards */}
      {alertCards.length > 0 && (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
          {alertCards.map((card) => {
            const sim = simByProdId.get(card.product.id) ?? card;
            const isCrit = card.urgency === 'CRITICAL';
            return (
              <button
                key={card.product.id}
                type="button"
                onClick={() => setSelectedProdId(card.product.id)}
                className={`text-left p-4 rounded-lg border transition-colors cursor-pointer ${
                  isCrit
                    ? 'bg-red-50/80 border-red-300 hover:bg-red-100/70'
                    : 'bg-amber-50/70 border-amber-300 hover:bg-amber-100/70'
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-xs font-mono-num text-slate-600">{card.product.code}</div>
                    <div className="text-sm font-bold text-slate-900 truncate">{card.product.name}</div>
                  </div>
                  <AlertTriangle
                    className={`w-4 h-4 shrink-0 ${isCrit ? 'text-red-700' : 'text-amber-700'}`}
                  />
                </div>
                <div className="mt-2.5 flex items-baseline justify-between gap-2">
                  <div>
                    <div className="text-[11px] text-slate-600">วันที่ของหมด (ตามแผนเดิม)</div>
                    <div className={`text-base font-bold font-mono-num ${isCrit ? 'text-red-800' : 'text-amber-800'}`}>
                      {card.stockOutDate ? formatThaiDate(card.stockOutDate) : 'พอเกิน 30 วัน'}
                    </div>
                  </div>
                  <div className="text-right">
                    <div className="text-[11px] text-slate-600">อยู่ได้อีก</div>
                    <div className="text-base font-bold font-mono-num tabular-nums text-slate-900">
                      {card.daysOfCover !== null ? `${card.daysOfCover} วัน` : '-'}
                    </div>
                  </div>
                </div>
                {isWhatIfActive && (
                  <div className="mt-2 pt-2 border-t border-slate-300/60 text-xs flex items-center justify-between text-emerald-900 font-semibold">
                    <span>หลังจำลอง What-If:</span>
                    <span className="font-mono-num">
                      {sim.stockOutDate ? `${formatThaiDate(sim.stockOutDate)} (${sim.daysOfCover ?? '-'} วัน)` : 'เพียงพอตลอด 30 วัน'}
                    </span>
                  </div>
                )}
              </button>
            );
          })}
        </div>
      )}

      {/* SKU Runway Summary Table (with editable dailyDemand) */}
      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between text-xs">
          <span className="font-semibold text-slate-900">
            ตารางพยากรณ์ราย SKU (กรอก &ldquo;ยอดส่งลูกค้า/วัน&rdquo; เพื่อคำนวณทันที · คลิกแถวเพื่อดูรายวัน 30 วัน)
          </span>
          <span className="text-slate-500">{filteredRows.length} SKU</span>
        </div>
        <div className="overflow-x-auto max-h-[50vh]">
          <table className="w-full text-xs text-left">
            <thead className="kpac-yellow-th sticky top-0 border-b border-slate-300 whitespace-nowrap">
              <tr>
                <th className="px-3 py-2">รหัส / สินค้า</th>
                <th className="px-3 py-2 text-right">คงเหลือจริง (On-Hand)</th>
                <th className="px-3 py-2 text-right">ผลิตเฉลี่ย/วัน</th>
                <th className="px-3 py-2 text-right">ยอดส่งลูกค้า/วัน *</th>
                <th className="px-3 py-2">วันของหมด (แผนเดิม)</th>
                <th className="px-3 py-2 text-right">อยู่ได้ (วัน)</th>
                {isWhatIfActive && <th className="px-3 py-2 text-emerald-900">หลัง What-If</th>}
                <th className="px-3 py-2">สถานะ</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filteredRows.slice(0, 80).map((row) => {
                const sim = simByProdId.get(row.product.id) ?? row;
                const uMeta = URGENCY_LABELS[row.urgency];
                const isSel = activeSku?.product.id === row.product.id;
                return (
                  <tr
                    key={row.product.id}
                    onClick={() => setSelectedProdId(row.product.id)}
                    className={`${isSel ? 'bg-blue-50/70' : uMeta.rowClass} hover:bg-slate-50 cursor-pointer`}
                  >
                    <td className="px-3 py-2">
                      <div className="font-mono-num font-semibold text-slate-900">{row.product.code}</div>
                      <div className="text-slate-700">{row.product.name}</div>
                    </td>
                    <td className="px-3 py-2 text-right font-mono-num tabular-nums">
                      {formatNum(row.currentOnHand)}
                    </td>
                    <td className="px-3 py-2 text-right font-mono-num tabular-nums text-slate-700">
                      +{formatNum(row.avgDailyScheduledProd)}
                    </td>
                    <td className="px-3 py-2 text-right" onClick={(e) => e.stopPropagation()}>
                      <input
                        type="number"
                        min={0}
                        aria-label={`ยอดส่งลูกค้าต่อวัน ${row.product.code}`}
                        defaultValue={row.dailyDemand}
                        disabled={savingId === row.product.id}
                        onBlur={(e) => {
                          const v = Number(e.target.value);
                          if (v !== row.dailyDemand) {
                            void handleSaveDemand(row.product.id, v);
                          }
                        }}
                        className="w-24 text-right px-2 py-1 border border-slate-300 rounded bg-white font-mono-num tabular-nums font-semibold"
                      />
                    </td>
                    <td className="px-3 py-2 font-mono-num whitespace-nowrap">
                      {row.dailyDemand <= 0 ? (
                        <span className="text-slate-400">ยังไม่ระบุยอดส่ง</span>
                      ) : row.stockOutDate ? (
                        <span className="font-bold text-red-700">{formatThaiDate(row.stockOutDate)}</span>
                      ) : (
                        <span className="text-emerald-700">พอตลอด 30 วัน</span>
                      )}
                    </td>
                    <td className="px-3 py-2 text-right font-mono-num tabular-nums font-semibold">
                      {row.daysOfCover !== null ? `${row.daysOfCover} วัน` : '-'}
                    </td>
                    {isWhatIfActive && (
                      <td className="px-3 py-2 font-mono-num whitespace-nowrap text-emerald-800 font-semibold">
                        {sim.stockOutDate
                          ? `${formatThaiDate(sim.stockOutDate)} (${sim.daysOfCover ?? '-'} วัน)`
                          : row.dailyDemand > 0
                            ? 'เพียงพอ > 30 วัน'
                            : '-'}
                      </td>
                    )}
                    <td className={`px-3 py-2 whitespace-nowrap ${uMeta.className}`}>{uMeta.label}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* Selected SKU 30-Day Rolling Projection Table */}
      {activeSku && (
        <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <TrendingDown className="w-4 h-4 text-[#991B1B]" />
              <h2 className="text-sm font-bold text-slate-900">
                ตารางเดินบัญชีสต็อกล่วงหน้า 30 วัน: {activeSku.product.code} · {activeSku.product.name}
              </h2>
            </div>
            <div className="text-xs font-mono-num text-slate-600">
              On-Hand ปัจจุบัน: <strong>{formatNum(activeSku.currentOnHand)}</strong> · ยอดส่งลูกค้า:{' '}
              <strong>{formatNum(activeSku.dailyDemand)}/วัน</strong>
            </div>
          </div>

          <div className="overflow-x-auto max-h-96">
            <table className="w-full text-xs text-left">
              <thead className="kpac-yellow-th sticky top-0 border-b border-slate-300 whitespace-nowrap">
                <tr>
                  <th className="px-3 py-2">วันที่</th>
                  <th className="px-3 py-2 text-right">ต้นวัน (Start)</th>
                  <th className="px-3 py-2 text-right">แผนผลิตเข้า (+)</th>
                  {isWhatIfActive && <th className="px-3 py-2 text-right text-emerald-900">ผลิต What-If (+)</th>}
                  <th className="px-3 py-2 text-right">ยอดส่งลูกค้า (-)</th>
                  <th className="px-3 py-2 text-right">คงเหลือสิ้นวัน (End)</th>
                  {isWhatIfActive && <th className="px-3 py-2 text-right text-emerald-900">สิ้นวัน What-If</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {activeSku.dailyPoints.map((pt, idx) => {
                  const simPt = activeSkuSim?.dailyPoints[idx];
                  const isHol = holidayDates.has(pt.date);
                  const isFirstOut = pt.date === activeSku.stockOutDate;
                  return (
                    <tr
                      key={pt.date}
                      className={
                        isFirstOut
                          ? 'bg-red-100/80 font-semibold'
                          : pt.isStockOut
                            ? 'bg-red-50/50'
                            : isHol
                              ? 'bg-slate-100/80'
                              : ''
                      }
                    >
                      <td className="px-3 py-1.5 font-mono-num whitespace-nowrap">
                        {formatThaiShortDate(pt.date)} ({pt.date})
                        {isHol && <span className="ml-1.5 text-red-700 font-semibold">วันหยุด</span>}
                        {isFirstOut && <span className="ml-1.5 text-red-800 font-bold">← วันของหมด</span>}
                      </td>
                      <td className="px-3 py-1.5 text-right font-mono-num tabular-nums">
                        {formatNum(pt.startStock)}
                      </td>
                      <td className="px-3 py-1.5 text-right font-mono-num tabular-nums text-emerald-700">
                        {pt.scheduledProduction > 0 ? `+${formatNum(pt.scheduledProduction)}` : '-'}
                      </td>
                      {isWhatIfActive && (
                        <td className="px-3 py-1.5 text-right font-mono-num tabular-nums text-emerald-800 font-semibold">
                          {simPt && simPt.scheduledProduction > 0
                            ? `+${formatNum(simPt.scheduledProduction)}`
                            : '-'}
                        </td>
                      )}
                      <td className="px-3 py-1.5 text-right font-mono-num tabular-nums text-slate-700">
                        {pt.customerDemand > 0 ? `-${formatNum(pt.customerDemand)}` : '-'}
                      </td>
                      <td
                        className={`px-3 py-1.5 text-right font-mono-num tabular-nums font-bold ${
                          pt.endStock <= 0 ? 'text-red-700' : 'text-slate-900'
                        }`}
                      >
                        {formatNum(pt.endStock)}
                      </td>
                      {isWhatIfActive && simPt && (
                        <td
                          className={`px-3 py-1.5 text-right font-mono-num tabular-nums font-bold ${
                            simPt.endStock <= 0 ? 'text-red-700' : 'text-emerald-800'
                          }`}
                        >
                          {formatNum(simPt.endStock)}
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  );
};
