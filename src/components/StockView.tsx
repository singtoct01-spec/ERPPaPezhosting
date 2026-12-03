import React, { useMemo, useState } from 'react';
import { Download, History, Search, SlidersHorizontal, X } from 'lucide-react';
import type { Product, ProductType, StockLedger, Warehouse } from '../types/erp';
import { computeDailyStockMatrix, type StockMatrixRow } from '../domain/stock';
import { adjustStockEntry } from '../db/database';
import { formatThaiDate } from '../utils/thaiDate';
import { exportStockMatrixExcel } from '../utils/excelExport';
import { formatNum } from './ErpBadges';

interface StockViewProps {
  products: Product[];
  warehouses: Warehouse[];
  ledger: StockLedger[];
  onRefresh: () => Promise<void>;
}

export const StockView: React.FC<StockViewProps> = ({
  products,
  warehouses,
  ledger,
  onRefresh,
}) => {
  const [search, setSearch] = useState('');
  const [typeFilter, setTypeFilter] = useState<'ALL' | ProductType>('ALL');
  const [onlyAlert, setOnlyAlert] = useState(false);

  // Ledger inspection drawer
  const [ledgerProduct, setLedgerProduct] = useState<Product | null>(null);

  // Manual Adjust modal
  const [adjustProduct, setAdjustProduct] = useState<Product | null>(null);
  const [adjustWhId, setAdjustWhId] = useState('wh-new');
  const [adjustDelta, setAdjustDelta] = useState('');
  const [adjustDate, setAdjustDate] = useState('2026-12-01');
  const [adjustReason, setAdjustReason] = useState('');

  // Extract distinct movement dates (non-OPENING) sorted ascending
  const movementDates = useMemo(() => {
    const set = new Set<string>();
    for (const l of ledger) {
      if (l.txnType !== 'OPENING') set.add(l.date);
    }
    return Array.from(set).sort();
  }, [ledger]);

  const matrixRows = useMemo(
    () => computeDailyStockMatrix(products, warehouses, ledger, movementDates),
    [products, warehouses, ledger, movementDates]
  );

  const filteredRows = useMemo(() => {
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

  // Group rows by category in display order
  const groupedSections = useMemo(() => {
    const groups: { category: string; rows: StockMatrixRow[] }[] = [];
    const map = new Map<string, StockMatrixRow[]>();
    for (const r of filteredRows) {
      const cat = r.product.category || 'ทั่วไป';
      if (!map.has(cat)) {
        const arr: StockMatrixRow[] = [];
        map.set(cat, arr);
        groups.push({ category: cat, rows: arr });
      }
      map.get(cat)!.push(r);
    }
    return groups;
  }, [filteredRows]);

  const selectedProductLedger = useMemo(() => {
    if (!ledgerProduct) return [];
    return ledger
      .filter((l) => l.productId === ledgerProduct.id)
      .sort((a, b) => b.date.localeCompare(a.date) || b.createdAt.localeCompare(a.createdAt));
  }, [ledger, ledgerProduct]);

  const handleAdjustSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!adjustProduct) return;
    const delta = Number(adjustDelta);
    if (!Number.isFinite(delta) || delta === 0 || !adjustReason.trim()) return;
    await adjustStockEntry({
      product: adjustProduct,
      warehouseId: adjustWhId,
      deltaQty: delta,
      date: adjustDate,
      reason: adjustReason.trim(),
    });
    setAdjustProduct(null);
    setAdjustDelta('');
    setAdjustReason('');
    await onRefresh();
  };

  return (
    <div className="space-y-4">
      <div className="bg-white border border-slate-200 rounded-lg p-4 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
        <div>
          <h1 className="text-base font-bold text-slate-900">
            สต๊อกสินค้า (คำนวณจากสมุดบัญชีสต๊อกแบบ Real-time)
          </h1>
          <p className="text-xs text-slate-500">
            ยอดคงเหลือ = ยอดยกมา + รับผลิตเสร็จ − เบิกใช้ + ปรับยอด · คลิกที่ตัวเลขเพื่อดูประวัติเอกสาร (Ledger)
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-2.5" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="ค้นหารหัส / ชื่อ / พรีฟอร์ม..."
              className="pl-8 pr-3 py-1.5 text-xs border border-slate-300 rounded-md w-56"
            />
          </div>

          <select
            aria-label="กรองประเภทสินค้า"
            value={typeFilter}
            onChange={(e) => setTypeFilter(e.target.value as 'ALL' | ProductType)}
            className="px-2.5 py-1.5 text-xs border border-slate-300 rounded-md bg-white"
          >
            <option value="ALL">ทุกประเภท ({products.length})</option>
            <option value="PREFORM">พรีฟอร์ม (PREFORM)</option>
            <option value="BOTTLE">ขวด/กระปุก (BOTTLE)</option>
            <option value="CAP">ฝา (CAP)</option>
            <option value="CUP">แก้ว/ถ้วย (CUP)</option>
            <option value="SET">ชุดสินค้า (SET)</option>
            <option value="OTHER">อื่นๆ</option>
          </select>

          <label className="inline-flex items-center gap-1.5 text-xs text-slate-700 px-2.5 py-1.5 border border-slate-300 rounded-md bg-white cursor-pointer">
            <input
              type="checkbox"
              checked={onlyAlert}
              onChange={(e) => setOnlyAlert(e.target.checked)}
            />
            เฉพาะติดลบ / ต่ำกว่า Min
          </label>

          <button
            type="button"
            onClick={() => exportStockMatrixExcel(filteredRows, movementDates)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold bg-red-800 hover:bg-red-900 text-white rounded-md cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            ส่งออก Excel ยอดสินค้า
          </button>
        </div>
      </div>

      {/* File D Style Matrix Table */}
      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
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
              {groupedSections.length === 0 ? (
                <tr>
                  <td colSpan={10 + movementDates.length * 4} className="p-8 text-center text-slate-500">
                    ไม่พบรายการสินค้าที่ตรงกับเงื่อนไข
                  </td>
                </tr>
              ) : (
                groupedSections.map((group) => (
                  <React.Fragment key={group.category}>
                    <tr className="bg-slate-100 border-y border-slate-200">
                      <td
                        colSpan={10 + movementDates.length * 4}
                        className="px-3 py-1.5 text-[11px] font-bold text-slate-700"
                      >
                        หมวด: {group.category} ({group.rows.length} รายการ)
                      </td>
                    </tr>
                    {group.rows.map((row) => (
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
                        <td className="px-2 py-1.5 border-r border-slate-200 sticky left-[96px] bg-inherit z-10 max-w-[200px] truncate" title={row.product.name}>
                          {row.product.name}
                        </td>
                        <td className="px-2 py-1.5 border-r border-slate-200 font-mono-num whitespace-nowrap">
                          {row.product.preformCode || '-'}
                        </td>
                        <td className="px-2 py-1.5 border-r border-slate-200 whitespace-nowrap">
                          {row.product.pairedWith || '-'}
                        </td>
                        <td className="px-2 py-1.5 border-r border-slate-200">{row.product.unit}</td>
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
                            onClick={() => setLedgerProduct(row.product)}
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
                            onClick={() => setLedgerProduct(row.product)}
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
                            onClick={() => setLedgerProduct(row.product)}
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
                                  (cell?.endingBalance ?? 0) < 0 ? 'text-red-700' : 'text-slate-800'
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
                              onClick={() => setLedgerProduct(row.product)}
                              title="ดูสมุดบัญชีสต๊อก (Ledger)"
                              className="p-1 text-slate-600 hover:text-slate-900 cursor-pointer"
                            >
                              <History className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setAdjustProduct(row.product);
                                setAdjustDelta('');
                                setAdjustReason('');
                              }}
                              className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] border border-slate-300 rounded hover:bg-slate-100 cursor-pointer"
                            >
                              <SlidersHorizontal className="w-3 h-3" />
                              ปรับยอด
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </React.Fragment>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Stock Ledger Drawer */}
      {ledgerProduct && (
        <div className="fixed inset-0 bg-slate-900/40 z-50 flex justify-end">
          <div className="bg-white w-full max-w-2xl h-full flex flex-col shadow-2xl border-l border-slate-200">
            <div className="px-5 py-4 border-b border-slate-200 flex items-start justify-between gap-3">
              <div>
                <div className="text-xs font-mono-num text-slate-500">
                  สมุดบัญชีสต๊อก (Stock Ledger) · {ledgerProduct.code}
                </div>
                <h2 className="text-base font-bold text-slate-900">{ledgerProduct.name}</h2>
              </div>
              <button
                type="button"
                aria-label="ปิดหน้าต่างสมุดบัญชีสต๊อก"
                onClick={() => setLedgerProduct(null)}
                className="p-1.5 text-slate-500 hover:text-slate-900 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-5">
              {selectedProductLedger.length === 0 ? (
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
                      <th className="px-3 py-2">หมายเหตุ / LC / Job</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {selectedProductLedger.map((e) => {
                      const wh = warehouses.find((w) => w.id === e.warehouseId);
                      return (
                        <tr key={e.id}>
                          <td className="px-3 py-2 font-mono-num">{formatThaiDate(e.date)}</td>
                          <td className="px-3 py-2 font-semibold">{e.txnType}</td>
                          <td className="px-3 py-2 font-mono-num">{e.refDocNo}</td>
                          <td className="px-3 py-2">{wh?.code ?? e.warehouseId}</td>
                          <td
                            className={`px-3 py-2 text-right font-mono-num font-semibold ${
                              e.qty < 0 ? 'text-red-700' : 'text-emerald-700'
                            }`}
                          >
                            {e.qty > 0 ? `+${formatNum(e.qty)}` : formatNum(e.qty)}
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

      {/* Manual Adjust Modal */}
      {adjustProduct && (
        <div className="fixed inset-0 bg-slate-900/40 z-50 flex items-center justify-center p-4">
          <form
            onSubmit={handleAdjustSubmit}
            className="bg-white border border-slate-200 rounded-lg max-w-md w-full p-5 space-y-4 shadow-xl"
          >
            <h2 className="text-base font-bold text-slate-900">
              ปรับยอดสต๊อก (ADJUST) · {adjustProduct.code}
            </h2>
            <p className="text-xs text-slate-600">{adjustProduct.name}</p>

            <div className="grid grid-cols-2 gap-3 text-xs">
              <div>
                <label htmlFor="adj-wh" className="block font-medium text-slate-700 mb-1">
                  คลังสินค้า
                </label>
                <select
                  id="adj-wh"
                  value={adjustWhId}
                  onChange={(e) => setAdjustWhId(e.target.value)}
                  className="w-full px-2.5 py-2 border border-slate-300 rounded"
                >
                  {warehouses.map((w) => (
                    <option key={w.id} value={w.id}>
                      {w.code} ({w.name})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor="adj-date" className="block font-medium text-slate-700 mb-1">
                  วันที่เอกสาร
                </label>
                <input
                  id="adj-date"
                  type="date"
                  required
                  value={adjustDate}
                  onChange={(e) => setAdjustDate(e.target.value)}
                  className="w-full px-2.5 py-2 border border-slate-300 rounded font-mono-num"
                />
              </div>
            </div>

            <div className="text-xs">
              <label htmlFor="adj-delta" className="block font-medium text-slate-700 mb-1">
                จำนวนที่ปรับ (+ เพิ่ม, − ลด) *
              </label>
              <input
                id="adj-delta"
                type="number"
                required
                value={adjustDelta}
                onChange={(e) => setAdjustDelta(e.target.value)}
                placeholder="เช่น 500 หรือ -200"
                className="w-full px-3 py-2 border border-slate-300 rounded font-mono-num"
              />
            </div>

            <div className="text-xs">
              <label htmlFor="adj-reason" className="block font-medium text-slate-700 mb-1">
                เหตุผลการปรับยอด *
              </label>
              <input
                id="adj-reason"
                type="text"
                required
                value={adjustReason}
                onChange={(e) => setAdjustReason(e.target.value)}
                placeholder="เช่น ตรวจนับสต๊อกจริงพบเกิน/ขาด"
                className="w-full px-3 py-2 border border-slate-300 rounded"
              />
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setAdjustProduct(null)}
                className="px-3.5 py-2 text-xs border border-slate-300 rounded hover:bg-slate-50 cursor-pointer"
              >
                ยกเลิก
              </button>
              <button
                type="submit"
                className="px-4 py-2 text-xs font-semibold bg-red-800 hover:bg-red-900 text-white rounded cursor-pointer"
              >
                บันทึกปรับยอด
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
