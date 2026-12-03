import type { OrderStatus } from '../types/erp';

export const ORDER_STATUS_META: Record<
  OrderStatus,
  { label: string; textClass: string; rowClass: string; barColor: string }
> = {
  DRAFT: {
    label: 'ยังไม่ยืนยัน',
    textClass: 'text-red-700 font-semibold',
    rowClass: 'bg-red-50/70',
    barColor: '#DC2626',
  },
  PLANNED: {
    label: 'รอผลิต',
    textClass: 'text-slate-600',
    rowClass: 'bg-white',
    barColor: '#475569',
  },
  RUNNING: {
    label: 'กำลังเดิน',
    textClass: 'text-amber-700 font-semibold',
    rowClass: 'bg-amber-50/40',
    barColor: '#D97706',
  },
  DONE: {
    label: 'ครบ',
    textClass: 'text-emerald-700 font-semibold',
    rowClass: 'bg-emerald-50/40',
    barColor: '#16A34A',
  },
  CUT: {
    label: 'ตัดจบ',
    textClass: 'text-slate-700 font-semibold',
    rowClass: 'bg-slate-100/80',
    barColor: '#64748B',
  },
  BUMPED: {
    label: 'ตกแผน',
    textClass: 'text-orange-700 font-semibold',
    rowClass: 'bg-orange-50/60',
    barColor: '#EA580C',
  },
  FINISHED_EARLY: {
    label: 'จบเร็วกว่าแผน',
    textClass: 'text-teal-700 font-semibold',
    rowClass: 'bg-teal-50/50',
    barColor: '#0D9488',
  },
  REPAIR: {
    label: 'ซ่อม',
    textClass: 'text-rose-700 font-semibold',
    rowClass: 'bg-rose-50/70',
    barColor: '#E11D48',
  },
};

export function getGanttBarColor(colorText: string, status: OrderStatus, isOT: boolean, isInsert: boolean): string {
  if (status === 'DRAFT') return '#DC2626'; // แถวสีแดง = ยังไม่ยืนยัน
  if (isInsert) return '#EA580C'; // ส้ม = ใบใหม่/แทรกแผน
  if (status === 'DONE') return '#16A34A';
  if (status === 'REPAIR') return '#9F1239';
  if (colorText.includes('แดง')) return '#B91C1C';
  if (colorText.includes('ทองแดง')) return '#B45309';
  if (colorText.includes('ทอง') || colorText.includes('เหลือง')) return '#CA8A04';
  if (colorText.includes('ดำ') || isOT) return '#1E293B';
  if (colorText.includes('ขาว') || colorText.includes('ใส')) return '#475569';
  if (colorText.includes('เขียว')) return '#15803D';
  if (colorText.includes('ฟ้า') || colorText.includes('น้ำเงิน')) return '#1D4ED8';
  if (colorText.includes('น้ำตาล')) return '#78350F';
  return '#334155';
}

export function formatNum(n: number | null | undefined, decimals = 0): string {
  if (n === null || n === undefined || Number.isNaN(n)) return '-';
  return n.toLocaleString('th-TH', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
}
