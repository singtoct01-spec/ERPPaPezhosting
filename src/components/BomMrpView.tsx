import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Calculator,
  CheckCircle2,
  PackageSearch,
  Search,
  ShoppingCart,
} from 'lucide-react';
import type {
  BomItem,
  ColorMaster,
  FactoryHoliday,
  NavTab,
  Product,
  ProductionOrder,
  RawMaterial,
  ResinFormula,
  StockLedger,
  Warehouse,
} from '../types/erp';
import { computeUnifiedInventoryBalances } from '../domain/stock';
import { computeTimePhasedMrp, explodeMultiLevelBom } from '../domain/mrp';
import { updateRawMaterialMrpFields } from '../db/database';
import { formatThaiDate } from '../utils/thaiDate';
import { formatNum } from './ErpBadges';

interface BomMrpViewProps {
  products: Product[];
  rawMaterials: RawMaterial[];
  bomItems: BomItem[];
  resinFormulas: ResinFormula[];
  colors: ColorMaster[];
  warehouses: Warehouse[];
  ledger: StockLedger[];
  orders: ProductionOrder[];
  holidays: FactoryHoliday[];
  onNavigate?: (tab: NavTab) => void;
  onRefresh: () => Promise<void>;
}

const URGENCY_META = {
  OVERDUE: { label: 'สั่งซื้อด่วน!', textClass: 'text-red-800 font-bold', rowClass: 'bg-red-50/70' },
  URGENT: { label: 'เปิด PO ใน 3 วัน', textClass: 'text-amber-800 font-bold', rowClass: 'bg-amber-50/60' },
  PLANNED: { label: 'วางแผนสั่งซื้อ', textClass: 'text-blue-800 font-semibold', rowClass: '' },
  OK: { label: 'เพียงพอ', textClass: 'text-emerald-700 font-medium', rowClass: '' },
};

export const BomMrpView: React.FC<BomMrpViewProps> = ({
  products,
  rawMaterials,
  bomItems,
  resinFormulas,
  colors,
  warehouses,
  ledger,
  orders,
  holidays,
  onNavigate,
  onRefresh,
}) => {
  const [subTab, setSubTab] = useState<'CALCULATOR' | 'MRP_ALERTS'>('CALCULATOR');

  // Module 1: BOM & Resin Calculator state
  const activeProducts = useMemo(
    () => products.filter((p) => !p.isDeleted).sort((a, b) => a.code.localeCompare(b.code)),
    [products]
  );
  const [selectedProdId, setSelectedProdId] = useState<string>(() => activeProducts[0]?.id ?? '');
  const [prodFilter, setProdFilter] = useState('');
  const [targetQty, setTargetQty] = useState('10000');
  const [colorOverride, setColorOverride] = useState('');
  const [scrapAllowancePct, setScrapAllowancePct] = useState('0');
  const [whFilter, setWhFilter] = useState<'ALL' | string>('ALL');

  // Module 4: Time-Phased MRP state
  const [mrpStartDate, setMrpStartDate] = useState('2026-12-01');
  const [mrpHorizonDays, setMrpHorizonDays] = useState(45);
  const [mrpSearch, setMrpSearch] = useState('');
  const [mrpUrgencyFilter, setMrpUrgencyFilter] = useState<'ALL' | 'ACTION'>('ALL');
  const [savingRmId, setSavingRmId] = useState<string | null>(null);

  const selectedProduct = useMemo(() => {
    return (
      activeProducts.find((p) => p.id === selectedProdId) ??
      activeProducts.find((p) => p.type === 'BOTTLE' || p.type === 'PREFORM') ??
      activeProducts[0] ??
      null
    );
  }, [activeProducts, selectedProdId]);

  const filteredProductOptions = useMemo(() => {
    const q = prodFilter.trim().toLowerCase();
    if (!q) return activeProducts;
    return activeProducts.filter(
      (p) =>
        p.code.toLowerCase().includes(q) ||
        p.name.toLowerCase().includes(q) ||
        p.moldCode.toLowerCase().includes(q)
    );
  }, [activeProducts, prodFilter]);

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

  const bomResult = useMemo(() => {
    if (!selectedProduct) return null;
    return explodeMultiLevelBom({
      product: selectedProduct,
      targetQty: Math.max(0, Number(targetQty) || 0),
      colorOverride: colorOverride || selectedProduct.color,
      scrapAllowancePct: Math.max(0, Number(scrapAllowancePct) || 0),
      products,
      rawMaterials,
      bomItems,
      resinFormulas,
      colors,
      balancesByCode: unifiedBalances.byCode,
      warehouseFilterId: whFilter,
    });
  }, [
    selectedProduct,
    targetQty,
    colorOverride,
    scrapAllowancePct,
    products,
    rawMaterials,
    bomItems,
    resinFormulas,
    colors,
    unifiedBalances.byCode,
    whFilter,
  ]);

  const mrpAlerts = useMemo(
    () =>
      computeTimePhasedMrp({
        rawMaterials,
        products,
        bomItems,
        resinFormulas,
        colors,
        orders,
        holidays,
        balancesByCode: unifiedBalances.byCode,
        startDateIso: mrpStartDate,
        horizonDays: mrpHorizonDays,
      }),
    [
      rawMaterials,
      products,
      bomItems,
      resinFormulas,
      colors,
      orders,
      holidays,
      unifiedBalances.byCode,
      mrpStartDate,
      mrpHorizonDays,
    ]
  );

  const filteredMrpAlerts = useMemo(() => {
    const q = mrpSearch.trim().toLowerCase();
    return mrpAlerts.filter((a) => {
      if (mrpUrgencyFilter === 'ACTION' && a.urgency === 'OK') return false;
      if (!q) return true;
      return (
        a.rawMaterial.code.toLowerCase().includes(q) ||
        a.rawMaterial.name.toLowerCase().includes(q) ||
        a.rawMaterial.supplier.toLowerCase().includes(q)
      );
    });
  }, [mrpAlerts, mrpSearch, mrpUrgencyFilter]);

  const mrpSummary = useMemo(() => {
    let overdue = 0;
    let urgent = 0;
    let planned = 0;
    for (const a of mrpAlerts) {
      if (a.urgency === 'OVERDUE') overdue++;
      else if (a.urgency === 'URGENT') urgent++;
      else if (a.urgency === 'PLANNED') planned++;
    }
    return { overdue, urgent, planned, total: mrpAlerts.length };
  }, [mrpAlerts]);

  const handleSaveRmMrpField = async (
    rmId: string,
    field: 'leadTimeDays' | 'moq' | 'safetyBufferDays',
    val: number
  ) => {
    if (!Number.isFinite(val) || val < 0) return;
    setSavingRmId(rmId);
    try {
      await updateRawMaterialMrpFields(rmId, { [field]: val });
      await onRefresh();
    } finally {
      setSavingRmId(null);
    }
  };

  return (
    <div className="space-y-4">
      {/* Header Toolbar */}
      <div className="bg-white border border-slate-200 rounded-lg p-4 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
        <div>
          <h1 className="text-base font-bold text-slate-900">
            สูตร BOM 2 ชั้น, คำนวณเม็ดพลาสติก & แผนสั่งซื้อตาม Lead Time (MRP)
          </h1>
          <p className="text-xs text-slate-500">
            คำนวณพรีฟอร์ม/บรรจุภัณฑ์ (Tier 1) + น้ำหนักเม็ดและแม่สี (Tier 2) และแจ้งเตือนวันเปิด PO ย้อนหลัง
          </p>
        </div>

        <div className="inline-flex bg-slate-100 p-1 rounded-md border border-slate-200 self-start lg:self-auto">
          <button
            type="button"
            onClick={() => setSubTab('CALCULATOR')}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded cursor-pointer whitespace-nowrap ${
              subTab === 'CALCULATOR' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
            }`}
          >
            <Calculator className="w-3.5 h-3.5" />
            เครื่องคำนวณ BOM & สูตรเม็ด
          </button>
          <button
            type="button"
            onClick={() => setSubTab('MRP_ALERTS')}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded cursor-pointer whitespace-nowrap ${
              subTab === 'MRP_ALERTS' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
            }`}
          >
            <ShoppingCart className="w-3.5 h-3.5" />
            แผนสั่งซื้อตาม Lead Time ({mrpSummary.overdue + mrpSummary.urgent} ด่วน)
          </button>
        </div>
      </div>

      {subTab === 'CALCULATOR' ? (
        <div className="space-y-4">
          {/* Calculator Inputs */}
          <div className="bg-white border border-slate-200 rounded-lg p-4 space-y-4">
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-6 gap-3 text-xs">
              <div className="lg:col-span-2">
                <label htmlFor="bom-prod-select" className="block font-medium text-slate-700 mb-1">
                  เลือกสินค้า (Product)
                </label>
                <div className="flex gap-1.5">
                  <input
                    type="text"
                    value={prodFilter}
                    onChange={(e) => setProdFilter(e.target.value)}
                    placeholder="กรองรหัส/ชื่อ..."
                    aria-label="กรองรายการสินค้า"
                    className="w-28 px-2 py-2 border border-slate-300 rounded text-xs"
                  />
                  <select
                    id="bom-prod-select"
                    value={selectedProduct?.id ?? ''}
                    onChange={(e) => {
                      const p = activeProducts.find((item) => item.id === e.target.value);
                      setSelectedProdId(e.target.value);
                      if (p) {
                        setColorOverride(p.color || '');
                        setScrapAllowancePct(String(p.scrapAllowancePct ?? 0));
                      }
                    }}
                    className="flex-1 min-w-0 px-2.5 py-2 border border-slate-300 rounded bg-white"
                  >
                    {filteredProductOptions.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.code} · {p.name} ({p.type})
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div>
                <label htmlFor="bom-target-qty" className="block font-medium text-slate-700 mb-1">
                  จำนวนผลิตเป้าหมาย (ชิ้น/ชุด)
                </label>
                <input
                  id="bom-target-qty"
                  type="number"
                  min={0}
                  value={targetQty}
                  onChange={(e) => setTargetQty(e.target.value)}
                  className="w-full px-2.5 py-2 border border-slate-300 rounded font-mono-num font-semibold"
                />
              </div>

              <div>
                <label htmlFor="bom-color" className="block font-medium text-slate-700 mb-1">
                  สีที่ผลิต (11_สี)
                </label>
                <select
                  id="bom-color"
                  value={colorOverride}
                  onChange={(e) => setColorOverride(e.target.value)}
                  className="w-full px-2.5 py-2 border border-slate-300 rounded bg-white"
                >
                  <option value="">ตามสูตรสินค้า ({selectedProduct?.color || 'ใส'})</option>
                  {colors
                    .filter((c) => !c.isDeleted)
                    .map((c) => (
                      <option key={c.id} value={c.name}>
                        {c.name} {c.masterbatchCode ? `(${c.masterbatchCode})` : ''}
                      </option>
                    ))}
                </select>
              </div>

              <div>
                <label htmlFor="bom-scrap" className="block font-medium text-slate-700 mb-1">
                  เผื่อหัวก้าน / ของเสีย (%)
                </label>
                <input
                  id="bom-scrap"
                  type="number"
                  min={0}
                  max={50}
                  step="0.5"
                  value={scrapAllowancePct}
                  onChange={(e) => setScrapAllowancePct(e.target.value)}
                  className="w-full px-2.5 py-2 border border-slate-300 rounded font-mono-num"
                />
              </div>

              <div>
                <label htmlFor="bom-wh" className="block font-medium text-slate-700 mb-1">
                  ตรวจสต็อกในคลัง
                </label>
                <select
                  id="bom-wh"
                  value={whFilter}
                  onChange={(e) => setWhFilter(e.target.value)}
                  className="w-full px-2.5 py-2 border border-slate-300 rounded bg-white"
                >
                  <option value="ALL">ทุกคลังรวม (รง.เก่า + รง.ใหม่)</option>
                  {warehouses.map((w) => (
                    <option key={w.id} value={w.id}>
                      {w.code} ({w.name})
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {/* Summary Strip */}
            {bomResult && (
              <div className="pt-3 border-t border-slate-200 grid grid-cols-2 md:grid-cols-5 gap-3 text-xs">
                <div className="p-2.5 bg-slate-50 border border-slate-200 rounded">
                  <div className="text-slate-500">รายการสินค้าที่เลือก</div>
                  <div className="font-semibold text-slate-900 mt-0.5 truncate">
                    {bomResult.product.code} · {bomResult.product.name}
                  </div>
                </div>
                <div className="p-2.5 bg-slate-50 border border-slate-200 rounded">
                  <div className="text-slate-500">Tier 1 (พรีฟอร์ม/บรรจุภัณฑ์)</div>
                  <div className="font-mono-num font-bold text-sm text-slate-900 mt-0.5">
                    {formatNum(bomResult.tier1Lines.length)} รายการ
                  </div>
                </div>
                <div className="p-2.5 bg-slate-50 border border-slate-200 rounded">
                  <div className="text-slate-500">Tier 2 (น้ำหนักเม็ด+สีรวม)</div>
                  <div className="font-mono-num font-bold text-sm text-slate-900 mt-0.5">
                    {formatNum(bomResult.totalResinKg, 2)} กก.
                  </div>
                </div>
                <div className="p-2.5 bg-slate-50 border border-slate-200 rounded">
                  <div className="text-slate-500">สถานะความพร้อมวัตถุดิบ</div>
                  <div
                    className={`font-bold text-sm mt-0.5 ${
                      bomResult.hasAnyShortage ? 'text-red-700' : 'text-emerald-700'
                    }`}
                  >
                    {bomResult.hasAnyShortage
                      ? `ขาด ${bomResult.allLines.filter((l) => l.status === 'ขาด').length} รายการ`
                      : 'พอทั้งหมด'}
                  </div>
                </div>
                <div className="flex items-center justify-end">
                  {onNavigate && (
                    <button
                      type="button"
                      onClick={() => onNavigate('orders')}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-[#991B1B] hover:bg-red-900 text-white text-xs font-semibold rounded cursor-pointer whitespace-nowrap"
                    >
                      ไปเปิดใบสั่งผลิต & จองสต็อก
                      <ArrowRight className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>
            )}

            {bomResult && bomResult.warnings.length > 0 && (
              <div className="p-3 bg-amber-50 border border-amber-200 rounded text-xs text-amber-900 space-y-1">
                {bomResult.warnings.map((w, idx) => (
                  <div key={idx} className="flex items-center gap-2">
                    <AlertTriangle className="w-3.5 h-3.5 text-amber-700 shrink-0" />
                    <span>{w}</span>
                  </div>
                ))}
              </div>
            )}
          </div>

          {!bomResult ? (
            <div className="bg-white border border-slate-200 rounded-lg p-8 text-center text-sm text-slate-500">
              <PackageSearch className="w-8 h-8 mx-auto mb-2 text-slate-400" />
              กรุณาโหลดหรือเพิ่มข้อมูลสินค้าในระบบก่อนคำนวณ BOM
            </div>
          ) : (
            <div className="space-y-4">
              {/* Tier 1 Table */}
              <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
                <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between">
                  <h2 className="text-sm font-semibold text-slate-900">
                    ชั้นที่ 1 (Tier 1): พรีฟอร์ม / ฝา / ชิ้นส่วนประกอบ และบรรจุภัณฑ์ (จาก 05_สูตรBOM)
                  </h2>
                  <span className="text-xs text-slate-500">
                    เป้า {formatNum(bomResult.targetQty)} {bomResult.product.unit}
                  </span>
                </div>
                {bomResult.tier1Lines.length === 0 ? (
                  <div className="p-5 text-xs text-slate-500">
                    สินค้านี้ไม่มีรายการพรีฟอร์ม/ชิ้นส่วนประกอบชั้นที่ 1 (เป็นการฉีดจากเม็ดพลาสติกโดยตรงในชั้นที่ 2)
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-xs text-left">
                      <thead className="kpac-yellow-th border-b border-slate-300 whitespace-nowrap">
                        <tr>
                          <th className="px-3 py-2">รหัส / รายการ</th>
                          <th className="px-3 py-2">บทบาท</th>
                          <th className="px-3 py-2 text-right">สัดส่วน/หน่วย</th>
                          <th className="px-3 py-2 text-right">ต้องใช้ (Req)</th>
                          <th className="px-3 py-2 text-right">คงเหลือจริง (รง.เก่า/ใหม่)</th>
                          <th className="px-3 py-2 text-right">ติดจอง (Reserved)</th>
                          <th className="px-3 py-2 text-right">พร้อมใช้สุทธิ (Net)</th>
                          <th className="px-3 py-2 text-right">ขาด (Shortage)</th>
                          <th className="px-3 py-2 text-center">สถานะ</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {bomResult.tier1Lines.map((line) => (
                          <tr key={line.key} className={line.status === 'ขาด' ? 'bg-red-50/40' : ''}>
                            <td className="px-3 py-2">
                              <div className="font-mono-num font-semibold text-slate-900">{line.itemCode}</div>
                              <div className="text-slate-600">{line.itemName}</div>
                            </td>
                            <td className="px-3 py-2 text-slate-600">{line.roleLabel}</td>
                            <td className="px-3 py-2 text-right font-mono-num tabular-nums">
                              {formatNum(line.perUnitFactor, 2)}
                            </td>
                            <td className="px-3 py-2 text-right font-mono-num tabular-nums font-bold text-slate-900">
                              {formatNum(line.requiredQty, 1)} {line.unit}
                            </td>
                            <td className="px-3 py-2 text-right font-mono-num tabular-nums">
                              <div className="font-medium text-slate-900">
                                {formatNum(line.selectedWarehouseOnHand, 1)}
                              </div>
                              {whFilter === 'ALL' && (
                                <div className="text-[10px] text-slate-500">
                                  เก่า {formatNum(line.onHandOld)} · ใหม่ {formatNum(line.onHandNew)}
                                </div>
                              )}
                            </td>
                            <td className="px-3 py-2 text-right font-mono-num tabular-nums text-amber-700">
                              {formatNum(line.selectedWarehouseReserved, 1)}
                            </td>
                            <td
                              className={`px-3 py-2 text-right font-mono-num tabular-nums font-semibold ${
                                line.selectedWarehouseNet < 0 ? 'text-red-700' : 'text-slate-900'
                              }`}
                            >
                              {formatNum(line.selectedWarehouseNet, 1)}
                            </td>
                            <td className="px-3 py-2 text-right font-mono-num tabular-nums font-bold text-red-700">
                              {line.shortageQty > 0 ? formatNum(line.shortageQty, 1) : '-'}
                            </td>
                            <td
                              className={`px-3 py-2 text-center font-bold ${
                                line.status === 'ขาด' ? 'text-red-700' : 'text-emerald-700'
                              }`}
                            >
                              {line.status}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>

              {/* Tier 2 Table */}
              <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
                <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between">
                  <h2 className="text-sm font-semibold text-slate-900">
                    ชั้นที่ 2 (Tier 2): เม็ดพลาสติก & แม่สี (คำนวณน้ำหนัก กก. จาก 06_สูตรเม็ด + เผื่อ {bomResult.scrapAllowancePct}%)
                  </h2>
                  <span className="text-xs font-mono-num text-slate-700 font-semibold">
                    น้ำหนักรวม {formatNum(bomResult.totalResinKg, 2)} กก.
                  </span>
                </div>
                {bomResult.tier2Lines.length === 0 ? (
                  <div className="p-5 text-xs text-slate-500">
                    ไม่สามารถคำนวณสูตรเม็ดได้ (กรุณาตรวจสอบค่าน้ำหนักต่อชิ้น weight_g หรือสูตรเม็ด 06_สูตรเม็ด)
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-xs text-left">
                      <thead className="kpac-yellow-th border-b border-slate-300 whitespace-nowrap">
                        <tr>
                          <th className="px-3 py-2">รหัส / วัตถุดิบ</th>
                          <th className="px-3 py-2">ประเภท</th>
                          <th className="px-3 py-2 text-right">สัดส่วน (%)</th>
                          <th className="px-3 py-2 text-right">ต้องใช้ (กก.)</th>
                          <th className="px-3 py-2 text-right">คงเหลือจริง (รง.เก่า/ใหม่)</th>
                          <th className="px-3 py-2 text-right">ติดจอง (Reserved)</th>
                          <th className="px-3 py-2 text-right">พร้อมใช้สุทธิ (Net)</th>
                          <th className="px-3 py-2 text-right">ขาด (กก.)</th>
                          <th className="px-3 py-2 text-center">สถานะ</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {bomResult.tier2Lines.map((line) => (
                          <tr key={line.key} className={line.status === 'ขาด' ? 'bg-red-50/40' : ''}>
                            <td className="px-3 py-2">
                              <div className="font-mono-num font-semibold text-slate-900">{line.itemCode}</div>
                              <div className="text-slate-600">{line.itemName}</div>
                              <div className="text-[10px] text-slate-400">{line.note}</div>
                            </td>
                            <td className="px-3 py-2 text-slate-600">{line.roleLabel}</td>
                            <td className="px-3 py-2 text-right font-mono-num tabular-nums">
                              {formatNum(line.perUnitFactor, 2)}%
                            </td>
                            <td className="px-3 py-2 text-right font-mono-num tabular-nums font-bold text-slate-900">
                              {formatNum(line.requiredQty, 2)} กก.
                            </td>
                            <td className="px-3 py-2 text-right font-mono-num tabular-nums">
                              <div className="font-medium text-slate-900">
                                {formatNum(line.selectedWarehouseOnHand, 2)}
                              </div>
                              {whFilter === 'ALL' && (
                                <div className="text-[10px] text-slate-500">
                                  เก่า {formatNum(line.onHandOld, 1)} · ใหม่ {formatNum(line.onHandNew, 1)}
                                </div>
                              )}
                            </td>
                            <td className="px-3 py-2 text-right font-mono-num tabular-nums text-amber-700">
                              {formatNum(line.selectedWarehouseReserved, 2)}
                            </td>
                            <td
                              className={`px-3 py-2 text-right font-mono-num tabular-nums font-semibold ${
                                line.selectedWarehouseNet < 0 ? 'text-red-700' : 'text-slate-900'
                              }`}
                            >
                              {formatNum(line.selectedWarehouseNet, 2)}
                            </td>
                            <td className="px-3 py-2 text-right font-mono-num tabular-nums font-bold text-red-700">
                              {line.shortageQty > 0 ? formatNum(line.shortageQty, 2) : '-'}
                            </td>
                            <td
                              className={`px-3 py-2 text-center font-bold ${
                                line.status === 'ขาด' ? 'text-red-700' : 'text-emerald-700'
                              }`}
                            >
                              {line.status}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>
            </div>
          )}
        </div>
      ) : (
        <div className="space-y-4">
          {/* MRP Summary Strip */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="bg-white border border-slate-200 rounded-lg p-4">
              <div className="text-xs text-slate-500">สั่งซื้อด่วน / เลยกำหนดเปิด PO</div>
              <div className="mt-1 text-2xl font-bold font-mono-num tabular-nums text-red-700">
                {formatNum(mrpSummary.overdue)}
              </div>
              <div className="text-[11px] text-slate-500">ต้องเปิด PO ทันทีวันนี้</div>
            </div>
            <div className="bg-white border border-slate-200 rounded-lg p-4">
              <div className="text-xs text-slate-500">ต้องเปิด PO ภายใน 3 วัน</div>
              <div className="mt-1 text-2xl font-bold font-mono-num tabular-nums text-amber-700">
                {formatNum(mrpSummary.urgent)}
              </div>
              <div className="text-[11px] text-slate-500">ใกล้ถึงจุดสั่งซื้อตาม Lead Time</div>
            </div>
            <div className="bg-white border border-slate-200 rounded-lg p-4">
              <div className="text-xs text-slate-500">ต้องวางแผนสั่งซื้อในรอบนี้</div>
              <div className="mt-1 text-2xl font-bold font-mono-num tabular-nums text-blue-800">
                {formatNum(mrpSummary.planned)}
              </div>
              <div className="text-[11px] text-slate-500">ภายใน {mrpHorizonDays} วันข้างหน้า</div>
            </div>
            <div className="bg-white border border-slate-200 rounded-lg p-4">
              <div className="text-xs text-slate-500">วัตถุดิบทั้งหมดที่ตรวจ</div>
              <div className="mt-1 text-2xl font-bold font-mono-num tabular-nums text-slate-900">
                {formatNum(mrpSummary.total)}
              </div>
              <div className="text-[11px] text-slate-500">แก้ Lead Time / MOQ ได้ทันทีในตาราง</div>
            </div>
          </div>

          {/* MRP Filters */}
          <div className="bg-white border border-slate-200 rounded-lg p-3.5 flex flex-wrap items-center justify-between gap-3 text-xs">
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-2.5" />
                <input
                  type="text"
                  value={mrpSearch}
                  onChange={(e) => setMrpSearch(e.target.value)}
                  placeholder="ค้นหารหัส/ชื่อวัตถุดิบ/ผู้จำหน่าย..."
                  className="pl-8 pr-3 py-1.5 border border-slate-300 rounded w-60"
                />
              </div>

              <select
                aria-label="กรองความเร่งด่วน MRP"
                value={mrpUrgencyFilter}
                onChange={(e) => setMrpUrgencyFilter(e.target.value as 'ALL' | 'ACTION')}
                className="px-2.5 py-1.5 border border-slate-300 rounded bg-white"
              >
                <option value="ALL">แสดงวัตถุดิบทั้งหมด ({mrpAlerts.length})</option>
                <option value="ACTION">เฉพาะที่ต้องเปิด PO ({mrpSummary.overdue + mrpSummary.urgent + mrpSummary.planned})</option>
              </select>
            </div>

            <div className="flex items-center gap-3">
              <label className="inline-flex items-center gap-1.5 text-slate-600">
                <span>วันที่เริ่มคำนวณ:</span>
                <input
                  type="date"
                  value={mrpStartDate}
                  onChange={(e) => setMrpStartDate(e.target.value)}
                  className="px-2 py-1 border border-slate-300 rounded font-mono-num"
                />
              </label>
              <label className="inline-flex items-center gap-1.5 text-slate-600">
                <span>ช่วงล่วงหน้า:</span>
                <select
                  value={mrpHorizonDays}
                  onChange={(e) => setMrpHorizonDays(Number(e.target.value))}
                  className="px-2 py-1 border border-slate-300 rounded bg-white font-mono-num"
                >
                  <option value={30}>30 วัน</option>
                  <option value={45}>45 วัน</option>
                  <option value={60}>60 วัน</option>
                </select>
              </label>
            </div>
          </div>

          {/* Purchase Requisition Alerts Table */}
          <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="overflow-x-auto max-h-[65vh]">
              <table className="w-full text-xs text-left">
                <thead className="kpac-yellow-th sticky top-0 border-b border-slate-300 whitespace-nowrap">
                  <tr>
                    <th className="px-3 py-2.5">รหัส / วัตถุดิบ</th>
                    <th className="px-3 py-2.5 text-right">คงเหลือจริง</th>
                    <th className="px-3 py-2.5 text-right">ความต้องการในแผน</th>
                    <th className="px-3 py-2.5 text-right">Lead Time (วัน)</th>
                    <th className="px-3 py-2.5 text-right">Buffer (วัน)</th>
                    <th className="px-3 py-2.5 text-right">MOQ</th>
                    <th className="px-3 py-2.5">วันที่ของหมด</th>
                    <th className="px-3 py-2.5">กำหนดต้องเปิด PO</th>
                    <th className="px-3 py-2.5 text-right">แนะนำสั่งซื้อ (PO Qty)</th>
                    <th className="px-3 py-2.5">ใบสั่งที่ใช้</th>
                    <th className="px-3 py-2.5">สถานะ MRP</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredMrpAlerts.length === 0 ? (
                    <tr>
                      <td colSpan={11} className="px-4 py-8 text-center text-slate-500">
                        <CheckCircle2 className="w-5 h-5 text-emerald-600 mx-auto mb-1" />
                        ไม่พบรายการแจ้งเตือนสั่งซื้อตามเงื่อนไขที่เลือก
                      </td>
                    </tr>
                  ) : (
                    filteredMrpAlerts.map((a) => {
                      const meta = URGENCY_META[a.urgency];
                      return (
                        <tr key={a.rawMaterial.id} className={`${meta.rowClass} hover:bg-slate-50`}>
                          <td className="px-3 py-2">
                            <div className="font-mono-num font-semibold text-slate-900">
                              {a.rawMaterial.code}
                            </div>
                            <div className="text-slate-700">{a.rawMaterial.name}</div>
                            <div className="text-[10px] text-slate-500">{a.rawMaterial.supplier || '-'}</div>
                          </td>
                          <td className="px-3 py-2 text-right font-mono-num tabular-nums">
                            <div>{formatNum(a.currentOnHand, 1)}</div>
                            <div className="text-[10px] text-slate-500">Min {formatNum(a.safetyStock)}</div>
                          </td>
                          <td className="px-3 py-2 text-right font-mono-num tabular-nums font-medium">
                            {formatNum(a.totalHorizonDemand, 1)} {a.rawMaterial.unit}
                          </td>
                          <td className="px-3 py-2 text-right">
                            <input
                              type="number"
                              min={0}
                              aria-label={`Lead Time ${a.rawMaterial.code}`}
                              defaultValue={a.leadTimeDays}
                              disabled={savingRmId === a.rawMaterial.id}
                              onBlur={(e) => {
                                const v = Number(e.target.value);
                                if (v !== a.leadTimeDays) {
                                  void handleSaveRmMrpField(a.rawMaterial.id, 'leadTimeDays', v);
                                }
                              }}
                              className="w-14 text-right px-1.5 py-0.5 border border-slate-300 rounded bg-white font-mono-num tabular-nums"
                            />
                          </td>
                          <td className="px-3 py-2 text-right">
                            <input
                              type="number"
                              min={0}
                              aria-label={`Safety Buffer ${a.rawMaterial.code}`}
                              defaultValue={a.safetyBufferDays}
                              disabled={savingRmId === a.rawMaterial.id}
                              onBlur={(e) => {
                                const v = Number(e.target.value);
                                if (v !== a.safetyBufferDays) {
                                  void handleSaveRmMrpField(a.rawMaterial.id, 'safetyBufferDays', v);
                                }
                              }}
                              className="w-12 text-right px-1.5 py-0.5 border border-slate-300 rounded bg-white font-mono-num tabular-nums"
                            />
                          </td>
                          <td className="px-3 py-2 text-right">
                            <input
                              type="number"
                              min={0}
                              aria-label={`MOQ ${a.rawMaterial.code}`}
                              defaultValue={a.moq}
                              disabled={savingRmId === a.rawMaterial.id}
                              onBlur={(e) => {
                                const v = Number(e.target.value);
                                if (v !== a.moq) {
                                  void handleSaveRmMrpField(a.rawMaterial.id, 'moq', v);
                                }
                              }}
                              className="w-16 text-right px-1.5 py-0.5 border border-slate-300 rounded bg-white font-mono-num tabular-nums"
                            />
                          </td>
                          <td className="px-3 py-2 font-mono-num whitespace-nowrap text-slate-700">
                            {a.materialStockOutDate ? formatThaiDate(a.materialStockOutDate) : '-'}
                          </td>
                          <td className={`px-3 py-2 font-mono-num whitespace-nowrap ${meta.textClass}`}>
                            {a.mustOrderDate ? formatThaiDate(a.mustOrderDate) : '-'}
                          </td>
                          <td className="px-3 py-2 text-right font-mono-num tabular-nums font-bold text-[#991B1B]">
                            {a.suggestedOrderQty > 0
                              ? `${formatNum(a.suggestedOrderQty, 1)} ${a.rawMaterial.unit}`
                              : '-'}
                          </td>
                          <td className="px-3 py-2 text-[11px] font-mono-num text-slate-600 max-w-[160px] truncate">
                            {a.drivingJobs.length > 0 ? a.drivingJobs.join(', ') : '-'}
                          </td>
                          <td className={`px-3 py-2 whitespace-nowrap ${meta.textClass}`}>{meta.label}</td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
