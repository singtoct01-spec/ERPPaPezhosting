import React, { useMemo } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  CalendarClock,
  CheckCircle2,
  Database,
  FileSpreadsheet,
  PackageMinus,
  Play,
  Upload,
} from 'lucide-react';
import type {
  AppSettings,
  BomItem,
  ColorMaster,
  DataHealthFilter,
  FactoryHoliday,
  ImportBatch,
  Machine,
  MasterTabKey,
  Mold,
  NavTab,
  Product,
  ProductionOrder,
  RawMaterial,
  ResinFormula,
  StockLedger,
  Warehouse,
  Workforce,
} from '../types/erp';
import { computeDataHealth } from '../domain/dataHealth';
import {
  computeMaterialShortages,
  computeStockBalances,
  computeUnifiedInventoryBalances,
} from '../domain/stock';
import { computeStockRunwayProjections, computeTimePhasedMrp } from '../domain/mrp';
import {
  computeShiftWorkforceStatus,
  detectMoldConflicts,
  detectScheduleAnomalies,
  getOrderDiffHours,
} from '../domain/scheduling';
import { formatThaiDate, formatThaiDateTime } from '../utils/thaiDate';
import { formatNum, ORDER_STATUS_META } from './ErpBadges';

interface MorningDashboardProps {
  products: Product[];
  rawMaterials: RawMaterial[];
  molds: Mold[];
  bomItems: BomItem[];
  resinFormulas: ResinFormula[];
  warehouses: Warehouse[];
  ledger: StockLedger[];
  orders: ProductionOrder[];
  importBatches: ImportBatch[];
  colors?: ColorMaster[];
  machines?: Machine[];
  holidays?: FactoryHoliday[];
  workforce?: Workforce[];
  settings?: AppSettings | null;
  onNavigate: (tab: NavTab) => void;
  onNavigateToMasterHealth: (tab: MasterTabKey, filter: DataHealthFilter) => void;
  onLoadDemo: () => Promise<void>;
  isLoadingDemo: boolean;
}

export const MorningDashboard: React.FC<MorningDashboardProps> = ({
  products,
  rawMaterials,
  molds,
  bomItems,
  resinFormulas,
  warehouses,
  ledger,
  orders,
  importBatches,
  colors = [],
  machines = [],
  holidays = [],
  workforce = [],
  settings = null,
  onNavigate,
  onNavigateToMasterHealth,
  onLoadDemo,
  isLoadingDemo,
}) => {
  const balances = useMemo(
    () => computeStockBalances(products, warehouses, ledger),
    [products, warehouses, ledger]
  );

  const dataHealth = useMemo(
    () =>
      computeDataHealth({
        products,
        rawMaterials,
        molds,
        bomItems,
        resinFormulas,
        orders,
      }),
    [products, rawMaterials, molds, bomItems, resinFormulas, orders]
  );

  const shortages = useMemo(
    () => computeMaterialShortages(orders, products, balances),
    [orders, products, balances]
  );

  const anomalies = useMemo(
    () => detectScheduleAnomalies(orders, products),
    [orders, products]
  );

  const runningOrders = useMemo(
    () =>
      orders.filter(
        (o) =>
          o.status === 'RUNNING' ||
          (o.status === 'PLANNED' && o.producedQty > 0)
      ),
    [orders]
  );

  const finishingSoon = useMemo(() => {
    return [...orders]
      .filter(
        (o) =>
          o.status !== 'DONE' &&
          o.status !== 'CUT' &&
          o.status !== 'BUMPED' &&
          o.plannedEnd <= '2026-12-03T23:59'
      )
      .sort((a, b) => a.plannedEnd.localeCompare(b.plannedEnd))
      .slice(0, 8);
  }, [orders]);

  const delayedOrders = useMemo(() => {
    return orders.filter((o) => {
      const diff = getOrderDiffHours(o);
      return diff > 1 && o.status !== 'DONE' && o.status !== 'CUT';
    });
  }, [orders]);

  const lowOrNegativeStock = useMemo(() => {
    return Array.from(balances.values())
      .filter((b) => b.isNegative || b.isLowStock)
      .sort((a, b) => a.totalQty - b.totalQty);
  }, [balances]);

  const recentWarningsCount = useMemo(() => {
    return importBatches
      .filter((b) => b.status === 'COMMITTED')
      .reduce((s, b) => s + b.warningsCount, 0);
  }, [importBatches]);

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

  const urgentMrpCount = useMemo(() => {
    const alerts = computeTimePhasedMrp({
      rawMaterials,
      products,
      bomItems,
      resinFormulas,
      colors,
      orders,
      holidays,
      balancesByCode: unifiedBalances.byCode,
      startDateIso: '2026-12-01',
    });
    return alerts.filter((a) => a.urgency === 'OVERDUE' || a.urgency === 'URGENT').length;
  }, [rawMaterials, products, bomItems, resinFormulas, colors, orders, holidays, unifiedBalances.byCode]);

  const criticalRunwaySkus = useMemo(() => {
    const proj = computeStockRunwayProjections({
      products: products.filter((p) => p.type !== 'PREFORM'),
      balancesById: unifiedBalances.byId,
      orders,
      molds,
      machines,
      holidays,
      startDateIso: '2026-12-01',
    });
    return proj.filter((p) => p.dailyDemand > 0 && (p.urgency === 'CRITICAL' || p.urgency === 'WARNING'));
  }, [products, unifiedBalances.byId, orders, molds, machines, holidays]);

  const moldConflicts = useMemo(() => detectMoldConflicts(orders), [orders]);

  const shiftRosterReport = useMemo(
    () =>
      computeShiftWorkforceStatus({
        dateIso: '2026-12-01',
        shift: 'DAY',
        machines,
        orders,
        workforce,
        holidays,
        settings,
      }),
    [machines, orders, workforce, holidays, settings]
  );

  const hasData = products.length > 0 || orders.length > 0;

  return (
    <div className="space-y-6">
      {/* Primary Morning Action Banner */}
      <div className="bg-white border border-slate-200 rounded-lg p-6 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-6">
        <div className="space-y-1.5">
          <p className="text-xs font-medium text-red-800">
            งานประจำเช้า · บริษัท เคแพค อินดัสทรี จำกัด (KPAC)
          </p>
          <h1 className="text-2xl font-bold text-slate-900">
            แดชบอร์ดวางแผนผลิตและตรวจสอบสต๊อกประจำวัน
          </h1>
          <p className="text-sm text-slate-600 max-w-2xl">
            นำเข้าไฟล์รายงานรับผลิตเสร็จ (ไฟล์ A) และรายงานใบเบิก (ไฟล์ B) ของเมื่อวาน เพื่อหักลบสต๊อก
            อัปเดตยอดสะสมใบสั่งผลิต และคำนวณกำหนดแล้วเสร็จใหม่ทั้งสายการผลิตอัตโนมัติ
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3 shrink-0">
          <button
            type="button"
            onClick={() => onNavigate('import')}
            className="inline-flex items-center gap-2 px-5 py-3 bg-red-800 hover:bg-red-900 text-white text-sm font-semibold rounded-md transition-colors cursor-pointer whitespace-nowrap"
          >
            <Upload className="w-4 h-4" />
            นำเข้ายอดผลิต / ยอดเบิกของเมื่อวาน
          </button>
          {!hasData && (
            <button
              type="button"
              disabled={isLoadingDemo}
              onClick={onLoadDemo}
              className="inline-flex items-center gap-2 px-4 py-3 bg-slate-900 hover:bg-slate-800 text-white text-sm font-medium rounded-md transition-colors cursor-pointer disabled:opacity-50 whitespace-nowrap"
            >
              <Database className="w-4 h-4" />
              {isLoadingDemo ? 'กำลังโหลดข้อมูลตัวอย่าง...' : 'โหลดข้อมูลตัวอย่าง KPAC'}
            </button>
          )}
        </div>
      </div>

      {!hasData ? (
        <div className="bg-white border border-slate-200 rounded-lg p-10 text-center space-y-4">
          <FileSpreadsheet className="w-10 h-10 text-slate-400 mx-auto" />
          <div className="space-y-1 max-w-lg mx-auto">
            <h2 className="text-lg font-semibold text-slate-900">
              ยังไม่มีข้อมูลสินค้าและแผนการผลิตในระบบ
            </h2>
            <p className="text-sm text-slate-600">
              เริ่มต้นได้ทันทีโดยกดปุ่ม &ldquo;โหลดข้อมูลตัวอย่าง KPAC&rdquo; เพื่อจำลองสินค้า 240+ รายการ
              และแผนการผลิตสัปดาห์ 30 พ.ย.–06 ธ.ค. 2569 หรือไปที่หน้านำเข้าเพื่ออัปโหลดไฟล์ Excel ของคุณ
            </p>
          </div>
          <div className="flex items-center justify-center gap-3 pt-2">
            <button
              type="button"
              disabled={isLoadingDemo}
              onClick={onLoadDemo}
              className="inline-flex items-center gap-2 px-5 py-2.5 bg-red-800 hover:bg-red-900 text-white text-sm font-semibold rounded-md transition-colors cursor-pointer"
            >
              <Play className="w-4 h-4" />
              โหลดข้อมูลตัวอย่าง KPAC ทันที
            </button>
            <button
              type="button"
              onClick={() => onNavigate('import')}
              className="inline-flex items-center gap-2 px-4 py-2.5 bg-white border border-slate-300 hover:bg-slate-50 text-slate-700 text-sm font-medium rounded-md transition-colors cursor-pointer"
            >
              ไปหน้านำเข้าไฟล์ Excel
            </button>
          </div>
        </div>
      ) : (
        <>
          {/* KPI Summary Row */}
          <div className="grid grid-cols-2 lg:grid-cols-5 gap-4">
            <div className="bg-white border border-slate-200 rounded-lg p-4">
              <div className="text-xs text-slate-500">ใบสั่งผลิตกำลังเดิน</div>
              <div className="mt-1 text-2xl font-bold font-mono-num text-slate-900">
                {formatNum(runningOrders.length)}
              </div>
              <div className="mt-1 text-xs text-slate-500">
                จากทั้งหมด {formatNum(orders.length)} ใบในแผน
              </div>
            </div>

            <div className="bg-white border border-slate-200 rounded-lg p-4">
              <div className="text-xs text-slate-500">ครบกำหนดวันนี้ / พรุ่งนี้</div>
              <div className="mt-1 text-2xl font-bold font-mono-num text-amber-700">
                {formatNum(finishingSoon.length)}
              </div>
              <div className="mt-1 text-xs text-slate-500">รายการที่ต้องติดตามปิดยอด</div>
            </div>

            <div className="bg-white border border-slate-200 rounded-lg p-4">
              <div className="text-xs text-slate-500">เสร็จช้ากว่าแผนเดิม</div>
              <div className="mt-1 text-2xl font-bold font-mono-num text-orange-700">
                {formatNum(delayedOrders.length)}
              </div>
              <div className="mt-1 text-xs text-slate-500">เลื่อนคิวอัตโนมัติแล้ว</div>
            </div>

            <div className="bg-white border border-slate-200 rounded-lg p-4">
              <div className="text-xs text-slate-500">สต๊อกติดลบ / ต่ำกว่า Min</div>
              <div className="mt-1 text-2xl font-bold font-mono-num text-red-700">
                {formatNum(lowOrNegativeStock.length)}
              </div>
              <div className="mt-1 text-xs text-slate-500">
                เตือนวัตถุดิบพรีฟอร์ม {formatNum(shortages.length)} งาน
              </div>
            </div>

            <div className="bg-white border border-slate-200 rounded-lg p-4">
              <div className="text-xs text-slate-500">จุดตรวจสอบแผน / นำเข้า</div>
              <div className="mt-1 text-2xl font-bold font-mono-num text-slate-900">
                {formatNum(anomalies.length + recentWarningsCount)}
              </div>
              <div className="mt-1 text-xs text-slate-500">
                รายการผิดปกติที่รอตรวจสอบ
              </div>
            </div>
          </div>

          {/* Manufacturing Control & MRP Executive Alerts */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <button
              type="button"
              onClick={() => onNavigate('bom_mrp')}
              className={`p-4 text-left rounded-lg border transition-colors cursor-pointer ${
                urgentMrpCount > 0
                  ? 'bg-red-50/70 border-red-300 hover:bg-red-100/70'
                  : 'bg-white border-slate-200 hover:bg-slate-50'
              }`}
            >
              <div className="text-xs text-slate-600">ใบขอซื้อ MRP ด่วน (Lead Time)</div>
              <div
                className={`mt-1 text-xl font-bold font-mono-num tabular-nums ${
                  urgentMrpCount > 0 ? 'text-red-700' : 'text-emerald-700'
                }`}
              >
                {formatNum(urgentMrpCount)} รายการ
              </div>
              <div className="mt-1 text-xs font-medium text-[#991B1B] inline-flex items-center gap-1">
                ดูแผนสั่งซื้อ & BOM <ArrowRight className="w-3 h-3" />
              </div>
            </button>

            <button
              type="button"
              onClick={() => onNavigate('forecast')}
              className={`p-4 text-left rounded-lg border transition-colors cursor-pointer ${
                criticalRunwaySkus.length > 0
                  ? 'bg-amber-50/70 border-amber-300 hover:bg-amber-100/70'
                  : 'bg-white border-slate-200 hover:bg-slate-50'
              }`}
            >
              <div className="text-xs text-slate-600">SKU เสี่ยงสต็อกหมดใน 14 วัน</div>
              <div
                className={`mt-1 text-xl font-bold font-mono-num tabular-nums ${
                  criticalRunwaySkus.length > 0 ? 'text-amber-800' : 'text-emerald-700'
                }`}
              >
                {formatNum(criticalRunwaySkus.length)} SKU
              </div>
              <div className="mt-1 text-xs text-slate-500 truncate">
                {criticalRunwaySkus[0]?.stockOutDate
                  ? `เร็วสุด ${criticalRunwaySkus[0].product.code} (${formatThaiDate(criticalRunwaySkus[0].stockOutDate)})`
                  : 'เปิดหน้าพยากรณ์ & What-If'}
              </div>
            </button>

            <button
              type="button"
              onClick={() => onNavigate('schedule')}
              className={`p-4 text-left rounded-lg border transition-colors cursor-pointer ${
                moldConflicts.length > 0
                  ? 'bg-red-50/70 border-red-300 hover:bg-red-100/70'
                  : 'bg-white border-slate-200 hover:bg-slate-50'
              }`}
            >
              <div className="text-xs text-slate-600">แม่พิมพ์ชนกันข้ามเครื่อง</div>
              <div
                className={`mt-1 text-xl font-bold font-mono-num tabular-nums ${
                  moldConflicts.length > 0 ? 'text-red-700' : 'text-emerald-700'
                }`}
              >
                {formatNum(moldConflicts.length)} จุด
              </div>
              <div className="mt-1 text-xs font-medium text-[#991B1B] inline-flex items-center gap-1">
                ตรวจคิวเครื่องจักร <ArrowRight className="w-3 h-3" />
              </div>
            </button>

            <button
              type="button"
              onClick={() => onNavigate('workforce_roster')}
              className={`p-4 text-left rounded-lg border transition-colors cursor-pointer ${
                shiftRosterReport.hasShortage
                  ? 'bg-red-50/70 border-red-300 hover:bg-red-100/70'
                  : 'bg-white border-slate-200 hover:bg-slate-50'
              }`}
            >
              <div className="text-xs text-slate-600">กำลังคนกะเช้า (เทียบเครื่องเดิน)</div>
              <div
                className={`mt-1 text-xl font-bold font-mono-num tabular-nums ${
                  shiftRosterReport.hasShortage ? 'text-red-700' : 'text-emerald-700'
                }`}
              >
                {shiftRosterReport.hasShortage
                  ? `ขาด ${formatNum(shiftRosterReport.operatorShortfall || shiftRosterReport.understaffedMachines.length)} จุด`
                  : `พร้อม ${formatNum(shiftRosterReport.availableOperators)} คน`}
              </div>
              <div className="mt-1 text-xs font-medium text-[#991B1B] inline-flex items-center gap-1">
                จัดการตารางกะคนงาน <ArrowRight className="w-3 h-3" />
              </div>
            </button>
          </div>

          {/* Data Health Panel */}
          <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-5 py-3 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Database className="w-4 h-4 text-[#991B1B]" />
                <h2 className="text-sm font-semibold text-slate-900">
                  สุขภาพข้อมูลหลัก (Data Health) — คลิกเพื่อไปแก้ไขที่หน้าข้อมูลหลักทันที
                </h2>
              </div>
              <span className="text-xs text-slate-500">
                สินค้า {formatNum(products.length)} · วัตถุดิบ {formatNum(rawMaterials.length)} · แม่พิมพ์ {formatNum(molds.length)} · BOM {formatNum(bomItems.length)}
              </span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 divide-y sm:divide-y-0 sm:divide-x divide-slate-200">
              <button
                type="button"
                onClick={() => onNavigateToMasterHealth('PRODUCTS', 'MISSING_PREFORM_BOM')}
                className="p-4 text-left hover:bg-slate-50 transition-colors cursor-pointer"
              >
                <div className="text-xs text-slate-500">สินค้า (ขวด/ชุด) ยังไม่มีพรีฟอร์ม/BOM</div>
                <div className="mt-1 flex items-baseline justify-between">
                  <span
                    className={`text-xl font-bold font-mono-num ${
                      dataHealth.missingPreformOrBomProductIds.size > 0 ? 'text-amber-700' : 'text-emerald-700'
                    }`}
                  >
                    {formatNum(dataHealth.missingPreformOrBomProductIds.size)} รายการ
                  </span>
                  <span className="text-xs font-medium text-[#991B1B] inline-flex items-center gap-1">
                    แก้ไข <ArrowRight className="w-3 h-3" />
                  </span>
                </div>
              </button>

              <button
                type="button"
                onClick={() => onNavigateToMasterHealth('MOLDS', 'MISSING_MOLD_SPEC')}
                className="p-4 text-left hover:bg-slate-50 transition-colors cursor-pointer"
              >
                <div className="text-xs text-slate-500">แม่พิมพ์ยังไม่มี Cavity หรือ Cycle Time</div>
                <div className="mt-1 flex items-baseline justify-between">
                  <span
                    className={`text-xl font-bold font-mono-num ${
                      dataHealth.missingMoldSpecIds.size > 0 ? 'text-amber-700' : 'text-emerald-700'
                    }`}
                  >
                    {formatNum(dataHealth.missingMoldSpecIds.size)} รายการ
                  </span>
                  <span className="text-xs font-medium text-[#991B1B] inline-flex items-center gap-1">
                    แก้ไข <ArrowRight className="w-3 h-3" />
                  </span>
                </div>
              </button>

              <button
                type="button"
                onClick={() => onNavigateToMasterHealth('RESIN', 'INVALID_RESIN_OR_RM')}
                className="p-4 text-left hover:bg-slate-50 transition-colors cursor-pointer"
              >
                <div className="text-xs text-slate-500">สูตรเม็ดไม่ครบ 100% / วัตถุดิบไม่ครบ</div>
                <div className="mt-1 flex items-baseline justify-between">
                  <span
                    className={`text-xl font-bold font-mono-num ${
                      dataHealth.invalidResinIds.size + dataHealth.invalidRawMaterialIds.size > 0
                        ? 'text-red-700'
                        : 'text-emerald-700'
                    }`}
                  >
                    {formatNum(dataHealth.invalidResinIds.size + dataHealth.invalidRawMaterialIds.size)} รายการ
                  </span>
                  <span className="text-xs font-medium text-[#991B1B] inline-flex items-center gap-1">
                    แก้ไข <ArrowRight className="w-3 h-3" />
                  </span>
                </div>
              </button>

              <button
                type="button"
                onClick={() => onNavigateToMasterHealth('ORDERS', 'MISSING_ORDER_MOLD')}
                className="p-4 text-left hover:bg-slate-50 transition-colors cursor-pointer"
              >
                <div className="text-xs text-slate-500">ใบสั่งผลิตอ้างแม่พิมพ์ที่ไม่มีในระบบ</div>
                <div className="mt-1 flex items-baseline justify-between">
                  <span
                    className={`text-xl font-bold font-mono-num ${
                      dataHealth.missingOrderMoldIds.size > 0 ? 'text-red-700' : 'text-emerald-700'
                    }`}
                  >
                    {formatNum(dataHealth.missingOrderMoldIds.size)} รายการ
                  </span>
                  <span className="text-xs font-medium text-[#991B1B] inline-flex items-center gap-1">
                    แก้ไข <ArrowRight className="w-3 h-3" />
                  </span>
                </div>
              </button>
            </div>
          </section>

          {/* Material Shortages + Low Stock */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            {/* Preform Shortages */}
            <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
              <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <AlertTriangle className="w-4 h-4 text-amber-600" />
                  <h2 className="text-sm font-semibold text-slate-900">
                    แจ้งเตือนพรีฟอร์ม / วัตถุดิบไม่พอขึ้นเป่า
                  </h2>
                </div>
                <button
                  type="button"
                  onClick={() => onNavigate('schedule')}
                  className="text-xs font-medium text-red-800 hover:underline inline-flex items-center gap-1 cursor-pointer"
                >
                  ดูแผนผลิต <ArrowRight className="w-3.5 h-3.5" />
                </button>
              </div>
              <div className="divide-y divide-slate-100 max-h-80 overflow-y-auto">
                {shortages.length === 0 ? (
                  <div className="p-6 text-sm text-slate-500 flex items-center gap-2">
                    <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                    พรีฟอร์มเพียงพอสำหรับใบสั่งผลิตเป่าขวดที่วางแผนไว้ทั้งหมด
                  </div>
                ) : (
                  shortages.slice(0, 10).map((s) => (
                    <div key={s.orderId} className="px-5 py-3 text-sm flex items-start justify-between gap-4">
                      <div>
                        <div className="font-medium text-slate-900">
                          พรีฟอร์ม {s.preformCode} ขาด{' '}
                          <span className="font-mono-num text-red-700 font-semibold">
                            {formatNum(s.shortageQty)}
                          </span>{' '}
                          ชิ้น
                        </div>
                        <div className="text-xs text-slate-500 mt-0.5">
                          ก่อนเริ่ม {s.jobNo} · เครื่อง {s.machineCode} ({s.bottleName}) · เริ่ม{' '}
                          {formatThaiDateTime(s.plannedStart)}
                        </div>
                      </div>
                      <div className="text-right text-xs font-mono-num text-slate-600 shrink-0">
                        <div>ต้องการ {formatNum(s.requiredQty)}</div>
                        <div>มีพร้อม {formatNum(s.availableStock + s.incomingBeforeStart)}</div>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </section>

            {/* Negative or Low Stock */}
            <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
              <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <PackageMinus className="w-4 h-4 text-red-700" />
                  <h2 className="text-sm font-semibold text-slate-900">
                    สินค้าคงเหลือติดลบ / ต่ำกว่า Min Stock
                  </h2>
                </div>
                <button
                  type="button"
                  onClick={() => onNavigate('stock')}
                  className="text-xs font-medium text-red-800 hover:underline inline-flex items-center gap-1 cursor-pointer"
                >
                  ไปหน้าสต๊อก <ArrowRight className="w-3.5 h-3.5" />
                </button>
              </div>
              <div className="divide-y divide-slate-100 max-h-80 overflow-y-auto">
                {lowOrNegativeStock.length === 0 ? (
                  <div className="p-6 text-sm text-slate-500 flex items-center gap-2">
                    <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                    ไม่พบรายการสต๊อกติดลบหรือต่ำกว่าเกณฑ์ขั้นต่ำ
                  </div>
                ) : (
                  lowOrNegativeStock.slice(0, 12).map((item) => (
                    <div
                      key={item.product.id}
                      className="px-5 py-2.5 text-sm flex items-center justify-between gap-4"
                    >
                      <div className="min-w-0">
                        <div className="font-medium text-slate-900 truncate">
                          <span className="font-mono-num text-xs text-slate-500 mr-2">
                            {item.product.code}
                          </span>
                          {item.product.name}
                        </div>
                        <div className="text-xs text-slate-500">
                          รง.เก่า {formatNum(item.oldFactoryQty)} · รง.ใหม่{' '}
                          {formatNum(item.newFactoryQty)}
                          {item.product.minStock > 0
                            ? ` · Min ${formatNum(item.product.minStock)}`
                            : ''}
                        </div>
                      </div>
                      <div
                        className={`font-mono-num font-semibold text-sm shrink-0 ${
                          item.isNegative ? 'text-red-700' : 'text-amber-700'
                        }`}
                      >
                        {formatNum(item.totalQty)} {item.product.unit}
                      </div>
                    </div>
                  ))
                )}
              </div>
            </section>
          </div>

          {/* Running Orders Progress & Finishing Soon */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
              <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
                <h2 className="text-sm font-semibold text-slate-900">
                  ใบสั่งผลิตที่กำลังเดินเครื่อง ({runningOrders.length} ใบ)
                </h2>
                <button
                  type="button"
                  onClick={() => onNavigate('orders')}
                  className="text-xs font-medium text-red-800 hover:underline inline-flex items-center gap-1 cursor-pointer"
                >
                  ดูทั้งหมด <ArrowRight className="w-3.5 h-3.5" />
                </button>
              </div>
              <div className="overflow-x-auto max-h-80">
                <table className="w-full text-xs text-left">
                  <thead className="kpac-yellow-th sticky top-0 border-b border-slate-200">
                    <tr>
                      <th className="px-3 py-2 font-semibold">เครื่อง</th>
                      <th className="px-3 py-2 font-semibold">ใบสั่ง / สินค้า</th>
                      <th className="px-3 py-2 font-semibold text-right">ผลิตได้ / เป้า</th>
                      <th className="px-3 py-2 font-semibold text-right">% สำเร็จ</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {runningOrders.slice(0, 12).map((o) => {
                      const pct =
                        o.targetQty > 0
                          ? Math.round((o.producedQty / o.targetQty) * 100)
                          : 0;
                      return (
                        <tr key={o.id} className="hover:bg-slate-50">
                          <td className="px-3 py-2 font-mono-num font-semibold text-slate-900">
                            {o.machineCode}
                          </td>
                          <td className="px-3 py-2">
                            <div className="font-medium text-slate-900">
                              {o.jobNo} · {o.productName}
                            </div>
                            <div className="text-slate-500">{o.moldCode}</div>
                          </td>
                          <td className="px-3 py-2 text-right font-mono-num">
                            {formatNum(o.producedQty)} / {formatNum(o.targetQty)}
                          </td>
                          <td className="px-3 py-2 text-right font-mono-num font-semibold text-slate-900">
                            {pct}%
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </section>

            {/* Finishing soon + Anomalies */}
            <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
              <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <CalendarClock className="w-4 h-4 text-slate-700" />
                  <h2 className="text-sm font-semibold text-slate-900">
                    งานที่คาดว่าเสร็จเร็วๆ นี้ & ข้อผิดปกติในแผน
                  </h2>
                </div>
              </div>
              <div className="divide-y divide-slate-100 max-h-80 overflow-y-auto">
                {finishingSoon.map((o) => (
                  <div
                    key={o.id}
                    className="px-5 py-2.5 text-xs flex items-center justify-between gap-3"
                  >
                    <div>
                      <span className="font-mono-num font-semibold text-slate-900 mr-2">
                        {o.machineCode}
                      </span>
                      <span className="font-medium text-slate-800">
                        {o.jobNo} ({o.productName})
                      </span>
                      <span className={`ml-2 ${ORDER_STATUS_META[o.status].textClass}`}>
                        · {ORDER_STATUS_META[o.status].label}
                      </span>
                    </div>
                    <div className="font-mono-num text-slate-600 shrink-0">
                      เสร็จ {formatThaiDateTime(o.plannedEnd)}
                    </div>
                  </div>
                ))}
                {anomalies.slice(0, 6).map((a) => (
                  <div
                    key={a.id}
                    className="px-5 py-2.5 text-xs bg-amber-50/50 text-amber-900 flex items-start gap-2"
                  >
                    <AlertTriangle className="w-3.5 h-3.5 text-amber-600 shrink-0 mt-0.5" />
                    <span>{a.message}</span>
                  </div>
                ))}
              </div>
            </section>
          </div>
        </>
      )}
    </div>
  );
};
