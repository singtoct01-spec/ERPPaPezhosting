import * as XLSX from 'xlsx';
import type { ProductionOrder } from '../types/erp';
import type { StockMatrixRow } from '../domain/stock';
import { formatThaiDate, formatThaiDateTime } from './thaiDate';

const STATUS_LABEL: Record<string, string> = {
  DRAFT: 'ยังไม่ยืนยัน',
  PLANNED: '',
  RUNNING: 'กำลังเดิน',
  DONE: 'ครบ',
  CUT: 'ตัดจบ',
  BUMPED: 'ตกแผน',
  FINISHED_EARLY: 'จบเร็วกว่าแผน',
  REPAIR: 'ซ่อม',
};

/**
 * Export KPAC Production Plan Excel matching original KPAC form layout:
 * - Company & Plan Header (แผนการผลิตเครื่องฉีด / เครื่องเป่า / เครื่องแก้ว ประจำวันที่ ... REV.xx)
 * - Yellow table header row
 * - Machine fill-down grouping
 * - Footer notes
 */
export function exportKpacPlanExcel(params: {
  orders: ProductionOrder[];
  periodLabel: string;
  revLabel: string;
  sectionTitle?: string;
}): void {
  const { orders, periodLabel, revLabel, sectionTitle = 'แผนการผลิตเครื่องฉีด / เครื่องเป่า / เครื่องแก้ว' } = params;

  const sorted = [...orders].sort((a, b) => {
    if (a.machineCode !== b.machineCode) return a.machineCode.localeCompare(b.machineCode);
    return a.seq - b.seq;
  });

  const rows: (string | number)[][] = [
    ['บริษัท เคแพค อินดัสทรี จำกัด (KPAC)'],
    [`${sectionTitle} ประจำวันที่ ${periodLabel} ${revLabel}`],
    [],
    [
      'เครื่อง',
      'รายการสินค้า',
      'รหัสแม่พิมพ์',
      'Cap ต่อกะ',
      'ยอดผลิต',
      'สี / พรีฟอร์ม',
      'เริ่มผลิต (วันที่/เวลา)',
      'กำหนดแล้วเสร็จ (วันที่/เวลา)',
      'เลขที่ใบสั่งผลิต',
      'หมายเหตุ',
      'สถานะ',
      'ยอดการผลิตได้',
      'ยอดคงเหลือ',
    ],
  ];

  let prevMachine = '';
  for (const o of sorted) {
    const showMachine = o.machineCode !== prevMachine ? o.machineCode : '';
    prevMachine = o.machineCode;
    rows.push([
      showMachine,
      o.productName,
      o.moldCode,
      o.capPerShift,
      o.targetQty,
      o.preformOrColorRaw || o.color || '',
      formatThaiDateTime(o.plannedStart, false),
      formatThaiDateTime(o.plannedEnd, false),
      o.jobNo,
      o.remark,
      o.rawStatusText || STATUS_LABEL[o.status] || '',
      o.producedQty,
      o.remainingQty,
    ]);
  }

  rows.push([]);
  rows.push(['หมายเหตุ: แถวสีแดง = ยังไม่ยืนยัน, แถวสีส้ม = ใบใหม่/แทรกแผน, สถานะ ครบ = ผลิตครบยอด, ตัดจบ = ปิดยอดก่อนกำหนด']);

  const ws = XLSX.utils.aoa_to_sheet(rows);
  ws['!cols'] = [
    { wch: 10 },
    { wch: 20 },
    { wch: 14 },
    { wch: 11 },
    { wch: 12 },
    { wch: 16 },
    { wch: 18 },
    { wch: 18 },
    { wch: 14 },
    { wch: 36 },
    { wch: 12 },
    { wch: 14 },
    { wch: 14 },
  ];

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, `${revLabel}`);
  XLSX.writeFile(wb, `KPAC_แผนการผลิต_${revLabel}.xlsx`);
}

export function exportStockMatrixExcel(rows: StockMatrixRow[], dates: string[]): void {
  const header = [
    'หมวด',
    'รหัสสินค้า',
    'ชื่อสินค้า',
    'หน่วย',
    'พรีฟอร์ม',
    'ใช้คู่กับ',
    'ยอดเมื่อวาน',
    'โรงเก่า',
    'โรงใหม่',
    'รวมคงเหลือ',
  ];
  for (const d of dates) {
    const label = formatThaiDate(d);
    header.push(`${label} ผลิต`, `${label} CT`, `${label} ออก`, `${label} คงเหลือ`);
  }

  const data: (string | number)[][] = [
    ['บริษัท เคแพค อินดัสทรี จำกัด — รายงานยอดสินค้า (รวมทุกยอด)'],
    [],
    header,
  ];

  for (const r of rows) {
    const line: (string | number)[] = [
      r.product.category,
      r.product.code,
      r.product.name,
      r.product.unit,
      r.product.preformCode,
      r.product.pairedWith,
      r.openingTotal,
      r.oldFactoryQty,
      r.newFactoryQty,
      r.totalQty,
    ];
    for (const d of dates) {
      const cell = r.daily[d];
      line.push(
        cell?.produced ?? 0,
        cell?.ctAvg ?? '',
        cell?.issued ?? 0,
        cell?.endingBalance ?? r.totalQty
      );
    }
    data.push(line);
  }

  const ws = XLSX.utils.aoa_to_sheet(data);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'รายงานยอดสินค้า');
  XLSX.writeFile(wb, `KPAC_รายงานยอดสินค้า.xlsx`);
}

export function exportGenericReportExcel(
  sheetName: string,
  fileName: string,
  headers: string[],
  rows: (string | number)[][]
): void {
  const ws = XLSX.utils.aoa_to_sheet([headers, ...rows]);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, sheetName.slice(0, 31));
  XLSX.writeFile(wb, fileName);
}

export function downloadTextFile(filename: string, content: string, mime = 'application/json'): void {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}
