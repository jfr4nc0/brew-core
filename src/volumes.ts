/**
 * Equipment profiles and brew-day water/volume balance.
 */

export interface EquipmentProfile {
  id: string;
  name: string;
  /** Usable kettle / mash vessel volume in liters. */
  maxVolumeL: number;
  /** Mash vessel capacity when it differs from the kettle (multi-vessel systems). Defaults to maxVolumeL. */
  mashTunVolumeL?: number;
  /** Liquid left in the mash tun (or under a BIAB basket that does not drain to the kettle). */
  mashTunDeadspaceL: number;
  /** Liquid left in the kettle below the outlet. */
  kettleDeadspaceL: number;
  boilOffLPerHour: number;
  /** Liters of water retained per kg of grain (typ. 0.7–1.0 L/kg; squeezed BIAB ≈ 0.6–0.8). */
  grainAbsorptionLPerKg: number;
  /** Hot/cold break and hop trub left behind when transferring. */
  trubLossL: number;
  /** Yeast cake and dregs left in the fermenter. */
  fermenterLossL: number;
  heaterW: number;
  maxGrainKg: number;
  /** Thermal shrinkage from boiling to pitching temperature, percent (default 4%). */
  coolingShrinkagePct?: number;
  /** Wort retained by hops, liters per 100 g. */
  hopAbsorptionLPer100g?: number;
  /** false when values are estimates that still need measuring on the real equipment. */
  verified?: boolean;
  notes?: string;
}

export interface WaterBalanceInput {
  grainKg: number;
  /** Volume to transfer into the fermenter(s), liters. */
  batchVolumeL: number;
  boilMin: number;
  equipment: EquipmentProfile;
  /** Mash thickness for the sparge method (ignored for biab-full). Default 3.0 L/kg. */
  mashRatioLPerKg?: number;
  method: 'biab-full' | 'sparge';
  /** Kettle hop mass, grams (for hop absorption). */
  hopsG?: number;
}

export interface WaterBalanceResult {
  mashWaterL: number;
  spargeWaterL: number;
  /** Cold water to measure out (≈20 °C): pre-boil (cold) + grain absorption + mash tun deadspace. */
  totalWaterL: number;
  /** Hot volume in the kettle at the start of the boil (capacity checks / display). */
  preBoilVolumeL: number;
  /** Hot volume at the end of the boil (display). */
  postBoilVolumeL: number;
  /** Pre-boil wort measured cold (20 °C): the water-balance quantity. */
  preBoilColdL: number;
  /** Post-boil wort measured cold: into fermenter + kettle deadspace + trub + hop absorption. */
  postBoilColdL: number;
  intoFermenterL: number;
  packagedL: number;
  grainAbsorptionL: number;
  /** Water evaporated during the boil, cold-equivalent liters. */
  boilOffL: number;
  /** Volume occupied by water + grain in the mash vessel. */
  mashVolumeL: number;
  /** User-facing warnings in rioplatense Spanish. */
  warnings: string[];
}

/** Volume displaced by dry grain in a mash, L/kg (≈0.67–0.8). Source: Palmer, How To Brew. */
export const GRAIN_DISPLACEMENT_L_PER_KG = 0.67;
export const DEFAULT_COOLING_SHRINKAGE_PCT = 4;

/** Formats a number with a decimal comma (es-AR style) for user-facing warnings. */
const fmt = (n: number, digits = 1): string => n.toFixed(digits).replace('.', ',');

/**
 * Works backwards from the volume into the fermenter, in **cold-equivalent** liters (20 °C), so that
 * mass is conserved: thermal shrinkage on cooling is not lost water.
 * coldPostBoil = fermenter + kettle deadspace + trub + hop absorption;
 * coldPreBoil = coldPostBoil + boil-off·t (boil-off rate as cold-equivalent L/h);
 * total water = coldPreBoil + grain absorption + mash tun deadspace.
 * Hot volumes (cold / (1 − shrink)) are reported only for display and the kettle capacity check.
 * For `biab-full` all water goes into the mash; for `sparge` the mash gets grainKg·ratio
 * and the remainder is sparge. Source: standard volume bookkeeping (Palmer, How To Brew, ch. 8).
 */
export function waterBalance(input: WaterBalanceInput): WaterBalanceResult {
  const { grainKg, batchVolumeL, boilMin, equipment: eq, method } = input;
  const warnings: string[] = [];
  const shrink = (eq.coolingShrinkagePct ?? DEFAULT_COOLING_SHRINKAGE_PCT) / 100;
  const hopLoss = ((input.hopsG ?? 0) / 100) * (eq.hopAbsorptionLPer100g ?? 0);
  const postBoilColdL = batchVolumeL + eq.kettleDeadspaceL + eq.trubLossL + hopLoss;
  const boilOffL = (eq.boilOffLPerHour * boilMin) / 60;
  const preBoilColdL = postBoilColdL + boilOffL;
  const postBoilVolumeL = postBoilColdL / (1 - shrink);
  const preBoilVolumeL = preBoilColdL / (1 - shrink);
  const grainAbsorptionL = grainKg * eq.grainAbsorptionLPerKg;
  const totalWaterL = preBoilColdL + grainAbsorptionL + eq.mashTunDeadspaceL;

  let mashWaterL: number;
  let spargeWaterL: number;
  if (method === 'biab-full') {
    mashWaterL = totalWaterL;
    spargeWaterL = 0;
  } else {
    mashWaterL = grainKg * (input.mashRatioLPerKg ?? 3.0) + eq.mashTunDeadspaceL;
    spargeWaterL = totalWaterL - mashWaterL;
    if (spargeWaterL < 0) {
      warnings.push(`El agua de macerado (${fmt(mashWaterL, 2)} L) supera el agua total; bajá la relación agua/grano.`);
      spargeWaterL = 0;
    }
  }
  const mashVolumeL = mashWaterL + grainKg * GRAIN_DISPLACEMENT_L_PER_KG;
  const mashCapacityL = eq.mashTunVolumeL ?? eq.maxVolumeL;
  if (mashVolumeL > mashCapacityL) warnings.push(`El volumen de macerado ${fmt(mashVolumeL)} L supera la capacidad de ${fmt(mashCapacityL)} L.`);
  if (preBoilVolumeL > eq.maxVolumeL) warnings.push(`El volumen prehervor ${fmt(preBoilVolumeL)} L supera la capacidad de ${fmt(eq.maxVolumeL)} L.`);
  if (grainKg > eq.maxGrainKg) warnings.push(`La carga de grano ${fmt(grainKg, 2)} kg supera el máximo del equipo (${fmt(eq.maxGrainKg)} kg).`);
  if (eq.verified === false) warnings.push(`El perfil de equipo "${eq.id}" usa pérdidas estimadas; medilas y recalibrá.`);

  return {
    mashWaterL,
    spargeWaterL,
    totalWaterL,
    preBoilVolumeL,
    postBoilVolumeL,
    preBoilColdL,
    postBoilColdL,
    intoFermenterL: batchVolumeL,
    packagedL: Math.max(0, batchVolumeL - eq.fermenterLossL),
    grainAbsorptionL,
    boilOffL,
    mashVolumeL,
    warnings,
  };
}

/** Minutes to heat `volumeL` of water by ΔT with a heater of `heaterW` watts at `efficiency` (0–1, default 0.85). Q = m·c·ΔT, c = 4186 J/(kg·K). */
export function heatingTimeMin(volumeL: number, fromC: number, toC: number, heaterW: number, efficiency = 0.85): number {
  return (volumeL * 4186 * (toC - fromC)) / (heaterW * efficiency) / 60;
}
