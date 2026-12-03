import React, { useMemo, useState } from 'react';
import {
  ArrowLeftRight,
  ArrowDownToLine,
  ArrowUpFromLine,
  Download,
  History,
  Search,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import type {
  Product,
  ProductType,
  RawMaterial,
  StockLedger,
  Warehouse,
} from '../types/erp';
import {
  computeDailyStockMatrix,
  computeUnifiedInventoryBalances,
  type InventoryBalanceItem,
  type StockMatrixRow,
} from '../domain/stock';
import {
  adjustStockEntry,
  recordWarehouseTransfer,
  updateRawMaterialMrpFields,
} from '../db/database';
import { formatThaiDate } from '../utils/thaiDate';
import { exportStockMatrixExcel } from '../utils/excelExport';
import { formatNum } from './ErpBadges';

interface StockViewProps {
  products: Product[];
  rawMaterials?: RawMaterial[];
  warehouses: Warehouse[];
  ledger: StockLedger[];
  onRefresh: () => Promise<void>;
}

type InventoryTab = 'RM_PREFORM' | 'FG' | 'MATRIX';
type WarehouseFilter = 'ALL' | 'wh-old' | 'wh-new';
type StockActionMode = 'IN' | 'OUT' | 'ADJUST' | 'TRANSFER';

export const StockView: React.FC<StockViewProps> = ({
  products,
  rawMaterials = [],
  warehouses,
  ledger,
  onRefresh,
}) => {
  const [activeTab, setActiveTab] = useState<InventoryTab>('RM_PREFORM');
  const [warehouseFilter, setWarehouseFilter] = useState<WarehouseFilter>('ALL');
  const [search, setSearch] = useState('');
  const [typeFilter, setTypeFilter] = useState<'ALL' | ProductType>('ALL');
  const [onlyAlert, setOnlyAlert] = useState(false);

  // Ledger inspection drawer
  const [ledgerItem, setLedgerItem] = useState<{
    id: string;
    code: string;
    name: string;
  } | null>(null);

  // Unified Stock Action Modal (IN / OUT / ADJUST / TRANSFER)
  const [actionModal, setActionModal] = useState<{
    mode: StockActionMode;
    item: InventoryBalanceItem;
  } | null>(null);
  const [actWhId, setActWhId] = useState('wh-new');
  const [actToWhId, setActToWhId] = useState('wh-old');
  const [actQty, setActQty] = useState('');
  const [actDate, setActDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [actReason, setActReason] = useState('');
  const [isSavingAction, setIsSavingAction] = useState(false);

  // Extract distinct movement dates (non-OPENING, non-RESERVE/RELEASE) sorted ascending
  const movementDates = useMemo(() => {
    const set = new Set<string>();
    for (const l of ledger) {
      if (l.txnType !== 'OPENING' && l.txnType !== 'RESERVE' && l.txnType !== 'RELEASE') {
        set.add(l.date);
      }
    }
    return Array.from(set).sort();
  }, [ledger]);

  const { items: unifiedItems } = useMemo(
    () =>
      computeUnifiedInventoryBalances({
        products,
        rawMaterials,
        warehouses,
        ledger,
      }),
    [products, rawMaterials, warehouses, ledger]
  );

  const matrixRows = useMemo(
    () => computeDailyStockMatrix(products, warehouses, ledger, movementDates),
    [products, warehouses, ledger, movementDates]
  );

  const filteredInventory = useMemo(() => {
    const q = search.trim().toLowerCase();
    return unifiedItems.filter((item) => {
      if (activeTab === 'RM_PREFORM' && item.inventoryGroup !== 'RM_PREFORM') return false;
      if (activeTab === 'FG' && item.inventoryGroup !== 'FG') return false;
      if (activeTab === 'FG' && typeFilter !== 'ALL' && item.productType !== typeFilter) return false;
      if (onlyAlert && !item.isNegative && !item.isLowStock) return false;
      if (!q) return true;
      return (
        item.code.toLowerCase().includes(q) ||
        item.name.toLowerCase().includes(q) ||
        item.category.toLowerCase().includes(q) ||
        item.supplier.toLowerCase().includes(q)
      );
    });
  }, [unifiedItems, activeTab, typeFilter, onlyAlert, search]);

  const inventoryTotals = useMemo(() => {
    let lowCount = 0;
    let reservedItems = 0;
    let totalOnHand = 0;
    let totalNet = 0;
    for (const item of filteredInventory) {
      const onHand =
        warehouseFilter === 'wh-old'
          ? item.oldFactoryOnHand
          : warehouseFilter === 'wh-new'
            ? item.newFactoryOnHand
            : item.totalOnHand;
      const reserved =
        warehouseFilter === 'wh-old'
          ? item.oldFactoryReserved
          : warehouseFilter === 'wh-new'
            ? item.newFactoryReserved
            : item.totalReserved;
      const net = onHand - reserved;
      totalOnHand += onHand;
      totalNet += net;
      if (reserved > 0) reservedItems++;
      if (item.isLowStock || net < 0) lowCount++;
    }
    return {
      count: filteredInventory.length,
      lowCount,
      reservedItems,
      totalOnHand,
      totalNet,
    };
  }, [filteredInventory, warehouseFilter]);

  const filteredMatrixRows = useMemo(() => {
    const q = search.trim().toLowerCase();
    return matrixRows.filter((r) => {
      if (typeFilter !== 'ALL' && r.product.type !== typeFilter) return false;
      if (onlyAlert && !r.isNegative && !r.isLowStock) return false;
      if (!q) return true;
      return (
        r.product.code.toLowerCase().includes(q) ||
        r.product.name.toLowerCase().includes(q) ||
        r.product.category.toLowerCase().includes(q) ||
        r.product.preformCode.toLowerCase().includes(q)
      );
    });
  }, [matrixRows, search, typeFilter, onlyAlert]);

  const groupedMatrixSections = useMemo(() => {
    const groups: { category: string; rows: StockMatrixRow[] }[] = [];
    const map = new Map<string, StockMatrixRow[]>();
    for (const r of filteredMatrixRows) {
      const cat = r.product.category || 'ทั่วไป';
      if (!map.has(cat)) {
        const arr: StockMatrixRow[] = [];
        map.set(cat, arr);
        groups.push({ category: cat, rows: arr });
      }
      map.get(cat)!.push(r);
    }
    return groups;
  }, [filteredMatrixRows]);

  const selectedItemLedger = useMemo(() => {
    if (!ledgerItem) return [];
    return ledger
      .filter(
        (l) =>
          l.productId === ledgerItem.id ||
          l.productCode.toUpperCase() === ledgerItem.code.toUpperCase()
      )
      .sort((a, b) => b.date.localeCompare(a.date) || b.createdAt.localeCompare(a.createdAt));
  }, [ledger, ledgerItem]);

  const openActionModal = (mode: StockActionMode, item: InventoryBalanceItem) => {
    setActionModal({ mode, item });
    setActWhId(warehouseFilter === 'wh-old' ? 'wh-old' : 'wh-new');
    setActToWhId(warehouseFilter === 'wh-old' ? 'wh-new' : 'wh-old');
    setActQty('');
    setActReason('');
  };

  const handleActionSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!actionModal || isSavingAction) return;
    const rawNum = Number(actQty);
    if (!Number.isFinite(rawNum) || rawNum === 0) return;

    setIsSavingAction(true);
    try {
      const { mode, item } = actionModal;
      if (mode === 'TRANSFER') {
        await recordWarehouseTransfer({
          item: { id: item.id, code: item.code, name: item.name, itemKind: item.itemKind },
          fromWarehouseId: actWhId,
          toWarehouseId: actToWhId,
          qty: Math.abs(rawNum),
          date: actDate,
          reason: actReason.trim() || 'โอนย้ายคลังสินค้าระหว่างโรงงาน',
        });
      } else {
        const signedQty =
          mode === 'IN'
            ? Math.abs(rawNum)
            : mode === 'OUT'
              ? -Math.abs(rawNum)
              : rawNum;
        await adjustStockEntry({
          product: { id: item.id, code: item.code, name: item.name },
          itemKind: item.itemKind,
          warehouseId: actWhId,
          deltaQty: signedQty,
          date: actDate,
          reason:
            actReason.trim() ||
            (mode === 'IN' ? 'รับเข้าคลัง' : mode === 'OUT' ? 'เบิกออกใช้งาน' : 'ปรับปรุงยอดสต๊อก'),
          txnType: mode === 'IN' ? 'PRODUCED' : mode === 'OUT' ? 'ISSUED' : 'ADJUST',
        });
      }
      setActionModal(null);
      await onRefresh();
    } finally {
      setIsSavingAction(false);
    }
  };

  const handleRmInlineUpdate = async (
    item: InventoryBalanceItem,
    patch: { leadTimeDays?: number; moq?: number; minStock?: number }
  ) => {
    if (item.itemKind !== 'RAW_MATERIAL' || !item.rawMaterialRef) return;
    await updateRawMaterialMrpFields(item.rawMaterialRef.id, patch);
    await onRefresh();
  };

  const metricForWarehouse = (item: InventoryBalanceItem) => {
    if (warehouseFilter === 'wh-old') {
      return {
        onHand: item.oldFactoryOnHand,
        reserved: item.oldFactoryReserved,
        net: item.oldFactoryNet,
      };
    }
    if (warehouseFilter === 'wh-new') {
      return {
        onHand: item.newFactoryOnHand,
        reserved: item.newFactoryReserved,
        net: item.newFactoryNet,
      };
    }
    return {
      onHand: item.totalOnHand,
      reserved: item.totalReserved,
      net: item.totalNetAvailable,
    };
  };

  const TXN_LABEL: Record<string, { label: string; cls: string }> = {
    OPENING: { label: 'ยอดยกมา', cls: 'text-slate-600' },
    PRODUCED: { label: 'รับเข้า/ผลิตได้', cls: 'text-emerald-700' },
    ISSUED: { label: 'เบิกออก/ตัดใช้', cls: 'text-rose-700' },
    ADJUST: { label: 'ปรับยอด', cls: 'text-amber-700' },
    TRANSFER: { label: 'โอนย้ายคลัง', cls: 'text-blue-700' },
    RESERVE: { label: 'จองใบสั่งผลิต', cls: 'text-indigo-700' },
    RELEASE: { label: 'คืนยอดจอง', cls: 'text-teal-700' },
  };

  return (
    <div className="space-y-4">
      {/* Header & Controls */}
      <div className="bg-white border border-slate-200 rounded-sm p-4 space-y-3">
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
          <div>
            <h1 className="text-base font-bold text-slate-900">
              คลังสินค้า RM/พรีฟอร์ม และ FG (แยกตามโรงงาน & ยอดจองอัตโนมัติ)
            </h1>
            <p className="text-xs text-slate-500">
              พร้อมใช้งานสุทธิ (Net Available) = คงเหลือจริง (On-Hand) − ติดจองใบสั่งผลิต (Reserved) · บันทึกทุกความเคลื่อนไหวลง stock_movements
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Segmented Inventory Group Switch */}
            <div className="inline-flex bg-slate-100 p-1 rounded-sm border border-slate-200">
              <button
                type="button"
                onClick={() => setActiveTab('RM_PREFORM')}
                className={`px-3 py-1.5 text-xs font-medium rounded-sm whitespace-nowrap cursor-pointer ${
                  activeTab === 'RM_PREFORM'
                    ? 'bg-[#991B1B] text-white'
                    : 'text-slate-700 hover:text-slate-900'
                }`}
              >
                คลังวัตถุดิบ/พรีฟอร์ม (RM & Preform)
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('FG')}
                className={`px-3 py-1.5 text-xs font-medium rounded-sm whitespace-nowrap cursor-pointer ${
                  activeTab === 'FG'
                    ? 'bg-[#991B1B] text-white'
                    : 'text-slate-700 hover:text-slate-900'
                }`}
              >
                คลังสินค้าสำเร็จรูป (FG)
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('MATRIX')}
                className={`px-3 py-1.5 text-xs font-medium rounded-sm whitespace-nowrap cursor-pointer ${
                  activeTab === 'MATRIX'
                    ? 'bg-[#991B1B] text-white'
                    : 'text-slate-700 hover:text-slate-900'
                }`}
              >
                ตารางสต๊อกรายวัน (Matrix)
              </button>
            </div>
          </div>
        </div>

        {/* Warehouse Filter & Action Bar */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100">
          <div className="flex flex-wrap items-center gap-2">
            {activeTab !== 'MATRIX' && (
              <div className="inline-flex bg-slate-100 p-1 rounded-sm border border-slate-200">
                {(
                  [
                    { id: 'ALL', label: 'ทั้งหมด' },
                    { id: 'wh-old', label: 'โรงเก่า' },
                    { id: 'wh-new', label: 'โรงใหม่' },
                  ] as { id: WarehouseFilter; label: string }[]
                ).map((wf) => (
                  <button
                    key={wf.id}
                    type="button"
                    onClick={() => setWarehouseFilter(wf.id)}
                    className={`px-2.5 py-1 text-xs font-medium rounded-sm whitespace-nowrap cursor-pointer ${
                      warehouseFilter === wf.id
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {wf.label}
                  </button>
                ))}
              </div>
            )}

            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-2" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="ค้นหารหัส / ชื่อ / หมวด / ผู้จำหน่าย..."
                className="pl-8 pr-3 py-1.5 text-xs border border-slate-300 rounded-sm w-56"
              />
            </div>

            {activeTab !== 'RM_PREFORM' && (
              <select
                aria-label="กรองประเภทสินค้า"
                value={typeFilter}
                onChange={(e) => setTypeFilter(e.target.value as 'ALL' | ProductType)}
                className="px-2.5 py-1.5 text-xs border border-slate-300 rounded-sm bg-white"
              >
                <option value="ALL">ทุกประเภท ({products.length})</option>
                <option value="PREFORM">พรีฟอร์ม (PREFORM)</option>
                <option value="BOTTLE">ขวด/กระปุก (BOTTLE)</option>
                <option value="CAP">ฝา (CAP)</option>
                <option value="CUP">แก้ว/ถ้วย (CUP)</option>
                <option value="SET">ชุดสินค้า (SET)</option>
                <option value="OTHER">อื่นๆ</option>
              </select>
            )}

            <label className="inline-flex items-center gap-1.5 text-xs text-slate-700 px-2.5 py-1.5 border border-slate-300 rounded-sm bg-white cursor-pointer">
              <input
                type="checkbox"
                checked={onlyAlert}
                onChange={(e) => setOnlyAlert(e.target.checked)}
              />
              เฉพาะติดลบ / ต่ำกว่า Safety Stock
            </label>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {activeTab !== 'MATRIX' && filteredInventory.length > 0 && (
              <>
                <button
                  type="button"
                  onClick={() => openActionModal('IN', filteredInventory[0])}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium bg-emerald-700 hover:bg-emerald-800 text-white rounded-sm whitespace-nowrap cursor-pointer"
                >
                  <ArrowDownToLine className="w-3.5 h-3.5" />
                  รับเข้า (Stock In)
                </button>
                <button
                  type="button"
                  onClick={() => openActionModal('OUT', filteredInventory[0])}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium bg-slate-800 hover:bg-slate-900 text-white rounded-sm whitespace-nowrap cursor-pointer"
                >
                  <ArrowUpFromLine className="w-3.5 h-3.5" />
                  เบิกออก/ปรับยอด
                </button>
                <button
                  type="button"
                  onClick={() => openActionModal('TRANSFER', filteredInventory[0])}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 rounded-sm whitespace-nowrap cursor-pointer"
                >
                  <ArrowLeftRight className="w-3.5 h-3.5" />
                  โอนย้ายคลัง
                </button>
              </>
            )}

            <button
              type="button"
              onClick={() => exportStockMatrixExcel(filteredMatrixRows, movementDates)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold bg-[#991B1B] hover:bg-red-900 text-white rounded-sm whitespace-nowrap cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              ส่งออก Excel ยอดสินค้า
            </button>
          </div>
        </div>
      </div>

      {/* Summary Strip */}
      {activeTab !== 'MATRIX' && (
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          <div className="bg-white border border-slate-200 rounded-sm p-3">
            <div className="text-[11px] text-slate-500">รายการที่แสดง</div>
            <div className="text-lg font-bold font-mono-num text-slate-900 mt-0.5">
              {formatNum(inventoryTotals.count)} รายการ
            </div>
          </div>
          <div className="bg-white border border-slate-200 rounded-sm p-3">
            <div className="text-[11px] text-slate-500">
              คงเหลือจริงรวม ({warehouseFilter === 'wh-old' ? 'โรงเก่า' : warehouseFilter === 'wh-new' ? 'โรงใหม่' : 'ทุกคลัง'})
            </div>
            <div className="text-lg font-bold font-mono-num text-slate-900 mt-0.5">
              {formatNum(inventoryTotals.totalOnHand, activeTab === 'RM_PREFORM' ? 1 : 0)}
            </div>
          </div>
          <div className="bg-white border border-slate-200 rounded-sm p-3">
            <div className="text-[11px] text-slate-500">ติดจองใบสั่งผลิต</div>
            <div className="text-lg font-bold font-mono-num text-indigo-700 mt-0.5">
              {formatNum(inventoryTotals.reservedItems)} รายการ
            </div>
          </div>
          <div className="bg-white border border-slate-200 rounded-sm p-3">
            <div className="text-[11px] text-slate-500">ต่ำกว่า Safety Stock / ติดลบ</div>
            <div
              className={`text-lg font-bold font-mono-num mt-0.5 ${
                inventoryTotals.lowCount > 0 ? 'text-red-700' : 'text-emerald-700'
              }`}
            >
              {formatNum(inventoryTotals.lowCount)} รายการ
            </div>
          </div>
        </div>
      )}

      {/* RM & Preform OR FG Unified Inventory Table */}
      {activeTab !== 'MATRIX' ? (
        <div className="bg-white border border-slate-200 rounded-sm overflow-hidden">
          <div className="overflow-x-auto max-h-[68vh]">
            <table className="w-full text-xs text-left border-collapse">
              <thead className="kpac-yellow-th sticky top-0 z-20 border-b border-slate-300 whitespace-nowrap">
                <tr>
                  <th className="px-2.5 py-2 border-r border-slate-300">รหัส</th>
                  <th className="px-2.5 py-2 border-r border-slate-300">ชื่อรายการ / หมวด</th>
                  <th className="px-2.5 py-2 border-r border-slate-300">หน่วย</th>
                  {warehouseFilter === 'ALL' && (
                    <>
                      <th className="px-2.5 py-2 border-r border-slate-300 text-right">โรงเก่า</th>
                      <th className="px-2.5 py-2 border-r border-slate-300 text-right">โรงใหม่</th>
                    </>
                  )}
                  <th className="px-2.5 py-2 border-r border-slate-300 text-right font-bold">
                    คงเหลือจริง (On-Hand)
                  </th>
                  <th className="px-2.5 py-2 border-r border-slate-300 text-right">
                    ติดจอง (Reserved)
                  </th>
                  <th className="px-2.5 py-2 border-r border-slate-300 text-right font-bold">
                    พร้อมใช้งานสุทธิ (Net)
                  </th>
                  <th className="px-2.5 py-2 border-r border-slate-300 text-right">
                    จุดสั่งซื้อขั้นต่ำ (Safety Stock)
                  </th>
                  {activeTab === 'RM_PREFORM' && (
                    <>
                      <th className="px-2.5 py-2 border-r border-slate-300 text-right">
                        Lead Time (วัน)
                      </th>
                      <th className="px-2.5 py-2 border-r border-slate-300 text-right">MOQ</th>
                    </>
                  )}
                  <th className="px-2.5 py-2 border-r border-slate-300">สถานะ</th>
                  <th className="px-2.5 py-2 text-right">ดำเนินการ</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {filteredInventory.length === 0 ? (
                  <tr>
                    <td colSpan={13} className="p-8 text-center text-slate-500">
                      ไม่พบรายการสต๊อกในกลุ่มนี้
                    </td>
                  </tr>
                ) : (
                  filteredInventory.map((item) => {
                    const m = metricForWarehouse(item);
                    const dec = item.itemKind === 'RAW_MATERIAL' ? 1 : 0;
                    const isCritical = m.net < 0 || (item.minStock > 0 && m.net < item.minStock);

                    return (
                      <tr
                        key={`${item.itemKind}-${item.id}`}
                        className={`${
                          m.net < 0
                            ? 'bg-red-50/70'
                            : item.minStock > 0 && m.net < item.minStock
                              ? 'bg-amber-50/60'
                              : 'bg-white'
                        } hover:bg-slate-50`}
                      >
                        <td className="px-2.5 py-2 font-mono-num font-semibold border-r border-slate-200 whitespace-nowrap">
                          {item.code}
                        </td>
                        <td className="px-2.5 py-2 border-r border-slate-200 min-w-[200px]">
                          <div className="font-medium text-slate-900">{item.name}</div>
                          <div className="text-[11px] text-slate-500">
                            {item.category}
                            {item.itemKind === 'RAW_MATERIAL' && item.supplier !== '-'
                              ? ` · ${item.supplier}`
                              : ''}
                          </div>
                        </td>
                        <td className="px-2.5 py-2 border-r border-slate-200 whitespace-nowrap">
                          {item.unit}
                        </td>
                        {warehouseFilter === 'ALL' && (
                          <>
                            <td className="px-2.5 py-2 border-r border-slate-200 text-right font-mono-num">
                              {formatNum(item.oldFactoryOnHand, dec)}
                            </td>
                            <td className="px-2.5 py-2 border-r border-slate-200 text-right font-mono-num">
                              {formatNum(item.newFactoryOnHand, dec)}
                            </td>
                          </>
                        )}
                        <td className="px-2.5 py-2 border-r border-slate-200 text-right font-mono-num font-semibold text-slate-900">
                          <button
                            type="button"
                            onClick={() =>
                              setLedgerItem({ id: item.id, code: item.code, name: item.name })
                            }
                            className="hover:underline cursor-pointer"
                          >
                            {formatNum(m.onHand, dec)}
                          </button>
                        </td>
                        <td className="px-2.5 py-2 border-r border-slate-200 text-right font-mono-num text-indigo-700 font-medium">
                          {m.reserved > 0 ? formatNum(m.reserved, dec) : '-'}
                        </td>
                        <td
                          className={`px-2.5 py-2 border-r border-slate-200 text-right font-mono-num font-bold ${
                            m.net < 0
                              ? 'text-red-700'
                              : isCritical
                                ? 'text-amber-700'
                                : 'text-emerald-700'
                          }`}
                        >
                          {formatNum(m.net, dec)}
                        </td>
                        <td className="px-2.5 py-2 border-r border-slate-200 text-right font-mono-num text-slate-600">
                          {item.itemKind === 'RAW_MATERIAL' ? (
                            <input
                              type="number"
                              min={0}
                              aria-label={`Safety Stock ${item.code}`}
                              defaultValue={item.minStock}
                              onBlur={(e) => {
                                const v = Number(e.target.value);
                                if (Number.isFinite(v) && v >= 0 && v !== item.minStock) {
                                  void handleRmInlineUpdate(item, { minStock: v });
                                }
                              }}
                              className="w-20 text-right px-1.5 py-0.5 border border-slate-200 rounded-sm bg-white font-mono-num"
                            />
                          ) : (
                            formatNum(item.minStock)
                          )}
                        </td>

                        {activeTab === 'RM_PREFORM' && (
                          <>
                            <td className="px-2.5 py-2 border-r border-slate-200 text-right font-mono-num">
                              {item.itemKind === 'RAW_MATERIAL' ? (
                                <input
                                  type="number"
                                  min={0}
                                  aria-label={`Lead Time ${item.code}`}
                                  defaultValue={item.leadTimeDays}
                                  onBlur={(e) => {
                                    const v = Number(e.target.value);
                                    if (Number.isFinite(v) && v >= 0 && v !== item.leadTimeDays) {
                                      void handleRmInlineUpdate(item, { leadTimeDays: v });
                                    }
                                  }}
                                  className="w-16 text-right px-1.5 py-0.5 border border-slate-200 rounded-sm bg-white font-mono-num"
                                />
                              ) : (
                                '-'
                              )}
                            </td>
                            <td className="px-2.5 py-2 border-r border-slate-200 text-right font-mono-num">
                              {item.itemKind === 'RAW_MATERIAL' ? (
                                <input
                                  type="number"
                                  min={0}
                                  aria-label={`MOQ ${item.code}`}
                                  defaultValue={item.moq}
                                  onBlur={(e) => {
                                    const v = Number(e.target.value);
                                    if (Number.isFinite(v) && v >= 0 && v !== item.moq) {
                                      void handleRmInlineUpdate(item, { moq: v });
                                    }
                                  }}
                                  className="w-20 text-right px-1.5 py-0.5 border border-slate-200 rounded-sm bg-white font-mono-num"
                                />
                              ) : (
                                '-'
                              )}
                            </td>
                          </>
                        )}

                        <td className="px-2.5 py-2 border-r border-slate-200 whitespace-nowrap">
                          {m.net < 0 ? (
                            <span className="text-red-700 font-semibold">สต๊อกสุทธิติดลบ</span>
                          ) : item.minStock > 0 && m.net < item.minStock ? (
                            <span className="text-amber-700 font-semibold">ต่ำกว่า Safety Stock</span>
                          ) : (
                            <span className="text-emerald-700 font-medium">ปกติ</span>
                          )}
                        </td>

                        <td className="px-2.5 py-2 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() =>
                                setLedgerItem({ id: item.id, code: item.code, name: item.name })
                              }
                              title="ดูสมุดบัญชีสต๊อก (Ledger)"
                              className="p-1 text-slate-600 hover:text-slate-900 cursor-pointer"
                            >
                              <History className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => openActionModal('IN', item)}
                              className="px-2 py-0.5 text-[11px] bg-emerald-50 border border-emerald-300 text-emerald-800 rounded-sm hover:bg-emerald-100 cursor-pointer"
                            >
                              +รับเข้า
                            </button>
                            <button
                              type="button"
                              onClick={() => openActionModal('ADJUST', item)}
                              className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] border border-slate-300 rounded-sm hover:bg-slate-100 cursor-pointer"
                            >
                              <SlidersHorizontal className="w-3 h-3" />
                              ปรับ/เบิก
                            </button>
                            <button
                              type="button"
                              onClick={() => openActionModal('TRANSFER', item)}
                              className="px-2 py-0.5 text-[11px] border border-slate-300 rounded-sm hover:bg-slate-100 cursor-pointer"
                            >
                              โอนคลัง
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      ) : (
        /* File D Style Matrix Table */
        <div className="bg-white border border-slate-200 rounded-sm overflow-hidden">
          <div className="overflow-x-auto max-h-[70vh]">
            <table className="w-full text-xs text-left border-collapse">
              <thead className="kpac-yellow-th sticky top-0 z-20 border-b border-slate-300">
                <tr>
                  <th className="px-2 py-2 border-r border-slate-300 sticky left-0 kpac-yellow-th z-30 min-w-[96px]">
                    รหัสสินค้า
                  </th>
                  <th className="px-2 py-2 border-r border-slate-300 sticky left-[96px] kpac-yellow-th z-30 min-w-[180px]">
                    ชื่อสินค้า
                  </th>
                  <th className="px-2 py-2 border-r border-slate-300">พรีฟอร์ม</th>
                  <th className="px-2 py-2 border-r border-slate-300">ใช้คู่กับ</th>
                  <th className="px-2 py-2 border-r border-slate-300">หน่วย</th>
                  <th className="px-2 py-2 border-r border-slate-300 text-right">ยอดยกมา</th>
                  <th className="px-2 py-2 border-r border-slate-300 text-right">โรงเก่า</th>
                  <th className="px-2 py-2 border-r border-slate-300 text-right">โรงใหม่</th>
                  <th className="px-2 py-2 border-r border-slate-300 text-right font-bold">
                    คงเหลือรวม
                  </th>
                  {movementDates.map((d) => (
                    <React.Fragment key={d}>
                      <th className="px-2 py-2 border-r border-slate-300 text-right bg-emerald-50 whitespace-nowrap">
                        {formatThaiDate(d)} ผลิต
                      </th>
                      <th className="px-2 py-2 border-r border-slate-300 text-right bg-slate-100">
                        CT
                      </th>
                      <th className="px-2 py-2 border-r border-slate-300 text-right bg-rose-50">
                        ออก
                      </th>
                      <th className="px-2 py-2 border-r border-slate-300 text-right font-bold">
                        คงเหลือ
                      </th>
                    </React.Fragment>
                  ))}
                  <th className="px-2 py-2 text-right">จัดการ</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {groupedMatrixSections.length === 0 ? (
                  <tr>
                    <td
                      colSpan={10 + movementDates.length * 4}
                      className="p-8 text-center text-slate-500"
                    >
                      ไม่พบรายการสินค้าที่ตรงกับเงื่อนไข
                    </td>
                  </tr>
                ) : (
                  groupedMatrixSections.map((group) => (
                    <React.Fragment key={group.category}>
                      <tr className="bg-slate-100 border-y border-slate-200">
                        <td
                          colSpan={10 + movementDates.length * 4}
                          className="px-3 py-1.5 text-[11px] font-bold text-slate-700"
                        >
                          หมวด: {group.category} ({group.rows.length} รายการ)
                        </td>
                      </tr>
                      {group.rows.map((row) => {
                        const balItem = unifiedItems.find(
                          (it) => it.itemKind === 'PRODUCT' && it.id === row.product.id
                        );
                        return (
                          <tr
                            key={row.product.id}
                            className={`${
                              row.isNegative
                                ? 'bg-red-50'
                                : row.isLowStock
                                  ? 'bg-amber-50'
                                  : 'bg-white'
                            } hover:bg-slate-50`}
                          >
                            <td className="px-2 py-1.5 font-mono-num font-semibold border-r border-slate-200 sticky left-0 bg-inherit z-10 whitespace-nowrap">
                              {row.product.code}
                            </td>
                            <td
                              className="px-2 py-1.5 border-r border-slate-200 sticky left-[96px] bg-inherit z-10 max-w-[200px] truncate"
                              title={row.product.name}
                            >
                              {row.product.name}
                            </td>
                            <td className="px-2 py-1.5 border-r border-slate-200 font-mono-num whitespace-nowrap">
                              {row.product.preformCode || '-'}
                            </td>
                            <td className="px-2 py-1.5 border-r border-slate-200 whitespace-nowrap">
                              {row.product.pairedWith || '-'}
                            </td>
                            <td className="px-2 py-1.5 border-r border-slate-200">
                              {row.product.unit}
                            </td>
                            <td className="px-2 py-1.5 border-r border-slate-200 text-right font-mono-num text-slate-500">
                              {formatNum(row.openingTotal)}
                            </td>
                            <td
                              className={`px-2.5 py-2 border-r border-slate-200 text-right font-mono-num ${
                                row.oldFactoryQty < 0 ? 'text-red-700 font-semibold' : ''
                              }`}
                            >
                              <button
                                type="button"
                                onClick={() =>
                                  setLedgerItem({
                                    id: row.product.id,
                                    code: row.product.code,
                                    name: row.product.name,
                                  })
                                }
                                className="hover:underline cursor-pointer"
                              >
                                {formatNum(row.oldFactoryQty)}
                              </button>
                            </td>
                            <td
                              className={`px-2.5 py-2 border-r border-slate-200 text-right font-mono-num ${
                                row.newFactoryQty < 0 ? 'text-red-700 font-semibold' : ''
                              }`}
                            >
                              <button
                                type="button"
                                onClick={() =>
                                  setLedgerItem({
                                    id: row.product.id,
                                    code: row.product.code,
                                    name: row.product.name,
                                  })
                                }
                                className="hover:underline cursor-pointer"
                              >
                                {formatNum(row.newFactoryQty)}
                              </button>
                            </td>
                            <td
                              className={`px-2.5 py-2 border-r border-slate-200 text-right font-mono-num font-bold ${
                                row.isNegative
                                  ? 'text-red-700'
                                  : row.isLowStock
                                    ? 'text-amber-700'
                                    : 'text-slate-900'
                              }`}
                            >
                              <button
                                type="button"
                                onClick={() =>
                                  setLedgerItem({
                                    id: row.product.id,
                                    code: row.product.code,
                                    name: row.product.name,
                                  })
                                }
                                className="hover:underline cursor-pointer"
                              >
                                {formatNum(row.totalQty)}
                              </button>
                            </td>

                            {movementDates.map((d) => {
                              const cell = row.daily[d];
                              return (
                                <React.Fragment key={d}>
                                  <td className="px-2 py-2 border-r border-slate-200 text-right font-mono-num text-emerald-700">
                                    {cell?.produced ? formatNum(cell.produced) : '-'}
                                  </td>
                                  <td className="px-2 py-2 border-r border-slate-200 text-right font-mono-num text-slate-500">
                                    {cell?.ctAvg ?? '-'}
                                  </td>
                                  <td className="px-2 py-2 border-r border-slate-200 text-right font-mono-num text-rose-700">
                                    {cell?.issued ? formatNum(cell.issued) : '-'}
                                  </td>
                                  <td
                                    className={`px-2 py-2 border-r border-slate-200 text-right font-mono-num font-semibold ${
                                      (cell?.endingBalance ?? 0) < 0
                                        ? 'text-red-700'
                                        : 'text-slate-800'
                                    }`}
                                  >
                                    {formatNum(cell?.endingBalance ?? 0)}
                                  </td>
                                </React.Fragment>
                              );
                            })}

                            <td className="px-2.5 py-2 text-right whitespace-nowrap">
                              <div className="inline-flex items-center gap-1">
                                <button
                                  type="button"
                                  onClick={() =>
                                    setLedgerItem({
                                      id: row.product.id,
                                      code: row.product.code,
                                      name: row.product.name,
                                    })
                                  }
                                  title="ดูสมุดบัญชีสต๊อก (Ledger)"
                                  className="p-1 text-slate-600 hover:text-slate-900 cursor-pointer"
                                >
                                  <History className="w-3.5 h-3.5" />
                                </button>
                                {balItem && (
                                  <button
                                    type="button"
                                    onClick={() => openActionModal('ADJUST', balItem)}
                                    className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] border border-slate-300 rounded-sm hover:bg-slate-100 cursor-pointer"
                                  >
                                    <SlidersHorizontal className="w-3 h-3" />
                                    ปรับยอด
                                  </button>
                                )}
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </React.Fragment>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Stock Ledger Drawer */}
      {ledgerItem && (
        <div className="fixed inset-0 bg-slate-900/40 z-50 flex justify-end">
          <div className="bg-white w-full max-w-2xl h-full flex flex-col shadow-2xl border-l border-slate-200">
            <div className="px-5 py-4 border-b border-slate-200 flex items-start justify-between gap-3">
              <div>
                <div className="text-xs font-mono-num text-slate-500">
                  สมุดบัญชีสต๊อก (Stock Ledger) · {ledgerItem.code}
                </div>
                <h2 className="text-base font-bold text-slate-900">{ledgerItem.name}</h2>
              </div>
              <button
                type="button"
                aria-label="ปิดหน้าต่างสมุดบัญชีสต๊อก"
                onClick={() => setLedgerItem(null)}
                className="p-1.5 text-slate-500 hover:text-slate-900 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-5">
              {selectedItemLedger.length === 0 ? (
                <div className="text-sm text-slate-500">ยังไม่มีรายการเคลื่อนไหวสต๊อก</div>
              ) : (
                <table className="w-full text-xs text-left">
                  <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                    <tr>
                      <th className="px-3 py-2">วันที่</th>
                      <th className="px-3 py-2">ประเภท</th>
                      <th className="px-3 py-2">เลขที่เอกสาร</th>
                      <th className="px-3 py-2">คลัง</th>
                      <th className="px-3 py-2 text-right">จำนวน (+/-)</th>
                      <th className="px-3 py-2">หมายเหตุ / Job</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {selectedItemLedger.map((e) => {
                      const wh = warehouses.find((w) => w.id === e.warehouseId);
                      const meta = TXN_LABEL[e.txnType] ?? {
                        label: e.txnType,
                        cls: 'text-slate-700',
                      };
                      return (
                        <tr key={e.id}>
                          <td className="px-3 py-2 font-mono-num">{formatThaiDate(e.date)}</td>
                          <td className={`px-3 py-2 font-semibold ${meta.cls}`}>{meta.label}</td>
                          <td className="px-3 py-2 font-mono-num">{e.refDocNo}</td>
                          <td className="px-3 py-2">{wh?.code ?? e.warehouseId}</td>
                          <td
                            className={`px-3 py-2 text-right font-mono-num font-semibold ${
                              e.qty < 0 ? 'text-red-700' : 'text-emerald-700'
                            }`}
                          >
                            {e.qty > 0 ? `+${formatNum(e.qty, 2)}` : formatNum(e.qty, 2)}
                          </td>
                          <td className="px-3 py-2 text-slate-600">
                            {e.remark || '-'} {e.refJobNo ? `(${e.refJobNo})` : ''}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Stock Action Modal (IN / OUT / ADJUST / TRANSFER) */}
      {actionModal && (
        <div className="fixed inset-0 bg-slate-900/40 z-50 flex items-center justify-center p-4">
          <form
            onSubmit={handleActionSubmit}
            className="bg-white border border-slate-200 rounded-sm max-w-md w-full p-5 space-y-4 shadow-xl"
          >
            <div className="flex items-center justify-between border-b border-slate-200 pb-2.5">
              <h2 className="text-base font-bold text-slate-900">
                {actionModal.mode === 'IN' && 'รับเข้าคลัง (Stock In)'}
                {actionModal.mode === 'OUT' && 'เบิกออกใช้งาน (Stock Out)'}
                {actionModal.mode === 'ADJUST' && 'ปรับยอดสต๊อก (Adjust)'}
                {actionModal.mode === 'TRANSFER' && 'โอนย้ายคลัง (โรงเก่า ↔ โรงใหม่)'}
              </h2>
              <button
                type="button"
                onClick={() => setActionModal(null)}
                className="text-slate-400 hover:text-slate-700"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="text-xs">
              <label htmlFor="act-item" className="block font-medium text-slate-700 mb-1">
                เลือกรายการสินค้า / วัตถุดิบ
              </label>
              <select
                id="act-item"
                value={`${actionModal.item.itemKind}||${actionModal.item.id}`}
                onChange={(e) => {
                  const [kind, id] = e.target.value.split('||');
                  const found = unifiedItems.find((x) => x.itemKind === kind && x.id === id);
                  if (found) setActionModal({ ...actionModal, item: found });
                }}
                className="w-full px-2.5 py-2 border border-slate-300 rounded-sm bg-white"
              >
                {unifiedItems.map((it) => (
                  <option key={`${it.itemKind}-${it.id}`} value={`${it.itemKind}||${it.id}`}>
                    {it.code} · {it.name} (คงเหลือ {formatNum(it.totalOnHand, 1)} {it.unit})
                  </option>
                ))}
              </select>
            </div>

            <div className="grid grid-cols-2 gap-3 text-xs">
              <div>
                <label htmlFor="act-wh" className="block font-medium text-slate-700 mb-1">
                  {actionModal.mode === 'TRANSFER' ? 'คลังต้นทาง (โอนออก)' : 'คลังสินค้า'}
                </label>
                <select
                  id="act-wh"
                  value={actWhId}
                  onChange={(e) => setActWhId(e.target.value)}
                  className="w-full px-2.5 py-2 border border-slate-300 rounded-sm"
                >
                  {warehouses.map((w) => (
                    <option key={w.id} value={w.id}>
                      {w.code} ({w.name})
                    </option>
                  ))}
                </select>
              </div>

              {actionModal.mode === 'TRANSFER' ? (
                <div>
                  <label htmlFor="act-to-wh" className="block font-medium text-slate-700 mb-1">
                    คลังปลายทาง (รับเข้า)
                  </label>
                  <select
                    id="act-to-wh"
                    value={actToWhId}
                    onChange={(e) => setActToWhId(e.target.value)}
                    className="w-full px-2.5 py-2 border border-slate-300 rounded-sm"
                  >
                    {warehouses.map((w) => (
                      <option key={w.id} value={w.id}>
                        {w.code} ({w.name})
                      </option>
                    ))}
                  </select>
                </div>
              ) : (
                <div>
                  <label htmlFor="act-date" className="block font-medium text-slate-700 mb-1">
                    วันที่เอกสาร
                  </label>
                  <input
                    id="act-date"
                    type="date"
                    required
                    value={actDate}
                    onChange={(e) => setActDate(e.target.value)}
                    className="w-full px-2.5 py-2 border border-slate-300 rounded-sm font-mono-num"
                  />
                </div>
              )}
            </div>

            {actionModal.mode === 'TRANSFER' && (
              <div className="text-xs">
                <label htmlFor="act-trf-date" className="block font-medium text-slate-700 mb-1">
                  วันที่โอนย้าย
                </label>
                <input
                  id="act-trf-date"
                  type="date"
                  required
                  value={actDate}
                  onChange={(e) => setActDate(e.target.value)}
                  className="w-full px-2.5 py-2 border border-slate-300 rounded-sm font-mono-num"
                />
              </div>
            )}

            <div className="text-xs">
              <label htmlFor="act-qty" className="block font-medium text-slate-700 mb-1">
                {actionModal.mode === 'ADJUST'
                  ? `จำนวนที่ปรับ (+ เพิ่ม, − ลด) (${actionModal.item.unit}) *`
                  : `จำนวน (${actionModal.item.unit}) *`}
              </label>
              <input
                id="act-qty"
                type="number"
                step="any"
                min={actionModal.mode === 'ADJUST' ? undefined : 0.01}
                required
                value={actQty}
                onChange={(e) => setActQty(e.target.value)}
                placeholder="เช่น 1000"
                className="w-full px-3 py-2 border border-slate-300 rounded-sm font-mono-num"
              />
            </div>

            <div className="text-xs">
              <label htmlFor="act-reason" className="block font-medium text-slate-700 mb-1">
                หมายเหตุ / เลขที่เอกสารอ้างอิง *
              </label>
              <input
                id="act-reason"
                type="text"
                required
                value={actReason}
                onChange={(e) => setActReason(e.target.value)}
                placeholder="เช่น PO6912-014 / เบิกเติมหน้าเครื่อง / โอนระหว่างโรงงาน"
                className="w-full px-3 py-2 border border-slate-300 rounded-sm"
              />
            </div>

            <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
              <button
                type="button"
                onClick={() => setActionModal(null)}
                className="px-3.5 py-2 text-xs border border-slate-300 rounded-sm hover:bg-slate-50 cursor-pointer"
              >
                ยกเลิก
              </button>
              <button
                type="submit"
                disabled={isSavingAction}
                className="px-4 py-2 text-xs font-semibold bg-[#991B1B] hover:bg-red-900 text-white rounded-sm disabled:opacity-50 cursor-pointer"
              >
                {isSavingAction ? 'กำลังบันทึก...' : 'บันทึกรายการสต๊อก'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
