import type {
  Product,
  ProductType,
  ProductionOrder,
  RawMaterial,
  StockLedger,
  Warehouse,
} from '../types/erp';

export function buildLedgerDedupKey(params: {
  refDocNo: string;
  productId: string;
  warehouseId: string;
  qty: number;
  date: string;
}): string {
  return `${params.refDocNo.trim()}|${params.productId}|${params.warehouseId}|${params.qty}|${params.date}`;
}

export interface ProductStockSummary {
  product: Product;
  oldFactoryQty: number;
  newFactoryQty: number;
  totalQty: number;
  reservedOldFactoryQty: number;
  reservedNewFactoryQty: number;
  reservedTotalQty: number;
  netAvailableQty: number;
  isLowStock: boolean;
  isNegative: boolean;
}

export type InventoryGroup = 'RM_PREFORM' | 'FG';

export interface InventoryBalanceItem {
  id: string;
  code: string;
  name: string;
  category: string;
  unit: string;
  itemKind: 'PRODUCT' | 'RAW_MATERIAL';
  inventoryGroup: InventoryGroup;
  productType?: ProductType;
  oldFactoryOnHand: number;
  newFactoryOnHand: number;
  totalOnHand: number;
  oldFactoryReserved: number;
  newFactoryReserved: number;
  totalReserved: number;
  oldFactoryNet: number;
  newFactoryNet: number;
  totalNetAvailable: number;
  minStock: number;
  leadTimeDays: number;
  moq: number;
  safetyBufferDays: number;
  supplier: string;
  isLowStock: boolean;
  isNegative: boolean;
  productRef?: Product;
  rawMaterialRef?: RawMaterial;
}

function resolveWarehouseIds(warehouses: Warehouse[]) {
  const whOld = warehouses.find((w) => w.code === 'รง.เก่า' || w.id === 'wh-old');
  const whNew = warehouses.find((w) => w.code === 'รง.ใหม่' || w.id === 'wh-new');
  return {
    oldId: whOld?.id ?? 'wh-old',
    newId: whNew?.id ?? 'wh-new',
  };
}

/**
 * Calculate live stock balances strictly from StockLedger entries.
 * Physical On-Hand excludes RESERVE / RELEASE transactions; Reserved tracks active RESERVE - RELEASE.
 */
export function computeStockBalances(
  products: Product[],
  warehouses: Warehouse[],
  ledger: StockLedger[],
  upToDate?: string
): Map<string, ProductStockSummary> {
  const { oldId } = resolveWarehouseIds(warehouses);

  const map = new Map<string, ProductStockSummary>();
  const byCode = new Map<string, ProductStockSummary>();
  for (const p of products) {
    const rec: ProductStockSummary = {
      product: p,
      oldFactoryQty: 0,
      newFactoryQty: 0,
      totalQty: 0,
      reservedOldFactoryQty: 0,
      reservedNewFactoryQty: 0,
      reservedTotalQty: 0,
      netAvailableQty: 0,
      isLowStock: false,
      isNegative: false,
    };
    map.set(p.id, rec);
    byCode.set(p.code, rec);
  }

  for (const entry of ledger) {
    if (upToDate && entry.date > upToDate) continue;
    if (entry.itemKind === 'RAW_MATERIAL') continue;
    const rec = map.get(entry.productId) ?? byCode.get(entry.productCode);
    if (!rec) continue;

    const isOld = entry.warehouseId === oldId;
    if (entry.txnType === 'RESERVE' || entry.txnType === 'RELEASE') {
      if (isOld) rec.reservedOldFactoryQty += entry.qty;
      else rec.reservedNewFactoryQty += entry.qty;
    } else {
      if (isOld) rec.oldFactoryQty += entry.qty;
      else rec.newFactoryQty += entry.qty;
    }
  }

  for (const rec of map.values()) {
    rec.totalQty = rec.oldFactoryQty + rec.newFactoryQty;
    rec.reservedOldFactoryQty = Math.max(0, rec.reservedOldFactoryQty);
    rec.reservedNewFactoryQty = Math.max(0, rec.reservedNewFactoryQty);
    rec.reservedTotalQty = Math.max(0, rec.reservedOldFactoryQty + rec.reservedNewFactoryQty);
    rec.netAvailableQty = rec.totalQty - rec.reservedTotalQty;
    rec.isNegative = rec.oldFactoryQty < 0 || rec.newFactoryQty < 0 || rec.totalQty < 0;
    rec.isLowStock = rec.product.minStock > 0 && rec.netAvailableQty < rec.product.minStock;
  }

  return map;
}

/**
 * Compute unified dual-warehouse balances (On-Hand, Reserved, Net Available, Safety Stock)
 * for BOTH Raw Materials & Preforms (RM_PREFORM) and Finished Goods (FG).
 */
export function computeUnifiedInventoryBalances(params: {
  products: Product[];
  rawMaterials: RawMaterial[];
  warehouses: Warehouse[];
  ledger: StockLedger[];
  upToDate?: string;
}): {
  items: InventoryBalanceItem[];
  byCode: Map<string, InventoryBalanceItem>;
  byId: Map<string, InventoryBalanceItem>;
} {
  const { products, rawMaterials, warehouses, ledger, upToDate } = params;
  const { oldId } = resolveWarehouseIds(warehouses);

  const items: InventoryBalanceItem[] = [];
  const byCode = new Map<string, InventoryBalanceItem>();
  const byId = new Map<string, InventoryBalanceItem>();

  for (const rm of rawMaterials) {
    if (rm.isDeleted) continue;
    const item: InventoryBalanceItem = {
      id: rm.id,
      code: rm.code,
      name: rm.name,
      category: rm.category || 'วัตถุดิบ',
      unit: rm.unit || 'กก.',
      itemKind: 'RAW_MATERIAL',
      inventoryGroup: 'RM_PREFORM',
      oldFactoryOnHand: 0,
      newFactoryOnHand: 0,
      totalOnHand: 0,
      oldFactoryReserved: 0,
      newFactoryReserved: 0,
      totalReserved: 0,
      oldFactoryNet: 0,
      newFactoryNet: 0,
      totalNetAvailable: 0,
      minStock: rm.minStock ?? 0,
      leadTimeDays: rm.leadTimeDays ?? 7,
      moq: rm.moq ?? 0,
      safetyBufferDays: rm.safetyBufferDays ?? 2,
      supplier: rm.supplier || '-',
      isLowStock: false,
      isNegative: false,
      rawMaterialRef: rm,
    };
    items.push(item);
    byId.set(rm.id, item);
    byId.set(`rm-${rm.code}`, item);
    byCode.set(rm.code.toUpperCase(), item);
  }

  for (const p of products) {
    if (p.isDeleted) continue;
    const group: InventoryGroup = p.type === 'PREFORM' ? 'RM_PREFORM' : 'FG';
    const item: InventoryBalanceItem = {
      id: p.id,
      code: p.code,
      name: p.name,
      category: p.category || 'สินค้า',
      unit: p.unit || 'ชิ้น',
      itemKind: 'PRODUCT',
      inventoryGroup: group,
      productType: p.type,
      oldFactoryOnHand: 0,
      newFactoryOnHand: 0,
      totalOnHand: 0,
      oldFactoryReserved: 0,
      newFactoryReserved: 0,
      totalReserved: 0,
      oldFactoryNet: 0,
      newFactoryNet: 0,
      totalNetAvailable: 0,
      minStock: p.minStock ?? 0,
      leadTimeDays: 0,
      moq: 0,
      safetyBufferDays: 0,
      supplier: 'ผลิตภายใน (KPAC)',
      isLowStock: false,
      isNegative: false,
      productRef: p,
    };
    items.push(item);
    byId.set(p.id, item);
    byId.set(`prod-${p.code}`, item);
    if (!byCode.has(p.code.toUpperCase())) {
      byCode.set(p.code.toUpperCase(), item);
    }
  }

  for (const entry of ledger) {
    if (upToDate && entry.date > upToDate) continue;
    const rec =
      byId.get(entry.productId) ??
      byCode.get((entry.productCode || '').toUpperCase());
    if (!rec) continue;

    const isOld = entry.warehouseId === oldId;
    if (entry.txnType === 'RESERVE' || entry.txnType === 'RELEASE') {
      if (isOld) rec.oldFactoryReserved += entry.qty;
      else rec.newFactoryReserved += entry.qty;
    } else {
      if (isOld) rec.oldFactoryOnHand += entry.qty;
      else rec.newFactoryOnHand += entry.qty;
    }
  }

  for (const rec of items) {
    rec.totalOnHand = rec.oldFactoryOnHand + rec.newFactoryOnHand;
    rec.oldFactoryReserved = Math.max(0, rec.oldFactoryReserved);
    rec.newFactoryReserved = Math.max(0, rec.newFactoryReserved);
    rec.totalReserved = Math.max(0, rec.oldFactoryReserved + rec.newFactoryReserved);
    rec.oldFactoryNet = rec.oldFactoryOnHand - rec.oldFactoryReserved;
    rec.newFactoryNet = rec.newFactoryOnHand - rec.newFactoryReserved;
    rec.totalNetAvailable = rec.totalOnHand - rec.totalReserved;
    rec.isNegative =
      rec.oldFactoryOnHand < 0 ||
      rec.newFactoryOnHand < 0 ||
      rec.totalOnHand < 0 ||
      rec.totalNetAvailable < 0;
    rec.isLowStock = rec.minStock > 0 && rec.totalNetAvailable < rec.minStock;
  }

  return { items, byCode, byId };
}

/**
 * Return unconsumed Reserved balances per item+warehouse for a specific Job No.
 */
export function getJobOutstandingReservations(
  jobNo: string,
  ledger: StockLedger[]
): {
  itemKind: 'PRODUCT' | 'RAW_MATERIAL';
  productId: string;
  productCode: string;
  warehouseId: string;
  reservedRemaining: number;
}[] {
  const byKey = new Map<
    string,
    {
      itemKind: 'PRODUCT' | 'RAW_MATERIAL';
      productId: string;
      productCode: string;
      warehouseId: string;
      reservedRemaining: number;
    }
  >();

  for (const l of ledger) {
    if (l.refJobNo !== jobNo) continue;
    if (l.txnType !== 'RESERVE' && l.txnType !== 'RELEASE') continue;
    const key = `${l.productCode}||${l.warehouseId}`;
    const existing = byKey.get(key) ?? {
      itemKind: l.itemKind ?? 'PRODUCT',
      productId: l.productId,
      productCode: l.productCode,
      warehouseId: l.warehouseId,
      reservedRemaining: 0,
    };
    existing.reservedRemaining += l.qty; // RESERVE positive, RELEASE negative
    byKey.set(key, existing);
  }

  return Array.from(byKey.values()).filter((x) => x.reservedRemaining > 0.0001);
}

export interface DailyCellMetrics {
  produced: number;
  ctAvg: number | null;
  issued: number;
  endingBalance: number;
}

export interface StockMatrixRow {
  product: Product;
  openingTotal: number;
  oldFactoryQty: number;
  newFactoryQty: number;
  totalQty: number;
  reservedQty: number;
  netAvailableQty: number;
  daily: Record<string, DailyCellMetrics>;
  isNegative: boolean;
  isLowStock: boolean;
}

/**
 * Compute File-D style daily matrix: Opening / Old / New / [Produced | CT | Issued | Balance] per date
 */
export function computeDailyStockMatrix(
  products: Product[],
  warehouses: Warehouse[],
  ledger: StockLedger[],
  dates: string[]
): StockMatrixRow[] {
  const sortedDates = [...dates].sort();
  const { oldId } = resolveWarehouseIds(warehouses);
  const firstDate = sortedDates[0] ?? '9999-12-31';

  const ledgerByProd = new Map<string, StockLedger[]>();
  for (const l of ledger) {
    if (l.itemKind === 'RAW_MATERIAL') continue;
    const arr = ledgerByProd.get(l.productId);
    if (arr) arr.push(l);
    else ledgerByProd.set(l.productId, [l]);
  }

  return products.map((product) => {
    const entries = ledgerByProd.get(product.id) ?? [];
    let openingTotal = 0;
    let oldQty = 0;
    let newQty = 0;
    let reservedQty = 0;

    for (const e of entries) {
      if (e.txnType === 'RESERVE' || e.txnType === 'RELEASE') {
        reservedQty += e.qty;
        continue;
      }
      if (e.warehouseId === oldId) oldQty += e.qty;
      else newQty += e.qty;

      if (e.txnType === 'OPENING' || e.date < firstDate) {
        openingTotal += e.qty;
      }
    }

    const daily: Record<string, DailyCellMetrics> = {};
    let running = openingTotal;

    for (const d of sortedDates) {
      let produced = 0;
      let issued = 0;
      let adjust = 0;
      const cts: number[] = [];

      for (const e of entries) {
        if (e.date !== d || e.txnType === 'OPENING' || e.txnType === 'RESERVE' || e.txnType === 'RELEASE') {
          continue;
        }
        if (e.txnType === 'PRODUCED') {
          produced += e.qty;
          if (e.ctActual && e.ctActual > 0) cts.push(e.ctActual);
        } else if (e.txnType === 'ISSUED') {
          issued += Math.abs(e.qty);
        } else if (e.txnType === 'ADJUST' || e.txnType === 'TRANSFER') {
          adjust += e.qty;
        }
      }

      running = running + produced - issued + adjust;
      const ctAvg =
        cts.length > 0
          ? Number((cts.reduce((a, b) => a + b, 0) / cts.length).toFixed(1))
          : product.cycleTimeSec;

      daily[d] = {
        produced,
        ctAvg,
        issued,
        endingBalance: running,
      };
    }

    const totalQty = oldQty + newQty;
    const cleanReserved = Math.max(0, reservedQty);
    const netAvailableQty = totalQty - cleanReserved;
    return {
      product,
      openingTotal,
      oldFactoryQty: oldQty,
      newFactoryQty: newQty,
      totalQty,
      reservedQty: cleanReserved,
      netAvailableQty,
      daily,
      isNegative: oldQty < 0 || newQty < 0 || totalQty < 0,
      isLowStock: product.minStock > 0 && netAvailableQty < product.minStock,
    };
  });
}

export interface MaterialShortageAlert {
  orderId: string;
  jobNo: string;
  machineCode: string;
  bottleName: string;
  plannedStart: string;
  preformCode: string;
  preformProductId: string | null;
  requiredQty: number;
  availableStock: number;
  incomingBeforeStart: number;
  shortageQty: number;
  message: string;
}

/**
 * Check if blow-molding orders (BOTTLE) have enough preforms before plannedStart.
 * Considers current Net Available preform stock + preform injection orders finishing before plannedStart.
 */
export function computeMaterialShortages(
  orders: ProductionOrder[],
  products: Product[],
  balances: Map<string, ProductStockSummary>
): MaterialShortageAlert[] {
  const alerts: MaterialShortageAlert[] = [];

  const preformProducts = products.filter((p) => p.type === 'PREFORM');
  const findPreformProduct = (token: string): Product | undefined => {
    const clean = token.trim().toUpperCase();
    if (!clean) return undefined;
    return (
      preformProducts.find(
        (p) =>
          p.moldCode.toUpperCase() === clean ||
          p.name.toUpperCase() === `PRE-FORM ${clean}`
      ) ??
      preformProducts.find(
        (p) =>
          !p.name.includes('ลังกระดาษ') &&
          !p.name.includes('*') &&
          (p.name.toUpperCase().includes(clean) || p.moldCode.toUpperCase().includes(clean))
      )
    );
  };

  const activeOrders = orders.filter(
    (o) => o.status !== 'DONE' && o.status !== 'CUT' && o.status !== 'BUMPED'
  );

  const sortedOrders = [...activeOrders].sort((a, b) =>
    a.plannedStart.localeCompare(b.plannedStart)
  );

  const allocatedByPreform = new Map<string, number>();

  for (const order of sortedOrders) {
    if (!['AB', 'IB', 'B'].includes(order.machineCode.replace(/\d+.*/, ''))) continue;

    const prod = products.find((p) => p.id === order.productId || p.code === order.productCode);
    const rawPreform = (order.preformOrColorRaw || prod?.preformCode || '').trim();
    if (!rawPreform || rawPreform.startsWith('สี')) continue;

    const tokens = rawPreform
      .split(/\s+/)
      .filter((t) => /^P\d/i.test(t));
    if (tokens.length === 0) continue;

    const primaryToken = tokens[0];
    const pfProd = findPreformProduct(primaryToken);

    const remainingToBlow = Math.max(0, order.targetQty - order.producedQty);
    if (remainingToBlow <= 0) continue;

    let currentStock = 0;
    if (pfProd) {
      currentStock = Math.max(0, balances.get(pfProd.id)?.totalQty ?? 0);
    }

    let incomingBeforeStart = 0;
    for (const injOrder of activeOrders) {
      if (!['IP', 'IO'].includes(injOrder.machineCode.replace(/\d+.*/, ''))) continue;
      const injMatch =
        injOrder.moldCode.toUpperCase() === primaryToken.toUpperCase() ||
        injOrder.productName.toUpperCase().includes(primaryToken.toUpperCase());
      if (injMatch && injOrder.plannedEnd <= order.plannedStart) {
        incomingBeforeStart += Math.max(0, injOrder.targetQty - injOrder.producedQty);
      }
    }

    const alreadyAllocated = allocatedByPreform.get(primaryToken.toUpperCase()) ?? 0;
    const netAvailable = currentStock + incomingBeforeStart - alreadyAllocated;
    allocatedByPreform.set(primaryToken.toUpperCase(), alreadyAllocated + remainingToBlow);

    if (netAvailable < remainingToBlow) {
      const shortage = Math.round(remainingToBlow - Math.max(0, netAvailable));
      alerts.push({
        orderId: order.id,
        jobNo: order.jobNo,
        machineCode: order.machineCode,
        bottleName: order.productName,
        plannedStart: order.plannedStart,
        preformCode: primaryToken,
        preformProductId: pfProd?.id ?? null,
        requiredQty: remainingToBlow,
        availableStock: currentStock,
        incomingBeforeStart,
        shortageQty: shortage,
        message: `พรีฟอร์ม ${primaryToken} ขาด ${shortage.toLocaleString()} ชิ้น ก่อนเริ่มงาน ${order.jobNo} (${order.machineCode}: ${order.productName})`,
      });
    }
  }

  return alerts;
}

/**
 * Compute automatic BOM preform deduction when a bottle order records production.
 */
export function computeBottleBomDeduction(
  order: ProductionOrder,
  producedQty: number,
  products: Product[]
): { preformProduct: Product; deductQty: number } | null {
  if (producedQty <= 0) return null;
  const groupPrefix = order.machineCode.replace(/\d+.*/, '');
  if (!['AB', 'IB', 'B'].includes(groupPrefix)) return null;

  const prod = products.find((p) => p.id === order.productId || p.code === order.productCode);
  const rawPreform = (order.preformOrColorRaw || prod?.preformCode || '').trim();
  const token = rawPreform.split(/\s+/).find((t) => /^P\d/i.test(t));
  if (!token) return null;

  const pfProd = products.find(
    (p) =>
      p.type === 'PREFORM' &&
      !p.name.includes('ลังกระดาษ') &&
      (p.moldCode.toUpperCase() === token.toUpperCase() ||
        p.name.toUpperCase().includes(token.toUpperCase()))
  );
  if (!pfProd) return null;

  return {
    preformProduct: pfProd,
    deductQty: producedQty,
  };
}
