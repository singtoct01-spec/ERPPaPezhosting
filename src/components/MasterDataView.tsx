import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowUpDown,
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  Edit3,
  Plus,
  RotateCcw,
  Save,
  Search,
  SlidersHorizontal,
  Trash2,
  X,
} from 'lucide-react';
import type {
  AppSettings,
  AuditLog,
  BomItem,
  ColorMaster,
  DailyProduction,
  DataHealthFilter,
  FactoryHoliday,
  Machine,
  MachineGroup,
  MachineKind,
  MachineStatus,
  MasterTabKey,
  Mold,
  MoldStatus,
  OrderStatus,
  Product,
  ProductionOrder,
  ProductType,
  RawMaterial,
  ResinFormula,
  RunMode,
  StockLedger,
  Warehouse,
  Workforce,
} from '../types/erp';
import { addAuditLog, adjustStockEntry, db, undoAuditLogEntry } from '../db/database';
import { computeDataHealth } from '../domain/dataHealth';
import { computeStockBalances } from '../domain/stock';
import { cascadeMachineQueue, recalculateOrderEnd } from '../domain/scheduling';
import {
  validateInlineOrderEdit,
  validateInlineResinGroupSum,
} from '../parsers/masterWorkbookParser';
import { formatThaiDate, formatThaiDateTime } from '../utils/thaiDate';
import { formatNum } from './ErpBadges';

interface MasterDataViewProps {
  products: Product[];
  rawMaterials: RawMaterial[];
  molds: Mold[];
  machines: Machine[];
  bomItems: BomItem[];
  workforce: Workforce[];
  resinFormulas: ResinFormula[];
  warehouses: Warehouse[];
  colors: ColorMaster[];
  runModes: RunMode[];
  holidays: FactoryHoliday[];
  orders: ProductionOrder[];
  dailyProductions: DailyProduction[];
  stockLedger: StockLedger[];
  auditLogs: AuditLog[];
  settings: AppSettings | null;
  initialTab?: MasterTabKey;
  healthFilter?: DataHealthFilter;
  onClearHealthFilter?: () => void;
  onRefresh: () => Promise<void>;
}

const TAB_ITEMS: { key: MasterTabKey; label: string }[] = [
  { key: 'PRODUCTS', label: '01 สินค้า' },
  { key: 'RAW_MATERIALS', label: '02 วัตถุดิบ' },
  { key: 'MOLDS', label: '03 แม่พิมพ์' },
  { key: 'MACHINES', label: '04 เครื่องจักร' },
  { key: 'BOM', label: '05 สูตร BOM' },
  { key: 'WORKFORCE', label: '15 พนักงาน' },
  { key: 'RESIN', label: '06 สูตรเม็ด' },
  { key: 'OPENING_STOCK', label: '07 สต๊อกยกมา' },
  { key: 'ORDERS', label: '09 ใบสั่งผลิต' },
  { key: 'DAILY_PROD', label: '10 ยอดผลิตรายวัน' },
  { key: 'COLORS', label: '11 สี' },
  { key: 'WAREHOUSES', label: '12 คลัง' },
  { key: 'RUN_MODES', label: '13 โหมดเดินเครื่อง' },
  { key: 'HOLIDAYS', label: '14 วันหยุด' },
  { key: 'SETTINGS', label: 'ตั้งค่าระบบ' },
];

const TAB_SHEET_LABEL: Record<MasterTabKey, string> = {
  PRODUCTS: '01_สินค้า',
  RAW_MATERIALS: '02_วัตถุดิบ',
  MOLDS: '03_แม่พิมพ์',
  MACHINES: '04_เครื่องจักร',
  BOM: '05_สูตรBOM',
  WORKFORCE: '15_พนักงาน',
  RESIN: '06_สูตรเม็ด',
  OPENING_STOCK: '07_สต๊อกยกมา',
  ORDERS: '09_ใบสั่งผลิต',
  DAILY_PROD: '10_ยอดผลิตรายวัน',
  COLORS: '11_สี',
  WAREHOUSES: '12_คลัง',
  RUN_MODES: '13_โหมดเดินเครื่อง',
  HOLIDAYS: '14_วันหยุด',
  SETTINGS: 'ตั้งค่าระบบ',
};

const PRODUCT_TYPE_LABELS: Record<ProductType, string> = {
  PREFORM: 'พรีฟอร์ม',
  BOTTLE: 'ขวด/กระปุก',
  CAP: 'ฝา',
  CUP: 'แก้ว/ถ้วย',
  SET: 'ชุดสินค้า',
  OTHER: 'อื่นๆ',
};

const ORDER_STATUS_LABELS: Record<OrderStatus, string> = {
  DRAFT: 'ร่าง',
  PLANNED: 'รอผลิต',
  RUNNING: 'กำลังผลิต',
  DONE: 'ครบ',
  CUT: 'ตัดจบ',
  BUMPED: 'ตกแผน',
  FINISHED_EARLY: 'เสร็จก่อนกำหนด',
  REPAIR: 'ซ่อม',
};

const MACHINE_STATUS_LABELS: Record<MachineStatus, string> = {
  ACTIVE: 'ใช้งาน',
  MAINTENANCE: 'ซ่อม',
  STOPPED: 'ปิด',
};

const HEALTH_FILTER_LABELS: Record<DataHealthFilter, string> = {
  NONE: '',
  MISSING_PREFORM_BOM: 'กำลังกรอง: สินค้า (ขวด/ชุด) ที่ยังไม่มีพรีฟอร์มหรือสูตร BOM',
  MISSING_MOLD_SPEC: 'กำลังกรอง: แม่พิมพ์ที่ยังไม่มีข้อมูล Cavity หรือ Cycle Time',
  INVALID_RESIN_OR_RM: 'กำลังกรอง: สูตรเม็ดไม่ครบ 100% หรืออ้างรหัสวัตถุดิบไม่ถูกต้อง',
  MISSING_ORDER_MOLD: 'กำลังกรอง: ใบสั่งผลิตที่อ้างรหัสแม่พิมพ์ไม่มีในระบบ',
};

const PAGE_SIZE = 25;

type GenericRow = Record<string, any>;

interface PendingImpactConfirm {
  message: string;
  onConfirm: () => Promise<void>;
}

interface RefBlockModal {
  entityLabel: string;
  reason: string;
  disableLabel: string;
  onDisable: () => Promise<void>;
}

export const MasterDataView: React.FC<MasterDataViewProps> = ({
  products,
  rawMaterials,
  molds,
  machines,
  bomItems,
  workforce,
  resinFormulas,
  warehouses,
  colors,
  runModes,
  holidays,
  orders,
  dailyProductions,
  stockLedger,
  auditLogs,
  settings,
  initialTab,
  healthFilter = 'NONE',
  onClearHealthFilter,
  onRefresh,
}) => {
  const [tab, setTab] = useState<MasterTabKey>(initialTab ?? 'PRODUCTS');
  const [search, setSearch] = useState('');
  const [subFilter, setSubFilter] = useState('ALL');
  const [showDeleted, setShowDeleted] = useState(false);
  const [sortField, setSortField] = useState<string>('');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc');
  const [page, setPage] = useState(1);

  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftRow, setDraftRow] = useState<GenericRow | null>(null);
  const [isNewDraft, setIsNewDraft] = useState(false);
  const [inlineError, setInlineError] = useState<string | null>(null);

  // Bulk edit bar state
  const [bulkField, setBulkField] = useState('');
  const [bulkValue, setBulkValue] = useState('');

  // Feedback & confirmation modals
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);
  const [pendingImpact, setPendingImpact] = useState<PendingImpactConfirm | null>(null);
  const [refBlock, setRefBlock] = useState<RefBlockModal | null>(null);

  // Quick ADJUST modal for locked PRODUCED/ISSUED ledger rows
  const [showAdjustModal, setShowAdjustModal] = useState(false);
  const [adjProdId, setAdjProdId] = useState('');
  const [adjWhId, setAdjWhId] = useState('wh-new');
  const [adjDelta, setAdjDelta] = useState('');
  const [adjDate, setAdjDate] = useState('2026-12-01');
  const [adjReason, setAdjReason] = useState('');

  // Settings form state
  const [shiftHours, setShiftHours] = useState(String(settings?.defaultShiftHours ?? 12));
  const [autoBom, setAutoBom] = useState(Boolean(settings?.autoDeductPreformBom));
  const [overPct, setOverPct] = useState(String(settings?.overProductionAlertPct ?? 10));
  const [planRev, setPlanRev] = useState(settings?.activePlanRev ?? 'REV.02');
  const [planPeriod, setPlanPeriod] = useState(settings?.planPeriodLabel ?? '30-06 ธันวาคม 2569');
  const [injRatio, setInjRatio] = useState(String(settings?.injMachinesPerOperator ?? 2));
  const [blowRatio, setBlowRatio] = useState(String(settings?.blowMachinesPerOperator ?? 1));
  const [tfRatio, setTfRatio] = useState(String(settings?.tfMachinesPerOperator ?? 1));
  const [requireSetter, setRequireSetter] = useState(
    settings?.requireMoldSetterPerShift !== false
  );

  useEffect(() => {
    if (initialTab) {
      setTab(initialTab);
    }
  }, [initialTab]);

  useEffect(() => {
    if (settings) {
      setShiftHours(String(settings.defaultShiftHours ?? 12));
      setAutoBom(Boolean(settings.autoDeductPreformBom));
      setOverPct(String(settings.overProductionAlertPct ?? 10));
      setPlanRev(settings.activePlanRev ?? 'REV.02');
      setPlanPeriod(settings.planPeriodLabel ?? '30-06 ธันวาคม 2569');
      setInjRatio(String(settings.injMachinesPerOperator ?? 2));
      setBlowRatio(String(settings.blowMachinesPerOperator ?? 1));
      setTfRatio(String(settings.tfMachinesPerOperator ?? 1));
      setRequireSetter(settings.requireMoldSetterPerShift !== false);
    }
  }, [settings]);

  useEffect(() => {
    setSearch('');
    setSubFilter('ALL');
    setPage(1);
    setSelectedIds(new Set());
    setEditingId(null);
    setDraftRow(null);
    setIsNewDraft(false);
    setInlineError(null);
    setSortField('');
    setBulkField('');
    setBulkValue('');
  }, [tab]);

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

  const knownProductCodes = useMemo(
    () => new Set(products.filter((p) => !p.isDeleted).map((p) => p.code)),
    [products]
  );
  const knownMaterialCodes = useMemo(
    () => new Set(rawMaterials.filter((m) => !m.isDeleted).map((m) => m.code)),
    [rawMaterials]
  );
  const knownMoldCodes = useMemo(
    () => new Set(molds.filter((m) => !m.isDeleted).map((m) => m.code)),
    [molds]
  );
  const knownMachineCodes = useMemo(
    () => new Set(machines.filter((m) => !m.isDeleted).map((m) => m.code)),
    [machines]
  );
  const knownOrderJobs = useMemo(
    () => new Set(orders.filter((o) => !o.isDeleted).map((o) => o.jobNo)),
    [orders]
  );

  const stockBalances = useMemo(
    () => computeStockBalances(products, warehouses, stockLedger),
    [products, warehouses, stockLedger]
  );

  const latestUndoableAudit = useMemo(
    () =>
      [...auditLogs]
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .find((a) => Boolean(a.undoPayload) && !a.isUndone),
    [auditLogs]
  );

  const openingLedgerRows = useMemo(
    () => stockLedger.filter((l) => l.txnType === 'OPENING'),
    [stockLedger]
  );

  const lockedLedgerRows = useMemo(
    () =>
      stockLedger
        .filter((l) => l.txnType !== 'OPENING')
        .sort((a, b) => b.date.localeCompare(a.date) || b.createdAt.localeCompare(a.createdAt))
        .slice(0, 50),
    [stockLedger]
  );

  const resinSumMap = useMemo(() => {
    const map = new Map<string, number>();
    for (const r of resinFormulas) {
      if (r.isDeleted) continue;
      const k = `${r.productOrPreformCode}||${r.colorName}`;
      map.set(k, Number(((map.get(k) ?? 0) + r.percent).toFixed(2)));
    }
    return map;
  }, [resinFormulas]);

  const tabCounts: Record<MasterTabKey, number> = {
    PRODUCTS: products.filter((x) => !x.isDeleted).length,
    RAW_MATERIALS: rawMaterials.filter((x) => !x.isDeleted).length,
    MOLDS: molds.filter((x) => !x.isDeleted).length,
    MACHINES: machines.filter((x) => !x.isDeleted).length,
    BOM: bomItems.filter((x) => !x.isDeleted).length,
    WORKFORCE: workforce.filter((x) => !x.isDeleted).length,
    RESIN: resinFormulas.filter((x) => !x.isDeleted).length,
    OPENING_STOCK: openingLedgerRows.length,
    ORDERS: orders.filter((x) => !x.isDeleted).length,
    DAILY_PROD: dailyProductions.filter((x) => !x.isDeleted).length,
    COLORS: colors.filter((x) => !x.isDeleted).length,
    WAREHOUSES: warehouses.filter((x) => !x.isDeleted).length,
    RUN_MODES: runModes.filter((x) => !x.isDeleted).length,
    HOLIDAYS: holidays.filter((x) => !x.isDeleted).length,
    SETTINGS: 1,
  };

  // Validate a draft row for the current tab in real time
  const validateDraft = (targetTab: MasterTabKey, row: GenericRow, currentId: string, isNew: boolean): string | null => {
    if (targetTab === 'PRODUCTS') {
      const code = String(row.code ?? '').trim();
      const name = String(row.name ?? '').trim();
      if (!code) return 'รหัสสินค้าห้ามเว้นว่าง';
      if (!name) return 'ชื่อสินค้าห้ามเว้นว่าง';
      const dup = products.find((p) => !p.isDeleted && p.code === code && (isNew || p.id !== currentId));
      if (dup) return `รหัสสินค้า "${code}" ซ้ำกับรายการที่มีอยู่แล้ว`;
      if ((row.minStock ?? 0) < 0) return 'สต๊อกขั้นต่ำต้องไม่ติดลบ';
      return null;
    }
    if (targetTab === 'RAW_MATERIALS') {
      const code = String(row.code ?? '').trim();
      const name = String(row.name ?? '').trim();
      const cat = String(row.category ?? '').trim();
      if (!code) return 'รหัสวัตถุดิบห้ามเว้นว่าง';
      if (!name) return 'ชื่อวัตถุดิบห้ามเว้นว่าง';
      if (!cat) return 'ประเภทวัตถุดิบห้ามเว้นว่าง';
      const dup = rawMaterials.find((m) => !m.isDeleted && m.code === code && (isNew || m.id !== currentId));
      if (dup) return `รหัสวัตถุดิบ "${code}" ซ้ำกับรายการที่มีอยู่แล้ว`;
      if ((row.minStock ?? 0) < 0) return 'สต๊อกขั้นต่ำต้องไม่ติดลบ';
      return null;
    }
    if (targetTab === 'MOLDS') {
      const code = String(row.code ?? '').trim();
      const pg = String(row.productOrGroup ?? '').trim();
      if (!code) return 'รหัสแม่พิมพ์ห้ามเว้นว่าง';
      if (!pg) return 'ผลิตสินค้า/กลุ่มห้ามเว้นว่าง';
      const dup = molds.find((m) => !m.isDeleted && m.code === code && (isNew || m.id !== currentId));
      if (dup) return `รหัสแม่พิมพ์ "${code}" ซ้ำกับรายการที่มีอยู่แล้ว`;
      const compat: string[] = Array.isArray(row.compatibleMachines)
        ? row.compatibleMachines
        : String(row.compatibleMachinesText ?? '')
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean);
      const missingM = compat.filter((mc) => knownMachineCodes.size > 0 && !knownMachineCodes.has(mc));
      if (missingM.length > 0) return `ไม่พบรหัสเครื่องจักร "${missingM.join(', ')}" ในข้อมูลเครื่องจักร`;
      if (row.cycleTimeSec !== null && row.cycleTimeSec !== '' && Number(row.cycleTimeSec) < 0) {
        return 'Cycle Time ต้องไม่ติดลบ';
      }
      return null;
    }
    if (targetTab === 'MACHINES') {
      const code = String(row.code ?? '').trim();
      if (!code) return 'รหัสเครื่องจักรห้ามเว้นว่าง';
      const dup = machines.find((m) => !m.isDeleted && m.code === code && (isNew || m.id !== currentId));
      if (dup) return `รหัสเครื่องจักร "${code}" ซ้ำกับรายการที่มีอยู่แล้ว`;
      const hrs = Number(row.shiftHours);
      if (!Number.isFinite(hrs) || hrs <= 0 || hrs > 24) return 'ชั่วโมงเดินเครื่อง/กะ ต้องอยู่ระหว่าง 1–24';
      return null;
    }
    if (targetTab === 'BOM') {
      const pCode = String(row.productCode ?? '').trim();
      const mCode = String(row.materialOrPreformCode ?? '').trim();
      if (!pCode) return 'รหัสสินค้าที่ผลิตห้ามเว้นว่าง';
      if (knownProductCodes.size > 0 && !knownProductCodes.has(pCode)) {
        return `ไม่พบรหัสสินค้า "${pCode}" ในข้อมูลสินค้า (01_สินค้า)`;
      }
      if (!mCode) return 'รหัสพรีฟอร์ม/วัตถุดิบที่ใช้ห้ามเว้นว่าง';
      if (
        (knownProductCodes.size > 0 || knownMaterialCodes.size > 0) &&
        !knownProductCodes.has(mCode) &&
        !knownMaterialCodes.has(mCode)
      ) {
        return `ไม่พบรหัส "${mCode}" ใน 01_สินค้า หรือ 02_วัตถุดิบ`;
      }
      if (!Number.isFinite(Number(row.qtyPerUnit)) || Number(row.qtyPerUnit) <= 0) {
        return 'จำนวนต่อ 1 หน่วยต้องมากกว่า 0';
      }
      return null;
    }
    if (targetTab === 'RESIN') {
      const pCode = String(row.productOrPreformCode ?? '').trim();
      const mCode = String(row.materialCode ?? '').trim();
      const pct = Number(row.percent);
      if (!pCode) return 'รหัสสินค้า/พรีฟอร์มที่ผลิตห้ามเว้นว่าง';
      if (!mCode) return 'รหัสวัตถุดิบห้ามเว้นว่าง';
      if (knownMaterialCodes.size > 0 && !knownMaterialCodes.has(mCode)) {
        return `ไม่พบรหัสวัตถุดิบ "${mCode}" ใน 02_วัตถุดิบ`;
      }
      if (!Number.isFinite(pct) || pct <= 0 || pct > 100) return 'สัดส่วน % ต้องมากกว่า 0 และไม่เกิน 100';
      return null;
    }
    if (targetTab === 'OPENING_STOCK') {
      const pCode = String(row.productCode ?? '').trim();
      const qty = Number(row.qty);
      if (!row.date) return 'วันที่ยกมาห้ามว่าง';
      if (!pCode) return 'รหัสสินค้า/วัตถุดิบห้ามว่าง';
      if (row.itemKind === 'RAW_MATERIAL') {
        if (knownMaterialCodes.size > 0 && !knownMaterialCodes.has(pCode)) {
          return `ไม่พบรหัสวัตถุดิบ "${pCode}" ใน 02_วัตถุดิบ`;
        }
      } else if (knownProductCodes.size > 0 && !knownProductCodes.has(pCode)) {
        return `ไม่พบรหัสสินค้า "${pCode}" ใน 01_สินค้า`;
      }
      if (!Number.isFinite(qty) || qty < 0) return 'จำนวนต้องไม่ติดลบ';
      return null;
    }
    if (targetTab === 'ORDERS') {
      return validateInlineOrderEdit(row as ProductionOrder, knownMoldCodes, knownMachineCodes);
    }
    if (targetTab === 'DAILY_PROD') {
      const mCode = String(row.machineCode ?? '').trim();
      const jNo = String(row.jobNo ?? '').trim();
      const qty = Number(row.producedQty);
      if (!row.date) return 'วันที่ห้ามว่าง';
      if (!mCode) return 'รหัสเครื่องห้ามว่าง';
      if (knownMachineCodes.size > 0 && !knownMachineCodes.has(mCode)) {
        return `ไม่พบรหัสเครื่องจักร "${mCode}" ใน 04_เครื่องจักร`;
      }
      if (!jNo) return 'เลขที่ใบสั่งผลิตห้ามว่าง';
      if (knownOrderJobs.size > 0 && !knownOrderJobs.has(jNo)) {
        return `ไม่พบเลขที่ใบสั่งผลิต "${jNo}" ใน 09_ใบสั่งผลิต`;
      }
      if (!Number.isFinite(qty) || qty < 0) return 'ยอดผลิตได้ต้องไม่ติดลบ';
      return null;
    }
    if (targetTab === 'COLORS') {
      if (!String(row.name ?? '').trim()) return 'ชื่อสีห้ามว่าง';
      const mb = String(row.masterbatchCode ?? '').trim();
      if (mb && knownMaterialCodes.size > 0 && !knownMaterialCodes.has(mb)) {
        return `ไม่พบรหัสแม่สี "${mb}" ใน 02_วัตถุดิบ`;
      }
      return null;
    }
    if (targetTab === 'WAREHOUSES') {
      if (!String(row.code ?? '').trim()) return 'ชื่อคลังห้ามว่าง';
      if (!String(row.name ?? '').trim()) return 'ชื่อในรายงานบัญชีห้ามว่าง';
      return null;
    }
    if (targetTab === 'RUN_MODES') {
      if (!String(row.name ?? '').trim()) return 'ชื่อโหมดห้ามว่าง';
      const h = Number(row.hoursPerShift);
      if (!Number.isFinite(h) || h <= 0 || h > 24) return 'ชม./กะ ต้องอยู่ระหว่าง 1–24';
      return null;
    }
    if (targetTab === 'HOLIDAYS') {
      if (!row.date) return 'วันที่ห้ามว่าง';
      if (!String(row.name ?? '').trim()) return 'ชื่อวันหยุดห้ามว่าง';
      return null;
    }
    if (targetTab === 'WORKFORCE') {
      const code = String(row.code ?? '').trim();
      const fullName = String(row.fullName ?? '').trim();
      if (!code) return 'รหัสพนักงานห้ามเว้นว่าง';
      if (!fullName) return 'ชื่อ-นามสกุลห้ามเว้นว่าง';
      const dup = workforce.find((w) => !w.isDeleted && w.code === code && (isNew || w.id !== currentId));
      if (dup) return `รหัสพนักงาน "${code}" ซ้ำกับรายการที่มีอยู่แล้ว`;
      return null;
    }
    return null;
  };

  // Filtered + sorted rows for active tab
  const filteredRows: GenericRow[] = useMemo(() => {
    const q = search.trim().toLowerCase();
    let list: GenericRow[] = [];

    if (tab === 'PRODUCTS') list = products;
    else if (tab === 'RAW_MATERIALS') list = rawMaterials;
    else if (tab === 'MOLDS') list = molds;
    else if (tab === 'MACHINES') list = machines;
    else if (tab === 'BOM') list = bomItems;
    else if (tab === 'WORKFORCE') list = workforce;
    else if (tab === 'RESIN') list = resinFormulas;
    else if (tab === 'OPENING_STOCK') list = openingLedgerRows;
    else if (tab === 'ORDERS') list = orders;
    else if (tab === 'DAILY_PROD') list = dailyProductions;
    else if (tab === 'COLORS') list = colors;
    else if (tab === 'WAREHOUSES') list = warehouses;
    else if (tab === 'RUN_MODES') list = runModes;
    else if (tab === 'HOLIDAYS') list = holidays;

    list = list.filter((item) => {
      if (!showDeleted && item.isDeleted) return false;

      if (healthFilter === 'MISSING_PREFORM_BOM' && tab === 'PRODUCTS') {
        if (!dataHealth.missingPreformOrBomProductIds.has(item.id)) return false;
      } else if (healthFilter === 'MISSING_MOLD_SPEC' && tab === 'MOLDS') {
        if (!dataHealth.missingMoldSpecIds.has(item.id)) return false;
      } else if (healthFilter === 'INVALID_RESIN_OR_RM') {
        if (tab === 'RESIN' && !dataHealth.invalidResinIds.has(item.id)) return false;
        if (tab === 'RAW_MATERIALS' && !dataHealth.invalidRawMaterialIds.has(item.id)) return false;
      } else if (healthFilter === 'MISSING_ORDER_MOLD' && tab === 'ORDERS') {
        if (!dataHealth.missingOrderMoldIds.has(item.id)) return false;
      }

      if (subFilter !== 'ALL') {
        if (tab === 'PRODUCTS' && item.type !== subFilter) return false;
        if (tab === 'MACHINES' && item.group !== subFilter) return false;
        if (tab === 'ORDERS' && item.status !== subFilter) return false;
        if (tab === 'OPENING_STOCK' && (item.itemKind || 'PRODUCT') !== subFilter) return false;
      }

      if (!q) return true;
      return Object.values(item).some((val) => String(val ?? '').toLowerCase().includes(q));
    });

    if (sortField) {
      list = [...list].sort((a, b) => {
        const av = a[sortField] ?? '';
        const bv = b[sortField] ?? '';
        const cmp =
          typeof av === 'number' && typeof bv === 'number'
            ? av - bv
            : String(av).localeCompare(String(bv), undefined, { numeric: true });
        return sortDir === 'asc' ? cmp : -cmp;
      });
    }
    return list;
  }, [
    tab,
    products,
    rawMaterials,
    molds,
    machines,
    bomItems,
    workforce,
    resinFormulas,
    openingLedgerRows,
    orders,
    dailyProductions,
    colors,
    warehouses,
    runModes,
    holidays,
    showDeleted,
    healthFilter,
    dataHealth,
    subFilter,
    search,
    sortField,
    sortDir,
  ]);

  const totalPages = Math.max(1, Math.ceil(filteredRows.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const pageRows = useMemo(
    () => filteredRows.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE),
    [filteredRows, safePage]
  );

  const toggleSort = (field: string) => {
    if (sortField === field) {
      setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortField(field);
      setSortDir('asc');
    }
  };

  const startEditRow = (row: GenericRow) => {
    setIsNewDraft(false);
    setEditingId(row.id);
    const cloned =
      tab === 'MOLDS'
        ? {
            ...row,
            compatibleMachinesText: Array.isArray(row.compatibleMachines)
              ? row.compatibleMachines.join(', ')
              : '',
          }
        : tab === 'WORKFORCE'
          ? {
              ...row,
              assignedMachinesText: Array.isArray(row.assignedMachines)
                ? row.assignedMachines.join(', ')
                : '',
            }
          : { ...row };
    setDraftRow(cloned);
    setInlineError(validateDraft(tab, cloned, row.id, false));
  };

  const updateDraftField = (patch: GenericRow) => {
    if (!draftRow || !editingId) return;
    const next = { ...draftRow, ...patch };
    if (tab === 'ORDERS' && ('producedQty' in patch || 'targetQty' in patch)) {
      next.remainingQty = Number(next.producedQty ?? 0) - Number(next.targetQty ?? 0);
    }
    setDraftRow(next);
    setInlineError(validateDraft(tab, next, editingId, isNewDraft));
  };

  const startAddNewRow = () => {
    const now = new Date().toISOString();
    const id = `${tab.toLowerCase()}-${Date.now().toString(36)}`;
    let blank: GenericRow = { id, createdAt: now, updatedAt: now };
    if (tab === 'PRODUCTS') {
      blank = {
        ...blank,
        code: '',
        name: '',
        category: 'ทั่วไป',
        type: 'BOTTLE',
        unit: 'ใบ',
        packQty: null,
        volumeMl: null,
        weightG: null,
        moldCode: '',
        cavities: '',
        cycleTimeSec: null,
        capPerShift: null,
        capPerDay20h: null,
        preformCode: '',
        pairedWith: '',
        color: '',
        tisStandard: '',
        standardNote: '',
        minStock: 0,
        isActive: true,
        isDeleted: false,
      };
    } else if (tab === 'RAW_MATERIALS') {
      blank = {
        ...blank,
        code: '',
        name: '',
        category: 'เม็ดพลาสติก',
        unit: 'กก.',
        minStock: 0,
        leadTimeDays: 7,
        moq: 0,
        safetyBufferDays: 2,
        supplier: '',
        note: '',
        isActive: true,
        isDeleted: false,
      };
    } else if (tab === 'MOLDS') {
      blank = {
        ...blank,
        code: '',
        productOrGroup: '',
        machineType: 'ฉีด',
        compatibleMachines: [],
        compatibleMachinesText: '',
        latestCapPerShift: null,
        totalCavities: null,
        activeCavities: null,
        cycleTimeSec: null,
        status: 'ใช้งาน',
        note: '',
        isDeleted: false,
      };
    } else if (tab === 'MACHINES') {
      blank = {
        ...blank,
        code: '',
        name: '',
        group: 'IP',
        machineKind: 'ฉีด',
        mainWork: '',
        tonnage: '200T',
        status: 'ACTIVE',
        shiftHours: 12,
        note: '',
        isDeleted: false,
      };
    } else if (tab === 'BOM') {
      blank = {
        ...blank,
        productCode: '',
        productNameRef: '',
        materialOrPreformCode: '',
        rawSourceText: '',
        qtyPerUnit: 1,
        note: '',
        isDeleted: false,
      };
    } else if (tab === 'RESIN') {
      blank = {
        ...blank,
        productOrPreformCode: '',
        materialCode: '',
        percent: 100,
        colorName: '',
        note: '',
        isDeleted: false,
      };
    } else if (tab === 'OPENING_STOCK') {
      blank = {
        ...blank,
        date: '2026-11-29',
        itemKind: 'PRODUCT',
        productId: '',
        productCode: '',
        warehouseId: warehouses[0]?.id ?? 'wh-new',
        txnType: 'OPENING',
        qty: 0,
        refDocNo: 'OPEN-MANUAL',
        refJobNo: '',
        remark: 'เพิ่มยอดยกมาในระบบ',
        source: 'MANUAL',
        importBatchId: 'manual',
        dedupKey: `OPEN-MANUAL-${id}`,
      };
    } else if (tab === 'ORDERS') {
      blank = {
        ...blank,
        jobNo: '',
        machineId: machines[0]?.id ?? 'm-IP1',
        machineCode: machines[0]?.code ?? 'IP1',
        seq: orders.length + 1,
        productId: '',
        productCode: '',
        productName: '',
        moldCode: molds[0]?.code ?? '',
        color: '',
        preformOrColorRaw: '',
        capPerShift: 10000,
        shiftHours: 12,
        targetQty: 10000,
        setupHours: 0,
        plannedStart: '2026-12-01T08:00',
        plannedEnd: '2026-12-01T20:00',
        producedQty: 0,
        remainingQty: -10000,
        status: 'PLANNED',
        remark: '',
        isOT: false,
        isTrial: false,
        isInsert: false,
        isLocked: false,
        isDeleted: false,
        revLabel: settings?.activePlanRev ?? 'REV.02',
      };
    } else if (tab === 'DAILY_PROD') {
      blank = {
        ...blank,
        date: '2026-12-01',
        shift: 'DAY',
        machineId: machines[0]?.id ?? 'm-IP1',
        machineCode: machines[0]?.code ?? 'IP1',
        orderId: '',
        jobNo: orders[0]?.jobNo ?? '',
        productCode: '',
        producedQty: 0,
        scrapQty: 0,
        ctActual: null,
        note: '',
        dedupKey: `DP-MAN-${id}`,
        isDeleted: false,
      };
    } else if (tab === 'COLORS') {
      blank = { ...blank, name: '', hex: '#2563EB', masterbatchCode: '', isDeleted: false };
    } else if (tab === 'WAREHOUSES') {
      blank = { ...blank, code: '', name: '', shortName: '', note: '', isActive: true, isDeleted: false };
    } else if (tab === 'RUN_MODES') {
      blank = { ...blank, name: '', hoursPerShift: 12, note: '', isDeleted: false };
    } else if (tab === 'HOLIDAYS') {
      blank = { ...blank, date: '2026-12-05', name: '', productionImpact: 'หยุดเดินเครื่อง', isDeleted: false };
    } else if (tab === 'WORKFORCE') {
      blank = {
        ...blank,
        code: '',
        fullName: '',
        nickname: '',
        role: 'ช่างควบคุมเครื่อง',
        department: 'ฉีดพรีฟอร์ม',
        shift: 'DAY',
        assignedMachines: [],
        assignedMachinesText: '',
        phone: '',
        status: 'ACTIVE',
        note: '',
        isActive: true,
        isDeleted: false,
      };
    }

    setIsNewDraft(true);
    setEditingId(id);
    setDraftRow(blank);
    setInlineError(validateDraft(tab, blank, id, true));
  };

  const handleDuplicateRow = (row: GenericRow) => {
    const now = new Date().toISOString();
    const id = `${tab.toLowerCase()}-dup-${Date.now().toString(36)}`;
    const copy: GenericRow = { ...row, id, createdAt: now, updatedAt: now };
    if (typeof copy.code === 'string' && copy.code) copy.code = `${copy.code}-COPY`;
    if (typeof copy.jobNo === 'string' && copy.jobNo) copy.jobNo = `${copy.jobNo}-COPY`;
    if (tab === 'MOLDS') {
      copy.compatibleMachinesText = Array.isArray(row.compatibleMachines)
        ? row.compatibleMachines.join(', ')
        : '';
    } else if (tab === 'WORKFORCE') {
      copy.assignedMachinesText = Array.isArray(row.assignedMachines)
        ? row.assignedMachines.join(', ')
        : '';
    }
    setIsNewDraft(true);
    setEditingId(id);
    setDraftRow(copy);
    setInlineError(validateDraft(tab, copy, id, true));
  };

  const getTableMeta = (targetTab: MasterTabKey) => {
    const map: Record<string, { name: string; table: any }> = {
      PRODUCTS: { name: 'products', table: db.products },
      RAW_MATERIALS: { name: 'rawMaterials', table: db.rawMaterials },
      MOLDS: { name: 'molds', table: db.molds },
      MACHINES: { name: 'machines', table: db.machines },
      BOM: { name: 'bomItems', table: db.bomItems },
      WORKFORCE: { name: 'workforce', table: db.workforce },
      RESIN: { name: 'resinFormulas', table: db.resinFormulas },
      OPENING_STOCK: { name: 'stockLedger', table: db.stockLedger },
      ORDERS: { name: 'productionOrders', table: db.productionOrders },
      DAILY_PROD: { name: 'dailyProductions', table: db.dailyProductions },
      COLORS: { name: 'colors', table: db.colors },
      WAREHOUSES: { name: 'warehouses', table: db.warehouses },
      RUN_MODES: { name: 'runModes', table: db.runModes },
      HOLIDAYS: { name: 'factoryHolidays', table: db.factoryHolidays },
    };
    return map[targetTab];
  };

  const executeSaveRow = async (toSave: GenericRow, prevRow: GenericRow | undefined, ledgerSync?: StockLedger) => {
    const meta = getTableMeta(tab);
    if (!meta) return;
    await meta.table.put(toSave);
    if (ledgerSync) {
      await db.stockLedger.put(ledgerSync);
    }

    // If order updated, cascade machine queue
    if (tab === 'ORDERS') {
      const allOrds = await db.productionOrders.toArray();
      const merged = allOrds.map((o) => (o.id === toSave.id ? (toSave as ProductionOrder) : o));
      const cascaded = cascadeMachineQueue(merged, toSave.machineCode);
      await db.productionOrders.bulkPut(cascaded);
    }

    await addAuditLog({
      actor: 'เจ้าหน้าที่วางแผนผลิต',
      action: isNewDraft ? 'MASTER_ADD' : 'MASTER_INLINE_EDIT',
      entityType: meta.name,
      entityId: toSave.id,
      sheetName: TAB_SHEET_LABEL[tab],
      detail: `${isNewDraft ? 'เพิ่มรายการใหม่' : 'แก้ไขข้อมูลในตาราง'} ${TAB_SHEET_LABEL[tab]} (${toSave.code || toSave.jobNo || toSave.name || toSave.productCode || toSave.id})`,
      beforeValue: prevRow ? JSON.stringify(prevRow).slice(0, 140) : '-',
      afterValue: JSON.stringify(toSave).slice(0, 140),
      undoPayload: JSON.stringify({
        table: meta.name,
        records: prevRow ? [prevRow] : [],
        deleteIds: isNewDraft ? [toSave.id] : undefined,
      }),
    });

    setEditingId(null);
    setDraftRow(null);
    setIsNewDraft(false);
    setInlineError(null);
    setFeedback({ ok: true, text: `บันทึกข้อมูลในแท็บ ${TAB_SHEET_LABEL[tab]} เรียบร้อยแล้ว` });
    await onRefresh();
  };

  const handleSaveRow = async () => {
    if (!draftRow || !editingId) return;
    const err = validateDraft(tab, draftRow, editingId, isNewDraft);
    if (err) {
      setInlineError(err);
      return;
    }

    const now = new Date().toISOString();
    const meta = getTableMeta(tab);
    const prevRow = isNewDraft ? undefined : await meta.table.get(editingId);

    const toSave: GenericRow = { ...draftRow, updatedAt: now };

    if (tab === 'MOLDS') {
      toSave.compatibleMachines = String(draftRow.compatibleMachinesText ?? '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      delete toSave.compatibleMachinesText;
    } else if (tab === 'WORKFORCE') {
      toSave.assignedMachines = String(draftRow.assignedMachinesText ?? '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      toSave.isActive = toSave.status !== 'INACTIVE';
      delete toSave.assignedMachinesText;
    } else if (tab === 'MACHINES') {
      toSave.name = toSave.name || `เครื่อง ${toSave.code}`;
    } else if (tab === 'OPENING_STOCK') {
      toSave.productId = `${toSave.itemKind === 'RAW_MATERIAL' ? 'rm' : 'prod'}-${toSave.productCode}`;
      toSave.dedupKey = `OPEN-${toSave.itemKind === 'RAW_MATERIAL' ? 'MAT' : 'PROD'}-${toSave.date}|${toSave.productId}|${toSave.warehouseId}`;
    } else if (tab === 'RESIN') {
      const updatedList = isNewDraft
        ? [...resinFormulas, toSave as ResinFormula]
        : resinFormulas.map((r) => (r.id === toSave.id ? (toSave as ResinFormula) : r));
      const sumWarn = validateInlineResinGroupSum(
        updatedList,
        String(toSave.productOrPreformCode),
        String(toSave.colorName ?? '')
      );
      if (sumWarn) {
        // Save with warning notice so multi-row rebalancing isn't deadlocked, while alerting user immediately
        await executeSaveRow(toSave, prevRow);
        setFeedback({ ok: false, text: `บันทึกแล้ว — แต่ ${sumWarn} (กรุณาปรับแถวอื่นในสูตรเดียวกัน)` });
        return;
      }
    }

    // Check stock impact confirmation for ORDERS and DAILY_PROD
    if (tab === 'ORDERS') {
      const oldProduced = Number(prevRow?.producedQty ?? 0);
      const newProduced = Number(toSave.producedQty ?? 0);
      const recalced = recalculateOrderEnd(toSave as ProductionOrder);
      Object.assign(toSave, recalced);

      if (!isNewDraft && oldProduced !== newProduced) {
        const delta = newProduced - oldProduced;
        const matchedProd =
          products.find((p) => p.id === toSave.productId || p.code === toSave.productCode) ??
          products.find((p) => p.moldCode === toSave.moldCode);
        const oldBal = matchedProd ? (stockBalances.get(matchedProd.id)?.totalQty ?? 0) : 0;
        const newBal = oldBal + delta;
        const prodLabel = matchedProd ? `${matchedProd.code} (${matchedProd.name})` : toSave.productName;
        const ledgerSync: StockLedger | undefined = matchedProd
          ? {
              id: `led-ord-adj-${Date.now().toString(36)}`,
              date: new Date().toISOString().slice(0, 10),
              itemKind: 'PRODUCT',
              productId: matchedProd.id,
              productCode: matchedProd.code,
              warehouseId: 'wh-new',
              txnType: 'ADJUST',
              qty: delta,
              refDocNo: `ADJ-ORD-${toSave.jobNo}`,
              refJobNo: toSave.jobNo,
              remark: `ปรับยอดผลิตจากหน้าข้อมูลหลัก (${toSave.jobNo})`,
              source: 'MANUAL',
              importBatchId: 'manual',
              dedupKey: `ADJ-ORD-${toSave.jobNo}|${matchedProd.id}|${delta}|${now}`,
              createdAt: now,
              updatedAt: now,
            }
          : undefined;

        setPendingImpact({
          message: `การแก้นี้ทำให้สต๊อกสินค้า "${prodLabel}" เปลี่ยนจาก ${formatNum(oldBal)} เป็น ${formatNum(newBal)} และกำหนดเสร็จคำนวณใหม่เป็น ${formatThaiDateTime(toSave.plannedEnd)}`,
          onConfirm: async () => {
            await executeSaveRow(toSave, prevRow, ledgerSync);
          },
        });
        return;
      }
    }

    if (tab === 'DAILY_PROD') {
      const oldQty = Number(prevRow?.producedQty ?? 0);
      const newQty = Number(toSave.producedQty ?? 0);
      if (isNewDraft || oldQty !== newQty) {
        const linkedOrder = orders.find((o) => o.jobNo === toSave.jobNo);
        const matchedProd =
          products.find((p) => p.code === toSave.productCode) ??
          (linkedOrder ? products.find((p) => p.id === linkedOrder.productId || p.moldCode === linkedOrder.moldCode) : undefined);
        const delta = newQty - oldQty;
        const oldBal = matchedProd ? (stockBalances.get(matchedProd.id)?.totalQty ?? 0) : 0;
        const newBal = oldBal + delta;
        const prodLabel = matchedProd ? `${matchedProd.code} (${matchedProd.name})` : (toSave.productCode || toSave.jobNo);

        const ledgerSync: StockLedger | undefined = matchedProd
          ? {
              id: `led-${toSave.id}`,
              date: toSave.date,
              itemKind: 'PRODUCT',
              productId: matchedProd.id,
              productCode: matchedProd.code,
              warehouseId: 'wh-new',
              txnType: 'PRODUCED',
              qty: newQty,
              ctActual: toSave.ctActual ?? null,
              refDocNo: `DP-${toSave.date}`,
              refJobNo: toSave.jobNo,
              remark: toSave.note || `ยอดผลิตรายวัน (${toSave.machineCode})`,
              source: 'MANUAL',
              importBatchId: 'manual',
              dedupKey: `DP-${toSave.date}|${toSave.shift}|${toSave.machineCode}|${toSave.jobNo}`,
              createdAt: now,
              updatedAt: now,
            }
          : undefined;

        setPendingImpact({
          message: `การแก้นี้ทำให้สต๊อกสินค้า "${prodLabel}" เปลี่ยนจาก ${formatNum(oldBal)} เป็น ${formatNum(newBal)}${linkedOrder ? ` และอัปเดตยอดสะสมใบสั่ง ${linkedOrder.jobNo}` : ''}`,
          onConfirm: async () => {
            if (linkedOrder) {
              const updatedOrder = recalculateOrderEnd({
                ...linkedOrder,
                producedQty: Math.max(0, linkedOrder.producedQty + delta),
                updatedAt: now,
              });
              const allOrds = await db.productionOrders.toArray();
              const cascaded = cascadeMachineQueue(
                allOrds.map((o) => (o.id === updatedOrder.id ? updatedOrder : o)),
                updatedOrder.machineCode
              );
              await db.productionOrders.bulkPut(cascaded);
            }
            await executeSaveRow(toSave, prevRow, ledgerSync);
          },
        });
        return;
      }
    }

    await executeSaveRow(toSave, prevRow);
  };

  // Referential check & soft delete / restore
  const handleSoftDelete = async (row: GenericRow) => {
    const now = new Date().toISOString();
    const meta = getTableMeta(tab);
    if (!meta) return;

    if (row.isDeleted) {
      const restored = { ...row, isDeleted: false, updatedAt: now };
      await meta.table.put(restored);
      await addAuditLog({
        actor: 'เจ้าหน้าที่วางแผนผลิต',
        action: 'MASTER_RESTORE',
        entityType: meta.name,
        entityId: row.id,
        sheetName: TAB_SHEET_LABEL[tab],
        detail: `กู้คืนรายการใน ${TAB_SHEET_LABEL[tab]} (${row.code || row.jobNo || row.name || row.id})`,
      });
      setFeedback({ ok: true, text: 'กู้คืนรายการเรียบร้อยแล้ว' });
      await onRefresh();
      return;
    }

    // Referential integrity checks
    if (tab === 'PRODUCTS') {
      const hasLed = stockLedger.some((l) => l.productId === row.id || l.productCode === row.code);
      const hasOrd = orders.some((o) => !o.isDeleted && (o.productId === row.id || o.productCode === row.code));
      const hasBom = bomItems.some((b) => !b.isDeleted && (b.productCode === row.code || b.materialOrPreformCode === row.code));
      if (hasLed || hasOrd || hasBom) {
        setRefBlock({
          entityLabel: `สินค้า ${row.code} (${row.name})`,
          reason: 'รายการนี้ถูกอ้างอิงอยู่ในสมุดสต๊อก, ใบสั่งผลิต หรือสูตร BOM จึงไม่สามารถลบได้',
          disableLabel: 'ปิดใช้งานสินค้าแทน (isActive = ปิด)',
          onDisable: async () => {
            await db.products.put({ ...row, isActive: false, updatedAt: now } as Product);
            await addAuditLog({
              actor: 'เจ้าหน้าที่วางแผนผลิต',
              action: 'MASTER_DISABLE',
              entityType: 'products',
              entityId: row.id,
              sheetName: TAB_SHEET_LABEL[tab],
              detail: `ปิดใช้งานสินค้า ${row.code} (แทนการลบเนื่องจากมีประวัติอ้างอิง)`,
              undoPayload: JSON.stringify({ table: 'products', records: [row] }),
            });
            setRefBlock(null);
            setFeedback({ ok: true, text: `ปิดใช้งานสินค้า ${row.code} เรียบร้อยแล้ว` });
            await onRefresh();
          },
        });
        return;
      }
    } else if (tab === 'RAW_MATERIALS') {
      const hasRef =
        bomItems.some((b) => !b.isDeleted && b.materialOrPreformCode === row.code) ||
        resinFormulas.some((r) => !r.isDeleted && r.materialCode === row.code) ||
        stockLedger.some((l) => l.productCode === row.code);
      if (hasRef) {
        setRefBlock({
          entityLabel: `วัตถุดิบ ${row.code}`,
          reason: 'วัตถุดิบนี้ถูกอ้างอิงอยู่ในสูตร BOM, สูตรเม็ด หรือสต๊อกยกมา จึงไม่สามารถลบได้',
          disableLabel: 'ปิดใช้งานวัตถุดิบแทน',
          onDisable: async () => {
            await db.rawMaterials.put({ ...row, isActive: false, updatedAt: now } as RawMaterial);
            await addAuditLog({
              actor: 'เจ้าหน้าที่วางแผนผลิต',
              action: 'MASTER_DISABLE',
              entityType: 'rawMaterials',
              entityId: row.id,
              sheetName: TAB_SHEET_LABEL[tab],
              detail: `ปิดใช้งานวัตถุดิบ ${row.code}`,
              undoPayload: JSON.stringify({ table: 'rawMaterials', records: [row] }),
            });
            setRefBlock(null);
            setFeedback({ ok: true, text: `ปิดใช้งานวัตถุดิบ ${row.code} เรียบร้อยแล้ว` });
            await onRefresh();
          },
        });
        return;
      }
    } else if (tab === 'MOLDS') {
      const hasOrd = orders.some((o) => !o.isDeleted && o.moldCode === row.code);
      if (hasOrd) {
        setRefBlock({
          entityLabel: `แม่พิมพ์ ${row.code}`,
          reason: 'แม่พิมพ์นี้ถูกใช้งานในใบสั่งผลิตอยู่ จึงไม่สามารถลบได้',
          disableLabel: 'เปลี่ยนสถานะเป็น "เลิกใช้" แทน',
          onDisable: async () => {
            await db.molds.put({ ...row, status: 'เลิกใช้', updatedAt: now } as Mold);
            await addAuditLog({
              actor: 'เจ้าหน้าที่วางแผนผลิต',
              action: 'MASTER_DISABLE',
              entityType: 'molds',
              entityId: row.id,
              sheetName: TAB_SHEET_LABEL[tab],
              detail: `เปลี่ยนสถานะแม่พิมพ์ ${row.code} เป็น "เลิกใช้"`,
              undoPayload: JSON.stringify({ table: 'molds', records: [row] }),
            });
            setRefBlock(null);
            setFeedback({ ok: true, text: `เปลี่ยนสถานะแม่พิมพ์ ${row.code} เป็น "เลิกใช้" เรียบร้อยแล้ว` });
            await onRefresh();
          },
        });
        return;
      }
    } else if (tab === 'MACHINES') {
      const hasOrd = orders.some((o) => !o.isDeleted && o.machineCode === row.code);
      if (hasOrd) {
        setRefBlock({
          entityLabel: `เครื่องจักร ${row.code}`,
          reason: 'เครื่องจักรนี้มีใบสั่งผลิตอ้างอิงอยู่ จึงไม่สามารถลบได้',
          disableLabel: 'เปลี่ยนสถานะเป็น "ปิด" แทน',
          onDisable: async () => {
            await db.machines.put({ ...row, status: 'STOPPED', updatedAt: now } as Machine);
            await addAuditLog({
              actor: 'เจ้าหน้าที่วางแผนผลิต',
              action: 'MASTER_DISABLE',
              entityType: 'machines',
              entityId: row.id,
              sheetName: TAB_SHEET_LABEL[tab],
              detail: `เปลี่ยนสถานะเครื่องจักร ${row.code} เป็น "ปิด"`,
              undoPayload: JSON.stringify({ table: 'machines', records: [row] }),
            });
            setRefBlock(null);
            setFeedback({ ok: true, text: `ปิดเครื่องจักร ${row.code} เรียบร้อยแล้ว` });
            await onRefresh();
          },
        });
        return;
      }
    } else if (tab === 'WAREHOUSES') {
      const hasLed = stockLedger.some((l) => l.warehouseId === row.id);
      if (hasLed) {
        setRefBlock({
          entityLabel: `คลัง ${row.code}`,
          reason: 'คลังสินค้านี้มีรายการเคลื่อนไหวในสมุดสต๊อกแล้ว จึงไม่สามารถลบได้',
          disableLabel: 'ปิดใช้งานคลังแทน',
          onDisable: async () => {
            await db.warehouses.put({ ...row, isActive: false, updatedAt: now } as Warehouse);
            await addAuditLog({
              actor: 'เจ้าหน้าที่วางแผนผลิต',
              action: 'MASTER_DISABLE',
              entityType: 'warehouses',
              entityId: row.id,
              sheetName: TAB_SHEET_LABEL[tab],
              detail: `ปิดใช้งานคลัง ${row.code}`,
              undoPayload: JSON.stringify({ table: 'warehouses', records: [row] }),
            });
            setRefBlock(null);
            setFeedback({ ok: true, text: `ปิดใช้งานคลัง ${row.code} เรียบร้อยแล้ว` });
            await onRefresh();
          },
        });
        return;
      }
    }

    if (tab === 'OPENING_STOCK') {
      await db.stockLedger.delete(row.id);
      await addAuditLog({
        actor: 'เจ้าหน้าที่วางแผนผลิต',
        action: 'MASTER_DELETE',
        entityType: 'stockLedger',
        entityId: row.id,
        sheetName: TAB_SHEET_LABEL[tab],
        detail: `ลบยอดยกมา ${row.productCode} (${row.qty})`,
        undoPayload: JSON.stringify({ table: 'stockLedger', records: [row] }),
      });
    } else {
      await meta.table.put({ ...row, isDeleted: true, updatedAt: now });
      await addAuditLog({
        actor: 'เจ้าหน้าที่วางแผนผลิต',
        action: 'MASTER_SOFT_DELETE',
        entityType: meta.name,
        entityId: row.id,
        sheetName: TAB_SHEET_LABEL[tab],
        detail: `ลบชั่วคราวใน ${TAB_SHEET_LABEL[tab]} (${row.code || row.jobNo || row.name || row.id})`,
        undoPayload: JSON.stringify({ table: meta.name, records: [row] }),
      });
    }
    setFeedback({ ok: true, text: 'ย้ายรายการไปถังขยะชั่วคราวเรียบร้อย (สามารถกู้คืนหรือ Undo ได้)' });
    await onRefresh();
  };

  // Bulk Edit options by tab
  const bulkOptions = useMemo(() => {
    if (tab === 'PRODUCTS') {
      return [
        { field: 'type', label: 'ประเภทสินค้า', kind: 'select', opts: Object.keys(PRODUCT_TYPE_LABELS) },
        { field: 'category', label: 'หมวด', kind: 'text' },
        { field: 'isActive', label: 'ใช้งาน (Y/N)', kind: 'bool' },
        { field: 'minStock', label: 'สต๊อกขั้นต่ำ', kind: 'number' },
      ];
    }
    if (tab === 'RAW_MATERIALS') {
      return [
        { field: 'category', label: 'ประเภทวัตถุดิบ', kind: 'text' },
        { field: 'supplier', label: 'ผู้จำหน่าย', kind: 'text' },
        { field: 'minStock', label: 'สต๊อกขั้นต่ำ', kind: 'number' },
      ];
    }
    if (tab === 'MOLDS') {
      return [
        { field: 'status', label: 'สถานะแม่พิมพ์', kind: 'select', opts: ['ใช้งาน', 'ซ่อม', 'เลิกใช้'] },
        { field: 'machineType', label: 'ชนิดเครื่อง', kind: 'select', opts: ['ฉีด', 'เป่า', 'แก้ว'] },
      ];
    }
    if (tab === 'MACHINES') {
      return [
        { field: 'status', label: 'สถานะเครื่อง', kind: 'select', opts: ['ACTIVE', 'MAINTENANCE', 'STOPPED'] },
        { field: 'shiftHours', label: 'ชม./กะ', kind: 'number' },
      ];
    }
    if (tab === 'ORDERS') {
      return [
        { field: 'status', label: 'สถานะใบสั่งผลิต', kind: 'select', opts: ['PLANNED', 'RUNNING', 'DONE', 'CUT', 'BUMPED'] },
        { field: 'capPerShift', label: 'Cap ต่อกะ', kind: 'number' },
      ];
    }
    if (tab === 'WORKFORCE') {
      return [
        { field: 'shift', label: 'กะทำงาน', kind: 'select', opts: ['DAY', 'NIGHT', 'BOTH'] },
        { field: 'status', label: 'สถานะพนักงาน', kind: 'select', opts: ['ACTIVE', 'LEAVE', 'INACTIVE'] },
        { field: 'department', label: 'แผนก', kind: 'text' },
      ];
    }
    return [];
  }, [tab]);

  const handleApplyBulkEdit = async () => {
    if (!bulkField || selectedIds.size === 0) return;
    const meta = getTableMeta(tab);
    if (!meta) return;
    const opt = bulkOptions.find((o) => o.field === bulkField);
    if (!opt) return;

    let parsedVal: unknown = bulkValue;
    if (opt.kind === 'bool') {
      parsedVal = bulkValue === 'true' || bulkValue === 'Y';
    } else if (opt.kind === 'number') {
      const n = Number(bulkValue);
      if (!Number.isFinite(n) || n < 0) {
        setFeedback({ ok: false, text: 'ค่าตัวเลขต้องไม่ติดลบ' });
        return;
      }
      parsedVal = n;
    }

    const targets = filteredRows.filter((r) => selectedIds.has(r.id));
    if (targets.length === 0) return;
    const now = new Date().toISOString();
    const updated = targets.map((r) => ({ ...r, [bulkField]: parsedVal, updatedAt: now }));

    await meta.table.bulkPut(updated);
    await addAuditLog({
      actor: 'เจ้าหน้าที่วางแผนผลิต',
      action: 'MASTER_BULK_EDIT',
      entityType: meta.name,
      entityId: `bulk-${targets.length}`,
      sheetName: TAB_SHEET_LABEL[tab],
      field: bulkField,
      detail: `แก้ไขหลายแถว (${targets.length} รายการ) ใน ${TAB_SHEET_LABEL[tab]}: ${opt.label} → ${String(parsedVal)}`,
      afterValue: String(parsedVal),
      undoPayload: JSON.stringify({ table: meta.name, records: targets }),
    });

    setSelectedIds(new Set());
    setBulkField('');
    setBulkValue('');
    setFeedback({ ok: true, text: `แก้ไขพร้อมกัน ${targets.length} รายการเรียบร้อยแล้ว` });
    await onRefresh();
  };

  const handleUndoLatest = async () => {
    if (!latestUndoableAudit) return;
    const ok = await undoAuditLogEntry(latestUndoableAudit.id);
    if (ok) {
      setFeedback({ ok: true, text: `ย้อนกลับการแก้ล่าสุด (${latestUndoableAudit.detail}) เรียบร้อยแล้ว` });
      await onRefresh();
    }
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    const now = new Date().toISOString();
    const injVal = Math.max(1, Number(injRatio) || 2);
    const blowVal = Math.max(1, Number(blowRatio) || 1);
    const tfVal = Math.max(1, Number(tfRatio) || 1);
    await db.settings.put({
      id: 'default',
      defaultShiftHours: Math.max(1, Number(shiftHours) || 12),
      autoDeductPreformBom: autoBom,
      overProductionAlertPct: Math.max(1, Number(overPct) || 10),
      lastBackupAt: settings?.lastBackupAt ?? null,
      activePlanRev: planRev.trim() || 'REV.02',
      planPeriodLabel: planPeriod.trim() || '30-06 ธันวาคม 2569',
      holidays: holidays.filter((h) => !h.isDeleted).map((h) => h.date),
      injMachinesPerOperator: injVal,
      blowMachinesPerOperator: blowVal,
      tfMachinesPerOperator: tfVal,
      requireMoldSetterPerShift: requireSetter,
      updatedAt: now,
    });
    await addAuditLog({
      actor: 'เจ้าหน้าที่วางแผนผลิต',
      action: 'UPDATE_SETTINGS',
      entityType: 'AppSettings',
      entityId: 'default',
      sheetName: 'ตั้งค่าระบบ',
      detail: `บันทึกการตั้งค่า: ${shiftHours} ชม./กะ, ตัดพรีฟอร์ม BOM=${autoBom ? 'เปิด' : 'ปิด'}, แจ้งเตือนผลิตเกิน=${overPct}%, อัตราคุมเครื่อง ฉีด 1:${injVal} เป่า 1:${blowVal} แก้ว 1:${tfVal}`,
    });
    setFeedback({ ok: true, text: 'บันทึกการตั้งค่าระบบเรียบร้อยแล้ว' });
    await onRefresh();
  };

  const handleAdjustSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const prod = products.find((p) => p.id === adjProdId);
    const delta = Number(adjDelta);
    if (!prod || !Number.isFinite(delta) || delta === 0 || !adjReason.trim()) return;
    await adjustStockEntry({
      product: prod,
      warehouseId: adjWhId,
      deltaQty: delta,
      date: adjDate,
      reason: adjReason.trim(),
    });
    setShowAdjustModal(false);
    setAdjDelta('');
    setAdjReason('');
    setFeedback({ ok: true, text: `บันทึกรายการปรับยอด (ADJUST) สำหรับ ${prod.code} เรียบร้อยแล้ว` });
    await onRefresh();
  };

  const toggleSelectAllPage = () => {
    const allSelected = pageRows.length > 0 && pageRows.every((r) => selectedIds.has(r.id));
    const next = new Set(selectedIds);
    for (const r of pageRows) {
      if (allSelected) next.delete(r.id);
      else next.add(r.id);
    }
    setSelectedIds(next);
  };

  const renderSortHeader = (field: string, label: string, alignRight = false) => (
    <th className={`px-2 py-2 ${alignRight ? 'text-right' : 'text-left'} whitespace-nowrap`}>
      <button
        type="button"
        onClick={() => toggleSort(field)}
        className="inline-flex items-center gap-1 font-semibold hover:text-[#991B1B] cursor-pointer"
      >
        <span>{label}</span>
        <ArrowUpDown className="w-3 h-3 opacity-60" />
      </button>
    </th>
  );

  const renderActionCell = (row: GenericRow) => {
    const isEditing = editingId === row.id;
    return (
      <td className="px-2 py-1.5 text-center whitespace-nowrap">
        {isEditing ? (
          <div className="inline-flex items-center gap-1">
            <button
              type="button"
              onClick={handleSaveRow}
              className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-semibold bg-emerald-700 hover:bg-emerald-800 text-white rounded-sm cursor-pointer"
            >
              <Save className="w-3 h-3" />
              บันทึก
            </button>
            <button
              type="button"
              onClick={() => {
                setEditingId(null);
                setDraftRow(null);
                setIsNewDraft(false);
                setInlineError(null);
              }}
              className="inline-flex items-center gap-1 px-2 py-1 text-[11px] border border-slate-300 bg-white hover:bg-slate-100 rounded-sm cursor-pointer"
            >
              <X className="w-3 h-3" />
              ยกเลิก
            </button>
          </div>
        ) : (
          <div className="inline-flex items-center gap-1">
            <button
              type="button"
              onClick={() => startEditRow(row)}
              aria-label={`แก้ไข ${row.code || row.jobNo || row.name || row.id}`}
              className="inline-flex items-center gap-1 px-2 py-1 text-[11px] border border-slate-300 hover:bg-slate-100 rounded-sm text-slate-700 cursor-pointer"
            >
              <Edit3 className="w-3 h-3" />
              แก้
            </button>
            <button
              type="button"
              onClick={() => handleDuplicateRow(row)}
              aria-label={`สำเนา ${row.code || row.jobNo || row.name || row.id}`}
              className="inline-flex items-center px-1.5 py-1 text-[11px] border border-slate-300 hover:bg-slate-100 rounded-sm text-slate-600 cursor-pointer"
              title="ทำสำเนาแถว"
            >
              <Copy className="w-3 h-3" />
            </button>
            <button
              type="button"
              onClick={() => handleSoftDelete(row)}
              aria-label={`${row.isDeleted ? 'กู้คืน' : 'ลบ'} ${row.code || row.jobNo || row.name || row.id}`}
              className={`inline-flex items-center px-1.5 py-1 text-[11px] border rounded-sm cursor-pointer ${
                row.isDeleted
                  ? 'border-emerald-300 bg-emerald-50 text-emerald-800 hover:bg-emerald-100'
                  : 'border-rose-200 hover:bg-rose-50 text-rose-700'
              }`}
              title={row.isDeleted ? 'กู้คืนรายการ' : 'ลบรายการ'}
            >
              {row.isDeleted ? <RotateCcw className="w-3 h-3" /> : <Trash2 className="w-3 h-3" />}
            </button>
          </div>
        )}
      </td>
    );
  };

  // Build rows including new draft if currently adding
  const displayRows = useMemo(() => {
    if (isNewDraft && draftRow) {
      return [draftRow, ...pageRows];
    }
    return pageRows;
  }, [isNewDraft, draftRow, pageRows]);

  const inputCls =
    'w-full px-1.5 py-1 text-xs border border-blue-400 bg-blue-50/40 rounded-sm focus:outline-none focus:ring-1 focus:ring-blue-600';

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-slate-900">ข้อมูลหลัก (Master Data 15 แท็บ · Supabase)</h1>
          <p className="text-xs text-slate-500">
            แก้ไขข้อมูลในตารางได้ทันทีพร้อมตรวจความถูกต้องตามกติกา Excel, แก้หลายแถวพร้อมกัน, ลบ/กู้คืน และย้อนกลับผ่าน Audit Log
          </p>
        </div>

        {latestUndoableAudit && (
          <button
            type="button"
            onClick={handleUndoLatest}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold border border-amber-300 bg-amber-50 hover:bg-amber-100 text-amber-900 rounded-sm cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            ย้อนกลับการแก้ล่าสุด (Undo)
          </button>
        )}
      </div>

      {/* 14-Tab Selector Strip */}
      <div className="flex flex-wrap gap-1 border border-slate-200 bg-white p-1.5 rounded-sm" role="tablist">
        {TAB_ITEMS.map((item) => {
          const active = tab === item.key;
          return (
            <button
              key={item.key}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setTab(item.key)}
              className={`px-2.5 py-1.5 text-xs font-medium rounded-sm transition-colors cursor-pointer ${
                active ? 'bg-[#991B1B] text-white' : 'text-slate-700 hover:bg-slate-100'
              }`}
            >
              {item.label}
              {item.key !== 'SETTINGS' && (
                <span className={`ml-1 font-mono-num text-[10px] ${active ? 'text-red-100' : 'text-slate-400'}`}>
                  ({tabCounts[item.key]})
                </span>
              )}
            </button>
          );
        })}
      </div>

      {/* Active Data Health Filter Banner */}
      {healthFilter !== 'NONE' && (
        <div className="flex flex-wrap items-center justify-between gap-2 border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900 rounded-sm">
          <span className="inline-flex items-center gap-2 font-medium">
            <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0" />
            {HEALTH_FILTER_LABELS[healthFilter]} ({filteredRows.length} รายการ)
          </span>
          {onClearHealthFilter && (
            <button
              type="button"
              onClick={onClearHealthFilter}
              className="px-2.5 py-1 bg-white border border-amber-300 hover:bg-amber-100 rounded-sm text-xs font-medium cursor-pointer"
            >
              ล้างตัวกรองสุขภาพข้อมูล
            </button>
          )}
        </div>
      )}

      {/* Action Feedback Banner */}
      {feedback && (
        <div
          className={`flex items-center justify-between border px-3 py-2 text-xs rounded-sm ${
            feedback.ok
              ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
              : 'border-amber-300 bg-amber-50 text-amber-900'
          }`}
        >
          <span className="inline-flex items-center gap-1.5">
            {feedback.ok ? <Check className="w-4 h-4" /> : <AlertTriangle className="w-4 h-4" />}
            {feedback.text}
          </span>
          <button type="button" onClick={() => setFeedback(null)} className="hover:underline cursor-pointer">
            ปิด
          </button>
        </div>
      )}

      {/* Inline Validation Error Banner */}
      {inlineError && (
        <div
          role="alert"
          className="flex items-center gap-2 border border-red-300 bg-red-50 px-3 py-2 text-xs font-semibold text-red-800 rounded-sm"
        >
          <AlertTriangle className="w-4 h-4 shrink-0 text-red-700" />
          <span>ข้อมูลไม่ถูกต้อง: {inlineError}</span>
        </div>
      )}

      {tab === 'SETTINGS' ? (
        <form onSubmit={handleSaveSettings} className="bg-white border border-slate-200 rounded-sm p-5 max-w-2xl space-y-4">
          <h2 className="text-sm font-semibold text-slate-900 border-b border-slate-200 pb-2">
            ตั้งค่ามาตรฐานการวางแผนและสต๊อก
          </h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">ชั่วโมงทำงานต่อกะมาตรฐาน</label>
              <input
                type="number"
                min={1}
                max={24}
                value={shiftHours}
                onChange={(e) => setShiftHours(e.target.value)}
                className="w-full px-3 py-1.5 text-xs border border-slate-300 rounded-sm font-mono-num"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">เกณฑ์แจ้งเตือนผลิตเกินแผน (%)</label>
              <input
                type="number"
                min={1}
                max={100}
                value={overPct}
                onChange={(e) => setOverPct(e.target.value)}
                className="w-full px-3 py-1.5 text-xs border border-slate-300 rounded-sm font-mono-num"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Rev แผนปัจจุบัน</label>
              <input
                type="text"
                value={planRev}
                onChange={(e) => setPlanRev(e.target.value)}
                className="w-full px-3 py-1.5 text-xs border border-slate-300 rounded-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">ช่วงวันที่ของแผน</label>
              <input
                type="text"
                value={planPeriod}
                onChange={(e) => setPlanPeriod(e.target.value)}
                className="w-full px-3 py-1.5 text-xs border border-slate-300 rounded-sm"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 border-t border-slate-200 pt-3">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">เครื่องฉีดต่อพนักงาน 1 คน (IP/IO)</label>
              <input
                type="number"
                min={1}
                max={10}
                value={injRatio}
                onChange={(e) => setInjRatio(e.target.value)}
                className="w-full px-3 py-1.5 text-xs border border-slate-300 rounded-sm font-mono-num"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">เครื่องเป่าต่อพนักงาน 1 คน (AB/IB/B)</label>
              <input
                type="number"
                min={1}
                max={10}
                value={blowRatio}
                onChange={(e) => setBlowRatio(e.target.value)}
                className="w-full px-3 py-1.5 text-xs border border-slate-300 rounded-sm font-mono-num"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">เครื่องแก้วต่อพนักงาน 1 คน (TF)</label>
              <input
                type="number"
                min={1}
                max={10}
                value={tfRatio}
                onChange={(e) => setTfRatio(e.target.value)}
                className="w-full px-3 py-1.5 text-xs border border-slate-300 rounded-sm font-mono-num"
              />
            </div>
          </div>

          <div className="border border-slate-200 bg-slate-50 p-3 rounded-sm space-y-2">
            <label className="flex items-start gap-2.5 cursor-pointer">
              <input
                type="checkbox"
                checked={autoBom}
                onChange={(e) => setAutoBom(e.target.checked)}
                className="mt-0.5"
              />
              <div>
                <div className="text-xs font-semibold text-slate-900">
                  ตัดสต๊อกพรีฟอร์มอัตโนมัติตาม BOM เมื่อรับสินค้าขวดเข้าสต๊อก
                </div>
                <div className="text-[11px] text-slate-500 mt-0.5">
                  ค่าเริ่มต้นปิดไว้เพื่อป้องกันการหักซ้ำกับไฟล์ใบเบิก (File B)
                </div>
              </div>
            </label>
            <label className="flex items-start gap-2.5 cursor-pointer">
              <input
                type="checkbox"
                checked={requireSetter}
                onChange={(e) => setRequireSetter(e.target.checked)}
                className="mt-0.5"
              />
              <div className="text-xs font-semibold text-slate-900">
                บังคับตรวจว่าต้องมีช่างตั้งแม่พิมพ์ / หัวหน้ากะอย่างน้อย 1 คนต่อกะผลิต
              </div>
            </label>
          </div>

          <button
            type="submit"
            className="px-4 py-2 text-xs font-semibold bg-[#991B1B] hover:bg-[#7F1D1D] text-white rounded-sm cursor-pointer"
          >
            บันทึกการตั้งค่าทั้งหมด
          </button>
        </form>
      ) : (
        <>
          {/* Toolbar: Search, Subfilter, ShowDeleted, Add Row */}
          <div className="flex flex-wrap items-center justify-between gap-2 bg-white border border-slate-200 p-3 rounded-sm">
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-2" />
                <input
                  type="text"
                  value={search}
                  onChange={(e) => {
                    setSearch(e.target.value);
                    setPage(1);
                  }}
                  placeholder={`ค้นหาใน ${TAB_SHEET_LABEL[tab]}...`}
                  className="pl-8 pr-3 py-1.5 text-xs border border-slate-300 rounded-sm w-64"
                />
              </div>

              {tab === 'PRODUCTS' && (
                <select
                  aria-label="กรองตามประเภทสินค้า"
                  value={subFilter}
                  onChange={(e) => {
                    setSubFilter(e.target.value);
                    setPage(1);
                  }}
                  className="px-2.5 py-1.5 text-xs border border-slate-300 rounded-sm bg-white"
                >
                  <option value="ALL">ทุกประเภท</option>
                  {Object.entries(PRODUCT_TYPE_LABELS).map(([k, v]) => (
                    <option key={k} value={k}>
                      {v}
                    </option>
                  ))}
                </select>
              )}

              {tab === 'MACHINES' && (
                <select
                  aria-label="กรองตามกลุ่มเครื่อง"
                  value={subFilter}
                  onChange={(e) => {
                    setSubFilter(e.target.value);
                    setPage(1);
                  }}
                  className="px-2.5 py-1.5 text-xs border border-slate-300 rounded-sm bg-white"
                >
                  <option value="ALL">ทุกกลุ่มเครื่อง</option>
                  {(['IP', 'IO', 'AB', 'IB', 'B', 'TF'] as MachineGroup[]).map((g) => (
                    <option key={g} value={g}>
                      กลุ่ม {g}
                    </option>
                  ))}
                </select>
              )}

              {tab === 'ORDERS' && (
                <select
                  aria-label="กรองตามสถานะใบสั่ง"
                  value={subFilter}
                  onChange={(e) => {
                    setSubFilter(e.target.value);
                    setPage(1);
                  }}
                  className="px-2.5 py-1.5 text-xs border border-slate-300 rounded-sm bg-white"
                >
                  <option value="ALL">ทุกสถานะ</option>
                  {(['PLANNED', 'RUNNING', 'DONE', 'CUT', 'BUMPED'] as OrderStatus[]).map((st) => (
                    <option key={st} value={st}>
                      {ORDER_STATUS_LABELS[st]}
                    </option>
                  ))}
                </select>
              )}

              {tab === 'OPENING_STOCK' && (
                <select
                  aria-label="กรองประเภทสต๊อกยกมา"
                  value={subFilter}
                  onChange={(e) => {
                    setSubFilter(e.target.value);
                    setPage(1);
                  }}
                  className="px-2.5 py-1.5 text-xs border border-slate-300 rounded-sm bg-white"
                >
                  <option value="ALL">ทั้งสินค้าและวัตถุดิบ</option>
                  <option value="PRODUCT">07_สต๊อกยกมา (สินค้า)</option>
                  <option value="RAW_MATERIAL">08_สต๊อกวัตถุดิบยกมา</option>
                </select>
              )}

              <label className="inline-flex items-center gap-1.5 text-xs text-slate-600 px-2 py-1 border border-slate-200 rounded-sm cursor-pointer">
                <input
                  type="checkbox"
                  checked={showDeleted}
                  onChange={(e) => setShowDeleted(e.target.checked)}
                />
                แสดงรายการที่ลบ
              </label>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {tab === 'OPENING_STOCK' && (
                <button
                  type="button"
                  onClick={() => {
                    setAdjProdId(products[0]?.id ?? '');
                    setShowAdjustModal(true);
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 rounded-sm cursor-pointer"
                >
                  <SlidersHorizontal className="w-3.5 h-3.5 text-[#991B1B]" />
                  ปรับยอดสต๊อก (ADJUST)
                </button>
              )}
              <button
                type="button"
                onClick={startAddNewRow}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold bg-[#991B1B] hover:bg-[#7F1D1D] text-white rounded-sm cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                เพิ่มแถวใหม่
              </button>
            </div>
          </div>

          {/* Bulk Edit Bar */}
          {selectedIds.size > 0 && bulkOptions.length > 0 && (
            <div className="bg-blue-50 border border-blue-200 px-3 py-2 rounded-sm flex flex-wrap items-center gap-2 text-xs">
              <span className="font-semibold text-blue-900">
                เลือกแล้ว {selectedIds.size} แถว:
              </span>
              <select
                aria-label="เลือกคอลัมน์สำหรับแก้ไขหลายแถว"
                value={bulkField}
                onChange={(e) => {
                  setBulkField(e.target.value);
                  setBulkValue('');
                }}
                className="px-2 py-1 border border-blue-300 rounded-sm bg-white"
              >
                <option value="">-- เลือกคอลัมน์ที่จะแก้พร้อมกัน --</option>
                {bulkOptions.map((o) => (
                  <option key={o.field} value={o.field}>
                    {o.label}
                  </option>
                ))}
              </select>

              {bulkField && (() => {
                const opt = bulkOptions.find((o) => o.field === bulkField);
                if (!opt) return null;
                if (opt.kind === 'select') {
                  return (
                    <select
                      aria-label="ค่าใหม่สำหรับแก้ไขหลายแถว"
                      value={bulkValue}
                      onChange={(e) => setBulkValue(e.target.value)}
                      className="px-2 py-1 border border-blue-300 rounded-sm bg-white"
                    >
                      <option value="">-- เลือกค่าใหม่ --</option>
                      {opt.opts?.map((v) => (
                        <option key={v} value={v}>
                          {v}
                        </option>
                      ))}
                    </select>
                  );
                }
                if (opt.kind === 'bool') {
                  return (
                    <select
                      aria-label="ค่าใหม่ใช้งาน"
                      value={bulkValue}
                      onChange={(e) => setBulkValue(e.target.value)}
                      className="px-2 py-1 border border-blue-300 rounded-sm bg-white"
                    >
                      <option value="">-- เลือก --</option>
                      <option value="true">ใช้งาน (Y)</option>
                      <option value="false">ปิดใช้งาน (N)</option>
                    </select>
                  );
                }
                return (
                  <input
                    type={opt.kind === 'number' ? 'number' : 'text'}
                    value={bulkValue}
                    onChange={(e) => setBulkValue(e.target.value)}
                    placeholder="กรอกค่าใหม่..."
                    className="px-2 py-1 border border-blue-300 rounded-sm bg-white w-44"
                  />
                );
              })()}

              <button
                type="button"
                disabled={!bulkField || bulkValue === ''}
                onClick={handleApplyBulkEdit}
                className="px-3 py-1 bg-blue-700 hover:bg-blue-800 disabled:opacity-40 text-white font-semibold rounded-sm cursor-pointer"
              >
                นำไปใช้กับที่เลือก
              </button>
              <button
                type="button"
                onClick={() => setSelectedIds(new Set())}
                className="px-2 py-1 text-blue-700 hover:underline cursor-pointer"
              >
                ยกเลิกการเลือก
              </button>
            </div>
          )}

          {/* Main Inline-Editable Data Table */}
          <div className="bg-white border border-slate-200 rounded-sm overflow-x-auto">
            <table className="w-full text-xs border-collapse">
              <thead className="kpac-yellow-th border-b border-slate-300">
                <tr>
                  <th className="px-2 py-2 text-center w-8">
                    <input
                      type="checkbox"
                      aria-label="เลือกทั้งหมดในหน้านี้"
                      checked={pageRows.length > 0 && pageRows.every((r) => selectedIds.has(r.id))}
                      onChange={toggleSelectAllPage}
                    />
                  </th>

                  {tab === 'PRODUCTS' && (
                    <>
                      {renderSortHeader('code', 'รหัสสินค้า')}
                      {renderSortHeader('name', 'ชื่อสินค้า')}
                      {renderSortHeader('type', 'ประเภท')}
                      {renderSortHeader('category', 'หมวด')}
                      {renderSortHeader('moldCode', 'แม่พิมพ์')}
                      {renderSortHeader('preformCode', 'พรีฟอร์มที่ใช้')}
                      {renderSortHeader('minStock', 'Min Stock', true)}
                      <th className="px-2 py-2 text-center">ใช้งาน</th>
                    </>
                  )}
                  {tab === 'RAW_MATERIALS' && (
                    <>
                      {renderSortHeader('code', 'รหัสวัตถุดิบ')}
                      {renderSortHeader('name', 'ชื่อวัตถุดิบ')}
                      {renderSortHeader('category', 'ประเภท')}
                      {renderSortHeader('unit', 'หน่วย')}
                      {renderSortHeader('minStock', 'สต๊อกขั้นต่ำ', true)}
                      {renderSortHeader('leadTimeDays', 'Lead Time (วัน)', true)}
                      {renderSortHeader('moq', 'MOQ', true)}
                      {renderSortHeader('safetyBufferDays', 'Buffer (วัน)', true)}
                      {renderSortHeader('supplier', 'ผู้จำหน่าย')}
                      {renderSortHeader('note', 'หมายเหตุ')}
                    </>
                  )}
                  {tab === 'MOLDS' && (
                    <>
                      {renderSortHeader('code', 'รหัสแม่พิมพ์')}
                      {renderSortHeader('productOrGroup', 'ผลิตสินค้า/กลุ่ม')}
                      {renderSortHeader('machineType', 'ชนิดเครื่อง')}
                      <th className="px-2 py-2 text-left">เครื่องที่ใช้ได้</th>
                      {renderSortHeader('latestCapPerShift', 'Cap/กะ', true)}
                      {renderSortHeader('activeCavities', 'Cavity ใช้งาน', true)}
                      {renderSortHeader('cycleTimeSec', 'CT (วิ)', true)}
                      {renderSortHeader('status', 'สถานะ')}
                    </>
                  )}
                  {tab === 'MACHINES' && (
                    <>
                      {renderSortHeader('code', 'รหัสเครื่อง')}
                      {renderSortHeader('group', 'กลุ่ม')}
                      {renderSortHeader('machineKind', 'ชนิด')}
                      {renderSortHeader('mainWork', 'งานหลัก')}
                      {renderSortHeader('tonnage', 'ขนาด (T)')}
                      {renderSortHeader('shiftHours', 'ชม./กะ', true)}
                      {renderSortHeader('status', 'สถานะ')}
                    </>
                  )}
                  {tab === 'BOM' && (
                    <>
                      {renderSortHeader('productCode', 'รหัสสินค้าที่ผลิต')}
                      {renderSortHeader('productNameRef', 'ชื่อสินค้า (อ้างอิง)')}
                      {renderSortHeader('materialOrPreformCode', 'รหัสพรีฟอร์ม/วัตถุดิบ')}
                      {renderSortHeader('qtyPerUnit', 'จำนวนต่อ 1 หน่วย', true)}
                      {renderSortHeader('note', 'หมายเหตุ')}
                    </>
                  )}
                  {tab === 'WORKFORCE' && (
                    <>
                      {renderSortHeader('code', 'รหัสพนักงาน')}
                      {renderSortHeader('fullName', 'ชื่อ-นามสกุล')}
                      {renderSortHeader('nickname', 'ชื่อเล่น')}
                      {renderSortHeader('role', 'ตำแหน่ง')}
                      {renderSortHeader('department', 'แผนก')}
                      {renderSortHeader('shift', 'กะ')}
                      <th className="px-2 py-2 text-left">เครื่องจักรที่รับผิดชอบ</th>
                      {renderSortHeader('phone', 'เบอร์โทร')}
                      {renderSortHeader('status', 'สถานะ')}
                    </>
                  )}
                  {tab === 'RESIN' && (
                    <>
                      {renderSortHeader('productOrPreformCode', 'สินค้า/พรีฟอร์ม')}
                      {renderSortHeader('materialCode', 'รหัสวัตถุดิบ')}
                      {renderSortHeader('percent', 'สัดส่วน %', true)}
                      {renderSortHeader('colorName', 'ใช้กับสี')}
                      <th className="px-2 py-2 text-right">รวมกลุ่ม %</th>
                      {renderSortHeader('note', 'หมายเหตุ')}
                    </>
                  )}
                  {tab === 'OPENING_STOCK' && (
                    <>
                      {renderSortHeader('itemKind', 'หมวด')}
                      {renderSortHeader('date', 'วันที่ยกมา')}
                      {renderSortHeader('productCode', 'รหัสสินค้า/วัตถุดิบ')}
                      {renderSortHeader('warehouseId', 'คลัง')}
                      {renderSortHeader('qty', 'จำนวนยกมา', true)}
                    </>
                  )}
                  {tab === 'ORDERS' && (
                    <>
                      {renderSortHeader('jobNo', 'เลขที่ใบสั่ง')}
                      {renderSortHeader('machineCode', 'เครื่อง')}
                      {renderSortHeader('productName', 'รายการสินค้า')}
                      {renderSortHeader('moldCode', 'รหัสแม่พิมพ์')}
                      {renderSortHeader('capPerShift', 'Cap/กะ', true)}
                      {renderSortHeader('targetQty', 'เป้าผลิต', true)}
                      {renderSortHeader('producedQty', 'ผลิตได้สะสม', true)}
                      {renderSortHeader('plannedStart', 'เริ่มผลิต')}
                      {renderSortHeader('plannedEnd', 'กำหนดเสร็จ')}
                      {renderSortHeader('status', 'สถานะ')}
                    </>
                  )}
                  {tab === 'DAILY_PROD' && (
                    <>
                      {renderSortHeader('date', 'วันที่')}
                      {renderSortHeader('shift', 'กะ')}
                      {renderSortHeader('machineCode', 'เครื่อง')}
                      {renderSortHeader('jobNo', 'เลขที่ใบสั่ง')}
                      {renderSortHeader('productCode', 'รหัสสินค้า')}
                      {renderSortHeader('producedQty', 'ยอดผลิตได้', true)}
                      {renderSortHeader('scrapQty', 'ของเสีย', true)}
                      {renderSortHeader('ctActual', 'CT จริง', true)}
                      {renderSortHeader('note', 'หมายเหตุ')}
                    </>
                  )}
                  {tab === 'COLORS' && (
                    <>
                      {renderSortHeader('name', 'ชื่อสี')}
                      <th className="px-2 py-2 text-left">สีแสดงผล (Hex)</th>
                      {renderSortHeader('masterbatchCode', 'แม่สีที่ใช้ (รหัสวัตถุดิบ)')}
                    </>
                  )}
                  {tab === 'WAREHOUSES' && (
                    <>
                      {renderSortHeader('code', 'ชื่อคลัง')}
                      {renderSortHeader('name', 'ชื่อในรายงานบัญชี')}
                      {renderSortHeader('note', 'หมายเหตุ')}
                      <th className="px-2 py-2 text-center">สถานะ</th>
                    </>
                  )}
                  {tab === 'RUN_MODES' && (
                    <>
                      {renderSortHeader('name', 'ชื่อโหมด')}
                      {renderSortHeader('hoursPerShift', 'ชม.เดินเครื่องต่อกะ', true)}
                      {renderSortHeader('note', 'หมายเหตุ')}
                    </>
                  )}
                  {tab === 'HOLIDAYS' && (
                    <>
                      {renderSortHeader('date', 'วันที่')}
                      {renderSortHeader('name', 'ชื่อวันหยุด')}
                      {renderSortHeader('productionImpact', 'ผลต่อการผลิต')}
                    </>
                  )}

                  <th className="px-2 py-2 text-center">จัดการ</th>
                </tr>
              </thead>

              <tbody className="divide-y divide-slate-200">
                {displayRows.map((row) => {
                  const isEd = editingId === row.id && draftRow;
                  const val = isEd ? draftRow! : row;
                  const rowCls = row.isDeleted
                    ? 'bg-rose-50/40 opacity-60'
                    : isEd
                    ? 'bg-blue-50/30'
                    : 'hover:bg-slate-50';

                  return (
                    <tr
                      key={row.id}
                      className={rowCls}
                      onKeyDown={(e) => {
                        if (isEd && e.key === 'Enter') {
                          e.preventDefault();
                          handleSaveRow();
                        } else if (isEd && e.key === 'Escape') {
                          setEditingId(null);
                          setDraftRow(null);
                          setIsNewDraft(false);
                          setInlineError(null);
                        }
                      }}
                    >
                      <td className="px-2 py-1.5 text-center">
                        {!isNewDraft || row.id !== editingId ? (
                          <input
                            type="checkbox"
                            aria-label={`เลือก ${row.code || row.jobNo || row.name || row.id}`}
                            checked={selectedIds.has(row.id)}
                            onChange={() => {
                              const next = new Set(selectedIds);
                              if (next.has(row.id)) next.delete(row.id);
                              else next.add(row.id);
                              setSelectedIds(next);
                            }}
                          />
                        ) : null}
                      </td>

                      {tab === 'PRODUCTS' && (
                        <>
                          <td className="px-2 py-1.5 font-mono-num font-semibold">
                            {isEd ? (
                              <input
                                type="text"
                                aria-label="รหัสสินค้า"
                                value={val.code ?? ''}
                                onChange={(e) => updateDraftField({ code: e.target.value })}
                                className={inputCls}
                              />
                            ) : (
                              row.code
                            )}
                          </td>
                          <td className="px-2 py-1.5">
                            {isEd ? (
                              <input
                                type="text"
                                aria-label="ชื่อสินค้า"
                                value={val.name ?? ''}
                                onChange={(e) => updateDraftField({ name: e.target.value })}
                                className={inputCls}
                              />
                            ) : (
                              row.name
                            )}
                          </td>
                          <td className="px-2 py-1.5">
                            {isEd ? (
                              <select
                                aria-label="ประเภทสินค้า"
                                value={val.type ?? 'BOTTLE'}
                                onChange={(e) => updateDraftField({ type: e.target.value })}
                                className={inputCls}
                              >
                                {Object.entries(PRODUCT_TYPE_LABELS).map(([k, lbl]) => (
                                  <option key={k} value={k}>
                                    {lbl}
                                  </option>
                                ))}
                              </select>
                            ) : (
                              PRODUCT_TYPE_LABELS[row.type as ProductType] ?? row.type
                            )}
                          </td>
                          <td className="px-2 py-1.5">
                            {isEd ? (
                              <input
                                type="text"
                                aria-label="หมวด"
                                value={val.category ?? ''}
                                onChange={(e) => updateDraftField({ category: e.target.value })}
                                className={inputCls}
                              />
                            ) : (
                              row.category
                            )}
                          </td>
                          <td className="px-2 py-1.5 font-mono-num">
                            {isEd ? (
                              <input
                                type="text"
                                aria-label="แม่พิมพ์"
                                value={val.moldCode ?? ''}
                                onChange={(e) => updateDraftField({ moldCode: e.target.value })}
                                className={inputCls}
                              />
                            ) : (
                              row.moldCode || '-'
                            )}
                          </td>
                          <td className="px-2 py-1.5">
                            {isEd ? (
                              <input
                                type="text"
                                aria-label="พรีฟอร์มที่ใช้"
                                value={val.preformCode ?? ''}
                                onChange={(e) => updateDraftField({ preformCode: e.target.value })}
                                className={inputCls}
                              />
                            ) : (
                              row.preformCode || '-'
                            )}
                          </td>
                          <td className="px-2 py-1.5 text-right font-mono-num">
                            {isEd ? (
                              <input
                                type="number"
                                aria-label="Min Stock"
                                value={val.minStock ?? 0}
                                onChange={(e) => updateDraftField({ minStock: Number(e.target.value) })}
                                className={`${inputCls} text-right`}
                              />
                            ) : (
                              formatNum(row.minStock)
                            )}
                          </td>
                          <td className="px-2 py-1.5 text-center">
                            {isEd ? (
                              <select
                                aria-label="ใช้งาน"
                                value={val.isActive ? 'Y' : 'N'}
                                onChange={(e) => updateDraftField({ isActive: e.target.value === 'Y' })}
                                className={inputCls}
                              >
                                <option value="Y">Y</option>
                                <option value="N">N</option>
                              </select>
                            ) : (
                              <span className={row.isActive ? 'text-emerald-700 font-semibold' : 'text-red-700'}>
                                {row.isActive ? 'ใช้งาน' : 'ปิด'}
                              </span>
                            )}
                          </td>
                        </>
                      )}

                      {tab === 'RAW_MATERIALS' && (
                        <>
                          <td className="px-2 py-1.5 font-mono-num font-semibold">
                            {isEd ? (
                              <input
                                type="text"
                                aria-label="รหัสวัตถุดิบ"
                                value={val.code ?? ''}
                                onChange={(e) => updateDraftField({ code: e.target.value })}
                                className={inputCls}
                              />
                            ) : (
                              row.code
                            )}
                          </td>
                          <td className="px-2 py-1.5">
                            {isEd ? (
                              <input
                                type="text"
                                aria-label="ชื่อวัตถุดิบ"
                                value={val.name ?? ''}
                                onChange={(e) => updateDraftField({ name: e.target.value })}
                                className={inputCls}
                              />
                            ) : (
                              row.name
                            )}
                          </td>
                          <td className="px-2 py-1.5">
                            {isEd ? (
                              <input
                                type="text"
                                aria-label="ประเภทวัตถุดิบ"
                                value={val.category ?? ''}
                                onChange={(e) => updateDraftField({ category: e.target.value })}
                                className={inputCls}
                              />
                            ) : (
                              row.category
                            )}
                          </td>
                          <td className="px-2 py-1.5">
                            {isEd ? (
                              <input
                                type="text"
                                aria-label="หน่วย"
                                value={val.unit ?? ''}
                                onChange={(e) => updateDraftField({ unit: e.target.value })}
                                className={inputCls}
                              />
                            ) : (
                              row.unit
                            )}
                          </td>
                          <td className="px-2 py-1.5 text-right font-mono-num">
                            {isEd ? (
                              <input
                                type="number"
                                aria-label="สต๊อกขั้นต่ำ"
                                value={val.minStock ?? 0}
                                onChange={(e) => updateDraftField({ minStock: Number(e.target.value) })}
                                className={`${inputCls} text-right`}
                              />
                            ) : (
                              formatNum(row.minStock)
                            )}
                          </td>
                          <td className="px-2 py-1.5 text-right font-mono-num">
                            {isEd ? (
                              <input
                                type="number"
                                min={0}
                                aria-label="Lead Time (วัน)"
                                value={val.leadTimeDays ?? 7}
                                onChange={(e) => updateDraftField({ leadTimeDays: Number(e.target.value) })}
                                className={`${inputCls} text-right`}
                              />
                            ) : (
                              formatNum(row.leadTimeDays ?? 7)
                            )}
                          </td>
                          <td className="px-2 py-1.5 text-right font-mono-num">
                            {isEd ? (
                              <input
                                type="number"
                                min={0}
                                aria-label="MOQ"
                                value={val.moq ?? 0}
                                onChange={(e) => updateDraftField({ moq: Number(e.target.value) })}
                                className={`${inputCls} text-right`}
                              />
                            ) : (
                              formatNum(row.moq ?? 0)
                            )}
                          </td>
                          <td className="px-2 py-1.5 text-right font-mono-num">
                            {isEd ? (
                              <input
                                type="number"
                                min={0}
                                aria-label="Buffer (วัน)"
                                value={val.safetyBufferDays ?? 2}
                                onChange={(e) => updateDraftField({ safetyBufferDays: Number(e.target.value) })}
                                className={`${inputCls} text-right`}
                              />
                            ) : (
                              formatNum(row.safetyBufferDays ?? 2)
                            )}
                          </td>
                          <td className="px-2 py-1.5">
                            {isEd ? (
                              <input
                                type="text"
                                aria-label="ผู้จำหน่าย"
                                value={val.supplier ?? ''}
                                onChange={(e) => updateDraftField({ supplier: e.target.value })}
                                className={inputCls}
                              />
                            ) : (
                              row.supplier || '-'
                            )}
                          </td>
                          <td className="px-2 py-1.5 text-slate-600">
                            {isEd ? (
                              <input
                                type="text"
                                aria-label="หมายเหตุ"
                                value={val.note ?? ''}
                                onChange={(e) => updateDraftField({ note: e.target.value })}
                                className={inputCls}
                              />
                            ) : (
                              row.note || '-'
                            )}
                          </td>
                        </>
                      )}

                      {tab === 'MOLDS' && (
                        <>
                          <td className="px-2 py-1.5 font-mono-num font-semibold">
                            {isEd ? (
                              <input
                                type="text"
                                aria-label="รหัสแม่พิมพ์"
                                value={val.code ?? ''}
                                onChange={(e) => updateDraftField({ code: e.target.value })}
                                className={inputCls}
                              />
                            ) : (
                              row.code
                            )}
                          </td>
                          <td className="px-2 py-1.5">
                            {isEd ? (
                              <input
                                type="text"
                                aria-label="ผลิตสินค้า/กลุ่ม"
                                value={val.productOrGroup ?? ''}
                                onChange={(e) => updateDraftField({ productOrGroup: e.target.value })}
                                className={inputCls}
                              />
                            ) : (
                              row.productOrGroup
                            )}
                          </td>
                          <td className="px-2 py-1.5">
                            {isEd ? (
                              <select
                                aria-label="ชนิดเครื่อง"
                                value={val.machineType ?? 'ฉีด'}
                                onChange={(e) => updateDraftField({ machineType: e.target.value as MachineKind })}
                                className={inputCls}
                              >
                                <option value="ฉีด">ฉีด</option>
                                <option value="เป่า">เป่า</option>
                                <option value="แก้ว">แก้ว</option>
                              </select>
                            ) : (
                              row.machineType
                            )}
                          </td>
                          <td className="px-2 py-1.5 font-mono-num">
                            {isEd ? (
                              <input
                                type="text"
                                aria-label="เครื่องที่ใช้ได้"
                                value={val.compatibleMachinesText ?? ''}
                                onChange={(e) => updateDraftField({ compatibleMachinesText: e.target.value })}
                                className={inputCls}
                              />
                            ) : (
                              (row.compatibleMachines ?? []).join(', ') || '-'
                            )}
                          </td>
                          <td className="px-2 py-1.5 text-right font-mono-num">
                            {isEd ? (
                              <input
                                type="number"
                                aria-label="Cap ต่อกะ"
                                value={val.latestCapPerShift ?? ''}
                                onChange={(e) =>
                                  updateDraftField({ latestCapPerShift: e.target.value ? Number(e.target.value) : null })
                                }
                                className={`${inputCls} text-right`}
                              />
                            ) : (
                              formatNum(row.latestCapPerShift)
                            )}
                          </td>
                          <td className="px-2 py-1.5 text-right font-mono-num">
                            {isEd ? (
                              <input
                                type="number"
                                aria-label="Cavity ใช้งาน"
                                value={val.activeCavities ?? ''}
                                onChange={(e) =>
                                  updateDraftField({
                                    activeCavities: e.target.value ? Number(e.target.value) : null,
                                    totalCavities: e.target.value ? Number(e.target.value) : null,
                                  })
                                }
                                className={`${inputCls} text-right`}
                              />
                            ) : (
                              row.activeCavities ?? row.totalCavities ?? '-'
                            )}
                          </td>
                          <td className="px-2 py-1.5 text-right font-mono-num">
                            {isEd ? (
                              <input
                                type="number"
                                step="0.1"
                                aria-label="Cycle Time"
                                value={val.cycleTimeSec ?? ''}
                                onChange={(e) =>
                                  updateDraftField({ cycleTimeSec: e.target.value ? Number(e.target.value) : null })
                                }
                                className={`${inputCls} text-right`}
                              />
                            ) : (
                              row.cycleTimeSec ?? '-'
                            )}
                          </td>
                          <td className="px-2 py-1.5">
                            {isEd ? (
                              <select
                                aria-label="สถานะแม่พิมพ์"
                                value={val.status ?? 'ใช้งาน'}
                                onChange={(e) => updateDraftField({ status: e.target.value as MoldStatus })}
                                className={inputCls}
                              >
                                <option value="ใช้งาน">ใช้งาน</option>
                                <option value="ซ่อม">ซ่อม</option>
                                <option value="เลิกใช้">เลิกใช้</option>
                              </select>
                            ) : (
                              row.status
                            )}
                          </td>
                        </>
                      )}

                      {tab === 'MACHINES' && (
                        <>
                          <td className="px-2 py-1.5 font-mono-num font-semibold">
                            {isEd ? (
                              <input
                                type="text"
                                aria-label="รหัสเครื่อง"
                                value={val.code ?? ''}
                                onChange={(e) => updateDraftField({ code: e.target.value })}
                                className={inputCls}
                              />
                            ) : (
                              row.code
                            )}
                          </td>
                          <td className="px-2 py-1.5 font-mono-num">
                            {isEd ? (
                              <select
                                aria-label="กลุ่มเครื่อง"
                                value={val.group ?? 'IP'}
                                onChange={(e) => updateDraftField({ group: e.target.value })}
                                className={inputCls}
                              >
                                {(['IP', 'IO', 'AB', 'IB', 'B', 'TF'] as MachineGroup[]).map((g) => (
                                  <option key={g} value={g}>
                                    {g}
                                  </option>
                                ))}
                              </select>
                            ) : (
                              row.group
                            )}
                          </td>
                          <td className="px-2 py-1.5">
                            {isEd ? (
                              <select
                                aria-label="ชนิดเครื่อง"
                                value={val.machineKind ?? 'ฉีด'}
                                onChange={(e) => updateDraftField({ machineKind: e.target.value })}
                                className={inputCls}
                              >
                                <option value="ฉีด">ฉีด</option>
                                <option value="เป่า">เป่า</option>
                                <option value="แก้ว">แก้ว</option>
                              </select>
                            ) : (
                              row.machineKind || '-'
                            )}
                          </td>
                          <td className="px-2 py-1.5">
                            {isEd ? (
                              <input
                                type="text"
                                aria-label="งานหลัก"
                                value={val.mainWork ?? ''}
                                onChange={(e) => updateDraftField({ mainWork: e.target.value })}
                                className={inputCls}
                              />
                            ) : (
                              row.mainWork || '-'
                            )}
                          </td>
                          <td className="px-2 py-1.5 font-mono-num">
                            {isEd ? (
                              <input
                                type="text"
                                aria-label="ขนาดตัน"
                                value={val.tonnage ?? ''}
                                onChange={(e) => updateDraftField({ tonnage: e.target.value })}
                                className={inputCls}
                              />
                            ) : (
                              row.tonnage || '-'
                            )}
                          </td>
                          <td className="px-2 py-1.5 text-right font-mono-num">
                            {isEd ? (
                              <input
                                type="number"
                                aria-label="ชม.ต่อกะ"
                                value={val.shiftHours ?? 12}
                                onChange={(e) => updateDraftField({ shiftHours: Number(e.target.value) })}
                                className={`${inputCls} text-right`}
                              />
                            ) : (
                              `${row.shiftHours} ชม.`
                            )}
                          </td>
                          <td className="px-2 py-1.5">
                            {isEd ? (
                              <select
                                aria-label="สถานะเครื่อง"
                                value={val.status ?? 'ACTIVE'}
                                onChange={(e) => updateDraftField({ status: e.target.value })}
                                className={inputCls}
                              >
                                <option value="ACTIVE">ใช้งาน</option>
                                <option value="MAINTENANCE">ซ่อม</option>
                                <option value="STOPPED">ปิด</option>
                              </select>
                            ) : (
                              MACHINE_STATUS_LABELS[row.status as MachineStatus] ?? row.status
                            )}
                          </td>
                        </>
                      )}

                      {tab === 'BOM' && (
                        <>
                          <td className="px-2 py-1.5 font-mono-num font-semibold">
                            {isEd ? (
                              <input
                                type="text"
                                aria-label="รหัสสินค้าที่ผลิต"
                                value={val.productCode ?? ''}
                                onChange={(e) => updateDraftField({ productCode: e.target.value })}
                                className={inputCls}
                              />
                            ) : (
                              row.productCode
                            )}
                          </td>
                          <td className="px-2 py-1.5">
                            {isEd ? (
                              <input
                                type="text"
                                aria-label="ชื่อสินค้าอ้างอิง"
                                value={val.productNameRef ?? ''}
                                onChange={(e) => updateDraftField({ productNameRef: e.target.value })}
                                className={inputCls}
                              />
                            ) : (
                              row.productNameRef || '-'
                            )}
                          </td>
                          <td className="px-2 py-1.5 font-mono-num">
                            {isEd ? (
                              <input
                                type="text"
                                aria-label="รหัสพรีฟอร์ม/วัตถุดิบ"
                                value={val.materialOrPreformCode ?? ''}
                                onChange={(e) => updateDraftField({ materialOrPreformCode: e.target.value })}
                                className={inputCls}
                              />
                            ) : (
                              row.materialOrPreformCode
                            )}
                          </td>
                          <td className="px-2 py-1.5 text-right font-mono-num">
                            {isEd ? (
                              <input
                                type="number"
                                step="0.01"
                                aria-label="จำนวนต่อ 1 หน่วย"
                                value={val.qtyPerUnit ?? 1}
                                onChange={(e) => updateDraftField({ qtyPerUnit: Number(e.target.value) })}
                                className={`${inputCls} text-right`}
                              />
                            ) : (
                              row.qtyPerUnit
                            )}
                          </td>
                          <td className="px-2 py-1.5 text-slate-600">
                            {isEd ? (
                              <input
                                type="text"
                                aria-label="หมายเหตุ"
                                value={val.note ?? ''}
                                onChange={(e) => updateDraftField({ note: e.target.value })}
                                className={inputCls}
                              />
                            ) : (
                              row.note || '-'
                            )}
                          </td>
                        </>
                      )}

                      {tab === 'RESIN' && (
                        <>
                          <td className="px-2 py-1.5 font-mono-num font-semibold">
                            {isEd ? (
                              <input
                                type="text"
                                aria-label="รหัสสินค้า/พรีฟอร์ม"
                                value={val.productOrPreformCode ?? ''}
                                onChange={(e) => updateDraftField({ productOrPreformCode: e.target.value })}
                                className={inputCls}
                              />
                            ) : (
                              row.productOrPreformCode
                            )}
                          </td>
                          <td className="px-2 py-1.5 font-mono-num">
                            {isEd ? (
                              <input
                                type="text"
                                aria-label="รหัสวัตถุดิบ"
                                value={val.materialCode ?? ''}
                                onChange={(e) => updateDraftField({ materialCode: e.target.value })}
                                className={inputCls}
                              />
                            ) : (
                              row.materialCode
                            )}
                          </td>
                          <td className="px-2 py-1.5 text-right font-mono-num">
                            {isEd ? (
                              <input
                                type="number"
                                step="0.1"
                                aria-label="สัดส่วน %"
                                value={val.percent ?? 0}
                                onChange={(e) => updateDraftField({ percent: Number(e.target.value) })}
                                className={`${inputCls} text-right`}
                              />
                            ) : (
                              `${row.percent}%`
                            )}
                          </td>
                          <td className="px-2 py-1.5">
                            {isEd ? (
                              <input
                                type="text"
                                aria-label="ใช้กับสี"
                                value={val.colorName ?? ''}
                                onChange={(e) => updateDraftField({ colorName: e.target.value })}
                                className={inputCls}
                              />
                            ) : (
                              row.colorName || '-'
                            )}
                          </td>
                          <td className="px-2 py-1.5 text-right font-mono-num">
                            {(() => {
                              const sum = resinSumMap.get(`${row.productOrPreformCode}||${row.colorName ?? ''}`) ?? 0;
                              const ok = Math.abs(sum - 100) <= 0.05;
                              return (
                                <span className={ok ? 'text-emerald-700 font-semibold' : 'text-red-700 font-bold'}>
                                  {sum}%
                                </span>
                              );
                            })()}
                          </td>
                          <td className="px-2 py-1.5 text-slate-600">
                            {isEd ? (
                              <input
                                type="text"
                                aria-label="หมายเหตุ"
                                value={val.note ?? ''}
                                onChange={(e) => updateDraftField({ note: e.target.value })}
                                className={inputCls}
                              />
                            ) : (
                              row.note || '-'
                            )}
                          </td>
                        </>
                      )}

                      {tab === 'OPENING_STOCK' && (
                        <>
                          <td className="px-2 py-1.5">
                            {isEd ? (
                              <select
                                aria-label="หมวดยอดยกมา"
                                value={val.itemKind ?? 'PRODUCT'}
                                onChange={(e) => updateDraftField({ itemKind: e.target.value })}
                                className={inputCls}
                              >
                                <option value="PRODUCT">07 สินค้า</option>
                                <option value="RAW_MATERIAL">08 วัตถุดิบ</option>
                              </select>
                            ) : row.itemKind === 'RAW_MATERIAL' ? (
                              'วัตถุดิบ'
                            ) : (
                              'สินค้า'
                            )}
                          </td>
                          <td className="px-2 py-1.5 font-mono-num">
                            {isEd ? (
                              <input
                                type="date"
                                aria-label="วันที่ยกมา"
                                value={val.date ?? '2026-11-29'}
                                onChange={(e) => updateDraftField({ date: e.target.value })}
                                className={inputCls}
                              />
                            ) : (
                              formatThaiDate(row.date)
                            )}
                          </td>
                          <td className="px-2 py-1.5 font-mono-num font-semibold">
                            {isEd ? (
                              <input
                                type="text"
                                aria-label="รหัสสินค้า/วัตถุดิบ"
                                value={val.productCode ?? ''}
                                onChange={(e) => updateDraftField({ productCode: e.target.value })}
                                className={inputCls}
                              />
                            ) : (
                              row.productCode
                            )}
                          </td>
                          <td className="px-2 py-1.5">
                            {isEd ? (
                              <select
                                aria-label="คลัง"
                                value={val.warehouseId ?? 'wh-new'}
                                onChange={(e) => updateDraftField({ warehouseId: e.target.value })}
                                className={inputCls}
                              >
                                {warehouses.map((w) => (
                                  <option key={w.id} value={w.id}>
                                    {w.code}
                                  </option>
                                ))}
                              </select>
                            ) : (
                              warehouses.find((w) => w.id === row.warehouseId)?.code ?? row.warehouseId
                            )}
                          </td>
                          <td className="px-2 py-1.5 text-right font-mono-num font-semibold">
                            {isEd ? (
                              <input
                                type="number"
                                aria-label="จำนวนยกมา"
                                value={val.qty ?? 0}
                                onChange={(e) => updateDraftField({ qty: Number(e.target.value) })}
                                className={`${inputCls} text-right`}
                              />
                            ) : (
                              formatNum(row.qty)
                            )}
                          </td>
                        </>
                      )}

                      {tab === 'ORDERS' && (
                        <>
                          <td className="px-2 py-1.5 font-mono-num font-semibold">
                            {isEd ? (
                              <input
                                type="text"
                                aria-label="เลขที่ใบสั่งผลิต"
                                value={val.jobNo ?? ''}
                                onChange={(e) => updateDraftField({ jobNo: e.target.value })}
                                className={inputCls}
                              />
                            ) : (
                              row.jobNo
                            )}
                          </td>
                          <td className="px-2 py-1.5 font-mono-num">
                            {isEd ? (
                              <input
                                type="text"
                                aria-label="เครื่อง"
                                value={val.machineCode ?? ''}
                                onChange={(e) => updateDraftField({ machineCode: e.target.value })}
                                className={inputCls}
                              />
                            ) : (
                              row.machineCode
                            )}
                          </td>
                          <td className="px-2 py-1.5">
                            {isEd ? (
                              <input
                                type="text"
                                aria-label="รายการสินค้า"
                                value={val.productName ?? ''}
                                onChange={(e) => updateDraftField({ productName: e.target.value })}
                                className={inputCls}
                              />
                            ) : (
                              row.productName
                            )}
                          </td>
                          <td className="px-2 py-1.5 font-mono-num">
                            {isEd ? (
                              <input
                                type="text"
                                aria-label="รหัสแม่พิมพ์"
                                value={val.moldCode ?? ''}
                                onChange={(e) => updateDraftField({ moldCode: e.target.value })}
                                className={inputCls}
                              />
                            ) : (
                              <span
                                className={
                                  knownMoldCodes.size > 0 && !knownMoldCodes.has(row.moldCode)
                                    ? 'text-red-700 font-bold'
                                    : ''
                                }
                              >
                                {row.moldCode}
                              </span>
                            )}
                          </td>
                          <td className="px-2 py-1.5 text-right font-mono-num">
                            {isEd ? (
                              <input
                                type="number"
                                aria-label="Cap ต่อกะ"
                                value={val.capPerShift ?? 0}
                                onChange={(e) => updateDraftField({ capPerShift: Number(e.target.value) })}
                                className={`${inputCls} text-right`}
                              />
                            ) : (
                              formatNum(row.capPerShift)
                            )}
                          </td>
                          <td className="px-2 py-1.5 text-right font-mono-num">
                            {isEd ? (
                              <input
                                type="number"
                                aria-label="ยอดผลิตเป้า"
                                value={val.targetQty ?? 0}
                                onChange={(e) => updateDraftField({ targetQty: Number(e.target.value) })}
                                className={`${inputCls} text-right`}
                              />
                            ) : (
                              formatNum(row.targetQty)
                            )}
                          </td>
                          <td className="px-2 py-1.5 text-right font-mono-num">
                            {isEd ? (
                              <input
                                type="number"
                                aria-label="ยอดผลิตได้สะสม"
                                value={val.producedQty ?? 0}
                                onChange={(e) => updateDraftField({ producedQty: Number(e.target.value) })}
                                className={`${inputCls} text-right`}
                              />
                            ) : (
                              formatNum(row.producedQty)
                            )}
                          </td>
                          <td className="px-2 py-1.5 font-mono-num whitespace-nowrap">
                            {formatThaiDateTime(row.plannedStart)}
                          </td>
                          <td className="px-2 py-1.5 font-mono-num whitespace-nowrap">
                            {formatThaiDateTime(row.plannedEnd)}
                          </td>
                          <td className="px-2 py-1.5">
                            {isEd ? (
                              <select
                                aria-label="สถานะใบสั่ง"
                                value={val.status ?? 'PLANNED'}
                                onChange={(e) => updateDraftField({ status: e.target.value })}
                                className={inputCls}
                              >
                                {(['PLANNED', 'RUNNING', 'DONE', 'CUT', 'BUMPED'] as OrderStatus[]).map((st) => (
                                  <option key={st} value={st}>
                                    {ORDER_STATUS_LABELS[st]}
                                  </option>
                                ))}
                              </select>
                            ) : (
                              ORDER_STATUS_LABELS[row.status as OrderStatus] ?? row.status
                            )}
                          </td>
                        </>
                      )}

                      {tab === 'DAILY_PROD' && (
                        <>
                          <td className="px-2 py-1.5 font-mono-num">
                            {isEd ? (
                              <input
                                type="date"
                                aria-label="วันที่"
                                value={val.date ?? '2026-12-01'}
                                onChange={(e) => updateDraftField({ date: e.target.value })}
                                className={inputCls}
                              />
                            ) : (
                              formatThaiDate(row.date)
                            )}
                          </td>
                          <td className="px-2 py-1.5">
                            {isEd ? (
                              <select
                                aria-label="กะ"
                                value={val.shift ?? 'DAY'}
                                onChange={(e) => updateDraftField({ shift: e.target.value })}
                                className={inputCls}
                              >
                                <option value="DAY">เช้า</option>
                                <option value="NIGHT">ดึก</option>
                              </select>
                            ) : row.shift === 'NIGHT' ? (
                              'ดึก'
                            ) : (
                              'เช้า'
                            )}
                          </td>
                          <td className="px-2 py-1.5 font-mono-num">
                            {isEd ? (
                              <input
                                type="text"
                                aria-label="เครื่อง"
                                value={val.machineCode ?? ''}
                                onChange={(e) => updateDraftField({ machineCode: e.target.value })}
                                className={inputCls}
                              />
                            ) : (
                              row.machineCode || row.machineId
                            )}
                          </td>
                          <td className="px-2 py-1.5 font-mono-num font-semibold">
                            {isEd ? (
                              <input
                                type="text"
                                aria-label="เลขที่ใบสั่งผลิต"
                                value={val.jobNo ?? ''}
                                onChange={(e) => updateDraftField({ jobNo: e.target.value })}
                                className={inputCls}
                              />
                            ) : (
                              row.jobNo
                            )}
                          </td>
                          <td className="px-2 py-1.5 font-mono-num">
                            {isEd ? (
                              <input
                                type="text"
                                aria-label="รหัสสินค้า"
                                value={val.productCode ?? ''}
                                onChange={(e) => updateDraftField({ productCode: e.target.value })}
                                className={inputCls}
                              />
                            ) : (
                              row.productCode || '-'
                            )}
                          </td>
                          <td className="px-2 py-1.5 text-right font-mono-num font-semibold">
                            {isEd ? (
                              <input
                                type="number"
                                aria-label="ยอดผลิตได้"
                                value={val.producedQty ?? 0}
                                onChange={(e) => updateDraftField({ producedQty: Number(e.target.value) })}
                                className={`${inputCls} text-right`}
                              />
                            ) : (
                              formatNum(row.producedQty)
                            )}
                          </td>
                          <td className="px-2 py-1.5 text-right font-mono-num">
                            {isEd ? (
                              <input
                                type="number"
                                aria-label="ของเสีย"
                                value={val.scrapQty ?? 0}
                                onChange={(e) => updateDraftField({ scrapQty: Number(e.target.value) })}
                                className={`${inputCls} text-right`}
                              />
                            ) : (
                              formatNum(row.scrapQty ?? 0)
                            )}
                          </td>
                          <td className="px-2 py-1.5 text-right font-mono-num">
                            {isEd ? (
                              <input
                                type="number"
                                step="0.1"
                                aria-label="CT จริง"
                                value={val.ctActual ?? ''}
                                onChange={(e) =>
                                  updateDraftField({ ctActual: e.target.value ? Number(e.target.value) : null })
                                }
                                className={`${inputCls} text-right`}
                              />
                            ) : (
                              row.ctActual ?? '-'
                            )}
                          </td>
                          <td className="px-2 py-1.5">
                            {isEd ? (
                              <input
                                type="text"
                                aria-label="หมายเหตุ"
                                value={val.note ?? ''}
                                onChange={(e) => updateDraftField({ note: e.target.value })}
                                className={inputCls}
                              />
                            ) : (
                              row.note || '-'
                            )}
                          </td>
                        </>
                      )}

                      {tab === 'COLORS' && (
                        <>
                          <td className="px-2 py-1.5 font-semibold">
                            {isEd ? (
                              <input
                                type="text"
                                aria-label="ชื่อสี"
                                value={val.name ?? ''}
                                onChange={(e) => updateDraftField({ name: e.target.value })}
                                className={inputCls}
                              />
                            ) : (
                              row.name
                            )}
                          </td>
                          <td className="px-2 py-1.5 font-mono-num">
                            {isEd ? (
                              <input
                                type="text"
                                aria-label="Hex"
                                value={val.hex ?? '#475569'}
                                onChange={(e) => updateDraftField({ hex: e.target.value })}
                                className={inputCls}
                              />
                            ) : (
                              <span className="inline-flex items-center gap-1.5">
                                <span
                                  className="inline-block w-3.5 h-3.5 border border-slate-300 rounded-sm"
                                  style={{ backgroundColor: row.hex }}
                                />
                                {row.hex}
                              </span>
                            )}
                          </td>
                          <td className="px-2 py-1.5 font-mono-num">
                            {isEd ? (
                              <input
                                type="text"
                                aria-label="แม่สีที่ใช้"
                                value={val.masterbatchCode ?? ''}
                                onChange={(e) => updateDraftField({ masterbatchCode: e.target.value })}
                                className={inputCls}
                              />
                            ) : (
                              row.masterbatchCode || '-'
                            )}
                          </td>
                        </>
                      )}

                      {tab === 'WAREHOUSES' && (
                        <>
                          <td className="px-2 py-1.5 font-mono-num font-semibold">
                            {isEd ? (
                              <input
                                type="text"
                                aria-label="ชื่อคลัง"
                                value={val.code ?? ''}
                                onChange={(e) =>
                                  updateDraftField({ code: e.target.value, shortName: e.target.value })
                                }
                                className={inputCls}
                              />
                            ) : (
                              row.code
                            )}
                          </td>
                          <td className="px-2 py-1.5">
                            {isEd ? (
                              <input
                                type="text"
                                aria-label="ชื่อในรายงานบัญชี"
                                value={val.name ?? ''}
                                onChange={(e) => updateDraftField({ name: e.target.value })}
                                className={inputCls}
                              />
                            ) : (
                              row.name
                            )}
                          </td>
                          <td className="px-2 py-1.5">
                            {isEd ? (
                              <input
                                type="text"
                                aria-label="หมายเหตุ"
                                value={val.note ?? ''}
                                onChange={(e) => updateDraftField({ note: e.target.value })}
                                className={inputCls}
                              />
                            ) : (
                              row.note || '-'
                            )}
                          </td>
                          <td className="px-2 py-1.5 text-center">
                            <span className={row.isActive ? 'text-emerald-700 font-semibold' : 'text-red-700'}>
                              {row.isActive ? 'ใช้งานอยู่' : 'ปิดใช้งาน'}
                            </span>
                          </td>
                        </>
                      )}

                      {tab === 'RUN_MODES' && (
                        <>
                          <td className="px-2 py-1.5 font-semibold">
                            {isEd ? (
                              <input
                                type="text"
                                aria-label="ชื่อโหมด"
                                value={val.name ?? ''}
                                onChange={(e) => updateDraftField({ name: e.target.value })}
                                className={inputCls}
                              />
                            ) : (
                              row.name
                            )}
                          </td>
                          <td className="px-2 py-1.5 text-right font-mono-num">
                            {isEd ? (
                              <input
                                type="number"
                                aria-label="ชม.เดินเครื่องต่อกะ"
                                value={val.hoursPerShift ?? 12}
                                onChange={(e) => updateDraftField({ hoursPerShift: Number(e.target.value) })}
                                className={`${inputCls} text-right`}
                              />
                            ) : (
                              `${row.hoursPerShift} ชม.`
                            )}
                          </td>
                          <td className="px-2 py-1.5">
                            {isEd ? (
                              <input
                                type="text"
                                aria-label="หมายเหตุ"
                                value={val.note ?? ''}
                                onChange={(e) => updateDraftField({ note: e.target.value })}
                                className={inputCls}
                              />
                            ) : (
                              row.note || '-'
                            )}
                          </td>
                        </>
                      )}

                      {tab === 'HOLIDAYS' && (
                        <>
                          <td className="px-2 py-1.5 font-mono-num">
                            {isEd ? (
                              <input
                                type="date"
                                aria-label="วันที่วันหยุด"
                                value={val.date ?? '2026-12-05'}
                                onChange={(e) => updateDraftField({ date: e.target.value })}
                                className={inputCls}
                              />
                            ) : (
                              formatThaiDate(row.date)
                            )}
                          </td>
                          <td className="px-2 py-1.5 font-semibold">
                            {isEd ? (
                              <input
                                type="text"
                                aria-label="ชื่อวันหยุด"
                                value={val.name ?? ''}
                                onChange={(e) => updateDraftField({ name: e.target.value })}
                                className={inputCls}
                              />
                            ) : (
                              row.name
                            )}
                          </td>
                          <td className="px-2 py-1.5">
                            {isEd ? (
                              <input
                                type="text"
                                aria-label="ผลต่อการผลิต"
                                value={val.productionImpact ?? ''}
                                onChange={(e) => updateDraftField({ productionImpact: e.target.value })}
                                className={inputCls}
                              />
                            ) : (
                              row.productionImpact || '-'
                            )}
                          </td>
                        </>
                      )}

                      {tab === 'WORKFORCE' && (
                        <>
                          <td className="px-2 py-1.5 font-mono-num font-semibold">
                            {isEd ? (
                              <input
                                type="text"
                                aria-label="รหัสพนักงาน"
                                value={val.code ?? ''}
                                onChange={(e) => updateDraftField({ code: e.target.value })}
                                className={inputCls}
                              />
                            ) : (
                              row.code
                            )}
                          </td>
                          <td className="px-2 py-1.5 font-medium">
                            {isEd ? (
                              <input
                                type="text"
                                aria-label="ชื่อ-นามสกุล"
                                value={val.fullName ?? ''}
                                onChange={(e) => updateDraftField({ fullName: e.target.value })}
                                className={inputCls}
                              />
                            ) : (
                              row.fullName
                            )}
                          </td>
                          <td className="px-2 py-1.5">
                            {isEd ? (
                              <input
                                type="text"
                                aria-label="ชื่อเล่น"
                                value={val.nickname ?? ''}
                                onChange={(e) => updateDraftField({ nickname: e.target.value })}
                                className={inputCls}
                              />
                            ) : (
                              row.nickname || '-'
                            )}
                          </td>
                          <td className="px-2 py-1.5">
                            {isEd ? (
                              <input
                                type="text"
                                aria-label="ตำแหน่ง"
                                value={val.role ?? ''}
                                onChange={(e) => updateDraftField({ role: e.target.value })}
                                className={inputCls}
                              />
                            ) : (
                              row.role
                            )}
                          </td>
                          <td className="px-2 py-1.5">
                            {isEd ? (
                              <input
                                type="text"
                                aria-label="แผนก"
                                value={val.department ?? ''}
                                onChange={(e) => updateDraftField({ department: e.target.value })}
                                className={inputCls}
                              />
                            ) : (
                              row.department
                            )}
                          </td>
                          <td className="px-2 py-1.5">
                            {isEd ? (
                              <select
                                aria-label="กะ"
                                value={val.shift ?? 'DAY'}
                                onChange={(e) => updateDraftField({ shift: e.target.value })}
                                className={inputCls}
                              >
                                <option value="DAY">เช้า</option>
                                <option value="NIGHT">ดึก</option>
                                <option value="BOTH">ทั้งสองกะ</option>
                              </select>
                            ) : row.shift === 'NIGHT' ? (
                              'ดึก'
                            ) : row.shift === 'BOTH' ? (
                              'ทั้งสองกะ'
                            ) : (
                              'เช้า'
                            )}
                          </td>
                          <td className="px-2 py-1.5 font-mono-num">
                            {isEd ? (
                              <input
                                type="text"
                                aria-label="เครื่องจักรที่รับผิดชอบ"
                                value={val.assignedMachinesText ?? ''}
                                onChange={(e) => updateDraftField({ assignedMachinesText: e.target.value })}
                                className={inputCls}
                              />
                            ) : (
                              (row.assignedMachines ?? []).join(', ') || '-'
                            )}
                          </td>
                          <td className="px-2 py-1.5 font-mono-num">
                            {isEd ? (
                              <input
                                type="text"
                                aria-label="เบอร์โทร"
                                value={val.phone ?? ''}
                                onChange={(e) => updateDraftField({ phone: e.target.value })}
                                className={inputCls}
                              />
                            ) : (
                              row.phone || '-'
                            )}
                          </td>
                          <td className="px-2 py-1.5">
                            {isEd ? (
                              <select
                                aria-label="สถานะ"
                                value={val.status ?? 'ACTIVE'}
                                onChange={(e) => updateDraftField({ status: e.target.value })}
                                className={inputCls}
                              >
                                <option value="ACTIVE">ใช้งาน</option>
                                <option value="LEAVE">ลา</option>
                                <option value="INACTIVE">ไม่ใช้งาน</option>
                              </select>
                            ) : (
                              <span
                                className={
                                  row.status === 'ACTIVE'
                                    ? 'text-emerald-700 font-semibold'
                                    : row.status === 'LEAVE'
                                      ? 'text-amber-700 font-semibold'
                                      : 'text-red-700'
                                }
                              >
                                {row.status === 'LEAVE'
                                  ? 'ลา'
                                  : row.status === 'INACTIVE'
                                    ? 'ไม่ใช้งาน'
                                    : 'ใช้งาน'}
                              </span>
                            )}
                          </td>
                        </>
                      )}

                      {renderActionCell(row)}
                    </tr>
                  );
                })}

                {displayRows.length === 0 && (
                  <tr>
                    <td colSpan={12} className="px-4 py-8 text-center text-slate-400">
                      ไม่พบข้อมูลในแท็บ {TAB_SHEET_LABEL[tab]} ตามเงื่อนไขที่เลือก
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          {/* Pagination Footer */}
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600 bg-white border border-slate-200 px-3 py-2 rounded-sm">
            <span>
              แสดง {filteredRows.length === 0 ? 0 : (safePage - 1) * PAGE_SIZE + 1}–
              {Math.min(safePage * PAGE_SIZE, filteredRows.length)} จากทั้งหมด {formatNum(filteredRows.length)} รายการ
            </span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={safePage <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="inline-flex items-center gap-1 px-2 py-1 border border-slate-300 rounded-sm disabled:opacity-40 hover:bg-slate-50 cursor-pointer"
              >
                <ChevronLeft className="w-3.5 h-3.5" />
                ก่อนหน้า
              </button>
              <span className="font-mono-num px-2">
                หน้า {safePage} / {totalPages}
              </span>
              <button
                type="button"
                disabled={safePage >= totalPages}
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                className="inline-flex items-center gap-1 px-2 py-1 border border-slate-300 rounded-sm disabled:opacity-40 hover:bg-slate-50 cursor-pointer"
              >
                ถัดไป
                <ChevronRight className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          {/* Protected Ledger Entries Section under OPENING_STOCK */}
          {tab === 'OPENING_STOCK' && (
            <div className="bg-white border border-slate-200 rounded-sm overflow-hidden">
              <div className="px-4 py-2.5 bg-amber-50 border-b border-amber-200 flex flex-wrap items-center justify-between gap-2 text-xs text-amber-900">
                <span>
                  <strong>รายการเคลื่อนไหวสต๊อก (PRODUCED / ISSUED จากไฟล์ A/B):</strong>{' '}
                  ระบบล็อกไม่ให้แก้ไขตัวเลขเดิมโดยตรง — หากต้องการแก้ให้กด &ldquo;ปรับยอดสต๊อก (ADJUST)&rdquo; พร้อมระบุเหตุผล
                </span>
              </div>
              <div className="overflow-x-auto max-h-60">
                <table className="w-full text-xs border-collapse">
                  <thead className="bg-slate-100 border-b border-slate-200">
                    <tr>
                      <th className="px-3 py-1.5 text-left">วันที่</th>
                      <th className="px-3 py-1.5 text-left">ประเภท</th>
                      <th className="px-3 py-1.5 text-left">รหัสสินค้า</th>
                      <th className="px-3 py-1.5 text-left">เอกสารอ้างอิง</th>
                      <th className="px-3 py-1.5 text-right">จำนวน</th>
                      <th className="px-3 py-1.5 text-left">หมายเหตุ</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {lockedLedgerRows.map((l) => (
                      <tr key={l.id} className="text-slate-600">
                        <td className="px-3 py-1.5 font-mono-num">{formatThaiDate(l.date)}</td>
                        <td className="px-3 py-1.5 font-mono-num font-semibold">{l.txnType}</td>
                        <td className="px-3 py-1.5 font-mono-num">{l.productCode}</td>
                        <td className="px-3 py-1.5 font-mono-num">{l.refDocNo || '-'}</td>
                        <td className="px-3 py-1.5 text-right font-mono-num font-semibold">
                          {l.qty > 0 ? `+${formatNum(l.qty)}` : formatNum(l.qty)}
                        </td>
                        <td className="px-3 py-1.5">{l.remark || '-'}</td>
                      </tr>
                    ))}
                    {lockedLedgerRows.length === 0 && (
                      <tr>
                        <td colSpan={6} className="px-4 py-4 text-center text-slate-400">
                          ยังไม่มีรายการรับผลิต/ใบเบิกในสมุดสต๊อก
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </>
      )}

      {/* Stock/Order Impact Confirmation Modal */}
      {pendingImpact && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="bg-white border border-slate-200 rounded-sm max-w-md w-full p-5 space-y-4">
            <div className="flex items-start gap-2.5 text-amber-800">
              <AlertTriangle className="w-5 h-5 shrink-0 mt-0.5" />
              <div>
                <h3 className="text-sm font-bold text-slate-900">ยืนยันผลกระทบต่อสต๊อกและแผนผลิต</h3>
                <p className="text-xs text-slate-700 mt-1 leading-relaxed">{pendingImpact.message}</p>
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setPendingImpact(null)}
                className="px-3 py-1.5 text-xs border border-slate-300 rounded-sm hover:bg-slate-50 cursor-pointer"
              >
                ยกเลิก
              </button>
              <button
                type="button"
                onClick={async () => {
                  const fn = pendingImpact.onConfirm;
                  setPendingImpact(null);
                  await fn();
                }}
                className="px-4 py-1.5 text-xs font-semibold bg-[#991B1B] hover:bg-[#7F1D1D] text-white rounded-sm cursor-pointer"
              >
                ยืนยันบันทึกและปรับสต๊อก
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Referential Integrity Guard Modal */}
      {refBlock && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="bg-white border border-slate-200 rounded-sm max-w-md w-full p-5 space-y-4">
            <div className="flex items-start gap-2.5 text-red-700">
              <AlertTriangle className="w-5 h-5 shrink-0 mt-0.5" />
              <div>
                <h3 className="text-sm font-bold text-slate-900">ห้ามลบ: {refBlock.entityLabel}</h3>
                <p className="text-xs text-slate-600 mt-1">{refBlock.reason}</p>
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setRefBlock(null)}
                className="px-3 py-1.5 text-xs border border-slate-300 rounded-sm hover:bg-slate-50 cursor-pointer"
              >
                ปิด
              </button>
              <button
                type="button"
                onClick={refBlock.onDisable}
                className="px-4 py-1.5 text-xs font-semibold bg-amber-700 hover:bg-amber-800 text-white rounded-sm cursor-pointer"
              >
                {refBlock.disableLabel}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Stock ADJUST Modal */}
      {showAdjustModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <form
            onSubmit={handleAdjustSubmit}
            className="bg-white border border-slate-200 rounded-sm w-full max-w-md p-5 space-y-3 text-xs"
          >
            <div className="flex items-center justify-between border-b border-slate-200 pb-2">
              <h3 className="text-sm font-bold text-slate-900">ปรับยอดสต๊อก (ADJUST)</h3>
              <button type="button" onClick={() => setShowAdjustModal(false)} className="text-slate-400">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div>
              <label className="block text-slate-600 mb-1">สินค้า *</label>
              <select
                required
                value={adjProdId}
                onChange={(e) => setAdjProdId(e.target.value)}
                className="w-full px-2.5 py-1.5 border border-slate-300 rounded-sm bg-white"
              >
                {products.slice(0, 150).map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.code} — {p.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="block text-slate-600 mb-1">คลัง *</label>
                <select
                  value={adjWhId}
                  onChange={(e) => setAdjWhId(e.target.value)}
                  className="w-full px-2.5 py-1.5 border border-slate-300 rounded-sm bg-white"
                >
                  {warehouses.map((w) => (
                    <option key={w.id} value={w.id}>
                      {w.code}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-slate-600 mb-1">วันที่ *</label>
                <input
                  type="date"
                  required
                  value={adjDate}
                  onChange={(e) => setAdjDate(e.target.value)}
                  className="w-full px-2.5 py-1.5 border border-slate-300 rounded-sm"
                />
              </div>
            </div>
            <div>
              <label className="block text-slate-600 mb-1">จำนวนที่ปรับ (+ เพิ่ม / - ลด) *</label>
              <input
                type="number"
                required
                value={adjDelta}
                onChange={(e) => setAdjDelta(e.target.value)}
                placeholder="เช่น +500 หรือ -200"
                className="w-full px-2.5 py-1.5 border border-slate-300 rounded-sm font-mono-num"
              />
            </div>
            <div>
              <label className="block text-slate-600 mb-1">เหตุผลการปรับยอด *</label>
              <input
                type="text"
                required
                value={adjReason}
                onChange={(e) => setAdjReason(e.target.value)}
                placeholder="เช่น นับสต๊อกจริงคลาดเคลื่อนจากเอกสารรับผลิต"
                className="w-full px-2.5 py-1.5 border border-slate-300 rounded-sm"
              />
            </div>
            <div className="flex justify-end gap-2 pt-2 border-t border-slate-200">
              <button
                type="button"
                onClick={() => setShowAdjustModal(false)}
                className="px-3 py-1.5 border border-slate-300 rounded-sm"
              >
                ยกเลิก
              </button>
              <button
                type="submit"
                className="px-4 py-1.5 font-semibold bg-[#991B1B] text-white rounded-sm"
              >
                บันทึกรายการ ADJUST
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
