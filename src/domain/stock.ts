import type {
  Product,
  ProductionOrder,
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
  isLowStock: boolean;
  isNegative: boolean;
}

/**
 * Calculate live stock balances strictly from StockLedger entries (never stored directly).
 */
export function computeStockBalances(
  products: Product[],
  warehouses: Warehouse[],
  ledger: StockLedger[],
  upToDate?: string
): Map<string, ProductStockSummary> {
  const whOld = warehouses.find((w) => w.code === 'รง.เก่า' || w.id === 'wh-old');
  const whNew = warehouses.find((w) => w.code === 'รง.ใหม่' || w.id === 'wh-new');
  const oldId = whOld?.id ?? 'wh-old';
  const newId = whNew?.id ?? 'wh-new';

  const map = new Map<string, ProductStockSummary>();
  for (const p of products) {
    map.set(p.id, {
      product: p,
      oldFactoryQty: 0,
      newFactoryQty: 0,
      totalQty: 0,
      isLowStock: false,
      isNegative: false,
    });
  }

  for (const entry of ledger) {
    if (upToDate && entry.date > upToDate) continue;
    let rec = map.get(entry.productId);
    if (!rec) continue;
    if (entry.warehouseId === oldId) {
      rec.oldFactoryQty += entry.qty;
    } else if (entry.warehouseId === newId) {
      rec.newFactoryQty += entry.qty;
    } else {
      rec.newFactoryQty += entry.qty;
    }
  }

  for (const rec of map.values()) {
    rec.totalQty = rec.oldFactoryQty + rec.newFactoryQty;
    rec.isNegative = rec.oldFactoryQty < 0 || rec.newFactoryQty < 0 || rec.totalQty < 0;
    rec.isLowStock = rec.product.minStock > 0 && rec.totalQty < rec.product.minStock;
  }

  return map;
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
  const whOld = warehouses.find((w) => w.code === 'รง.เก่า' || w.id === 'wh-old');
  const whNew = warehouses.find((w) => w.code === 'รง.ใหม่' || w.id === 'wh-new');
  const oldId = whOld?.id ?? 'wh-old';
  const newId = whNew?.id ?? 'wh-new';

  const firstDate = sortedDates[0] ?? '9999-12-31';

  // Group ledger by productId
  const ledgerByProd = new Map<string, StockLedger[]>();
  for (const l of ledger) {
    const arr = ledgerByProd.get(l.productId);
    if (arr) arr.push(l);
    else ledgerByProd.set(l.productId, [l]);
  }

  return products.map((product) => {
    const entries = ledgerByProd.get(product.id) ?? [];
    let openingTotal = 0;
    let oldQty = 0;
    let newQty = 0;

    for (const e of entries) {
      if (e.warehouseId === oldId) oldQty += e.qty;
      else if (e.warehouseId === newId) newQty += e.qty;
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
        if (e.date !== d || e.txnType === 'OPENING') continue;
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
    return {
      product,
      openingTotal,
      oldFactoryQty: oldQty,
      newFactoryQty: newQty,
      totalQty,
      daily,
      isNegative: oldQty < 0 || newQty < 0 || totalQty < 0,
      isLowStock: product.minStock > 0 && totalQty < product.minStock,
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
 * Considers current preform stock + preform injection orders finishing before plannedStart.
 */
export function computeMaterialShortages(
  orders: ProductionOrder[],
  products: Product[],
  balances: Map<string, ProductStockSummary>
): MaterialShortageAlert[] {
  const alerts: MaterialShortageAlert[] = [];

  // Map preform codes (e.g. "P44-5", "P80-6") to Product
  const preformProducts = products.filter((p) => p.type === 'PREFORM');
  const findPreformProduct = (token: string): Product | undefined => {
    const clean = token.trim().toUpperCase();
    if (!clean) return undefined;
    // Exact moldCode or name match, preferring non-paper-box when ambiguous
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

  // Sort orders chronologically
  const sortedOrders = [...activeOrders].sort((a, b) =>
    a.plannedStart.localeCompare(b.plannedStart)
  );

  // Track cumulative allocated preforms across upcoming bottle orders
  const allocatedByPreform = new Map<string, number>();

  for (const order of sortedOrders) {
    // Only check blow-molding machines (AB / IB / B) with a preform reference
    if (!['AB', 'IB', 'B'].includes(order.machineCode.replace(/\d+.*/, ''))) continue;

    const prod = products.find((p) => p.id === order.productId || p.code === order.productCode);
    const rawPreform = (order.preformOrColorRaw || prod?.preformCode || '').trim();
    if (!rawPreform || rawPreform.startsWith('สี')) continue;

    // Extract first preform code token like P44-5, P80-6, P30-2, P18.5-2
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

    // Add incoming preform production scheduled to finish before this order starts (or overlaps & produces ahead)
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
    deductQty: producedQty, // 1 preform per 1 bottle
  };
}
