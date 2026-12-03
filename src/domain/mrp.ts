import { addDays, differenceInMinutes, format, isValid, parseISO } from 'date-fns';
import type {
  BomItem,
  ColorMaster,
  FactoryHoliday,
  Machine,
  Mold,
  Product,
  ProductionOrder,
  RawMaterial,
  ResinFormula,
  RunMode,
} from '../types/erp';
import type { InventoryBalanceItem } from './stock';

// ============================================================================
// MODULE 1: MULTI-LEVEL BOM & RESIN CALCULATOR
// ============================================================================

export interface BomRequirementLine {
  key: string;
  tier: 1 | 2;
  roleLabel: string; // e.g. 'พรีฟอร์ม / ชิ้นส่วนประกอบ' | 'เม็ดพลาสติกหลัก' | 'แม่สี / สารเสริม'
  itemKind: 'PRODUCT' | 'RAW_MATERIAL';
  itemId: string;
  itemCode: string;
  itemName: string;
  unit: string;
  perUnitFactor: number; // qty per unit (Tier 1) or % (Tier 2)
  requiredQty: number;
  onHandOld: number;
  onHandNew: number;
  onHandTotal: number;
  reservedQty: number;
  netAvailable: number;
  selectedWarehouseOnHand: number;
  selectedWarehouseReserved: number;
  selectedWarehouseNet: number;
  shortageQty: number;
  status: 'พอ' | 'ขาด';
  note: string;
  isInferred?: boolean;
}

export interface MultiLevelBomResult {
  product: Product;
  targetQty: number;
  selectedColor: string;
  scrapAllowancePct: number;
  tier1Lines: BomRequirementLine[];
  tier2Lines: BomRequirementLine[];
  allLines: BomRequirementLine[];
  totalResinKg: number;
  hasAnyShortage: boolean;
  warnings: string[];
}

function buildLineFromBalance(params: {
  key: string;
  tier: 1 | 2;
  roleLabel: string;
  itemKind: 'PRODUCT' | 'RAW_MATERIAL';
  itemId: string;
  itemCode: string;
  itemName: string;
  unit: string;
  perUnitFactor: number;
  requiredQty: number;
  bal?: InventoryBalanceItem;
  warehouseFilterId?: 'ALL' | string;
  note: string;
  isInferred?: boolean;
}): BomRequirementLine {
  const { bal, warehouseFilterId = 'ALL', requiredQty } = params;
  const onHandOld = bal?.oldFactoryOnHand ?? 0;
  const onHandNew = bal?.newFactoryOnHand ?? 0;
  const onHandTotal = bal?.totalOnHand ?? 0;
  const reservedQty = bal?.totalReserved ?? 0;
  const netAvailable = bal?.totalNetAvailable ?? 0;

  let selectedWarehouseOnHand = onHandTotal;
  let selectedWarehouseReserved = reservedQty;
  let selectedWarehouseNet = netAvailable;
  if (warehouseFilterId === 'wh-old') {
    selectedWarehouseOnHand = onHandOld;
    selectedWarehouseReserved = bal?.oldFactoryReserved ?? 0;
    selectedWarehouseNet = bal?.oldFactoryNet ?? 0;
  } else if (warehouseFilterId === 'wh-new') {
    selectedWarehouseOnHand = onHandNew;
    selectedWarehouseReserved = bal?.newFactoryReserved ?? 0;
    selectedWarehouseNet = bal?.newFactoryNet ?? 0;
  }

  const gap = selectedWarehouseNet - requiredQty;
  const shortageQty = gap < 0 ? Number(Math.abs(gap).toFixed(3)) : 0;

  return {
    key: params.key,
    tier: params.tier,
    roleLabel: params.roleLabel,
    itemKind: params.itemKind,
    itemId: bal?.id ?? params.itemId,
    itemCode: params.itemCode,
    itemName: bal?.name ?? params.itemName,
    unit: bal?.unit ?? params.unit,
    perUnitFactor: params.perUnitFactor,
    requiredQty: Number(requiredQty.toFixed(3)),
    onHandOld,
    onHandNew,
    onHandTotal,
    reservedQty,
    netAvailable,
    selectedWarehouseOnHand,
    selectedWarehouseReserved,
    selectedWarehouseNet,
    shortageQty,
    status: gap >= -0.0001 ? 'พอ' : 'ขาด',
    note: params.note,
    isInferred: params.isInferred,
  };
}

function findMatchingPreformProduct(tokenOrCode: string, products: Product[]): Product | undefined {
  const clean = tokenOrCode.trim().toUpperCase();
  if (!clean) return undefined;
  return (
    products.find((p) => !p.isDeleted && p.code.toUpperCase() === clean) ??
    products.find(
      (p) =>
        !p.isDeleted &&
        p.type === 'PREFORM' &&
        !p.name.includes('ลังกระดาษ') &&
        (p.moldCode.toUpperCase() === clean ||
          p.name.toUpperCase() === `PRE-FORM ${clean}` ||
          p.name.toUpperCase().includes(clean))
    )
  );
}

/**
 * 2-Tier BOM & Resin Calculator:
 * - Tier 1 (FG -> Preform / Caps / Packaging via `bom` or `preformCode` fallback)
 * - Tier 2 (Preform/Injection -> Base Resin & Color Masterbatch kg via `resin_formulas`, `colors`, `weightG`, and `scrapAllowancePct`)
 */
export function explodeMultiLevelBom(params: {
  product: Product;
  targetQty: number;
  colorOverride?: string;
  scrapAllowancePct?: number;
  products: Product[];
  rawMaterials: RawMaterial[];
  bomItems: BomItem[];
  resinFormulas: ResinFormula[];
  colors: ColorMaster[];
  balancesByCode: Map<string, InventoryBalanceItem>;
  warehouseFilterId?: 'ALL' | string;
}): MultiLevelBomResult {
  const {
    product,
    targetQty,
    colorOverride,
    scrapAllowancePct = 0,
    products,
    rawMaterials,
    bomItems,
    resinFormulas,
    colors,
    balancesByCode,
    warehouseFilterId = 'ALL',
  } = params;

  const qty = Math.max(0, targetQty);
  const selectedColor = (colorOverride ?? product.color ?? '').trim();
  const warnings: string[] = [];

  const prodByCode = new Map(products.filter((p) => !p.isDeleted).map((p) => [p.code.toUpperCase(), p]));
  const rmByCode = new Map(rawMaterials.filter((r) => !r.isDeleted).map((r) => [r.code.toUpperCase(), r]));

  // --- TIER 1: FG -> Preform / Caps / Packaging via BOM ---
  const tier1Lines: BomRequirementLine[] = [];
  const childPreforms: { product: Product; qty: number }[] = [];

  const matchedBom = bomItems.filter(
    (b) => !b.isDeleted && b.productCode.toUpperCase() === product.code.toUpperCase()
  );

  // If product itself is PREFORM / CAP / CUP and BOM points directly to raw material resin (like RM-PET-01),
  // keep Packaging/Preform in Tier 1 and let Tier 2 calculate exact kg from weightG & %!
  for (const b of matchedBom) {
    const childCodeUpper = b.materialOrPreformCode.trim().toUpperCase();
    const childProd = prodByCode.get(childCodeUpper);
    const childRm = rmByCode.get(childCodeUpper);

    // Avoid duplicating resin RMs in Tier 1 if resin_formulas already handles them in Tier 2
    const hasResinFormulaForProd = resinFormulas.some(
      (f) => !f.isDeleted && f.productOrPreformCode.toUpperCase() === product.code.toUpperCase()
    );
    if (
      childRm &&
      hasResinFormulaForProd &&
      (childRm.category.includes('เม็ด') || childRm.category.includes('แม่สี'))
    ) {
      continue;
    }

    const reqQty = qty * (b.qtyPerUnit || 1);
    const bal = balancesByCode.get(childCodeUpper);
    const itemKind: 'PRODUCT' | 'RAW_MATERIAL' = childProd ? 'PRODUCT' : 'RAW_MATERIAL';

    tier1Lines.push(
      buildLineFromBalance({
        key: `t1-${b.id}`,
        tier: 1,
        roleLabel:
          childProd?.type === 'PREFORM'
            ? 'พรีฟอร์ม (Preform)'
            : childProd?.type === 'CAP'
              ? 'ฝา (Cap)'
              : 'ชิ้นส่วน / บรรจุภัณฑ์ (BOM)',
        itemKind,
        itemId: childProd?.id ?? childRm?.id ?? `ref-${childCodeUpper}`,
        itemCode: b.materialOrPreformCode,
        itemName: childProd?.name ?? childRm?.name ?? (b.rawSourceText || b.materialOrPreformCode),
        unit: childProd?.unit ?? childRm?.unit ?? 'ชิ้น',
        perUnitFactor: b.qtyPerUnit || 1,
        requiredQty: reqQty,
        bal,
        warehouseFilterId,
        note: b.note || `BOM ${b.qtyPerUnit || 1}/หน่วย`,
      })
    );

    if (childProd && childProd.type === 'PREFORM') {
      childPreforms.push({ product: childProd, qty: reqQty });
    }
  }

  // Fallback for BOTTLE / SET lacking explicit BOM row but having `preformCode`
  if (tier1Lines.length === 0 && (product.type === 'BOTTLE' || product.type === 'SET') && product.preformCode) {
    const token = product.preformCode.split(/\s+/).find((t) => /^P\d/i.test(t)) ?? product.preformCode;
    const pfProd = findMatchingPreformProduct(token, products);
    if (pfProd) {
      const bal = balancesByCode.get(pfProd.code.toUpperCase());
      tier1Lines.push(
        buildLineFromBalance({
          key: `t1-fallback-${pfProd.id}`,
          tier: 1,
          roleLabel: 'พรีฟอร์ม (Preform อัตโนมัติ)',
          itemKind: 'PRODUCT',
          itemId: pfProd.id,
          itemCode: pfProd.code,
          itemName: pfProd.name,
          unit: pfProd.unit || 'ชิ้น',
          perUnitFactor: 1,
          requiredQty: qty,
          bal,
          warehouseFilterId,
          note: `อ้างอิงจากพรีฟอร์ม ${product.preformCode}`,
          isInferred: true,
        })
      );
      childPreforms.push({ product: pfProd, qty });
    } else {
      warnings.push(`ไม่พบรหัสพรีฟอร์มที่ตรงกับ "${product.preformCode}" ในข้อมูลสินค้า`);
    }
  }

  // --- TIER 2: Preform / Injection -> Resin & Masterbatch kg ---
  const tier2Lines: BomRequirementLine[] = [];
  const tier2Targets: { item: Product; qty: number; viaPreform: boolean }[] = [];

  if (childPreforms.length > 0) {
    for (const cp of childPreforms) {
      tier2Targets.push({ item: cp.product, qty: cp.qty, viaPreform: true });
    }
  } else if (
    product.type === 'PREFORM' ||
    product.type === 'CAP' ||
    product.type === 'CUP' ||
    resinFormulas.some((f) => !f.isDeleted && f.productOrPreformCode.toUpperCase() === product.code.toUpperCase())
  ) {
    tier2Targets.push({ item: product, qty, viaPreform: false });
  }

  const runnerMultiplier = 1 + Math.max(0, scrapAllowancePct) / 100;
  let totalResinKg = 0;

  // Color lookup for dynamic Masterbatch substitution
  const normalizedColor = selectedColor.replace(/^สี/, '').trim().toLowerCase();
  const matchedColorMaster = colors.find((c) => {
    if (c.isDeleted) return false;
    const cn = c.name.replace(/^สี/, '').trim().toLowerCase();
    return normalizedColor && (cn === normalizedColor || c.name.toLowerCase() === selectedColor.toLowerCase());
  });

  for (const tgt of tier2Targets) {
    const weightG = tgt.item.weightG ?? product.weightG ?? 0;
    if (!weightG || weightG <= 0) {
      warnings.push(`สินค้า/พรีฟอร์ม ${tgt.item.code} (${tgt.item.name}) ยังไม่มีน้ำหนักต่อชิ้น (weight_g)`);
      continue;
    }

    const batchKg = (tgt.qty * weightG * runnerMultiplier) / 1000;
    totalResinKg += batchKg;

    const allFormulasForCode = resinFormulas.filter(
      (f) => !f.isDeleted && f.productOrPreformCode.toUpperCase() === tgt.item.code.toUpperCase()
    );

    let activeFormulas = allFormulasForCode;
    if (selectedColor && allFormulasForCode.length > 0) {
      const exactColorRows = allFormulasForCode.filter(
        (f) =>
          f.colorName.replace(/^สี/, '').trim().toLowerCase() === normalizedColor ||
          f.colorName.toLowerCase() === selectedColor.toLowerCase()
      );
      if (exactColorRows.length > 0) {
        activeFormulas = exactColorRows;
      }
    }

    if (activeFormulas.length > 0) {
      for (const f of activeFormulas) {
        let rmCode = f.materialCode.trim();
        let roleNote = f.note || `สูตรเม็ด ${f.percent}% (น้ำหนัก ${weightG} g)`;
        const rmUpper = rmCode.toUpperCase();
        const isMinorAdditiveOrMb = f.percent <= 10 || rmUpper.includes('MB') || rmUpper.includes('ADD');

        // If user selected a specific non-clear color with a masterbatchCode and formula is base clear, substitute masterbatch
        if (
          isMinorAdditiveOrMb &&
          matchedColorMaster?.masterbatchCode &&
          f.colorName.replace(/^สี/, '').trim() === 'ใส' &&
          normalizedColor !== 'ใส'
        ) {
          rmCode = matchedColorMaster.masterbatchCode;
          roleNote = `แม่สี ${matchedColorMaster.name} (${f.percent}% จากสูตรฐาน)`;
        }

        const rm = rmByCode.get(rmCode.toUpperCase());
        const bal = balancesByCode.get(rmCode.toUpperCase());
        const reqKg = batchKg * (f.percent / 100);

        tier2Lines.push(
          buildLineFromBalance({
            key: `t2-${tgt.item.code}-${f.id}-${rmCode}`,
            tier: 2,
            roleLabel:
              rm?.category?.includes('สี') || rmCode.toUpperCase().includes('MB')
                ? 'แม่สี (Masterbatch)'
                : f.percent >= 50
                  ? 'เม็ดพลาสติกหลัก (Base Resin)'
                  : 'สารเสริม / แม่สี (Additive)',
            itemKind: 'RAW_MATERIAL',
            itemId: rm?.id ?? `rm-${rmCode}`,
            itemCode: rmCode,
            itemName: rm?.name ?? rmCode,
            unit: rm?.unit ?? 'กก.',
            perUnitFactor: f.percent,
            requiredQty: reqKg,
            bal,
            warehouseFilterId,
            note: roleNote,
          })
        );
      }
    } else {
      // Fallback inference when no 06_สูตรเม็ด row exists yet
      const defaultBaseCode =
        tgt.item.type === 'CAP' ? 'RM-HDPE-01' : tgt.item.type === 'CUP' ? 'RM-PP-01' : 'RM-PET-01';
      const hasMb = Boolean(matchedColorMaster?.masterbatchCode && normalizedColor !== 'ใส');
      const basePct = hasMb ? 98 : 100;
      const baseRm = rmByCode.get(defaultBaseCode);

      warnings.push(
        `ยังไม่พบสูตรเม็ด (06_สูตรเม็ด) สำหรับ ${tgt.item.code} — คำนวณประมาณการจาก ${defaultBaseCode} ${basePct}%`
      );

      tier2Lines.push(
        buildLineFromBalance({
          key: `t2-inf-base-${tgt.item.code}`,
          tier: 2,
          roleLabel: 'เม็ดพลาสติกหลัก (ประมาณการ)',
          itemKind: 'RAW_MATERIAL',
          itemId: baseRm?.id ?? `rm-${defaultBaseCode}`,
          itemCode: defaultBaseCode,
          itemName: baseRm?.name ?? defaultBaseCode,
          unit: baseRm?.unit ?? 'กก.',
          perUnitFactor: basePct,
          requiredQty: batchKg * (basePct / 100),
          bal: balancesByCode.get(defaultBaseCode),
          warehouseFilterId,
          note: `ประมาณการ ${basePct}% จากน้ำหนัก ${weightG} g`,
          isInferred: true,
        })
      );

      if (hasMb && matchedColorMaster) {
        const mbCode = matchedColorMaster.masterbatchCode;
        const mbRm = rmByCode.get(mbCode.toUpperCase());
        tier2Lines.push(
          buildLineFromBalance({
            key: `t2-inf-mb-${tgt.item.code}-${mbCode}`,
            tier: 2,
            roleLabel: 'แม่สี (ประมาณการ 2%)',
            itemKind: 'RAW_MATERIAL',
            itemId: mbRm?.id ?? `rm-${mbCode}`,
            itemCode: mbCode,
            itemName: mbRm?.name ?? `แม่สี ${matchedColorMaster.name}`,
            unit: mbRm?.unit ?? 'กก.',
            perUnitFactor: 2,
            requiredQty: batchKg * 0.02,
            bal: balancesByCode.get(mbCode.toUpperCase()),
            warehouseFilterId,
            note: `สี ${matchedColorMaster.name} (2% โดยประมาณ)`,
            isInferred: true,
          })
        );
      }
    }
  }

  const allLines = [...tier1Lines, ...tier2Lines];
  const hasAnyShortage = allLines.some((l) => l.status === 'ขาด');

  return {
    product,
    targetQty: qty,
    selectedColor,
    scrapAllowancePct,
    tier1Lines,
    tier2Lines,
    allLines,
    totalResinKg: Number(totalResinKg.toFixed(3)),
    hasAnyShortage,
    warnings,
  };
}

// ============================================================================
// MODULE 3: 30-DAY STOCK-OUT RUNWAY PROJECTION & WHAT-IF SIMULATOR
// ============================================================================

export interface DailyStockProjectionPoint {
  date: string;
  startStock: number;
  scheduledProduction: number;
  customerDemand: number;
  endStock: number;
  isStockOut: boolean;
}

export interface SkuRunwayProjection {
  product: Product;
  currentOnHand: number;
  reservedQty: number;
  netAvailable: number;
  dailyDemand: number;
  avgDailyScheduledProd: number;
  stockOutDate: string | null;
  daysOfCover: number | null;
  minProjectedEndStock: number;
  urgency: 'CRITICAL' | 'WARNING' | 'SAFE';
  dailyPoints: DailyStockProjectionPoint[];
}

export interface WhatIfSimulationOptions {
  otExtraHoursPerShift?: number; // e.g., 0, 2, 4
  runModeHoursPerShift?: number | null; // override from 13_โหมดเดินเครื่อง
  backupMachineCode?: string;
  backupMoldCode?: string;
  backupProductCode?: string;
  backupExtraDailyQty?: number; // optional manual override or computed from mold
}

function getOrderDailyOutputSchedule(params: {
  order: ProductionOrder;
  holidaySet: Set<string>;
  otExtraHoursPerShift: number;
  runModeHoursPerShift: number | null;
}): Map<string, number> {
  const { order, holidaySet, otExtraHoursPerShift, runModeHoursPerShift } = params;
  const result = new Map<string, number>();

  if (order.status === 'DONE' || order.status === 'CUT' || order.status === 'BUMPED' || order.status === 'REPAIR') {
    return result;
  }

  const remaining = Math.max(0, order.targetQty - order.producedQty);
  if (remaining <= 0) return result;

  const startDt = parseISO(order.plannedStart);
  const endDt = parseISO(order.plannedEnd);
  if (!isValid(startDt) || !isValid(endDt)) return result;

  // Apply What-If speed scaling: e.g. if runMode changes from 10h->12h or +OT hours/shift
  const baseShiftHrs = order.shiftHours > 0 ? order.shiftHours : 12;
  const effectiveShiftHrs = (runModeHoursPerShift ?? baseShiftHrs) + Math.max(0, otExtraHoursPerShift);
  const speedMultiplier = Math.max(0.25, effectiveShiftHrs / baseShiftHrs);

  const rawTotalMin = Math.max(60, differenceInMinutes(endDt, startDt));
  const adjustedTotalMin = Math.max(60, Math.round(rawTotalMin / speedMultiplier));
  const adjustedEnd = new Date(startDt.getTime() + adjustedTotalMin * 60_000);

  // Distribute remaining qty across non-holiday working days touched between startDt and adjustedEnd
  const dayWeights: { date: string; minutes: number }[] = [];
  let cursor = new Date(startDt.getFullYear(), startDt.getMonth(), startDt.getDate());
  const endDay = new Date(adjustedEnd.getFullYear(), adjustedEnd.getMonth(), adjustedEnd.getDate());

  let safety = 0;
  while (cursor <= endDay && safety < 90) {
    safety++;
    const dateIso = format(cursor, 'yyyy-MM-dd');
    if (!holidaySet.has(dateIso)) {
      const dayStart = new Date(cursor.getFullYear(), cursor.getMonth(), cursor.getDate(), 0, 0).getTime();
      const dayEnd = dayStart + 24 * 60 * 60_000;
      const overlapStart = Math.max(dayStart, startDt.getTime());
      const overlapEnd = Math.min(dayEnd, adjustedEnd.getTime());
      if (overlapEnd > overlapStart) {
        dayWeights.push({ date: dateIso, minutes: (overlapEnd - overlapStart) / 60_000 });
      }
    }
    cursor = addDays(cursor, 1);
  }

  const totalWorkingMin = dayWeights.reduce((s, d) => s + d.minutes, 0);
  if (totalWorkingMin <= 0) {
    const fallbackDay = format(startDt, 'yyyy-MM-dd');
    result.set(fallbackDay, remaining);
    return result;
  }

  for (const w of dayWeights) {
    result.set(w.date, (result.get(w.date) ?? 0) + remaining * (w.minutes / totalWorkingMin));
  }
  return result;
}

export function computeStockRunwayProjections(params: {
  products: Product[];
  balancesById: Map<string, InventoryBalanceItem>;
  orders: ProductionOrder[];
  molds: Mold[];
  machines: Machine[];
  holidays: FactoryHoliday[];
  startDateIso: string;
  horizonDays?: number;
  demandOverrides?: Record<string, number>;
  whatIf?: WhatIfSimulationOptions;
}): SkuRunwayProjection[] {
  const {
    products,
    balancesById,
    orders,
    molds,
    holidays,
    startDateIso,
    horizonDays = 30,
    demandOverrides = {},
    whatIf,
  } = params;

  const holidaySet = new Set(holidays.filter((h) => !h.isDeleted).map((h) => h.date));
  const startBase = parseISO(startDateIso);
  const horizonDates = Array.from({ length: horizonDays }, (_, i) =>
    format(addDays(isValid(startBase) ? startBase : new Date(), i), 'yyyy-MM-dd')
  );

  // Build daily scheduled production map per productCode & productId
  const prodDailyMap = new Map<string, Map<string, number>>();
  const addProdQty = (prodKey: string, date: string, qty: number) => {
    if (!prodKey || qty <= 0) return;
    let m = prodDailyMap.get(prodKey);
    if (!m) {
      m = new Map<string, number>();
      prodDailyMap.set(prodKey, m);
    }
    m.set(date, (m.get(date) ?? 0) + qty);
  };

  for (const ord of orders) {
    if (ord.isDeleted) continue;
    const sched = getOrderDailyOutputSchedule({
      order: ord,
      holidaySet,
      otExtraHoursPerShift: whatIf?.otExtraHoursPerShift ?? 0,
      runModeHoursPerShift: whatIf?.runModeHoursPerShift ?? null,
    });
    for (const [d, q] of sched.entries()) {
      if (ord.productId) addProdQty(ord.productId, d, q);
      if (ord.productCode) addProdQty(ord.productCode.toUpperCase(), d, q);
    }
  }

  // What-If Backup Machine / Mold Extra Capacity
  if (whatIf?.backupProductCode && (whatIf.backupMoldCode || (whatIf.backupExtraDailyQty ?? 0) > 0)) {
    const targetCodeUpper = whatIf.backupProductCode.toUpperCase();
    const matchedMold = molds.find(
      (m) => !m.isDeleted && m.code.toUpperCase() === (whatIf.backupMoldCode || '').toUpperCase()
    );
    const matchedProd = products.find((p) => !p.isDeleted && p.code.toUpperCase() === targetCodeUpper);
    let extraPerDay = whatIf.backupExtraDailyQty ?? 0;
    if (extraPerDay <= 0) {
      const capPerShift =
        matchedMold?.latestCapPerShift ??
        matchedProd?.capPerShift ??
        (matchedMold?.activeCavities && matchedMold?.cycleTimeSec
          ? Math.floor((3600 / matchedMold.cycleTimeSec) * matchedMold.activeCavities * 12)
          : 5000);
      const shiftHrs = (whatIf.runModeHoursPerShift ?? 12) + (whatIf.otExtraHoursPerShift ?? 0);
      const shiftsPerDay = 24 / Math.max(8, shiftHrs);
      extraPerDay = Math.round(capPerShift * (shiftHrs / 12) * Math.min(2, shiftsPerDay));
    }
    for (const d of horizonDates) {
      if (!holidaySet.has(d)) {
        addProdQty(targetCodeUpper, d, extraPerDay);
        if (matchedProd) addProdQty(matchedProd.id, d, extraPerDay);
      }
    }
  }

  const projections: SkuRunwayProjection[] = [];

  for (const p of products) {
    if (p.isDeleted) continue;
    const bal = balancesById.get(p.id);
    const currentOnHand = bal?.totalOnHand ?? 0;
    const reservedQty = bal?.totalReserved ?? 0;
    const netAvailable = bal?.totalNetAvailable ?? 0;
    const dailyDemand = demandOverrides[p.id] ?? p.dailyDemand ?? 0;

    const byIdSched = prodDailyMap.get(p.id);
    const byCodeSched = prodDailyMap.get(p.code.toUpperCase());

    const dailyPoints: DailyStockProjectionPoint[] = [];
    let running = currentOnHand;
    let stockOutDate: string | null = null;
    let daysOfCover: number | null = null;
    let totalScheduled = 0;
    let minProjectedEndStock = running;

    for (let i = 0; i < horizonDates.length; i++) {
      const date = horizonDates[i];
      const scheduledProduction = Math.round(
        (byIdSched?.get(date) ?? byCodeSched?.get(date) ?? 0)
      );
      totalScheduled += scheduledProduction;

      const startStock = running;
      const endStock = Math.round(startStock + scheduledProduction - dailyDemand);
      const isStockOut = endStock <= 0 && dailyDemand > 0;

      if (stockOutDate === null && endStock <= 0 && dailyDemand > 0) {
        stockOutDate = date;
        if (startStock <= 0) {
          daysOfCover = i;
        } else {
          const drop = startStock - endStock;
          const frac = drop > 0 ? startStock / drop : 0;
          daysOfCover = Number((i + frac).toFixed(1));
        }
      }

      if (endStock < minProjectedEndStock) minProjectedEndStock = endStock;
      dailyPoints.push({
        date,
        startStock,
        scheduledProduction,
        customerDemand: dailyDemand,
        endStock,
        isStockOut,
      });
      running = endStock;
    }

    const avgDailyScheduledProd = Math.round(totalScheduled / horizonDays);

    // If steady net burn remains negative beyond 30 days, calculate steady runway estimate
    if (stockOutDate === null && dailyDemand > avgDailyScheduledProd && running > 0) {
      const extraDays = running / (dailyDemand - avgDailyScheduledProd);
      daysOfCover = Number((horizonDays + extraDays).toFixed(1));
    }

    let urgency: 'CRITICAL' | 'WARNING' | 'SAFE' = 'SAFE';
    if (dailyDemand > 0) {
      if (stockOutDate !== null && (daysOfCover ?? 99) <= 7) urgency = 'CRITICAL';
      else if (stockOutDate !== null && (daysOfCover ?? 99) <= 14) urgency = 'WARNING';
      else if (daysOfCover !== null && daysOfCover <= 14) urgency = 'WARNING';
      else if (running <= (p.minStock ?? 0) && (p.minStock ?? 0) > 0) urgency = 'WARNING';
    }

    projections.push({
      product: p,
      currentOnHand,
      reservedQty,
      netAvailable,
      dailyDemand,
      avgDailyScheduledProd,
      stockOutDate,
      daysOfCover,
      minProjectedEndStock,
      urgency,
      dailyPoints,
    });
  }

  return projections.sort((a, b) => {
    const score = (u: SkuRunwayProjection['urgency']) => (u === 'CRITICAL' ? 0 : u === 'WARNING' ? 1 : 2);
    if (score(a.urgency) !== score(b.urgency)) return score(a.urgency) - score(b.urgency);
    if (a.daysOfCover !== null && b.daysOfCover !== null) return a.daysOfCover - b.daysOfCover;
    if (a.daysOfCover !== null) return -1;
    if (b.daysOfCover !== null) return 1;
    return b.dailyDemand - a.dailyDemand;
  });
}

// ============================================================================
// MODULE 4: TIME-PHASED MRP & SUPPLIER LEAD TIME ALERTS
// ============================================================================

export interface MrpPurchaseAlert {
  rawMaterial: RawMaterial;
  currentOnHand: number;
  reservedQty: number;
  netAvailable: number;
  safetyStock: number;
  leadTimeDays: number;
  safetyBufferDays: number;
  moq: number;
  totalHorizonDemand: number;
  firstConsumptionDate: string | null;
  materialStockOutDate: string | null;
  safetyBreachDate: string | null;
  mustOrderDate: string | null;
  netRequirement: number;
  suggestedOrderQty: number;
  urgency: 'OVERDUE' | 'URGENT' | 'PLANNED' | 'OK';
  drivingJobs: string[];
}

export function computeTimePhasedMrp(params: {
  rawMaterials: RawMaterial[];
  products: Product[];
  bomItems: BomItem[];
  resinFormulas: ResinFormula[];
  colors: ColorMaster[];
  orders: ProductionOrder[];
  holidays: FactoryHoliday[];
  balancesByCode: Map<string, InventoryBalanceItem>;
  startDateIso: string;
  horizonDays?: number;
}): MrpPurchaseAlert[] {
  const {
    rawMaterials,
    products,
    bomItems,
    resinFormulas,
    colors,
    orders,
    holidays,
    balancesByCode,
    startDateIso,
    horizonDays = 45,
  } = params;

  const holidaySet = new Set(holidays.filter((h) => !h.isDeleted).map((h) => h.date));
  const prodById = new Map(products.filter((p) => !p.isDeleted).map((p) => [p.id, p]));
  const prodByCode = new Map(products.filter((p) => !p.isDeleted).map((p) => [p.code.toUpperCase(), p]));

  // Map RM code -> daily consumption map + driving job numbers
  const rmDailyConsumption = new Map<string, Map<string, number>>();
  const rmJobs = new Map<string, Set<string>>();

  const addRmDemand = (rmCode: string, date: string, qty: number, jobNo: string) => {
    const key = rmCode.toUpperCase();
    if (qty <= 0) return;
    let dMap = rmDailyConsumption.get(key);
    if (!dMap) {
      dMap = new Map<string, number>();
      rmDailyConsumption.set(key, dMap);
    }
    dMap.set(date, (dMap.get(date) ?? 0) + qty);

    let jSet = rmJobs.get(key);
    if (!jSet) {
      jSet = new Set<string>();
      rmJobs.set(key, jSet);
    }
    jSet.add(jobNo);
  };

  for (const ord of orders) {
    if (
      ord.isDeleted ||
      ord.status === 'DONE' ||
      ord.status === 'CUT' ||
      ord.status === 'BUMPED' ||
      ord.status === 'REPAIR'
    ) {
      continue;
    }
    const remaining = Math.max(0, ord.targetQty - ord.producedQty);
    if (remaining <= 0) continue;

    const prod =
      prodById.get(ord.productId) ??
      prodByCode.get((ord.productCode || '').toUpperCase()) ??
      products.find((p) => !p.isDeleted && p.moldCode.toUpperCase() === ord.moldCode.toUpperCase());

    if (!prod) continue;

    const exploded = explodeMultiLevelBom({
      product: prod,
      targetQty: remaining,
      colorOverride: ord.color || ord.preformOrColorRaw,
      scrapAllowancePct: prod.scrapAllowancePct ?? 0,
      products,
      rawMaterials,
      bomItems,
      resinFormulas,
      colors,
      balancesByCode,
    });

    const dailySchedule = getOrderDailyOutputSchedule({
      order: ord,
      holidaySet,
      otExtraHoursPerShift: 0,
      runModeHoursPerShift: null,
    });
    const totalSchedUnits = Array.from(dailySchedule.values()).reduce((s, v) => s + v, 0);

    for (const line of exploded.allLines) {
      if (line.itemKind !== 'RAW_MATERIAL') continue;
      if (totalSchedUnits <= 0 || dailySchedule.size === 0) {
        const fallbackDate = (ord.plannedStart || startDateIso).slice(0, 10);
        addRmDemand(line.itemCode, fallbackDate, line.requiredQty, ord.jobNo);
      } else {
        for (const [d, dayUnits] of dailySchedule.entries()) {
          const share = dayUnits / totalSchedUnits;
          addRmDemand(line.itemCode, d, line.requiredQty * share, ord.jobNo);
        }
      }
    }
  }

  const startBase = parseISO(startDateIso);
  const horizonDates = Array.from({ length: horizonDays }, (_, i) =>
    format(addDays(isValid(startBase) ? startBase : new Date(), i), 'yyyy-MM-dd')
  );
  const urgentThresholdIso = format(addDays(isValid(startBase) ? startBase : new Date(), 3), 'yyyy-MM-dd');

  const alerts: MrpPurchaseAlert[] = [];

  for (const rm of rawMaterials) {
    if (rm.isDeleted) continue;
    const bal = balancesByCode.get(rm.code.toUpperCase());
    const currentOnHand = bal?.totalOnHand ?? 0;
    const reservedQty = bal?.totalReserved ?? 0;
    const netAvailable = bal?.totalNetAvailable ?? 0;
    const safetyStock = rm.minStock ?? 0;
    const leadTimeDays = rm.leadTimeDays ?? 7;
    const safetyBufferDays = rm.safetyBufferDays ?? 2;
    const moq = rm.moq ?? 0;

    const dMap = rmDailyConsumption.get(rm.code.toUpperCase());
    let totalHorizonDemand = 0;
    let firstConsumptionDate: string | null = null;
    let materialStockOutDate: string | null = null;
    let safetyBreachDate: string | null = null;

    // Walk forward from On-Hand against scheduled demand (avoiding double-counting already reserved jobs)
    let running = currentOnHand;

    // Pre-subtract any past-due consumption before startDateIso
    if (dMap) {
      for (const [d, q] of dMap.entries()) {
        if (d < startDateIso) {
          running -= q;
          totalHorizonDemand += q;
          if (!firstConsumptionDate || d < firstConsumptionDate) firstConsumptionDate = d;
        }
      }
    }

    if (running <= 0) {
      materialStockOutDate = startDateIso;
    }
    if (safetyStock > 0 && running < safetyStock) {
      safetyBreachDate = startDateIso;
    }

    for (const d of horizonDates) {
      const demand = dMap?.get(d) ?? 0;
      if (demand > 0) {
        totalHorizonDemand += demand;
        if (!firstConsumptionDate) firstConsumptionDate = d;
      }
      running -= demand;

      if (materialStockOutDate === null && running <= 0) {
        materialStockOutDate = d;
      }
      if (safetyBreachDate === null && safetyStock > 0 && running < safetyStock) {
        safetyBreachDate = d;
      }
    }

    const triggerDate = materialStockOutDate ?? safetyBreachDate;
    let mustOrderDate: string | null = null;
    if (triggerDate) {
      const parsedTrigger = parseISO(triggerDate);
      if (isValid(parsedTrigger)) {
        mustOrderDate = format(addDays(parsedTrigger, -(leadTimeDays + safetyBufferDays)), 'yyyy-MM-dd');
      }
    }

    const netRequirement = Math.max(0, Number((totalHorizonDemand + safetyStock - currentOnHand).toFixed(2)));
    const suggestedOrderQty = netRequirement > 0 ? Math.max(netRequirement, moq) : 0;

    let urgency: MrpPurchaseAlert['urgency'] = 'OK';
    if (mustOrderDate && netRequirement > 0) {
      if (mustOrderDate <= startDateIso) urgency = 'OVERDUE';
      else if (mustOrderDate <= urgentThresholdIso) urgency = 'URGENT';
      else urgency = 'PLANNED';
    } else if (netRequirement > 0) {
      urgency = 'PLANNED';
    } else if (currentOnHand < safetyStock) {
      urgency = 'URGENT';
    }

    alerts.push({
      rawMaterial: rm,
      currentOnHand: Number(currentOnHand.toFixed(2)),
      reservedQty: Number(reservedQty.toFixed(2)),
      netAvailable: Number(netAvailable.toFixed(2)),
      safetyStock,
      leadTimeDays,
      safetyBufferDays,
      moq,
      totalHorizonDemand: Number(totalHorizonDemand.toFixed(2)),
      firstConsumptionDate,
      materialStockOutDate,
      safetyBreachDate,
      mustOrderDate,
      netRequirement,
      suggestedOrderQty: Number(suggestedOrderQty.toFixed(2)),
      urgency,
      drivingJobs: Array.from(rmJobs.get(rm.code.toUpperCase()) ?? []),
    });
  }

  return alerts.sort((a, b) => {
    const rank = (u: MrpPurchaseAlert['urgency']) =>
      u === 'OVERDUE' ? 0 : u === 'URGENT' ? 1 : u === 'PLANNED' ? 2 : 3;
    if (rank(a.urgency) !== rank(b.urgency)) return rank(a.urgency) - rank(b.urgency);
    if (a.mustOrderDate && b.mustOrderDate) return a.mustOrderDate.localeCompare(b.mustOrderDate);
    if (a.mustOrderDate) return -1;
    if (b.mustOrderDate) return 1;
    return b.netRequirement - a.netRequirement;
  });
}
