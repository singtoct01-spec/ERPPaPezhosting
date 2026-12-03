import { addMinutes, differenceInMinutes, format, isValid, parseISO } from 'date-fns';

const THAI_MONTHS_SHORT = [
  'ม.ค.',
  'ก.พ.',
  'มี.ค.',
  'เม.ย.',
  'พ.ค.',
  'มิ.ย.',
  'ก.ค.',
  'ส.ค.',
  'ก.ย.',
  'ต.ค.',
  'พ.ย.',
  'ธ.ค.',
];

/**
 * Convert Buddhist Era date string "dd/mm/yyyy" (e.g. "30/11/2569") to ISO "2026-11-30".
 * Also handles already-CE dates like "30/11/2026" or ISO "2026-11-30".
 */
export function parseThaiDateToISO(input: string): {
  isoDate: string | null;
  beYear: number | null;
  warning?: string;
} {
  const trimmed = (input ?? '').trim();
  if (!trimmed) return { isoDate: null, beYear: null };

  // Handle ISO YYYY-MM-DD
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    const [y, m, d] = trimmed.split('-').map(Number);
    const ceYear = y > 2400 ? y - 543 : y;
    const beYear = y > 2400 ? y : y + 543;
    const iso = `${String(ceYear).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    return { isoDate: iso, beYear };
  }

  const m = trimmed.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{2,4})$/);
  if (!m) {
    return { isoDate: null, beYear: null, warning: `รูปแบบวันที่ไม่ถูกต้อง: "${trimmed}"` };
  }

  const day = Number(m[1]);
  const month = Number(m[2]);
  let rawYear = Number(m[3]);
  if (rawYear < 100) {
    rawYear += 2500;
  }

  const beYear = rawYear > 2400 ? rawYear : rawYear + 543;
  const ceYear = rawYear > 2400 ? rawYear - 543 : rawYear;

  if (month < 1 || month > 12 || day < 1 || day > 31) {
    return { isoDate: null, beYear, warning: `วันที่หรือเดือนผิดปกติ: "${trimmed}"` };
  }

  const iso = `${String(ceYear).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  const dt = new Date(`${iso}T00:00:00`);
  if (!isValid(dt) || dt.getMonth() + 1 !== month || dt.getDate() !== day) {
    return { isoDate: null, beYear, warning: `ไม่พบวันที่ในปฏิทิน: "${trimmed}"` };
  }

  let warning: string | undefined;
  if (beYear < 2568 || beYear > 2571) {
    warning = `ปี พ.ศ. ผิดปกติ (${beYear}) ในวันที่ "${trimmed}" กรุณาตรวจสอบก่อนบันทึก`;
  }

  return { isoDate: iso, beYear, warning };
}

/**
 * Parse Thai datetime like "30/11/2569 01.00" or "01/12/2569 24.00" or "2026-12-01T08:00"
 */
export function parseThaiDateTimeToISO(input: string): {
  isoDateTime: string | null;
  warning?: string;
} {
  const trimmed = (input ?? '').trim();
  if (!trimmed) return { isoDateTime: null };

  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(trimmed)) {
    return { isoDateTime: trimmed.slice(0, 16) };
  }

  const parts = trimmed.split(/\s+/);
  const datePart = parts[0];
  const timePart = parts[1] ?? '00.00';

  const dateParsed = parseThaiDateToISO(datePart);
  if (!dateParsed.isoDate) {
    return { isoDateTime: null, warning: dateParsed.warning ?? `อ่านวันที่ไม่ได้: "${trimmed}"` };
  }

  const tm = timePart.match(/^(\d{1,2})[.:](\d{2})$/);
  if (!tm) {
    return {
      isoDateTime: `${dateParsed.isoDate}T00:00`,
      warning: `รูปแบบเวลาไม่ชัดเจน (${timePart}) ใน "${trimmed}"`,
    };
  }

  let hh = Number(tm[1]);
  const mm = Number(tm[2]);

  if (hh === 24 && mm === 0) {
    const dt = parseISO(`${dateParsed.isoDate}T00:00`);
    const nextDay = addMinutes(dt, 24 * 60);
    return {
      isoDateTime: format(nextDay, "yyyy-MM-dd'T'HH:mm"),
      warning: dateParsed.warning,
    };
  }

  if (hh < 0 || hh > 23 || mm < 0 || mm > 59) {
    return {
      isoDateTime: `${dateParsed.isoDate}T00:00`,
      warning: `เวลาไม่ถูกต้อง (${timePart}) ใน "${trimmed}"`,
    };
  }

  return {
    isoDateTime: `${dateParsed.isoDate}T${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`,
    warning: dateParsed.warning,
  };
}

/** Format ISO date "2026-11-30" -> "30/11/2569" */
export function formatThaiDate(isoDate?: string | null): string {
  if (!isoDate) return '-';
  const dateOnly = isoDate.slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateOnly)) return isoDate;
  const [y, m, d] = dateOnly.split('-').map(Number);
  return `${String(d).padStart(2, '0')}/${String(m).padStart(2, '0')}/${y + 543}`;
}

/** Format ISO date "2026-11-30" -> "30 พ.ย." */
export function formatThaiShortDate(isoDate?: string | null): string {
  if (!isoDate) return '-';
  const dateOnly = isoDate.slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateOnly)) return isoDate;
  const [, m, d] = dateOnly.split('-').map(Number);
  return `${d} ${THAI_MONTHS_SHORT[m - 1] ?? ''}`;
}

/** Format ISO datetime "2026-11-30T14:00" -> "30/11/2569 14.00 น." */
export function formatThaiDateTime(isoDateTime?: string | null, withSuffix = true): string {
  if (!isoDateTime) return '-';
  const dt = parseISO(isoDateTime);
  if (!isValid(dt)) return isoDateTime;
  const d = String(dt.getDate()).padStart(2, '0');
  const m = String(dt.getMonth() + 1).padStart(2, '0');
  const y = dt.getFullYear() + 543;
  const hh = String(dt.getHours()).padStart(2, '0');
  const mm = String(dt.getMinutes()).padStart(2, '0');
  return `${d}/${m}/${y} ${hh}.${mm}${withSuffix ? ' น.' : ''}`;
}

/** Format time only "14.00 น." */
export function formatThaiTime(isoDateTime?: string | null): string {
  if (!isoDateTime) return '-';
  const dt = parseISO(isoDateTime);
  if (!isValid(dt)) return '-';
  const hh = String(dt.getHours()).padStart(2, '0');
  const mm = String(dt.getMinutes()).padStart(2, '0');
  return `${hh}.${mm} น.`;
}

export function addHoursToISO(isoDateTime: string, hours: number): string {
  const dt = parseISO(isoDateTime);
  if (!isValid(dt)) return isoDateTime;
  const result = addMinutes(dt, Math.round(hours * 60));
  return format(result, "yyyy-MM-dd'T'HH:mm");
}

export function diffHoursBetweenISO(startIso?: string | null, endIso?: string | null): number {
  if (!startIso || !endIso) return 0;
  const a = parseISO(startIso);
  const b = parseISO(endIso);
  if (!isValid(a) || !isValid(b)) return 0;
  return Number((differenceInMinutes(b, a) / 60).toFixed(1));
}

export function isFridayBackupNeeded(lastBackupAt: string | null, now = new Date()): boolean {
  const isFriday = now.getDay() === 5;
  if (!isFriday) return false;
  if (!lastBackupAt) return true;
  const last = new Date(lastBackupAt);
  return last.toDateString() !== now.toDateString();
}
