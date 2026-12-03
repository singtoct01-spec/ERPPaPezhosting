import React, { useMemo, useState } from 'react';
import { Copy, GitCompare, Plus, Search, Zap } from 'lucide-react';
import type {
  Machine,
  OrderStatus,
  PlanRevisionSnapshot,
  Product,
  ProductionOrder,
} from '../types/erp';
import { addAuditLog, db } from '../db/database';
import { cascadeMachineQueue, calculateRequiredHours } from '../domain/scheduling';
import { addHoursToISO, formatThaiDateTime } from '../utils/thaiDate';
import { formatNum, ORDER_STATUS_META } from './ErpBadges';

interface OrdersViewProps {
  orders: ProductionOrder[];
  machines: Machine[];
  products: Product[];
  revisions: PlanRevisionSnapshot[];
  onRefresh: () => Promise<void>;
}

export const OrdersView: React.FC<OrdersViewProps> = ({
  orders,
  machines,
  products,
  revisions,
  onRefresh,
}) => {
  const [tab, setTab] = useState<'LIST' | 'REV_DIFF'>('LIST');
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'ALL' | OrderStatus>('ALL');
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [isInsertMode, setIsInsertMode] = useState(false);

  // Form state
  const [jobNo, setJobNo] = useState('B6912-001');
  const [machineCode, setMachineCode] = useState('IP1');
  const [productName, setProductName] = useState('');
  const [moldCode, setMoldCode] = useState('');
  const [capPerShift, setCapPerShift] = useState('9850');
  const [targetQty, setTargetQty] = useState('30000');
  const [preformOrColor, setPreformOrColor] = useState('');
  const [plannedStart, setPlannedStart] = useState('2026-12-03T08:00');
  const [remark, setRemark] = useState('');
  const [insertReason, setInsertReason] = useState('');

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

  const openCreateModal = (insert: boolean, duplicateFrom?: ProductionOrder) => {
    setIsInsertMode(insert);
    if (duplicateFrom) {
      setJobNo(`${duplicateFrom.jobNo}-COPY`);
      setMachineCode(duplicateFrom.machineCode);
      setProductName(duplicateFrom.productName);
      setMoldCode(duplicateFrom.moldCode);
      setCapPerShift(String(duplicateFrom.capPerShift));
      setTargetQty(String(duplicateFrom.targetQty));
      setPreformOrColor(duplicateFrom.preformOrColorRaw);
      setRemark(duplicateFrom.remark);
    } else {
      const nextNum = orders.length + 1;
      setJobNo(`B6912-${String(nextNum).padStart(3, '0')}`);
      setProductName('');
      setMoldCode('');
      setRemark(insert ? 'แทรกแผน: ' : '');
      setInsertReason('');
    }
    setShowCreateModal(true);
  };

  const handleSaveOrder = async (e: React.FormEvent) => {
    e.preventDefault();
    const cap = Number(capPerShift) || 5000;
    const tgt = Number(targetQty) || 1000;
    const hrs = calculateRequiredHours({
      targetQty: tgt,
      producedQty: 0,
      capPerShift: cap,
      shiftHours: 12,
    });
    const plannedEnd = addHoursToISO(plannedStart, hrs);
    const machine = machines.find((m) => m.code === machineCode);
    const matchedProd = products.find(
      (p) =>
        p.moldCode.toUpperCase() === moldCode.toUpperCase() ||
        p.name.toUpperCase().includes(productName.toUpperCase())
    );
    const sameMachine = orders.filter((o) => o.machineCode === machineCode);
    const seq = isInsertMode ? 1 : sameMachine.length + 1;
    const now = new Date().toISOString();

    const newOrd: ProductionOrder = {
      id: `ord-${Date.now().toString(36)}`,
      jobNo: jobNo.trim(),
      machineId: machine?.id ?? `m-${machineCode}`,
      machineCode,
      seq,
      productId: matchedProd?.id ?? '',
      productCode: matchedProd?.code ?? '',
      productName: productName.trim(),
      moldCode: moldCode.trim() || productName.trim(),
      color: preformOrColor.startsWith('สี') ? preformOrColor : '',
      preformOrColorRaw: preformOrColor.trim(),
      capPerShift: cap,
      shiftHours: machine?.shiftHours ?? 12,
      targetQty: tgt,
      setupHours: 0,
      plannedStart,
      plannedEnd,
      baselineStart: plannedStart,
      baselineEnd: plannedEnd,
      producedQty: 0,
      remainingQty: -tgt,
      status: 'PLANNED',
      remark: isInsertMode && insertReason ? `แทรกแผน: ${insertReason} ${remark}` : remark,
      isOT: remark.includes('OT'),
      isTrial: remark.includes('ทดลอง'),
      isInsert: isInsertMode,
      insertReason: isInsertMode ? insertReason : undefined,
      isLocked: false,
      revLabel: 'REV.02',
      createdAt: now,
      updatedAt: now,
    };

    // Re-index machine orders if inserted at top
    const bumpedOthers = orders.map((o) =>
      o.machineCode === machineCode && isInsertMode ? { ...o, seq: o.seq + 1 } : o
    );
    const cascaded = cascadeMachineQueue([...bumpedOthers, newOrd], machineCode);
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

  return (
    <div className="space-y-4">
      <div className="bg-white border border-slate-200 rounded-lg p-4 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="inline-flex bg-slate-100 p-1 rounded-md border border-slate-200">
            <button
              type="button"
              onClick={() => setTab('LIST')}
              className={`px-3 py-1.5 text-xs font-medium rounded cursor-pointer ${
                tab === 'LIST' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
              }`}
            >
              รายการใบสั่งผลิต ({orders.length})
            </button>
            <button
              type="button"
              onClick={() => setTab('REV_DIFF')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded cursor-pointer ${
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
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold bg-amber-600 hover:bg-amber-700 text-white rounded-md cursor-pointer"
          >
            <Zap className="w-3.5 h-3.5" />
            แทรกแผนเร่งด่วน
          </button>

          <button
            type="button"
            onClick={() => openCreateModal(false)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold bg-red-800 hover:bg-red-900 text-white rounded-md cursor-pointer"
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
              <thead className="kpac-yellow-th sticky top-0 border-b border-slate-300">
                <tr>
                  <th className="px-3 py-2.5">เลขที่ใบสั่ง</th>
                  <th className="px-3 py-2.5">เครื่อง (คิว)</th>
                  <th className="px-3 py-2.5">สินค้า / แม่พิมพ์</th>
                  <th className="px-3 py-2.5">พรีฟอร์ม / สี</th>
                  <th className="px-3 py-2.5 text-right">เป้า</th>
                  <th className="px-3 py-2.5 text-right">ผลิตได้</th>
                  <th className="px-3 py-2.5 text-right">คงเหลือ</th>
                  <th className="px-3 py-2.5">กำหนดเริ่ม - เสร็จ</th>
                  <th className="px-3 py-2.5">สถานะ</th>
                  <th className="px-3 py-2.5 text-right">ทำสำเนา</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filtered.map((o) => {
                  const meta = ORDER_STATUS_META[o.status];
                  return (
                    <tr key={o.id} className={`${o.isInsert ? 'bg-orange-50/60' : ''} hover:bg-slate-50`}>
                      <td className="px-3 py-2 font-mono-num font-semibold text-slate-900">
                        {o.jobNo}
                        {o.isInsert && <span className="ml-1 text-orange-700 text-[10px]">(แทรก)</span>}
                      </td>
                      <td className="px-3 py-2 font-mono-num">
                        {o.machineCode} <span className="text-slate-400">#{o.seq}</span>
                      </td>
                      <td className="px-3 py-2">
                        <div className="font-medium text-slate-900">{o.productName}</div>
                        <div className="text-slate-500 font-mono-num">{o.moldCode}</div>
                      </td>
                      <td className="px-3 py-2">{o.preformOrColorRaw || o.color || '-'}</td>
                      <td className="px-3 py-2 text-right font-mono-num">{formatNum(o.targetQty)}</td>
                      <td className="px-3 py-2 text-right font-mono-num">{formatNum(o.producedQty)}</td>
                      <td
                        className={`px-3 py-2 text-right font-mono-num font-semibold ${
                          o.remainingQty < 0 ? 'text-red-700' : 'text-emerald-700'
                        }`}
                      >
                        {formatNum(o.remainingQty)}
                      </td>
                      <td className="px-3 py-2 font-mono-num text-[11px] text-slate-600">
                        {formatThaiDateTime(o.plannedStart, false)} → {formatThaiDateTime(o.plannedEnd, false)}
                      </td>
                      <td className={`px-3 py-2 ${meta.textClass}`}>{o.rawStatusText || meta.label}</td>
                      <td className="px-3 py-2 text-right">
                        <button
                          type="button"
                          onClick={() => openCreateModal(false, o)}
                          className="inline-flex items-center gap-1 px-2 py-1 text-[11px] border border-slate-300 rounded hover:bg-slate-100 cursor-pointer"
                        >
                          <Copy className="w-3 h-3" /> สำเนา
                        </button>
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

      {/* Create / Insert Modal */}
      {showCreateModal && (
        <div className="fixed inset-0 bg-slate-900/40 z-50 flex items-center justify-center p-4">
          <form
            onSubmit={handleSaveOrder}
            className="bg-white border border-slate-200 rounded-lg max-w-lg w-full p-5 space-y-4 shadow-xl"
          >
            <h2 className="text-base font-bold text-slate-900">
              {isInsertMode ? 'แทรกแผนการผลิตเร่งด่วน (เลื่อนคิวถัดไปอัตโนมัติ)' : 'สร้างใบสั่งผลิตใหม่'}
            </h2>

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
                  onChange={(e) => setMachineCode(e.target.value)}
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
                  รหัสแม่พิมพ์
                </label>
                <input
                  id="ord-mold"
                  type="text"
                  value={moldCode}
                  onChange={(e) => setMoldCode(e.target.value)}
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

            <div className="grid grid-cols-2 gap-3 text-xs">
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
              <div>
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
                className="px-4 py-2 text-xs font-semibold bg-red-800 hover:bg-red-900 text-white rounded cursor-pointer"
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
