/**
 * Production planner: how many batches a system can make per month and where the bottleneck is
 * (brewhouse, fermenters, bright tanks or packaging), with a greedy day-by-day schedule for a Gantt chart.
 * Brewhouse, fermentation and filler throughput simulation:
 * capacities are different things and must not be confused.
 */
import { sanitizeSystem } from './sanitize.js';
import type { BrewSystem } from './types.js';

/** Average days per month (365.25 / 12). */
export const DAYS_PER_MONTH = 30.44;
/** Default turnaround to empty, clean and sanitize a vessel between batches, days. */
export const DEFAULT_TURNAROUND_DAYS = 0.5;
/** Default working hours per day available for packaging. */
export const DEFAULT_PACKAGING_HOURS_PER_DAY = 8;
/** Default working days per week for packaging. */
export const DEFAULT_PACKAGING_DAYS_PER_WEEK = 5;
/** Default unit size per packaging kind, L. */
export const DEFAULT_UNIT_VOLUME_L = { bottles: 0.5, cans: 0.473, kegs: 19, mixed: 0.5 } as const;
/** Fixed setup + cleaning time of a packaging run, h. */
export const PACKAGING_SETUP_H = 1;

export type ProductionResource = 'brewhouse' | 'fermenters' | 'bright-tanks' | 'packaging';

export const RESOURCE_LABELS: Record<ProductionResource, string> = {
  brewhouse: 'Cocina (brewhouse)',
  fermenters: 'Fermentadores',
  'bright-tanks': 'Tanques de maduración (BBT)',
  packaging: 'Envasado',
};

export interface PlanProductionInput {
  system: BrewSystem;
  /** Volume into the fermenter per batch, L. */
  batchVolumeL: number;
  brewDayHours: number;
  /** Primary fermentation in the fermenter, days. */
  fermentationDays: number;
  /** Conditioning / cold crash / carbonation: in the bright tank if the system has one, else in the fermenter. */
  conditioningDays: number;
  /** Hours to package one batch; default from the packaging rate + 1 h setup. */
  packagingHoursPerBatch?: number;
  brewDaysPerWeek: number;
  /** Batches per brew day (double brew days), default 1. */
  batchesPerBrewDay?: number;
  /** Brews that fill one fermenter (tank = n × brewlength), default 1. Batches, liters and capacities count brews. */
  brewsPerTank?: number;
  /** Brewhouse cleaning / turnaround between brews, h (added to each brew slot), default 0. */
  cipHours?: number;
  /** Simulation horizon, weeks. */
  weeks: number;
  turnaroundDays?: number;
  packagingHoursPerDay?: number;
  packagingDaysPerWeek?: number;
}

export type GanttKind = 'brew' | 'ferment' | 'condition' | 'wait' | 'package';

export interface GanttItem {
  batch: number;
  /** Row label: "Cocina", "FV 1", "BBT 1", "Envasado". */
  resource: string;
  kind: GanttKind;
  startDay: number;
  endDay: number;
}

export interface ResourceCapacity {
  resource: ProductionResource;
  label: string;
  /** Max batches per month this resource alone allows. */
  batchesPerMonth: number;
  /** Simulated occupancy over the horizon, %. */
  utilizationPct: number;
}

export interface ProductionPlan {
  /** Simulated batches per month: batches packaged within the horizon / horizon months. */
  batchesPerMonth: number;
  /** Wort into fermenters per month for the finished (packaged) batches, L. */
  litersPerMonth: number;
  /** Beer packaged per month (after packaging losses), L. */
  packagedLitersPerMonth: number;
  /** Steady-state capacity: the lowest per-resource capacity, batches/month (Infinity-free). */
  steadyStateBatchesPerMonth: number;
  batchesBrewed: number;
  /** Batches packaged within the horizon. */
  batchesFinished: number;
  /** Brew days skipped because no fermenter was free. */
  skippedBrewDays: number;
  bottleneck: ProductionResource;
  bottleneckLabel: string;
  capacities: ResourceCapacity[];
  fermenterUtilizationPct: number;
  packagingHoursPerBatch: number;
  /** Fermenters a tank lot fills (fewest among the fermenter models that can hold it; 0 when none can). */
  fermentersPerBatch: number;
  schedule: GanttItem[];
  /** Row names in display order. */
  resources: string[];
  horizonDays: number;
  warnings: string[];
}

const fmt = (n: number, d = 1): string => n.toFixed(d).replace('.', ',');
const round = (x: number, d = 3): number => Math.round(x * 10 ** d) / 10 ** d;

interface Slot {
  name: string;
  /** Index of the fermenter model in `system.fermenters` (fermenters only). */
  model: number;
  /** Usable volume after the krausen headspace, L (fermenters) or the tank volume (BBT). */
  usableL: number;
  freeAt: number;
  busyDays: number;
  /** Intervals the slot held finished beer waiting for a bright tank or the packaging line. */
  waits: [number, number][];
}

const positive = (x: number | undefined, fallback: number): number => (x !== undefined && Number.isFinite(x) && x > 0 ? x : fallback);

/** Plans production on `system`. Pure and deterministic. */
export function planProduction(input: PlanProductionInput): ProductionPlan {
  const { batchVolumeL } = input;
  const sane = sanitizeSystem(input.system);
  const system = sane.system;
  const warnings: string[] = [...sane.warnings];
  // Whole weeks: the brew calendar and the horizon use the same number of weeks.
  const weeks = Math.max(1, Math.round(Number.isFinite(input.weeks) ? input.weeks : 1));
  const horizonDays = weeks * 7;
  const turnaround = Math.max(0, input.turnaroundDays ?? DEFAULT_TURNAROUND_DAYS);
  let perDay = Math.max(1, Math.round(input.batchesPerBrewDay ?? 1));
  const brewDaysPerWeek = Math.max(0, Math.min(7, Math.round(input.brewDaysPerWeek)));
  const perTank = Math.max(1, Math.round(positive(input.brewsPerTank, 1)));
  const cipHours = Math.max(0, Number.isFinite(input.cipHours) ? (input.cipHours as number) : 0);
  let brewHours = Math.max(0, Number.isFinite(input.brewDayHours) ? input.brewDayHours : 0);
  if (brewHours > 24) {
    warnings.push(`Una jornada de cocción de ${fmt(brewHours)} h no entra en un día: se toma 24 h.`);
    brewHours = 24;
  }
  // Each brew occupies the brewhouse for the brew plus the cleaning (CIP) before the next one.
  const slotHours = Math.min(24, brewHours + cipHours);
  if (slotHours * perDay > 24 + 1e-9) {
    const fit = Math.max(1, Math.floor(24 / Math.max(slotHours, 1e-9) + 1e-9));
    warnings.push(`${perDay} cocciones de ${fmt(slotHours)} h no entran en 24 h: se hacen ${fit} por día.`);
    perDay = fit;
  } else if (slotHours * perDay > 16 + 1e-9) {
    warnings.push(`${perDay} cocción(es) de ${fmt(slotHours)} h por día superan una jornada de 16 h (turnos).`);
  }
  const brewDur = brewHours / 24;
  const slotDur = slotHours / 24;
  /** Volume of one fermenter lot (all the brews that fill a tank), L. */
  const lotL = batchVolumeL * perTank;
  const pkgHoursPerDay = Math.min(24, positive(input.packagingHoursPerDay, DEFAULT_PACKAGING_HOURS_PER_DAY));
  const pkgDaysPerWeek = Math.max(1, Math.min(7, Math.round(positive(input.packagingDaysPerWeek, DEFAULT_PACKAGING_DAYS_PER_WEEK))));

  // Packaging time per batch.
  const pk = system.packaging;
  const unitL = positive(pk.unitVolumeL, DEFAULT_UNIT_VOLUME_L[pk.kind] ?? DEFAULT_UNIT_VOLUME_L.bottles);
  // Packaging loss is per fermenter lot; per brew it is shared among the brews of the tank.
  const packagedPerLotL = Math.max(0, lotL - Math.max(0, pk.lossL));
  const packagedPerBatchL = packagedPerLotL / perTank;
  const autoPkgHours = pk.ratePerHour && pk.ratePerHour > 0 ? packagedPerLotL / (pk.ratePerHour * unitL) + PACKAGING_SETUP_H : 4;
  const pkgHours = input.packagingHoursPerBatch !== undefined && Number.isFinite(input.packagingHoursPerBatch)
    ? Math.max(0, input.packagingHoursPerBatch)
    : autoPkgHours;
  /** Packaging runs only on working days (the first `pkgDaysPerWeek` of each week) during working hours. */
  const isPkgDay = (d: number) => ((d % 7) + 7) % 7 < pkgDaysPerWeek;
  const pkgWindowEnd = (d: number) => d + pkgHoursPerDay / 24;
  /** First moment ≥ `at` when the packaging line can work. */
  const pkgOpenAt = (at: number): number => {
    let day = Math.floor(at + 1e-9);
    let t = at;
    for (let i = 0; i < 400; i++) {
      if (isPkgDay(day) && t < pkgWindowEnd(day) - 1e-9) return Math.max(t, day);
      day++;
      t = day;
    }
    return t;
  };
  /** End of a run of `hours` starting at `start`, skipping nights and non-working days. */
  const pkgRunEnd = (start: number, hours: number): number => {
    let left = hours / 24;
    let t = pkgOpenAt(start);
    for (let i = 0; i < 4000 && left > 1e-9; i++) {
      const day = Math.floor(t + 1e-9);
      const chunk = Math.min(left, pkgWindowEnd(day) - t);
      t += chunk;
      left -= chunk;
      if (left > 1e-9) t = pkgOpenAt(day + 1);
    }
    return t;
  };

  // Fermenter slots, each with the usable volume of its model.
  const fvTypes = system.fermenters
    .map((f, model) => ({ f, model, usableL: Math.max(0, f.volumeL * (1 - Math.min(100, Math.max(0, f.headspacePct)) / 100)) }))
    .filter((m) => m.f.count > 0 && m.f.volumeL > 0);
  const fvSlots: Slot[] = [];
  let fvIndex = 0;
  for (const m of fvTypes) {
    for (let i = 0; i < Math.round(m.f.count); i++) fvSlots.push({ name: `FV ${++fvIndex}`, model: m.model, usableL: m.usableL, freeAt: 0, busyDays: 0, waits: [] });
  }
  // Per model: fermenters needed for one batch, and whether the model has that many.
  const models = fvTypes.map((m) => {
    const need = m.usableL > 0 ? Math.max(1, Math.ceil(lotL / m.usableL - 1e-9)) : Infinity;
    const count = fvSlots.filter((s) => s.model === m.model).length;
    return { ...m, need, count, feasible: Number.isFinite(need) && need <= count };
  });
  const feasible = models.filter((m) => m.feasible);
  const fermentersPerBatch = feasible.length ? Math.min(...feasible.map((m) => m.need)) : 0;
  if (fvTypes.length === 0) {
    warnings.push('No hay fermentadores cargados en el equipo: no se puede planificar la producción.');
  } else if (!feasible.length) {
    warnings.push(`El lote de ${fmt(lotL)} L${perTank > 1 ? ` (${perTank} cocciones)` : ''} no entra en los fermentadores disponibles.`);
  } else if (fermentersPerBatch > 1) {
    warnings.push(`Cada lote ocupa ${fermentersPerBatch} fermentadores.`);
  }
  const bt = pk.brightTanks && pk.brightTanks.count > 0 && pk.brightTanks.volumeL > 0 ? pk.brightTanks : undefined;
  const bbtPerBatch = bt ? Math.max(1, Math.ceil(packagedPerLotL / bt.volumeL - 1e-9)) : 0;
  const bbtSlots: Slot[] = bt ? Array.from({ length: Math.round(bt.count) }, (_, i) => ({ name: `BBT ${i + 1}`, model: -1, usableL: bt.volumeL, freeAt: 0, busyDays: 0, waits: [] })) : [];
  if (bt && bbtPerBatch > bbtSlots.length) warnings.push(`El lote no entra en los tanques de maduración (${bt.count} × ${fmt(bt.volumeL, 0)} L).`);
  const useBbt = !!bt && bbtPerBatch <= bbtSlots.length;
  const pkgLine = { freeAt: 0 };
  let pkgBusyH = 0;

  // Theoretical monthly capacity of each resource alone, in brews (a tank lot counts `perTank` brews). Filling a tank
  // with several brews keeps it busy for the brew slots between the first and the last one.
  const fillDays = (perTank - 1) * slotDur;
  const fvOccupancy = input.fermentationDays + (useBbt ? 0 : input.conditioningDays) + turnaround + fillDays;
  const caps: { resource: ProductionResource; perMonth: number }[] = [
    { resource: 'brewhouse', perMonth: ((brewDaysPerWeek * perDay) / 7) * DAYS_PER_MONTH },
    {
      resource: 'fermenters',
      // Each model that can hold the batch works in parallel: ⌊count / need⌋ batches at a time.
      perMonth: fvOccupancy > 0 ? (feasible.reduce((n, m) => n + Math.floor(m.count / m.need), 0) * DAYS_PER_MONTH * perTank) / fvOccupancy : 0,
    },
  ];
  if (useBbt && bt) {
    caps.push({ resource: 'bright-tanks', perMonth: (Math.floor(bbtSlots.length / bbtPerBatch) * DAYS_PER_MONTH * perTank) / Math.max(0.1, input.conditioningDays + turnaround) });
  }
  caps.push({ resource: 'packaging', perMonth: pkgHours > 0 ? (pkgHoursPerDay * pkgDaysPerWeek * (DAYS_PER_MONTH / 7) * perTank) / pkgHours : Infinity });

  // Greedy schedule: brew on evenly spread weekdays when enough fermenters of one model are free.
  const brewDays: number[] = [];
  for (let w = 0; w < weeks; w++) {
    for (let i = 0; i < brewDaysPerWeek; i++) brewDays.push(w * 7 + Math.floor((i * 7) / brewDaysPerWeek));
  }
  const schedule: GanttItem[] = [];
  let batch = 0;
  let finished = 0;
  let skippedNoFv = 0;
  let skippedWaiting = 0;
  /** Free slots of the feasible model needing the fewest vessels (then the least wasted volume). */
  const takeFermenters = (at: number): Slot[] | null => {
    let best: Slot[] | null = null;
    let bestScore = Infinity;
    for (const m of feasible) {
      const free = fvSlots.filter((s) => s.model === m.model && s.freeAt <= at + 1e-9).sort((a, b) => a.freeAt - b.freeAt);
      if (free.length < m.need) continue;
      const score = m.need * 1e6 + m.need * m.usableL;
      if (score < bestScore) {
        bestScore = score;
        best = free.slice(0, m.need);
      }
    }
    return best;
  };
  const holdsWaitingBeer = (at: number) =>
    fvSlots.some((s) => feasible.some((m) => m.model === s.model) && s.waits.some(([a, b]) => at >= a - 1e-9 && at < b - 1e-9));
  /** Tank being filled by consecutive brews (`perTank` > 1). */
  let lot: { fvs: Slot[]; n: number; firstStart: number; fillStart: number; b: number } | null = null;
  let brews = 0;
  for (const day of brewDays) {
    for (let k = 0; k < perDay; k++) {
      const start = day + k * slotDur;
      if (!feasible.length) {
        skippedNoFv++;
        continue;
      }
      if (!lot) {
        const taken = takeFermenters(start + brewDur);
        if (!taken) {
          if (holdsWaitingBeer(start + brewDur)) skippedWaiting++;
          else skippedNoFv++;
          continue;
        }
        batch++;
        lot = { fvs: taken, n: 0, firstStart: start, fillStart: start + brewDur, b: batch };
      }
      brews++;
      lot.n++;
      const b = lot.b;
      schedule.push({ batch: b, resource: 'Cocina', kind: 'brew', startDay: start, endDay: start + brewDur });
      if (lot.n < perTank) continue;
      const { fvs, firstStart, fillStart } = lot;
      lot = null;
      // Fermentation is timed from the last brew into the tank; the bar starts with the first fill.
      const fermStart = start + brewDur;
      const fermEnd = fermStart + input.fermentationDays;
      let releaseFv: number;
      let pkgReady: number;
      let holders: Slot[];
      if (useBbt) {
        // Wait in the fermenter until enough bright tanks are free.
        const bbtFreeAt = [...bbtSlots].sort((a, b2) => a.freeAt - b2.freeAt).slice(0, bbtPerBatch);
        const bbtStart = Math.max(fermEnd, ...bbtFreeAt.map((s) => s.freeAt));
        for (const f of fvs) {
          schedule.push({ batch: b, resource: f.name, kind: 'ferment', startDay: fillStart, endDay: fermEnd });
          if (bbtStart > fermEnd + 1e-9) {
            schedule.push({ batch: b, resource: f.name, kind: 'wait', startDay: fermEnd, endDay: bbtStart });
            f.waits.push([fermEnd, bbtStart]);
          }
        }
        releaseFv = bbtStart;
        pkgReady = bbtStart + input.conditioningDays;
        holders = bbtFreeAt;
        for (const s of holders) schedule.push({ batch: b, resource: s.name, kind: 'condition', startDay: bbtStart, endDay: pkgReady });
      } else {
        for (const f of fvs) {
          schedule.push({ batch: b, resource: f.name, kind: 'ferment', startDay: fillStart, endDay: fermEnd });
          if (input.conditioningDays > 0) schedule.push({ batch: b, resource: f.name, kind: 'condition', startDay: fermEnd, endDay: fermEnd + input.conditioningDays });
        }
        releaseFv = Number.NaN;
        pkgReady = fermEnd + input.conditioningDays;
        holders = fvs;
      }
      // Packaging line: sequential runs on working days and hours (an instant run when it takes 0 h).
      const pkgStart = pkgHours > 0 ? pkgOpenAt(Math.max(pkgReady, pkgLine.freeAt)) : Math.max(pkgReady, pkgLine.freeAt);
      const pkgEnd = pkgHours > 0 ? pkgRunEnd(pkgStart, pkgHours) : pkgStart;
      pkgLine.freeAt = pkgEnd;
      if (pkgEnd <= horizonDays + 1e-9) finished += perTank;
      if (pkgStart < horizonDays) pkgBusyH += pkgHours * (pkgEnd > pkgStart ? Math.min(1, (horizonDays - pkgStart) / (pkgEnd - pkgStart)) : 1);
      schedule.push({ batch: b, resource: 'Envasado', kind: 'package', startDay: pkgStart, endDay: pkgEnd });
      for (const h of holders) {
        if (pkgStart > pkgReady + 1e-9) {
          schedule.push({ batch: b, resource: h.name, kind: 'wait', startDay: pkgReady, endDay: pkgStart });
          h.waits.push([pkgReady, pkgStart]);
        }
        h.freeAt = pkgEnd + turnaround;
      }
      const fvRelease = useBbt ? releaseFv + turnaround : pkgEnd + turnaround;
      for (const f of fvs) {
        f.freeAt = fvRelease;
        f.busyDays += Math.max(0, Math.min(fvRelease, horizonDays) - Math.min(firstStart, horizonDays));
      }
      if (useBbt) for (const h of holders) h.busyDays += Math.max(0, Math.min(h.freeAt, horizonDays) - Math.min(releaseFv, horizonDays));
    }
  }
  // A tank still filling at the end of the horizon stays busy until then.
  if (lot) for (const f of lot.fvs) f.busyDays += Math.max(0, horizonDays - Math.min(lot.firstStart, horizonDays));
  const skipped = skippedNoFv + skippedWaiting;
  if (skippedWaiting > 0) {
    warnings.push(`${skippedWaiting} cocción(es) planificada(s) no se pudieron hacer: los fermentadores estaban ocupados con cerveza terminada esperando ${useBbt ? 'el BBT o el envasado' : 'el envasado'}.`);
  }
  if (skippedNoFv > 0 && feasible.length) {
    warnings.push(`${skippedNoFv} cocción(es) planificada(s) no se pudieron hacer: no había fermentador libre (faltan fermentadores para este ritmo).`);
  }

  const months = horizonDays / DAYS_PER_MONTH;
  const util = (slots: Slot[]) => (slots.length ? (slots.reduce((s, x) => s + x.busyDays, 0) / (slots.length * horizonDays)) * 100 : 0);
  let pkgDaysInHorizon = 0;
  for (let d = 0; d < horizonDays; d++) if (isPkgDay(d)) pkgDaysInHorizon++;
  const pkgCapH = pkgDaysInHorizon * pkgHoursPerDay;
  const pkgUtil = pkgCapH > 0 ? (pkgBusyH / pkgCapH) * 100 : 0;
  const utilization: Record<ProductionResource, number> = {
    // Share of the planned brew slots that were actually brewed.
    brewhouse: brews + skipped > 0 ? (brews / (brews + skipped)) * 100 : 0,
    fermenters: util(fvSlots),
    'bright-tanks': util(bbtSlots),
    packaging: Math.min(100, pkgUtil),
  };
  const capacities: ResourceCapacity[] = caps.map((c) => ({
    resource: c.resource,
    label: RESOURCE_LABELS[c.resource],
    batchesPerMonth: round(c.perMonth, 2),
    utilizationPct: round(utilization[c.resource], 1),
  }));
  const bottleneckCap = caps.reduce((m, c) => (c.perMonth < m.perMonth - 1e-9 ? c : m), caps[0]);
  const bottleneck = bottleneckCap.resource;
  const batchesPerMonth = finished / months;
  const resources = ['Cocina', ...fvSlots.map((s) => s.name), ...bbtSlots.map((s) => s.name), 'Envasado'];

  return {
    batchesPerMonth: round(batchesPerMonth, 2),
    litersPerMonth: round(batchesPerMonth * batchVolumeL, 1),
    packagedLitersPerMonth: round(batchesPerMonth * packagedPerBatchL, 1),
    steadyStateBatchesPerMonth: round(Number.isFinite(bottleneckCap.perMonth) ? bottleneckCap.perMonth : 0, 2),
    batchesBrewed: brews,
    batchesFinished: finished,
    skippedBrewDays: skipped,
    bottleneck,
    bottleneckLabel: RESOURCE_LABELS[bottleneck],
    capacities,
    fermenterUtilizationPct: round(utilization.fermenters, 1),
    packagingHoursPerBatch: round(pkgHours, 2),
    fermentersPerBatch,
    schedule: schedule.map((g) => ({ ...g, startDay: round(g.startDay), endDay: round(g.endDay) })),
    resources,
    horizonDays,
    warnings,
  };
}
