import type {
  BomItem,
  Mold,
  Product,
  ProductionOrder,
  RawMaterial,
  ResinFormula,
} from '../types/erp';

export interface DataHealthSummary {
  missingPreformOrBomProductIds: Set<string>;
  missingMoldSpecIds: Set<string>;
  invalidResinIds: Set<string>;
  invalidRawMaterialIds: Set<string>;
  missingOrderMoldIds: Set<string>;
}

export function computeDataHealth(params: {
  products: Product[];
  rawMaterials: RawMaterial[];
  molds: Mold[];
  bomItems: BomItem[];
  resinFormulas: ResinFormula[];
  orders: ProductionOrder[];
}): DataHealthSummary {
  const activeProducts = params.products.filter((p) => !p.isDeleted);
  const activeRawMaterials = params.rawMaterials.filter((r) => !r.isDeleted);
  const activeMolds = params.molds.filter((m) => !m.isDeleted);
  const activeBoms = params.bomItems.filter((b) => !b.isDeleted);
  const activeResins = params.resinFormulas.filter((f) => !f.isDeleted);
  const activeOrders = params.orders.filter((o) => !o.isDeleted);

  const bomProdCodes = new Set(activeBoms.map((b) => b.productCode));
  const missingPreformOrBomProductIds = new Set<string>();
  for (const p of activeProducts) {
    if (!p.isActive) continue;
    if (p.type === 'BOTTLE' || p.type === 'SET') {
      if (!p.preformCode.trim() && !bomProdCodes.has(p.code)) {
        missingPreformOrBomProductIds.add(p.id);
      }
    }
  }

  const missingMoldSpecIds = new Set<string>();
  for (const m of activeMolds) {
    if (m.status === 'เลิกใช้') continue;
    const hasCavity = (m.activeCavities ?? m.totalCavities ?? 0) > 0;
    const hasCt = (m.cycleTimeSec ?? 0) > 0;
    if (!hasCavity || !hasCt) {
      missingMoldSpecIds.add(m.id);
    }
  }

  const rmCodes = new Set(activeRawMaterials.map((r) => r.code));
  const invalidRawMaterialIds = new Set<string>();
  for (const r of activeRawMaterials) {
    if (!r.code.trim() || !r.name.trim() || !r.category.trim()) {
      invalidRawMaterialIds.add(r.id);
    }
  }

  const resinSumByGroup = new Map<string, number>();
  for (const f of activeResins) {
    const k = `${f.productOrPreformCode}||${f.colorName}`;
    resinSumByGroup.set(k, (resinSumByGroup.get(k) ?? 0) + f.percent);
  }
  const invalidResinIds = new Set<string>();
  for (const f of activeResins) {
    const k = `${f.productOrPreformCode}||${f.colorName}`;
    const sum = Number((resinSumByGroup.get(k) ?? 0).toFixed(2));
    if (Math.abs(sum - 100) > 0.05 || (rmCodes.size > 0 && !rmCodes.has(f.materialCode))) {
      invalidResinIds.add(f.id);
    }
  }

  const moldCodes = new Set(activeMolds.map((m) => m.code));
  const missingOrderMoldIds = new Set<string>();
  for (const o of activeOrders) {
    if (!o.moldCode.trim() || (moldCodes.size > 0 && !moldCodes.has(o.moldCode))) {
      missingOrderMoldIds.add(o.id);
    }
  }

  return {
    missingPreformOrBomProductIds,
    missingMoldSpecIds,
    invalidResinIds,
    invalidRawMaterialIds,
    missingOrderMoldIds,
  };
}
