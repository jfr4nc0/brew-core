/**
 * Per-stage volume planner for a {@link BrewSystem}: water, pre/post-boil, fermenter and package, in
 * cold-equivalent liters (20 °C, mass-conserving, same convention as `waterBalance`), with user overrides,
 * consistency propagation and per-vessel capacity checks.
 */
import { DEFAULT_COOLING_SHRINKAGE_PCT, GRAIN_DISPLACEMENT_L_PER_KG, waterBalance, type EquipmentProfile, type WaterBalanceResult } from '../volumes.js';
import { equipmentProfileFromSystem, isSingleVessel } from './convert.js';
import { boilOffFromPower, kettleBoilOffLPerHour } from './physics.js';
import { sanitizeSystem } from './sanitize.js';
import type { BrewSystem, VolumePlanOverrides } from './types.js';

/** Free volume kept above the pre-boil wort for the hot-break foam, fraction (10%). */
export const KETTLE_FOAM_HEADROOM = 0.1;
/** Smallest volume kept at any stage when overrides would leave none, L (the simulators need a positive volume). */
export const MIN_STAGE_VOLUME_L = 0.1;
/** Mash thinner than this (L/kg) is hard to stir and convert. */
export const MIN_MASH_RATIO_L_PER_KG = 2;

export type VolumeStageId = 'mashWater' | 'spargeWater' | 'preBoil' | 'postBoil' | 'intoFermenter' | 'packaged';

export interface VolumeStage {
  id: VolumeStageId;
  label: string;
  /** Planned volume, cold-equivalent L. */
  coldL: number;
  /** Hot volume (pre/post-boil only), L. */
  hotL?: number;
  /** Value without overrides (auto plan), cold-equivalent L. */
  autoL: number;
  overridden: boolean;
  /** Vessel that holds this volume. */
  vesselId?: string;
}

export interface VesselCapacity {
  vesselId: string;
  name: string;
  /** Volume the vessel must hold at its fullest, L. */
  requiredL: number;
  capacityL: number;
  fillPct: number;
  overflow: boolean;
  note?: string;
}

export interface PlanVolumesInput {
  system: BrewSystem;
  /** Mashed grain, kg. */
  grainKg: number;
  /** Volume into the fermenter(s), L (used when no downstream override pins the chain). */
  batchVolumeL: number;
  boilMin: number;
  method: 'biab-full' | 'sparge';
  overrides?: VolumePlanOverrides;
  /** Kettle hop mass, g (hop absorption). */
  hopsG?: number;
  /** Mash thickness for 'sparge' (default 3 L/kg); `overrides.mashRatioLPerKg` wins. */
  mashRatioLPerKg?: number;
  /** Room temperature for the boil-off heat balance, °C (default 20). */
  ambientC?: number;
  /** Unit for volumes in warning and note text: 'L' (default) or 'hL'. Numeric outputs stay in liters. */
  volumeUnit?: 'L' | 'hL';
}

export interface VolumePlan {
  stages: VolumeStage[];
  mashWaterL: number;
  spargeWaterL: number;
  totalWaterL: number;
  preBoilColdL: number;
  postBoilColdL: number;
  /** Hot volumes at the start/end of the boil, L. */
  preBoilVolumeL: number;
  postBoilVolumeL: number;
  intoFermenterL: number;
  packagedL: number;
  grainAbsorptionL: number;
  /** Cold-equivalent liters evaporated (implied by pre − post when both are fixed). */
  boilOffL: number;
  /** Boil-off rate actually planned, L/h. */
  boilOffLPerHour: number;
  /** Boil-off rate of the equipment (measured or from power), L/h. */
  equipmentBoilOffLPerHour: number;
  /** Kettle → fermenter losses: deadspace + transfer + trub + hop absorption, L. */
  kettleLossL: number;
  /** Water + grain volume in the mash tun, L. */
  mashVolumeL: number;
  /** Effective mash thickness, L/kg (0 without grain). */
  mashRatioLPerKg: number;
  /** Fermenters needed for this batch (largest model). */
  fermentersNeeded: number;
  capacity: VesselCapacity[];
  /** Aggregated profile (for waterBalance / legacy code). */
  profile: EquipmentProfile;
  /** Plan without overrides, straight from `waterBalance`. */
  auto: WaterBalanceResult;
  warnings: string[];
}

const fmt = (n: number, d = 1): string => n.toFixed(d).replace('.', ',');
const valid = (x: number | undefined): x is number => x !== undefined && Number.isFinite(x) && x >= 0;

/** Plans every stage volume of a brew on `system`. Pure. */
export function planVolumes(input: PlanVolumesInput): VolumePlan {
  const { grainKg, boilMin, method } = input;
  const o = input.overrides ?? {};
  const vol = (l: number): string => (input.volumeUnit === 'hL' ? `${fmt(l / 100, Math.abs(l) < 1000 ? 2 : 1)} hL` : `${fmt(l)} L`);
  const ambientC = input.ambientC ?? 20;
  const sane = sanitizeSystem(input.system);
  const system = sane.system;
  const warnings: string[] = [...sane.warnings];
  const profile = equipmentProfileFromSystem(system, { ambientC });
  const shrink = (system.coolingShrinkagePct ?? DEFAULT_COOLING_SHRINKAGE_PCT) / 100;
  const ratio = valid(o.mashRatioLPerKg) && o.mashRatioLPerKg > 0 ? o.mashRatioLPerKg : (input.mashRatioLPerKg ?? 3);
  const useSparge = method === 'sparge' && grainKg > 0;

  const auto = waterBalance({
    grainKg,
    batchVolumeL: input.batchVolumeL,
    boilMin,
    equipment: profile,
    method: useSparge ? 'sparge' : 'biab-full',
    mashRatioLPerKg: ratio,
    hopsG: input.hopsG,
  });

  // Boil-off.
  const equipmentBoilOffLPerHour = kettleBoilOffLPerHour(system.kettle, ambientC);
  if (system.kettle.boilOffMode === 'from-power') warnings.push(...boilOffFromPower(system.kettle, ambientC).warnings);

  // Chain of cold-equivalent nodes and the losses between them.
  const hopLossL = ((input.hopsG ?? 0) / 100) * system.kettle.hopAbsorptionLPer100g;
  const kettleLossL = system.kettle.deadspaceL + system.transferLossL + system.kettle.trubLossL + hopLossL;
  const names = ['agua total', 'pre-hervor', 'post-hervor', 'al fermentador', 'envasado'];
  const gapNames = ['absorción del grano + espacio muerto', 'evaporación', 'pérdidas de olla y trasvase', 'pérdidas de envasado'];
  const gaps = [auto.grainAbsorptionL + system.mashTun.deadspaceL, (equipmentBoilOffLPerHour * boilMin) / 60, kettleLossL, system.packaging.lossL];
  const pins: (number | undefined)[] = [
    valid(o.mashWaterL) && valid(o.spargeWaterL) ? o.mashWaterL + o.spargeWaterL : undefined,
    valid(o.preBoilL) ? o.preBoilL : undefined,
    valid(o.postBoilL) ? o.postBoilL : undefined,
    valid(o.intoFermenterL) ? o.intoFermenterL : undefined,
    valid(o.packagedL) ? o.packagedL : undefined,
  ];
  const autoBatchPin = !pins.some((p) => p !== undefined);
  if (autoBatchPin) pins[3] = input.batchVolumeL;
  const baseGaps = [...gaps];
  /** Propagates the pinned nodes through the chain; fills `gaps` with the implied losses and returns the warnings. */
  const solve = (): { values: number[]; notes: string[] } => {
    const notes: string[] = [];
    for (let i = 0; i < gaps.length; i++) gaps[i] = baseGaps[i];
    const values: number[] = new Array(5).fill(0);
    const first = pins.findIndex((p) => p !== undefined);
    values[first] = pins[first] as number;
    for (let i = first - 1; i >= 0; i--) values[i] = values[i + 1] + gaps[i];
    for (let i = first + 1; i < 5; i++) {
      const derived = values[i - 1] - gaps[i - 1];
      const pin = pins[i];
      if (pin === undefined) {
        values[i] = derived;
        continue;
      }
      values[i] = pin;
      const implied = values[i - 1] - pin;
      gaps[i - 1] = implied;
      if (implied < -1e-9) {
        notes.push(`El volumen ${names[i]} fijado (${vol(pin)}) es mayor que ${names[i - 1]} (${vol(values[i - 1])}): no cierra el balance.`);
      } else if (Math.abs(derived - pin) > 0.05) {
        if (i === 2 && boilMin > 0) {
          notes.push(`Con pre y post-hervor fijados, la evaporación implícita es ${vol((implied * 60) / boilMin)}/h (el equipo da ${vol(equipmentBoilOffLPerHour)}/h).`);
        } else {
          notes.push(`El volumen ${names[i]} fijado (${vol(pin)}) implica ${vol(implied)} de ${gapNames[i - 1]} (el equipo da ${vol(values[i - 1] - derived)}).`);
        }
      }
    }
    return { values, notes };
  };
  let { values, notes } = solve();
  // A mash water alone larger than the whole water need: it becomes the total water and the chain follows from it.
  if (valid(o.mashWaterL) && !valid(o.spargeWaterL) && o.mashWaterL > values[0] + 1e-9) {
    warnings.push(`El agua de macerado fijada (${vol(o.mashWaterL)}) supera el agua total calculada (${vol(values[0])}): se toma como agua total, sin lavado, y se recalculan las etapas siguientes.`);
    pins[0] = o.mashWaterL;
    // The batch volume was only the default pin: the fixed water now drives the whole chain.
    if (autoBatchPin) pins[3] = undefined;
    ({ values, notes } = solve());
  }
  warnings.push(...notes);
  // Overrides can leave a stage with no wort: keep a minimal volume so the simulators never get ≤ 0 L.
  const firstPin = pins.findIndex((p) => p !== undefined);
  for (let i = 1; i < 5; i++) {
    if (pins[i] === undefined && i > firstPin) values[i] = values[i - 1] - gaps[i - 1];
    if (i > 3 || values[i] >= MIN_STAGE_VOLUME_L) continue;
    const cause = [0, 1, 2, 3].filter((j) => j <= i && pins[j] !== undefined).pop();
    const by = cause !== undefined ? ` por el volumen ${names[cause]} fijado (${vol(pins[cause] as number)})` : '';
    warnings.push(`No queda mosto en la etapa ${names[i]}${by}: se usa ${vol(MIN_STAGE_VOLUME_L)} para poder simular; revisá los volúmenes fijados.`);
    values[i] = MIN_STAGE_VOLUME_L;
  }
  const [totalWaterL, preBoilColdL, postBoilColdL, intoFermenterL, packagedRaw] = values;
  const packagedL = Math.max(0, packagedRaw);
  const boilOffL = Math.max(0, preBoilColdL - postBoilColdL);
  const boilOffLPerHour = boilMin > 0 ? (boilOffL * 60) / boilMin : 0;

  // Mash / sparge split.
  let mashWaterL: number;
  let spargeWaterL: number;
  if (valid(o.mashWaterL) && valid(o.spargeWaterL)) {
    mashWaterL = o.mashWaterL;
    spargeWaterL = o.spargeWaterL;
  } else if (valid(o.mashWaterL)) {
    mashWaterL = Math.min(o.mashWaterL, totalWaterL);
    spargeWaterL = totalWaterL - mashWaterL;
  } else if (valid(o.spargeWaterL)) {
    spargeWaterL = o.spargeWaterL;
    mashWaterL = totalWaterL - spargeWaterL;
  } else if (useSparge) {
    mashWaterL = grainKg * ratio + system.mashTun.deadspaceL;
    spargeWaterL = totalWaterL - mashWaterL;
  } else {
    mashWaterL = totalWaterL;
    spargeWaterL = 0;
  }
  if (spargeWaterL < -1e-9) {
    warnings.push(`El agua de macerado (${vol(mashWaterL)}) supera el agua total (${vol(totalWaterL)}): no queda agua para lavar; bajá la relación agua/grano.`);
    spargeWaterL = 0;
  }
  if (mashWaterL < 0) {
    warnings.push(`El lavado fijado (${vol(spargeWaterL)}) supera el agua total (${vol(totalWaterL)}).`);
    mashWaterL = 0;
  }
  const mashRatioLPerKg = grainKg > 0 ? Math.max(0, mashWaterL - system.mashTun.deadspaceL) / grainKg : 0;
  if (grainKg > 0 && mashRatioLPerKg < MIN_MASH_RATIO_L_PER_KG) {
    warnings.push(`Macerado muy espeso (${fmt(mashRatioLPerKg)} L/kg): usá al menos ${fmt(MIN_MASH_RATIO_L_PER_KG)} L/kg.`);
  }

  const preBoilVolumeL = preBoilColdL / (1 - shrink);
  const postBoilVolumeL = postBoilColdL / (1 - shrink);
  const mashVolumeL = mashWaterL + grainKg * GRAIN_DISPLACEMENT_L_PER_KG;

  // Capacity checks.
  const capacity: VesselCapacity[] = [];
  const cap = (vesselId: string, name: string, requiredL: number, capacityL: number, note?: string) => {
    const fillPct = capacityL > 0 ? (requiredL / capacityL) * 100 : Infinity;
    capacity.push({ vesselId, name, requiredL, capacityL, fillPct, overflow: requiredL > capacityL + 1e-9, ...(note ? { note } : {}) });
  };
  if (system.hlt) {
    const need = Math.max(mashWaterL, spargeWaterL) + system.hlt.deadspaceL;
    cap(system.hlt.id, system.hlt.name, need, system.hlt.volumeL, 'agua de empaste o de lavado + espacio muerto');
  }
  if (grainKg > 0) cap(system.mashTun.id, system.mashTun.name, mashVolumeL, system.mashTun.volumeL, `agua + ${fmt(grainKg, 2)} kg de grano`);
  cap(system.kettle.id, system.kettle.name, preBoilVolumeL * (1 + KETTLE_FOAM_HEADROOM), system.kettle.volumeL, 'pre-hervor caliente + 10% de espuma');
  let fermentersNeeded = 1;
  const fv = system.fermenters.filter((f) => f.count > 0 && f.volumeL > 0).sort((a, b) => b.volumeL * (1 - b.headspacePct / 100) - a.volumeL * (1 - a.headspacePct / 100))[0];
  if (fv) {
    const usable = fv.volumeL * (1 - fv.headspacePct / 100);
    fermentersNeeded = usable > 0 ? Math.max(1, Math.ceil(intoFermenterL / usable - 1e-9)) : Infinity;
    const split = fermentersNeeded > 1 && fermentersNeeded <= fv.count;
    cap('fermenter', fv.name, split ? intoFermenterL / fermentersNeeded : intoFermenterL, usable,
      split ? `dividido en ${fermentersNeeded} fermentadores; ${fv.headspacePct}% libre para el krausen` : `${fv.headspacePct}% libre para el krausen`);
    if (split) warnings.push(`El lote (${vol(intoFermenterL)}) no entra en un ${fv.name}: dividilo en ${fermentersNeeded} fermentadores.`);
  } else {
    warnings.push(system.fermenters.length ? 'No hay fermentadores disponibles: todos tienen cantidad o volumen 0.' : 'El equipo no tiene fermentadores cargados.');
  }

  for (const c of capacity) {
    if (!c.overflow) continue;
    if (c.vesselId === 'fermenter') warnings.push(`El lote no entra en los fermentadores: ${vol(c.requiredL)} con ${vol(c.capacityL)} útiles (dejando espacio para el krausen).`);
    else if (c.vesselId === system.kettle.id) warnings.push(`El pre-hervor (${vol(preBoilVolumeL)} caliente + 10% de espuma = ${vol(c.requiredL)}) supera la olla de ${vol(c.capacityL)}: riesgo de rebalse.`);
    else if (c.vesselId === system.mashTun.id) warnings.push(`El macerado ocupa ${vol(c.requiredL)} y ${c.name} admite ${vol(c.capacityL)}.`);
    else warnings.push(`${c.name}: hacen falta ${vol(c.requiredL)} y entran ${vol(c.capacityL)}.`);
  }
  if (grainKg > system.mashTun.maxGrainKg) warnings.push(`La carga de grano (${fmt(grainKg, 2)} kg) supera el máximo del equipo (${fmt(system.mashTun.maxGrainKg)} kg).`);
  if (!system.verified) warnings.push(`El equipo "${system.name}" usa valores estimados: medí espacios muertos, evaporación y tiempos y marcalo como calibrado.`);

  const mashVessel = system.mashTun.id;
  const boilVessel = system.kettle.id;
  const waterVessel = system.hlt?.id ?? (isSingleVessel(system) ? mashVessel : boilVessel);
  const stage = (id: VolumeStageId, label: string, coldL: number, autoL: number, overridden: boolean, vesselId?: string, hotL?: number): VolumeStage => ({
    id,
    label,
    coldL,
    autoL,
    overridden,
    ...(vesselId ? { vesselId } : {}),
    ...(hotL !== undefined ? { hotL } : {}),
  });
  const stages: VolumeStage[] = [
    stage('mashWater', 'Agua de macerado', mashWaterL, auto.mashWaterL, valid(o.mashWaterL) || valid(o.mashRatioLPerKg), waterVessel),
    stage('spargeWater', 'Agua de lavado', spargeWaterL, auto.spargeWaterL, valid(o.spargeWaterL), system.hlt?.id),
    stage('preBoil', 'Pre-hervor', preBoilColdL, auto.preBoilColdL, valid(o.preBoilL), boilVessel, preBoilVolumeL),
    stage('postBoil', 'Post-hervor', postBoilColdL, auto.postBoilColdL, valid(o.postBoilL), boilVessel, postBoilVolumeL),
    stage('intoFermenter', 'Al fermentador', intoFermenterL, auto.intoFermenterL, valid(o.intoFermenterL), 'fermenter'),
    stage('packaged', 'Envasado', packagedL, auto.packagedL, valid(o.packagedL)),
  ];

  return {
    stages,
    mashWaterL,
    spargeWaterL,
    totalWaterL: mashWaterL + spargeWaterL,
    preBoilColdL,
    postBoilColdL,
    preBoilVolumeL,
    postBoilVolumeL,
    intoFermenterL,
    packagedL,
    grainAbsorptionL: auto.grainAbsorptionL,
    boilOffL,
    boilOffLPerHour,
    equipmentBoilOffLPerHour,
    kettleLossL,
    mashVolumeL,
    mashRatioLPerKg,
    fermentersNeeded,
    capacity,
    profile,
    auto,
    warnings,
  };
}

/** Grain needed per liter into the fermenter for `og` at `efficiency` with a base malt of `potentialSg`. */
export function grainKgPerLiter(og: number, efficiency: number, potentialSg = 1.037): number {
  // 1 ppg (points·gal/lb) = 8.3454 points·L/kg.
  const ptsPerKgL = (potentialSg - 1) * 1000 * 8.3454;
  return ((og - 1) * 1000) / (Math.max(0.01, efficiency) * ptsPerKgL);
}

/**
 * Largest volume into the fermenter that fits every vessel (no overflow, grain under the maximum),
 * for a grain bill of `grainKgPerL` (see {@link grainKgPerLiter}). Bisection on {@link planVolumes}.
 */
export function maxBatchVolumeL(input: Omit<PlanVolumesInput, 'batchVolumeL' | 'grainKg' | 'overrides'> & { grainKgPerL: number; ignoreFermenters?: boolean }): number {
  const fits = (v: number) => {
    const plan = planVolumes({ ...input, batchVolumeL: v, grainKg: v * input.grainKgPerL });
    if (v * input.grainKgPerL > input.system.mashTun.maxGrainKg) return false;
    return plan.capacity.every((c) => !c.overflow || (input.ignoreFermenters && c.vesselId === 'fermenter'));
  };
  let lo = 0;
  let hi = Math.max(input.system.kettle.volumeL, 1) * 1.2;
  if (!fits(0.5)) return 0;
  for (let i = 0; i < 40; i++) {
    const mid = (lo + hi) / 2;
    if (fits(mid)) lo = mid;
    else hi = mid;
  }
  return lo;
}
