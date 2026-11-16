/**
 * Batch cost breakdown. Currency-agnostic: prices are plain numbers in the user's currency.
 */

export type CostCategory = 'malt' | 'hops' | 'yeast' | 'water-salts' | 'other';

export interface CostItem {
  name: string;
  category: CostCategory;
  /** Quantity in the unit the price refers to (kg, g, pack, unit…). */
  quantity: number;
  /** Price per unit of `quantity`. */
  unitPrice: number;
}

export interface CostInput {
  items: readonly CostItem[];
  /** Energy used, kWh. */
  energyKwh?: number;
  pricePerKwh?: number;
  /** Water used, L. */
  waterL?: number;
  /** Water price per m³ (1000 L). */
  waterPricePerM3?: number;
  /** Gas used, m³. */
  gasM3?: number;
  gasPricePerM3?: number;
  /** Bottles/caps, labels and other packaging, per container. */
  packagingPerContainer?: number;
  /** Beer packaged, L. */
  packagedL: number;
  containerMl?: number;
}

export interface CostResult {
  byCategory: Record<CostCategory | 'energy' | 'water' | 'gas' | 'packaging', number>;
  total: number;
  perLiter: number;
  containers: number;
  perContainer: number;
}

const COST_CATEGORIES: readonly CostCategory[] = ['malt', 'hops', 'yeast', 'water-salts', 'other'];

/**
 * Sums ingredients, utilities and packaging; per container uses whole containers of `containerMl` (default 500).
 * Items with an unknown category count as 'other'; `containerMl` ≤ 0 (or not finite) gives 0 containers.
 */
export function batchCost(input: CostInput): CostResult {
  const byCategory: CostResult['byCategory'] = { malt: 0, hops: 0, yeast: 0, 'water-salts': 0, other: 0, energy: 0, water: 0, gas: 0, packaging: 0 };
  for (const item of input.items) {
    const category = COST_CATEGORIES.includes(item.category) ? item.category : 'other';
    byCategory[category] += Math.max(0, item.quantity) * Math.max(0, item.unitPrice);
  }
  byCategory.energy = (input.energyKwh ?? 0) * (input.pricePerKwh ?? 0);
  byCategory.water = ((input.waterL ?? 0) / 1000) * (input.waterPricePerM3 ?? 0);
  byCategory.gas = (input.gasM3 ?? 0) * (input.gasPricePerM3 ?? 0);
  const containerMl = input.containerMl ?? 500;
  const containers = containerMl > 0 && Number.isFinite(containerMl) ? Math.floor((Math.max(0, input.packagedL) * 1000) / containerMl + 1e-9) : 0;
  byCategory.packaging = containers * (input.packagingPerContainer ?? 0);
  const total = Object.values(byCategory).reduce((s, v) => s + v, 0);
  return {
    byCategory,
    total,
    perLiter: input.packagedL > 0 ? total / input.packagedL : 0,
    containers,
    perContainer: containers > 0 ? total / containers : 0,
  };
}

/** Electric energy, kWh, of a heater of `heaterW` running `minutes` at `dutyFraction` (1 = always on). */
export function heaterEnergyKwh(heaterW: number, minutes: number, dutyFraction = 1): number {
  return (heaterW * (minutes / 60) * Math.min(1, Math.max(0, dutyFraction))) / 1000;
}
