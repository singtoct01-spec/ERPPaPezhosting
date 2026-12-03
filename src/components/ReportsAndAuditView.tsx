import React, { useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  BarChart3,
  CheckCircle2,
  DatabaseBackup,
  Download,
  FileSpreadsheet,
  History,
  RotateCcw,
  Search,
  Upload,
} from 'lucide-react';
import type {
  AppSettings,
  AuditLog,
  DailyProduction,
  ProductionOrder,
  StockLedger,
} from '../types/erp';
import {
  exportFullBackupJson,
  loadAppendixDemoData,
  restoreFullBackupJson,
  undoAuditLogEntry,
} from '../db/database';
import { downloadTextFile, exportGenericReportExcel } from '../utils/excelExport';
import { formatThaiDate, formatThaiDateTime } from '../utils/thaiDate';
import { formatNum, ORDER_STATUS_META } from './ErpBadges';

interface ReportsAndAuditViewProps {
  orders: ProductionOrder[];
  ledger: StockLedger[];
  dailyProductions: DailyProduction[];
  auditLogs: AuditLog[];
  settings: AppSettings | null;
  onRefresh: () => Promise<void>;
}

export const ReportsAndAuditView: React.FC<ReportsAndAuditViewProps> = ({
  orders,
  ledger,
  dailyProductions,
  auditLogs,
  settings,
  onRefresh,
}) => {
  const [tab, setTab] = useState<'REPORTS' | 'AUDIT' | 'BACKUP'>('REPORTS');
  const [reportType, setReportType] = useState<'MACHINE_PROD' | 'PLAN_VS_ACTUAL' | 'ISSUE_LC'>('MACHINE_PROD');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [auditSearch, setAuditSearch] = useState('');
  const [auditSheetFilter, setAuditSheetFilter] = useState('ALL');
  const [backupMessage, setBackupMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [pendingRestoreJson, setPendingRestoreJson] = useState<string | null>(null);
  const [confirmDemoReset, setConfirmDemoReset] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Report 1: Production summary by machine & product
  const machineProdRows = useMemo(() => {
    const map = new Map<
      string,
      { machineCode: string; productName: string; moldCode: string; targetQty: number; producedQty: number; jobsCount: number }
    >();
    for (const o of orders) {
      const orderDate = o.plannedStart.slice(0, 10);
      if (dateFrom && orderDate < dateFrom) continue;
      if (dateTo && orderDate > dateTo) continue;
      const key = `${o.machineCode}||${o.moldCode}||${o.productName}`;
      const cur = map.get(key) ?? {
        machineCode: o.machineCode,
        productName: o.productName,
        moldCode: o.moldCode,
        targetQty: 0,
        producedQty: 0,
        jobsCount: 0,
      };
      cur.targetQty += o.targetQty;
      cur.producedQty += o.producedQty;
      cur.jobsCount += 1;
      map.set(key, cur);
    }
    return Array.from(map.values()).sort((a, b) =>
      a.machineCode.localeCompare(b.machineCode, undefined, { numeric: true })
    );
  }, [orders, dateFrom, dateTo]);

  // Report 2: Plan vs Actual per Job
  const planVsActualRows = useMemo(() => {
    return orders
      .filter((o) => {
        const d = o.plannedStart.slice(0, 10);
        if (dateFrom && d < dateFrom) return false;
        if (dateTo && d > dateTo) return false;
        return true;
      })
      .map((o) => {
        const pct = o.targetQty > 0 ? Math.round((o.producedQty / o.targetQty) * 100) : 0;
        return { ...o, pct };
      });
  }, [orders, dateFrom, dateTo]);

  // Report 3: Issue report grouped by LC / remark
  const issueByLcRows = useMemo(() => {
    const map = new Map<
      string,
      { remark: string; docs: Set<string>; itemsCount: number; totalQty: number; latestDate: string }
    >();
    for (const l of ledger) {
      if (l.txnType !== 'ISSUED') continue;
      if (dateFrom && l.date < dateFrom) continue;
      if (dateTo && l.date > dateTo) continue;
      const key = l.remark || '(ไม่ระบุหมายเหตุ/LC)';
      const cur = map.get(key) ?? {
        remark: key,
        docs: new Set<string>(),
        itemsCount: 0,
        totalQty: 0,
        latestDate: l.date,
      };
      if (l.refDocNo) cur.docs.add(l.refDocNo);
      cur.itemsCount += 1;
      cur.totalQty += Math.abs(l.qty);
      if (l.date > cur.latestDate) cur.latestDate = l.date;
      map.set(key, cur);
    }
    return Array.from(map.values())
      .map((r) => ({ ...r, docsCount: r.docs.size }))
      .sort((a, b) => b.totalQty - a.totalQty);
  }, [ledger, dateFrom, dateTo]);

  const auditSheets = useMemo(() => {
    const set = new Set<string>();
    for (const a of auditLogs) {
      if (a.sheetName) set.add(a.sheetName);
    }
    return Array.from(set).sort();
  }, [auditLogs]);

  const filteredAudit = useMemo(() => {
    const q = auditSearch.trim().toLowerCase();
    return [...auditLogs]
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .filter((a) => {
        if (auditSheetFilter !== 'ALL' && (a.sheetName || '') !== auditSheetFilter) return false;
        if (!q) return true;
        return (
          a.action.toLowerCase().includes(q) ||
          a.detail.toLowerCase().includes(q) ||
          a.entityId.toLowerCase().includes(q) ||
          (a.sheetName ?? '').toLowerCase().includes(q)
        );
      });
  }, [auditLogs, auditSearch, auditSheetFilter]);

  const handleUndoAudit = async (auditId: string) => {
    const ok = await undoAuditLogEntry(auditId);
    if (ok) {
      await onRefresh();
    }
  };

  const handleExportCurrentReport = () => {
    if (reportType === 'MACHINE_PROD') {
      exportGenericReportExcel(
        'ยอดผลิตรายเครื่อง',
        'KPAC_รายงานยอดผลิตรายเครื่อง.xlsx',
        ['เครื่อง', 'รายการสินค้า', 'รหัสแม่พิมพ์', 'จำนวนใบสั่ง', 'ยอดเป้าหมาย', 'ผลิตได้จริง'],
        machineProdRows.map((r) => [
          r.machineCode,
          r.productName,
          r.moldCode,
          r.jobsCount,
          r.targetQty,
          r.producedQty,
        ])
      );
    } else if (reportType === 'PLAN_VS_ACTUAL') {
      exportGenericReportExcel(
        'เทียบผลิตจริงกับแผน',
        'KPAC_รายงานเทียบแผนผลิต.xlsx',
        ['ใบสั่งผลิต', 'เครื่อง', 'สินค้า', 'เป้าหมาย', 'ผลิตได้', 'คงเหลือ', '% สำเร็จ', 'สถานะ'],
        planVsActualRows.map((o) => [
          o.jobNo,
          o.machineCode,
          o.productName,
          o.targetQty,
          o.producedQty,
          o.remainingQty,
          `${o.pct}%`,
          ORDER_STATUS_META[o.status].label,
        ])
      );
    } else {
      exportGenericReportExcel(
        'รายงานเบิกตามLC',
        'KPAC_รายงานการเบิกแยกตามLC.xlsx',
        ['หมายเหตุ / LC / ลูกค้า', 'จำนวนใบเบิก', 'จำนวนรายการ', 'ยอดเบิกรวม', 'วันที่ล่าสุด'],
        issueByLcRows.map((r) => [
          r.remark,
          r.docsCount,
          r.itemsCount,
          r.totalQty,
          formatThaiDate(r.latestDate),
        ])
      );
    }
  };

  const handleBackupDownload = async () => {
    const json = await exportFullBackupJson();
    const today = new Date().toISOString().slice(0, 10);
    downloadTextFile(`KPAC_ERP_Backup_${today}.json`, json, 'application/json');
    setBackupMessage({ ok: true, text: 'ดาวน์โหลดไฟล์สำรองข้อมูล JSON เรียบร้อยแล้ว' });
    await onRefresh();
  };

  const handleSelectRestoreFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      if (!Array.isArray(parsed.products) || !Array.isArray(parsed.stockLedger)) {
        setBackupMessage({ ok: false, text: 'ไฟล์สำรองข้อมูลไม่ถูกต้องตามโครงสร้างระบบ KPAC ERP' });
        return;
      }
      setPendingRestoreJson(text);
    } catch {
      setBackupMessage({ ok: false, text: 'ไม่สามารถอ่านไฟล์ JSON ที่เลือกได้' });
    } finally {
      e.target.value = '';
    }
  };

  const handleConfirmRestore = async () => {
    if (!pendingRestoreJson) return;
    try {
      await restoreFullBackupJson(pendingRestoreJson);
      setPendingRestoreJson(null);
      setBackupMessage({ ok: true, text: 'กู้คืนข้อมูลทั้งหมดจากไฟล์สำรองเรียบร้อยแล้ว' });
      await onRefresh();
    } catch (err) {
      setBackupMessage({
        ok: false,
        text: err instanceof Error ? err.message : 'เกิดข้อผิดพลาดในการกู้คืนข้อมูล',
      });
    }
  };

  const handleConfirmResetDemo = async () => {
    await loadAppendixDemoData();
    setConfirmDemoReset(false);
    setBackupMessage({ ok: true, text: 'โหลดชุดข้อมูลภาคผนวก KPAC ใหม่เรียบร้อยแล้ว' });
    await onRefresh();
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-slate-900">รายงาน ประวัติแก้ไข และสำรองข้อมูล</h1>
          <p className="text-xs text-slate-500">
            สรุปยอดผลิตรายเครื่อง เปรียบเทียบแผนผลิต รายงานเบิกตาม LC ตรวจสอบ Audit Log และสำรองฐานข้อมูล
          </p>
        </div>

        <div className="flex flex-wrap gap-1 border border-slate-200 bg-white p-1 rounded-sm">
          <button
            type="button"
            onClick={() => setTab('REPORTS')}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-sm ${
              tab === 'REPORTS' ? 'bg-slate-900 text-white' : 'text-slate-700 hover:bg-slate-100'
            }`}
          >
            <BarChart3 className="w-3.5 h-3.5" />
            รายงานสรุป
          </button>
          <button
            type="button"
            onClick={() => setTab('AUDIT')}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-sm ${
              tab === 'AUDIT' ? 'bg-slate-900 text-white' : 'text-slate-700 hover:bg-slate-100'
            }`}
          >
            <History className="w-3.5 h-3.5" />
            ประวัติการแก้ไข ({auditLogs.length})
          </button>
          <button
            type="button"
            onClick={() => setTab('BACKUP')}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-sm ${
              tab === 'BACKUP' ? 'bg-slate-900 text-white' : 'text-slate-700 hover:bg-slate-100'
            }`}
          >
            <DatabaseBackup className="w-3.5 h-3.5" />
            สำรอง / กู้คืนข้อมูล
          </button>
        </div>
      </div>

      {tab === 'REPORTS' && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3 bg-white border border-slate-200 p-3 rounded-sm">
            <div className="flex flex-wrap gap-1.5">
              <button
                type="button"
                onClick={() => setReportType('MACHINE_PROD')}
                className={`px-3 py-1.5 text-xs rounded-sm border ${
                  reportType === 'MACHINE_PROD'
                    ? 'bg-[#991B1B] text-white border-[#991B1B]'
                    : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                }`}
              >
                ยอดผลิตรายเครื่องและสินค้า
              </button>
              <button
                type="button"
                onClick={() => setReportType('PLAN_VS_ACTUAL')}
                className={`px-3 py-1.5 text-xs rounded-sm border ${
                  reportType === 'PLAN_VS_ACTUAL'
                    ? 'bg-[#991B1B] text-white border-[#991B1B]'
                    : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                }`}
              >
                เทียบผลิตจริง vs แผน
              </button>
              <button
                type="button"
                onClick={() => setReportType('ISSUE_LC')}
                className={`px-3 py-1.5 text-xs rounded-sm border ${
                  reportType === 'ISSUE_LC'
                    ? 'bg-[#991B1B] text-white border-[#991B1B]'
                    : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                }`}
              >
                รายงานเบิกแยกตาม LC / ลูกค้า
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-2 text-xs">
              <label className="text-slate-500">ตั้งแต่</label>
              <input
                type="date"
                value={dateFrom}
                onChange={(e) => setDateFrom(e.target.value)}
                className="px-2 py-1 border border-slate-300 rounded-sm"
              />
              <label className="text-slate-500">ถึง</label>
              <input
                type="date"
                value={dateTo}
                onChange={(e) => setDateTo(e.target.value)}
                className="px-2 py-1 border border-slate-300 rounded-sm"
              />
              <button
                type="button"
                onClick={handleExportCurrentReport}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-emerald-700 hover:bg-emerald-800 text-white font-medium rounded-sm"
              >
                <FileSpreadsheet className="w-3.5 h-3.5" />
                ส่งออก Excel
              </button>
            </div>
          </div>

          {reportType === 'MACHINE_PROD' && (
            <div className="bg-white border border-slate-200 rounded-sm overflow-x-auto">
              <table className="w-full text-xs border-collapse">
                <thead className="kpac-yellow-th border-b border-slate-300">
                  <tr>
                    <th className="px-3 py-2 text-left">เครื่อง</th>
                    <th className="px-3 py-2 text-left">รายการสินค้า</th>
                    <th className="px-3 py-2 text-left">รหัสแม่พิมพ์</th>
                    <th className="px-3 py-2 text-right">จำนวนใบสั่ง</th>
                    <th className="px-3 py-2 text-right">ยอดเป้าหมาย</th>
                    <th className="px-3 py-2 text-right">ยอดผลิตได้จริง</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {machineProdRows.map((r, i) => (
                    <tr key={`${r.machineCode}-${r.moldCode}-${i}`} className="hover:bg-slate-50">
                      <td className="px-3 py-2 font-mono-num font-semibold text-slate-900">{r.machineCode}</td>
                      <td className="px-3 py-2 text-slate-800">{r.productName}</td>
                      <td className="px-3 py-2 font-mono-num text-slate-600">{r.moldCode}</td>
                      <td className="px-3 py-2 text-right font-mono-num">{r.jobsCount}</td>
                      <td className="px-3 py-2 text-right font-mono-num">{formatNum(r.targetQty)}</td>
                      <td className="px-3 py-2 text-right font-mono-num font-semibold text-emerald-700">
                        {formatNum(r.producedQty)}
                      </td>
                    </tr>
                  ))}
                  {machineProdRows.length === 0 && (
                    <tr>
                      <td colSpan={6} className="px-4 py-8 text-center text-slate-400">
                        ยังไม่มีข้อมูลใบสั่งผลิตในช่วงวันที่ที่เลือก (บันทึกผลิตกะรายวันแล้ว {dailyProductions.length} รายการ)
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          )}

          {reportType === 'PLAN_VS_ACTUAL' && (
            <div className="bg-white border border-slate-200 rounded-sm overflow-x-auto">
              <table className="w-full text-xs border-collapse">
                <thead className="kpac-yellow-th border-b border-slate-300">
                  <tr>
                    <th className="px-3 py-2 text-left">เลขที่ใบสั่งผลิต</th>
                    <th className="px-3 py-2 text-left">เครื่อง</th>
                    <th className="px-3 py-2 text-left">สินค้า</th>
                    <th className="px-3 py-2 text-right">ยอดแผน</th>
                    <th className="px-3 py-2 text-right">ผลิตจริง</th>
                    <th className="px-3 py-2 text-right">ส่วนต่าง</th>
                    <th className="px-3 py-2 text-right">% สำเร็จ</th>
                    <th className="px-3 py-2 text-left">สถานะ</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {planVsActualRows.map((o) => (
                    <tr key={o.id} className="hover:bg-slate-50">
                      <td className="px-3 py-2 font-mono-num font-medium">{o.jobNo}</td>
                      <td className="px-3 py-2 font-mono-num">{o.machineCode}</td>
                      <td className="px-3 py-2">{o.productName}</td>
                      <td className="px-3 py-2 text-right font-mono-num">{formatNum(o.targetQty)}</td>
                      <td className="px-3 py-2 text-right font-mono-num">{formatNum(o.producedQty)}</td>
                      <td
                        className={`px-3 py-2 text-right font-mono-num font-semibold ${
                          o.remainingQty < 0 ? 'text-red-700' : 'text-emerald-700'
                        }`}
                      >
                        {o.remainingQty > 0 ? `+${formatNum(o.remainingQty)}` : formatNum(o.remainingQty)}
                      </td>
                      <td className="px-3 py-2 text-right font-mono-num">{o.pct}%</td>
                      <td className={`px-3 py-2 ${ORDER_STATUS_META[o.status].textClass}`}>
                        {ORDER_STATUS_META[o.status].label}
                      </td>
                    </tr>
                  ))}
                  {planVsActualRows.length === 0 && (
                    <tr>
                      <td colSpan={8} className="px-4 py-8 text-center text-slate-400">
                        ไม่พบข้อมูลใบสั่งผลิตในช่วงวันที่ที่เลือก
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          )}

          {reportType === 'ISSUE_LC' && (
            <div className="bg-white border border-slate-200 rounded-sm overflow-x-auto">
              <table className="w-full text-xs border-collapse">
                <thead className="kpac-yellow-th border-b border-slate-300">
                  <tr>
                    <th className="px-3 py-2 text-left">หมายเหตุ / เลข LC / ลูกค้า</th>
                    <th className="px-3 py-2 text-right">จำนวนใบเบิก</th>
                    <th className="px-3 py-2 text-right">จำนวนรายการ</th>
                    <th className="px-3 py-2 text-right">ยอดเบิกออกรวม</th>
                    <th className="px-3 py-2 text-left">วันที่เบิกล่าสุด</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {issueByLcRows.map((r) => (
                    <tr key={r.remark} className="hover:bg-slate-50">
                      <td className="px-3 py-2 font-medium text-slate-900">{r.remark}</td>
                      <td className="px-3 py-2 text-right font-mono-num">{r.docsCount}</td>
                      <td className="px-3 py-2 text-right font-mono-num">{r.itemsCount}</td>
                      <td className="px-3 py-2 text-right font-mono-num font-semibold text-red-700">
                        {formatNum(r.totalQty)}
                      </td>
                      <td className="px-3 py-2 text-slate-600">{formatThaiDate(r.latestDate)}</td>
                    </tr>
                  ))}
                  {issueByLcRows.length === 0 && (
                    <tr>
                      <td colSpan={5} className="px-4 py-8 text-center text-slate-400">
                        ยังไม่มีรายการเบิกออก (นำเข้าไฟล์ใบเบิก File B เพื่อดูรายงานแยกตาม LC)
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {tab === 'AUDIT' && (
        <div className="space-y-3">
          <div className="bg-white border border-slate-200 p-3 rounded-sm flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-2 flex-1 min-w-[240px]">
              <Search className="w-3.5 h-3.5 text-slate-400" />
              <input
                type="text"
                value={auditSearch}
                onChange={(e) => setAuditSearch(e.target.value)}
                placeholder="ค้นหาประวัติตามการกระทำ, รายละเอียด, ชีต, เลข Job หรือ Batch..."
                className="flex-1 text-xs outline-none"
              />
            </div>
            <select
              aria-label="กรองตามชีต"
              value={auditSheetFilter}
              onChange={(e) => setAuditSheetFilter(e.target.value)}
              className="px-2.5 py-1 text-xs border border-slate-300 rounded-sm bg-white"
            >
              <option value="ALL">ทุกชีต / หมวด ({auditLogs.length})</option>
              {auditSheets.map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </select>
          </div>

          <div className="bg-white border border-slate-200 rounded-sm overflow-x-auto">
            <table className="w-full text-xs border-collapse">
              <thead className="kpac-yellow-th border-b border-slate-300">
                <tr>
                  <th className="px-3 py-2 text-left">วัน-เวลา</th>
                  <th className="px-3 py-2 text-left">ผู้ดำเนินการ</th>
                  <th className="px-3 py-2 text-left">ชีต / กิจกรรม</th>
                  <th className="px-3 py-2 text-left">รายละเอียด</th>
                  <th className="px-3 py-2 text-left">ค่าเดิม → ค่าใหม่</th>
                  <th className="px-3 py-2 text-center">ย้อนกลับ</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {filteredAudit.map((a) => (
                  <tr key={a.id} className="hover:bg-slate-50">
                    <td className="px-3 py-2 text-slate-600 whitespace-nowrap font-mono-num">
                      {formatThaiDateTime(a.createdAt.slice(0, 16))}
                    </td>
                    <td className="px-3 py-2 text-slate-700">{a.actor}</td>
                    <td className="px-3 py-2">
                      {a.sheetName && (
                        <div className="text-[11px] font-semibold text-[#991B1B]">{a.sheetName}</div>
                      )}
                      <div className="font-mono-num font-medium text-slate-900">{a.action}</div>
                    </td>
                    <td className="px-3 py-2 text-slate-800">{a.detail}</td>
                    <td className="px-3 py-2 font-mono-num text-slate-500">
                      {a.beforeValue || a.afterValue
                        ? `${a.beforeValue ?? '-'} → ${a.afterValue ?? '-'}`
                        : '-'}
                    </td>
                    <td className="px-3 py-2 text-center whitespace-nowrap">
                      {a.undoPayload ? (
                        a.isUndone ? (
                          <span className="text-[11px] text-slate-400">ย้อนกลับแล้ว</span>
                        ) : (
                          <button
                            type="button"
                            onClick={() => handleUndoAudit(a.id)}
                            className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium border border-amber-300 bg-amber-50 hover:bg-amber-100 text-amber-900 rounded-sm cursor-pointer"
                          >
                            <RotateCcw className="w-3 h-3" />
                            Undo
                          </button>
                        )
                      ) : (
                        <span className="text-slate-300">-</span>
                      )}
                    </td>
                  </tr>
                ))}
                {filteredAudit.length === 0 && (
                  <tr>
                    <td colSpan={6} className="px-4 py-8 text-center text-slate-400">
                      ยังไม่มีประวัติการเปลี่ยนแปลงในระบบ
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {tab === 'BACKUP' && (
        <div className="space-y-4">
          {backupMessage && (
            <div
              className={`flex items-center gap-2 border px-3 py-2.5 text-xs rounded-sm ${
                backupMessage.ok
                  ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                  : 'border-red-200 bg-red-50 text-red-800'
              }`}
            >
              {backupMessage.ok ? (
                <CheckCircle2 className="w-4 h-4 shrink-0" />
              ) : (
                <AlertTriangle className="w-4 h-4 shrink-0" />
              )}
              <span>{backupMessage.text}</span>
            </div>
          )}

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="bg-white border border-slate-200 rounded-sm p-5 space-y-3">
              <h2 className="text-sm font-bold text-slate-900">สำรองข้อมูลทั้งหมด (Backup JSON)</h2>
              <p className="text-xs text-slate-600 leading-relaxed">
                ข้อมูลทั้งหมดของระบบเก็บอยู่ในฐานข้อมูลบนเบราว์เซอร์ (IndexedDB) แนะนำให้สำรองไฟล์ JSON ทุกวันศุกร์
                หรือก่อนล้างข้อมูลเบราว์เซอร์ เพื่อเก็บไว้ในคอมพิวเตอร์หรือโฟลเดอร์แชร์ของโรงงาน
              </p>
              <div className="text-xs text-slate-500 bg-slate-50 border border-slate-200 px-3 py-2 rounded-sm">
                สำรองข้อมูลล่าสุด:{' '}
                <strong className="text-slate-900">
                  {settings?.lastBackupAt
                    ? formatThaiDateTime(settings.lastBackupAt.slice(0, 16))
                    : 'ยังไม่เคยสำรองข้อมูล'}
                </strong>
              </div>
              <button
                type="button"
                onClick={handleBackupDownload}
                className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold bg-[#991B1B] hover:bg-[#7F1D1D] text-white rounded-sm"
              >
                <Download className="w-4 h-4" />
                ดาวน์โหลดไฟล์สำรองข้อมูล (.json)
              </button>
            </div>

            <div className="bg-white border border-slate-200 rounded-sm p-5 space-y-3">
              <h2 className="text-sm font-bold text-slate-900">กู้คืนข้อมูลจากไฟล์สำรอง (Restore)</h2>
              <p className="text-xs text-slate-600 leading-relaxed">
                เลือกไฟล์ <code className="bg-slate-100 px-1 rounded">.json</code> ที่เคยดาวน์โหลดไว้เพื่อกู้คืนรายการสินค้า
                สมุดสต๊อก แผนการผลิต และประวัติทั้งหมด
              </p>
              <input
                ref={fileInputRef}
                type="file"
                accept=".json,application/json"
                onChange={handleSelectRestoreFile}
                className="hidden"
              />
              <div className="flex flex-wrap gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold bg-slate-900 hover:bg-slate-800 text-white rounded-sm"
                >
                  <Upload className="w-4 h-4" />
                  เลือกไฟล์ JSON เพื่อกู้คืน
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmDemoReset(true)}
                  className="inline-flex items-center gap-2 px-3 py-2 text-xs font-medium border border-slate-300 hover:bg-slate-50 text-slate-700 rounded-sm"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  รีเซ็ตเป็นข้อมูลตัวอย่าง KPAC
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Restore Confirmation Modal */}
      {pendingRestoreJson && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="bg-white border border-slate-200 rounded-sm max-w-md w-full p-5 space-y-4">
            <div className="flex items-start gap-2.5 text-amber-800">
              <AlertTriangle className="w-5 h-5 shrink-0 mt-0.5" />
              <div>
                <h3 className="text-sm font-bold text-slate-900">ยืนยันการกู้คืนข้อมูลจากไฟล์สำรอง</h3>
                <p className="text-xs text-slate-600 mt-1">
                  การกู้คืนจะแทนที่ข้อมูลสินค้า สมุดสต๊อก และแผนการผลิตปัจจุบันทั้งหมดด้วยข้อมูลในไฟล์ที่เลือก
                </p>
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setPendingRestoreJson(null)}
                className="px-3 py-1.5 text-xs border border-slate-300 rounded-sm hover:bg-slate-50"
              >
                ยกเลิก
              </button>
              <button
                type="button"
                onClick={handleConfirmRestore}
                className="px-4 py-1.5 text-xs font-semibold bg-[#991B1B] hover:bg-[#7F1D1D] text-white rounded-sm"
              >
                ยืนยันกู้คืนข้อมูล
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Reset Demo Confirmation Modal */}
      {confirmDemoReset && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="bg-white border border-slate-200 rounded-sm max-w-md w-full p-5 space-y-4">
            <h3 className="text-sm font-bold text-slate-900">ยืนยันรีเซ็ตข้อมูลตัวอย่าง KPAC</h3>
            <p className="text-xs text-slate-600">
              ระบบจะล้างข้อมูลปัจจุบันและโหลดข้อมูลสินค้าภาคผนวก D และแผนการผลิต REV.02 (ภาคผนวก C) ขึ้นมาใหม่ทั้งหมด
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmDemoReset(false)}
                className="px-3 py-1.5 text-xs border border-slate-300 rounded-sm hover:bg-slate-50"
              >
                ยกเลิก
              </button>
              <button
                type="button"
                onClick={handleConfirmResetDemo}
                className="px-4 py-1.5 text-xs font-semibold bg-[#991B1B] hover:bg-[#7F1D1D] text-white rounded-sm"
              >
                ยืนยันรีเซ็ต
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
