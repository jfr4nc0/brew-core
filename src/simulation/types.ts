/**
 * Shared types of the brew-day and fermentation simulators.
 * Labels of events/warnings are written in rioplatense Spanish (UI language).
 */
import type { EquipmentProfile } from '../volumes.js';
import type { Hop } from '../bitterness.js';
import type { Fermentable } from '../gravity.js';
import type { Yeast } from '../yeast.js';
import type { BrewSystem, SystemFermenter, VolumePlanOverrides } from '../system/types.js';

export interface SimMashStep {
  name: string;
  tempC: number;
  durationMin: number;
}

export interface BrewDayInput {
  equipment: EquipmentProfile;
  fermentables: Fermentable[];
  hops: Hop[];
  grainTempC: number;
  /** Mash thickness, L/kg; only used with `method: 'sparge'` (biab-full puts all the water in the mash). */
  mashRatioLPerKg: number;
  /**
   * 'biab-full' (default): all the water goes into the mash, no sparge (VEVOR-style all-in-one / BIAB).
   * 'sparge': mash with `mashRatioLPerKg`, the rest is sparge water.
   */
  method?: 'biab-full' | 'sparge';
  mashSteps: SimMashStep[];
  boilMin: number;
  /** Brewhouse efficiency as fraction (0.72), same meaning as gravity.estimateOg. */
  efficiency: number;
  /** Wort volume into the fermenter, L. */
  batchVolumeL: number;
  ambientC: number;
  /** Tap water temperature before heating; defaults to ambientC. */
  startWaterTempC?: number;
  chillMethod: 'immersion' | 'counterflow' | 'none';
  /** Default 20 °C (immersion/counterflow) or ambient + 3 °C (no-chill). */
  chillTargetC?: number;
  /** Integration and output step in minutes; default 1. */
  timeStepMin?: number;
  /**
   * Full brewery system. When present it replaces `equipment` and `chillMethod`: each stage is heated in its own
   * vessel (HLT, mash tun, kettle), boil-off can come from the kettle power, the chiller is modeled by UA/flow
   * and transfer losses apply. Without it the legacy single-vessel model runs unchanged.
   */
  system?: BrewSystem;
  /** Per-stage volume overrides (only with `system`), see `planVolumes`. */
  volumeOverrides?: VolumePlanOverrides;
  /** Unit for volumes in event and warning text: 'L' (default) or 'hL'. Numeric outputs stay in liters. */
  volumeUnit?: 'L' | 'hL';
}

export type BrewPhase =
  | 'heat-strike'
  | 'mash'
  | 'step-ramp'
  | 'mashout'
  | 'lauter'
  | 'heat-boil'
  | 'boil'
  | 'whirlpool'
  | 'chill'
  | 'transfer'
  | 'done';

export interface BrewDayPoint {
  tMin: number;
  phase: BrewPhase;
  tempC: number;
  volumeL: number;
  sg: number;
  ibu: number;
  powerW: number;
  conversionPct: number;
}

export interface SimEvent {
  tMin: number;
  phase: string;
  label: string;
  kind: 'info' | 'action' | 'warning';
}

export interface BrewDaySimResult {
  series: BrewDayPoint[];
  events: SimEvent[];
  summary: {
    totalMin: number;
    energyKWh: number;
    og: number;
    ibu: number;
    preBoilL: number;
    postBoilL: number;
    intoFermenterL: number;
    heatingMin: number;
    chillMin: number;
    /** Extra: estimated apparent fermentability of the wort produced by the mash schedule, %. */
    estimatedFermentabilityPct: number;
    /** Extra: strike water temperature used, °C. */
    strikeTempC: number;
    /** Extra: strike (mash) and sparge water volumes, L. */
    strikeWaterL: number;
    spargeWaterL: number;
    /** Extra: gravity before the boil (cold-equivalent). */
    preBoilSg: number;
  };
  warnings: string[];
}

export interface FermentationInput {
  og: number;
  volumeL: number;
  yeast: Yeast;
  pitchedBillionCells: number;
  tempScheduleC: { day: number; tempC: number }[];
  durationDays: number;
  /** Apparent fermentability of the wort, % (e.g. brew-day summary.estimatedFermentabilityPct). */
  wortFermentabilityPct?: number;
  /** Arrested fermentation target ABV % (e.g. 0.5). Values ≤ 0 are treated as unset. */
  stopAtAbv?: number;
  /** Output step in hours; default 1. */
  stepHours?: number;
  /**
   * Fermenter of the system. When present the wort temperature is simulated with a heat balance (fermentation
   * heat, losses to `ambientC`, controller capacity) and drives the kinetics; `tempScheduleC` becomes the setpoint.
   */
  fermenter?: SystemFermenter;
  /** Room temperature around the fermenter, °C (default 20). Only used with `fermenter`. */
  ambientC?: number;
  /**
   * Wort temperature at pitching, °C (e.g. the brew-day chill result). Only used with `fermenter`: the heat
   * balance starts from it instead of the first setpoint. Default: the first setpoint.
   */
  pitchTempC?: number;
}

export interface FermentationPoint {
  hour: number;
  sg: number;
  plato: number;
  abv: number;
  tempC: number;
  cellsBillion: number;
  co2L: number;
  attenuationPct: number;
  diacetylIndex: number;
  esterIndex: number;
  /** Simulated wort temperature, °C (only with `fermenter`; `tempC` is then the setpoint). */
  wortTempC?: number;
}

export type RiskLevel = 'bajo' | 'medio' | 'alto';

export interface FermentationSimResult {
  series: FermentationPoint[];
  events: SimEvent[];
  summary: {
    fg: number;
    abv: number;
    apparentAttenuationPct: number;
    daysToTerminal: number | null;
    stoppedEarly: boolean;
    stopHour?: number;
    diacetylRestDay?: number;
    esterRisk: RiskLevel;
    fuselRisk: RiskLevel;
    underpitched: boolean;
    /** Extra: pitch rate in million cells / mL / °P. */
    pitchRateMPerMlPerP: number;
    /** Extra: target pitch rate used for the underpitch check (0.75 ale, 1.5 lager). */
    targetPitchRate: number;
    /** Extra: lag phase duration, hours. */
    lagHours: number;
    /** Extra: terminal gravity the model converges to (without stopAtAbv). */
    predictedFg: number;
    /** With `fermenter`: highest wort temperature, °C. */
    maxWortTempC?: number;
    /** With `fermenter`: largest excess of the wort over the setpoint during active fermentation, °C. */
    maxOverSetpointC?: number;
    /** With `fermenter`: largest shortfall below the setpoint, °C. */
    maxUnderSetpointC?: number;
    /** With `fermenter`: peak fermentation heat, W. */
    peakFermentationHeatW?: number;
    /** With `fermenter`: heat removed / added by the controller, kWh (thermal). */
    coolingKWh?: number;
    heatingKWh?: number;
  };
  warnings: string[];
}
