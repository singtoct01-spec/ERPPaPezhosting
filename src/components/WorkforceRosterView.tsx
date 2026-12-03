import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  CalendarOff,
  CheckCircle2,
  Save,
  UserPlus,
  Users,
  Zap,
} from 'lucide-react';
import type {
  AppSettings,
  FactoryHoliday,
  Machine,
  ProductionOrder,
  Workforce,
} from '../types/erp';
import { addAuditLog, db } from '../db/database';
import { computeShiftWorkforceStatus } from '../domain/scheduling';
import { formatThaiDate } from '../utils/thaiDate';
import { formatNum } from './ErpBadges';

interface WorkforceRosterViewProps {
  workforce: Workforce[];
  machines: Machine[];
  orders: ProductionOrder[];
  holidays: FactoryHoliday[];
  settings: AppSettings | null;
  onRefresh: () => Promise<void>;
}

export const WorkforceRosterView: React.FC<WorkforceRosterViewProps> = ({
  workforce,
  machines,
  orders,
  holidays,
  settings,
  onRefresh,
}) => {
  const [dateIso, setDateIso] = useState('2026-12-01');
  const [shift, setShift] = useState<'DAY' | 'NIGHT'>('DAY');
  const [injRatio, setInjRatio] = useState<number>(settings?.injMachinesPerOperator ?? 2);
  const [blowRatio, setBlowRatio] = useState<number>(settings?.blowMachinesPerOperator ?? 1);
  const [tfRatio, setTfRatio] = useState<number>(settings?.tfMachinesPerOperator ?? 1);
  const [requireSetter, setRequireSetter] = useState<boolean>(
    settings?.requireMoldSetterPerShift !== false
  );
  const [savingRatios, setSavingRatios] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);

  const report = useMemo(
    () =>
      computeShiftWorkforceStatus({
        dateIso,
        shift,
        machines,
        orders,
        workforce,
        holidays,
        settings,
        ratiosOverride: {
          injMachinesPerOperator: injRatio,
          blowMachinesPerOperator: blowRatio,
          tfMachinesPerOperator: tfRatio,
          requireMoldSetterPerShift: requireSetter,
        },
      }),
    [dateIso, shift, machines, orders, workforce, holidays, settings, injRatio, blowRatio, tfRatio, requireSetter]
  );

  const handleSaveRatioSettings = async () => {
    setSavingRatios(true);
    try {
      const now = new Date().toISOString();
      await db.settings.put({
        id: 'default',
        defaultShiftHours: settings?.defaultShiftHours ?? 12,
        autoDeductPreformBom: settings?.autoDeductPreformBom ?? false,
        overProductionAlertPct: settings?.overProductionAlertPct ?? 10,
        lastBackupAt: settings?.lastBackupAt ?? null,
        activePlanRev: settings?.activePlanRev ?? 'REV.02',
        planPeriodLabel: settings?.planPeriodLabel ?? '30-06 ธันวาคม 2569',
        holidays: holidays.filter((h) => !h.isDeleted).map((h) => h.date),
        injMachinesPerOperator: Math.max(1, injRatio),
        blowMachinesPerOperator: Math.max(1, blowRatio),
        tfMachinesPerOperator: Math.max(1, tfRatio),
        requireMoldSetterPerShift: requireSetter,
        updatedAt: now,
      });
      await addAuditLog({
        actor: 'เจ้าหน้าที่วางแผนผลิต',
        action: 'UPDATE_SHIFT_RATIOS',
        entityType: 'AppSettings',
        entityId: 'default',
        detail: `บันทึกอัตราส่วนพนักงานรายกะ: ฉีด 1:${injRatio}, เป่า 1:${blowRatio}, แก้ว 1:${tfRatio}`,
      });
      setFeedback('บันทึกอัตราส่วนกำลังคนลงการตั้งค่าระบบเรียบร้อยแล้ว');
      await onRefresh();
    } finally {
      setSavingRatios(false);
    }
  };

  const handleAssignStaffToMachine = async (staffId: string, machineCode: string) => {
    if (!staffId) return;
    const staff = workforce.find((w) => w.id === staffId);
    if (!staff) return;
    if (staff.assignedMachines.includes(machineCode)) return;

    const updatedMachines = [...staff.assignedMachines, machineCode];
    await db.workforce.update(staff.id, {
      assignedMachines: updatedMachines,
      status: 'ACTIVE',
      updatedAt: new Date().toISOString(),
    });
    await addAuditLog({
      actor: 'หัวหน้ากะ',
      action: 'ASSIGN_OPERATOR_MACHINE',
      entityType: 'Workforce',
      entityId: staff.id,
      detail: `มอบหมาย ${staff.fullName} (${staff.code}) คุมเครื่อง ${machineCode} ใน${report.shiftLabel}`,
    });
    await onRefresh();
  };

  const handleUnassignStaffFromMachine = async (staff: Workforce, machineCode: string) => {
    const updatedMachines = staff.assignedMachines.filter((c) => c !== machineCode);
    await db.workforce.update(staff.id, {
      assignedMachines: updatedMachines,
      updatedAt: new Date().toISOString(),
    });
    await onRefresh();
  };

  const handleToggleStaffLeave = async (staff: Workforce) => {
    const nextStatus = staff.status === 'LEAVE' ? 'ACTIVE' : 'LEAVE';
    await db.workforce.update(staff.id, {
      status: nextStatus,
      updatedAt: new Date().toISOString(),
    });
    await addAuditLog({
      actor: 'หัวหน้ากะ',
      action: 'TOGGLE_STAFF_STATUS',
      entityType: 'Workforce',
      entityId: staff.id,
      detail: `เปลี่ยนสถานะ ${staff.fullName} (${staff.code}) เป็น ${nextStatus === 'LEAVE' ? 'ลาหยุด' : 'พร้อมปฏิบัติงาน'}`,
    });
    await onRefresh();
  };

  const handleToggleOrderOt = async (order: ProductionOrder) => {
    await db.productionOrders.update(order.id, {
      isOT: !order.isOT,
      updatedAt: new Date().toISOString(),
    });
    await onRefresh();
  };

  const activeAllRoster = useMemo(
    () => workforce.filter((w) => !w.isDeleted && w.isActive),
    [workforce]
  );

  return (
    <div className="space-y-4">
      {/* Toolbar */}
      <div className="bg-white border border-slate-200 rounded-lg p-4 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
        <div>
          <h1 className="text-base font-bold text-slate-900">
            ตารางกำลังคนรายกะ & ตรวจอัตราคุมเครื่อง (Shift Workforce Roster)
          </h1>
          <p className="text-xs text-slate-500">
            ตรวจสอบจำนวนพนักงานพร้อมปฏิบัติงาน (หักวันลาออกอัตโนมัติ) เทียบจำนวนเครื่องจักรที่กำลังเดินผลิตในแต่ละกะ
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          <input
            type="date"
            aria-label="เลือกวันที่ตรวจสอบกะ"
            value={dateIso}
            onChange={(e) => setDateIso(e.target.value)}
            className="px-2.5 py-1.5 border border-slate-300 rounded font-mono-num"
          />

          <div className="inline-flex bg-slate-100 p-1 rounded-md border border-slate-200">
            <button
              type="button"
              onClick={() => setShift('DAY')}
              className={`px-3 py-1 text-xs font-medium rounded cursor-pointer whitespace-nowrap ${
                shift === 'DAY' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
              }`}
            >
              กะเช้า (08.00–20.00)
            </button>
            <button
              type="button"
              onClick={() => setShift('NIGHT')}
              className={`px-3 py-1 text-xs font-medium rounded cursor-pointer whitespace-nowrap ${
                shift === 'NIGHT' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
              }`}
            >
              กะดึก (20.00–08.00)
            </button>
          </div>
        </div>
      </div>

      {/* Ratio Configuration Bar */}
      <div className="bg-white border border-slate-200 rounded-lg p-3.5 flex flex-wrap items-center justify-between gap-3 text-xs">
        <div className="flex flex-wrap items-center gap-4">
          <label className="inline-flex items-center gap-1.5 text-slate-700">
            <span>ฉีด (IP/IO): 1 คน ต่อ</span>
            <input
              type="number"
              min={1}
              max={6}
              value={injRatio}
              onChange={(e) => setInjRatio(Math.max(1, Number(e.target.value) || 1))}
              className="w-12 px-1.5 py-1 border border-slate-300 rounded text-center font-mono-num font-semibold"
            />
            <span>เครื่อง</span>
          </label>
          <label className="inline-flex items-center gap-1.5 text-slate-700">
            <span>เป่า (AB/IB/B): 1 คน ต่อ</span>
            <input
              type="number"
              min={1}
              max={6}
              value={blowRatio}
              onChange={(e) => setBlowRatio(Math.max(1, Number(e.target.value) || 1))}
              className="w-12 px-1.5 py-1 border border-slate-300 rounded text-center font-mono-num font-semibold"
            />
            <span>เครื่อง</span>
          </label>
          <label className="inline-flex items-center gap-1.5 text-slate-700">
            <span>แก้ว (TF): 1 คน ต่อ</span>
            <input
              type="number"
              min={1}
              max={6}
              value={tfRatio}
              onChange={(e) => setTfRatio(Math.max(1, Number(e.target.value) || 1))}
              className="w-12 px-1.5 py-1 border border-slate-300 rounded text-center font-mono-num font-semibold"
            />
            <span>เครื่อง</span>
          </label>
          <label className="inline-flex items-center gap-1.5 text-slate-700 cursor-pointer">
            <input
              type="checkbox"
              checked={requireSetter}
              onChange={(e) => setRequireSetter(e.target.checked)}
            />
            <span>ต้องมีช่างตั้งแม่พิมพ์ประจำกะ</span>
          </label>
        </div>

        <button
          type="button"
          disabled={savingRatios}
          onClick={() => void handleSaveRatioSettings()}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-slate-900 hover:bg-slate-800 text-white rounded font-medium cursor-pointer"
        >
          <Save className="w-3.5 h-3.5" />
          บันทึกอัตราส่วนเป็นค่าเริ่มต้น
        </button>
      </div>

      {feedback && (
        <div className="bg-emerald-50 border border-emerald-200 rounded-lg px-4 py-2 text-xs text-emerald-900 flex items-center justify-between">
          <span>{feedback}</span>
          <button type="button" onClick={() => setFeedback(null)} className="underline cursor-pointer">
            ปิด
          </button>
        </div>
      )}

      {/* Holiday Banner */}
      {report.isHoliday && (
        <div className="bg-amber-50 border border-amber-300 rounded-lg px-4 py-3 text-xs text-amber-950 flex items-center gap-2 font-medium">
          <CalendarOff className="w-4 h-4 text-amber-700 shrink-0" />
          <span>
            วันที่ {formatThaiDate(dateIso)} ตรงกับวันหยุดโรงงาน (14_วันหยุด): {report.holidayName}
          </span>
        </div>
      )}

      {/* Red Manpower Shortage Alert Banner */}
      {report.hasShortage ? (
        <div className="bg-red-50 border border-red-300 rounded-lg p-4 text-xs text-red-950 flex items-start gap-3">
          <AlertTriangle className="w-5 h-5 text-red-700 shrink-0 mt-0.5" />
          <div>
            <div className="font-bold text-sm text-red-800">
              แจ้งเตือนกำลังคนไม่พอเดินเครื่อง ({report.shiftLabel} · {formatThaiDate(dateIso)})
            </div>
            <div className="mt-1 text-red-900">{report.shortageBannerText}</div>
          </div>
        </div>
      ) : (
        <div className="bg-emerald-50 border border-emerald-200 rounded-lg p-3.5 text-xs text-emerald-900 flex items-center gap-2 font-medium">
          <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" />
          <span>
            กำลังคนเพียงพอสำหรับเครื่องจักรที่เดินผลิตทั้งหมด {report.runningMachinesCount} เครื่องใน{report.shiftLabel}
          </span>
        </div>
      )}

      {/* KPI Strip */}
      <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
        <div className="bg-white border border-slate-200 rounded-lg p-3.5">
          <div className="text-xs text-slate-500">เครื่องจักรเดินผลิตในกะนี้</div>
          <div className="mt-1 text-2xl font-bold font-mono-num tabular-nums text-slate-900">
            {formatNum(report.runningMachinesCount)}
          </div>
          <div className="text-[11px] text-slate-500">
            ฉีด {report.injectionRunningCount} · เป่า {report.blowRunningCount} · แก้ว {report.tfRunningCount}
          </div>
        </div>
        <div className="bg-white border border-slate-200 rounded-lg p-3.5">
          <div className="text-xs text-slate-500">พนักงานคุมเครื่องที่ต้องการ</div>
          <div className="mt-1 text-2xl font-bold font-mono-num tabular-nums text-slate-900">
            {formatNum(report.requiredOperators)} คน
          </div>
          <div className="text-[11px] text-slate-500">ตามอัตราส่วนที่กำหนด</div>
        </div>
        <div className="bg-white border border-slate-200 rounded-lg p-3.5">
          <div className="text-xs text-slate-500">พนักงานพร้อมปฏิบัติงาน</div>
          <div
            className={`mt-1 text-2xl font-bold font-mono-num tabular-nums ${
              report.operatorShortfall > 0 ? 'text-red-700' : 'text-emerald-700'
            }`}
          >
            {formatNum(report.availableOperators)} คน
          </div>
          <div className="text-[11px] text-slate-500">
            {report.operatorShortfall > 0 ? `ขาดอีก ${report.operatorShortfall} คน` : 'ครบตามจำนวน'}
          </div>
        </div>
        <div className="bg-white border border-slate-200 rounded-lg p-3.5">
          <div className="text-xs text-slate-500">ช่างตั้งแม่พิมพ์ (Setter)</div>
          <div
            className={`mt-1 text-2xl font-bold font-mono-num tabular-nums ${
              report.moldSetterShortfall > 0 ? 'text-red-700' : 'text-slate-900'
            }`}
          >
            {formatNum(report.moldSettersAvailable)} คน
          </div>
          <div className="text-[11px] text-slate-500">
            {report.moldSetterShortfall > 0 ? 'ขาดช่างตั้งแม่พิมพ์!' : 'พร้อมประจำกะ'}
          </div>
        </div>
        <div className="bg-white border border-slate-200 rounded-lg p-3.5">
          <div className="text-xs text-slate-500">พนักงานลาหยุดในกะนี้</div>
          <div className="mt-1 text-2xl font-bold font-mono-num tabular-nums text-amber-700">
            {formatNum(report.leaveStaffCount)} คน
          </div>
          <div className="text-[11px] text-slate-500">หักออกจากกำลังพลอัตโนมัติ</div>
        </div>
      </div>

      {/* Running Machines Staffing & Quick Assignment */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        <section className="lg:col-span-2 bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-900">
              ตารางจัดคนลงเครื่องจักรที่เดินผลิต ({report.runningMachinesCount} เครื่อง)
            </h2>
          </div>
          {report.machineStatuses.length === 0 ? (
            <div className="p-6 text-xs text-slate-500">
              ไม่พบเครื่องจักรที่มีใบสั่งผลิตซ้อนในช่วงเวลาของ{report.shiftLabel} วันที่ {formatThaiDate(dateIso)}
            </div>
          ) : (
            <div className="overflow-x-auto max-h-[60vh]">
              <table className="w-full text-xs text-left">
                <thead className="kpac-yellow-th sticky top-0 border-b border-slate-300 whitespace-nowrap">
                  <tr>
                    <th className="px-3 py-2">เครื่อง</th>
                    <th className="px-3 py-2">ใบสั่งผลิตที่กำลังเดิน</th>
                    <th className="px-3 py-2">ผู้คุมเครื่องในกะ</th>
                    <th className="px-3 py-2">มอบหมายเพิ่ม</th>
                    <th className="px-3 py-2 text-center">OT</th>
                    <th className="px-3 py-2">สถานะ</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {report.machineStatuses.map((ms) => (
                    <tr
                      key={ms.machine.id}
                      className={!ms.hasOperatorCoverage ? 'bg-red-50/70' : 'hover:bg-slate-50'}
                    >
                      <td className="px-3 py-2 font-mono-num font-bold text-slate-900 whitespace-nowrap">
                        {ms.machine.code}
                        <div className="text-[10px] font-normal text-slate-500">{ms.machine.group}</div>
                      </td>
                      <td className="px-3 py-2">
                        {ms.activeOrder ? (
                          <div>
                            <div className="font-mono-num font-semibold text-slate-900">
                              {ms.activeOrder.jobNo}
                            </div>
                            <div className="text-slate-600">{ms.activeOrder.productName}</div>
                          </div>
                        ) : (
                          '-'
                        )}
                      </td>
                      <td className="px-3 py-2">
                        {ms.assignedStaff.length === 0 ? (
                          <span className="text-red-700 font-semibold">ไม่มีผู้คุมเครื่อง</span>
                        ) : (
                          <div className="flex flex-wrap gap-1.5">
                            {ms.assignedStaff.map((st) => (
                              <span
                                key={st.id}
                                className="inline-flex items-center gap-1 px-2 py-0.5 bg-slate-100 border border-slate-300 rounded text-[11px] text-slate-800"
                              >
                                {st.nickname || st.fullName}
                                <button
                                  type="button"
                                  onClick={() => void handleUnassignStaffFromMachine(st, ms.machine.code)}
                                  title="นำออกจากเครื่องนี้"
                                  className="text-slate-500 hover:text-red-700 font-bold cursor-pointer"
                                >
                                  ×
                                </button>
                              </span>
                            ))}
                          </div>
                        )}
                      </td>
                      <td className="px-3 py-2">
                        <div className="inline-flex items-center gap-1">
                          <UserPlus className="w-3.5 h-3.5 text-slate-400" />
                          <select
                            aria-label={`เพิ่มพนักงานลงเครื่อง ${ms.machine.code}`}
                            value=""
                            onChange={(e) => void handleAssignStaffToMachine(e.target.value, ms.machine.code)}
                            className="px-2 py-1 border border-slate-300 rounded bg-white text-[11px]"
                          >
                            <option value="">+ เพิ่มผู้คุม...</option>
                            {report.availableStaffList.map((st) => (
                              <option key={st.id} value={st.id}>
                                {st.code} · {st.nickname || st.fullName} ({st.role})
                              </option>
                            ))}
                          </select>
                        </div>
                      </td>
                      <td className="px-3 py-2 text-center">
                        {ms.activeOrder && (
                          <button
                            type="button"
                            onClick={() => void handleToggleOrderOt(ms.activeOrder!)}
                            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded border text-[11px] cursor-pointer ${
                              ms.activeOrder.isOT
                                ? 'bg-slate-900 text-white border-slate-900'
                                : 'bg-white text-slate-600 border-slate-300 hover:bg-slate-50'
                            }`}
                          >
                            <Zap className="w-3 h-3" />
                            {ms.activeOrder.isOT ? 'OT เปิด' : 'ปกติ'}
                          </button>
                        )}
                      </td>
                      <td className="px-3 py-2 whitespace-nowrap font-semibold">
                        {ms.hasOperatorCoverage ? (
                          <span className="text-emerald-700">มีผู้ดูแลครบ</span>
                        ) : (
                          <span className="text-red-700">ขาดคนคุม</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        {/* Staff Attendance & Leave Panel */}
        <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-200 flex items-center gap-2">
            <Users className="w-4 h-4 text-[#991B1B]" />
            <h2 className="text-sm font-semibold text-slate-900">
              รายชื่อพนักงานในกะ ({report.availableStaffList.length + report.leaveStaffList.length} คน)
            </h2>
          </div>
          <div className="divide-y divide-slate-100 max-h-[60vh] overflow-y-auto text-xs">
            {activeAllRoster
              .filter((w) => w.shift === shift || w.shift === 'BOTH')
              .map((st) => {
                const isLeave = st.status === 'LEAVE';
                return (
                  <div
                    key={st.id}
                    className={`px-4 py-2.5 flex items-center justify-between gap-2 ${
                      isLeave ? 'bg-amber-50/60' : ''
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="font-medium text-slate-900 truncate">
                        <span className="font-mono-num text-slate-500 mr-1.5">{st.code}</span>
                        {st.fullName} {st.nickname ? `(${st.nickname})` : ''}
                      </div>
                      <div className="text-[11px] text-slate-500 truncate">
                        {st.role} · เครื่อง: {st.assignedMachines.join(', ') || 'ยังไม่กำหนด'}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => void handleToggleStaffLeave(st)}
                      className={`px-2.5 py-1 rounded border text-[11px] font-semibold shrink-0 cursor-pointer ${
                        isLeave
                          ? 'bg-amber-100 border-amber-400 text-amber-900'
                          : 'bg-emerald-50 border-emerald-300 text-emerald-800 hover:bg-emerald-100'
                      }`}
                    >
                      {isLeave ? 'ลาหยุด' : 'มาทำงาน'}
                    </button>
                  </div>
                );
              })}
            {activeAllRoster.filter((w) => w.shift === shift || w.shift === 'BOTH').length === 0 && (
              <div className="p-6 text-center text-slate-500">
                ยังไม่มีรายชื่อพนักงานในกะนี้ (สามารถเพิ่มได้ที่หน้าข้อมูลหลัก 15_พนักงาน)
              </div>
            )}
          </div>
        </section>
      </div>
    </div>
  );
};
