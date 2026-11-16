/**
 * Brew-day simulator for a single-vessel electric system (BIAB / all-in-one like VEVOR):
 * strike heating, dough-in, step mash with thermostat, lauter/sparge, heat to boil,
 * boil with per-minute hop isomerization, whirlpool, chill and transfer.
 *
 * Educational, deterministic lumped-parameter model. Assumptions are documented on
 * each constant and in ./README.md.
 */
import { gravityPoints, REFERENCE_WORT_FERMENTABILITY_PCT, wortFermentability } from '../gravity.js';
import { DEFAULT_WHIRLPOOL_TEMP_C, hopstandTemperatureFactor, type Hop } from '../bitterness.js';
import { strikeTemp } from '../mash.js';
import { DEFAULT_COOLING_SHRINKAGE_PCT, waterBalance } from '../volumes.js';
import { equipmentProfileFromSystem, isSingleVessel } from '../system/convert.js';
import {
  boilOffFromPower,
  chillerUaWPerK,
  counterflowEffectiveness,
  flowCapacityWPerK,
  heatUpMinutes,
  inlineMaxWortFlowLPerMin,
  immersionConductanceWPerK,
  inlineCoolantFlowForTarget,
  inlineFlowForTarget,
  inlineOutletC,
  openLossWPerK,
} from '../system/physics.js';
import { planVolumes, type VolumePlan } from '../system/plan.js';
import { sanitizeSystem } from '../system/sanitize.js';
import type { BrewSystem, Kettle, Vessel } from '../system/types.js';
import type { BrewDayInput, BrewDayPoint, BrewDaySimResult, BrewPhase, SimEvent } from './types.js';

/** Specific heat of water, J/(kg·K). */
export const CP_WATER = 4186;
/** Specific heat of malt, J/(kg·K) (≈0.41 × water, consistent with mash.strikeTemp). */
export const CP_GRAIN = 1716;
/** Fraction of electrical power that ends up in the liquid (immersed element ≈ 0.98). */
export const HEATER_EFFICIENCY = 0.98;
/**
 * Heat-loss coefficient h·A of a lidded single-wall 30 L kettle, W/K.
 * Calibrated so a 1500 W unit with 20 L from 20 °C reaches boil in ≈ 78 min
 * (6.6 MJ at ~1.41 kW net), matching measured VEVOR 30 L/1500 W brew days (60–80 min).
 */
export const LOSS_W_PER_K_LID = 1.5;
/** h·A with the lid off (lauter, whirlpool): convection + evaporation, W/K (≈ 0.8–1 °C/min at 95 °C for 15 L). */
export const LOSS_W_PER_K_OPEN = 12;
/** h·A of a closed no-chill cube left overnight, W/K (τ ≈ 5.8 h for 20 L → ~16–20 h to pitch temp). */
export const LOSS_W_PER_K_NOCHILL = 4;
/** Boiling point, °C (sea level; Buenos Aires ≈ 25 m a.s.l.). */
export const BOIL_POINT_C = 100;
/** Thermostat hysteresis during rests, °C: heater turns on below target − HYST, off at target. */
export const THERMOSTAT_HYST_C = 0.5;
/** Immersion chiller time constant for 20 L, min (scales ∝ volume): 100→20 °C with 16 °C tap in ≈ 25 min. */
export const IMMERSION_TAU_MIN_20L = 7.5;
/** Counterflow / plate chiller effective time constant for 20 L, min. */
export const COUNTERFLOW_TAU_MIN_20L = 3;
/** Tap water is assumed this much colder than ambient (min 4 °C). */
export const TAP_BELOW_AMBIENT_C = 4;
/** Sparge water temperature, °C (heated in a separate pot; its energy is accounted for). */
export const SPARGE_TEMP_C = 76;
/** Minutes to lift and drain a BIAB bag / basket; extra minutes when sparging. */
export const LAUTER_DRAIN_MIN = 15;
export const LAUTER_SPARGE_EXTRA_MIN = 10;
/** Minutes to transfer to the fermenter. */
export const TRANSFER_MIN = 10;
/** Apparent fermentability (%) of extract converted by beta-amylase-dominated vs alpha-dominated activity. */
export const BETA_FERMENTABILITY = 88;
export const ALPHA_FERMENTABILITY = 60;

/** No-chill whirlpool: lowest reachable stand temperature above ambient, °C. */
export const WHIRLPOOL_NOCHILL_MARGIN_C = 15;
/** Multi-vessel lauter (system only): recirculation (vorlauf) + runoff, and extra minutes when sparging, min. */
export const LAUTER_MULTI_RUNOFF_MIN = 20;
export const LAUTER_MULTI_SPARGE_MIN = 30;
/** Water temperature for step infusions in an unheated mash tun, °C (just off the boil after the hose). */
export const INFUSION_TEMP_C = 95;
/**
 * Lauter model (system and legacy): share of the extract dissolved in the mash liquor that reaches the kettle.
 * No sparge: first runnings only, (V_mash − V_retained) / V_mash. Batch sparge (single vessel): the retained
 * wort, at first-runnings concentration, is diluted once by the sparge water. Fly sparge (multi-vessel): the
 * continuous rinse washes out `FLY_SPARGE_RINSE` of the extract still in the bed after the first runnings (scaled
 * down when the sparge water is less than the retained wort), never worse than a batch sparge.
 */
export const FLY_SPARGE_RINSE = 0.9;
/** Whirlpool rest after flame-out when the kettle has `whirlpool: true` and no whirlpool hops, min. */
export const WHIRLPOOL_REST_MIN = 15;

const SUBSTEP_MIN = 0.1;
const MAX_HEAT_MIN = 240;
const MAX_CHILL_MIN = 24 * 60;

const clamp = (x: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, x));
const round = (x: number, d: number): number => {
  const p = 10 ** d;
  return Math.round(x * p) / p;
};
const fmt = (x: number, d = 1): string => x.toFixed(d).replace('.', ',');

/** Beta-amylase activity, 1/min: peak ≈ 63 °C, denatures quickly above 66 °C. */
export function betaAmylaseRate(tempC: number): number {
  return 0.08 * Math.exp(-((tempC - 63) ** 2) / (2 * 4 ** 2));
}
/** Alpha-amylase activity, 1/min: peak ≈ 71 °C, still active at mash-out (76 °C), dead by ~85 °C. */
export function alphaAmylaseRate(tempC: number): number {
  return 0.06 * Math.exp(-((tempC - 71) ** 2) / (2 * 4 ** 2));
}

/** Fraction (0–1) of the post-boil thermal shrinkage that applies at `tempC` (linear 20→100 °C). */
function shrinkAt(tempC: number, shrink: number): number {
  return 1 - shrink * clamp((tempC - 20) / 80, 0, 1);
}

interface HopState {
  hop: Hop;
  added: boolean;
  /** Effective boil minutes accumulated (temperature-weighted). */
  tau: number;
  /** Isomerized alpha acids, mg. */
  isoMg: number;
  factor: number;
}

/** Heat source of one vessel as the integrator sees it: max power and the fraction that reaches the liquid. */
interface HeatSpec {
  maxW: number;
  eff: number;
}

/** Vessel-level configuration of a brew day: which vessel heats what, and with which losses. */
interface Rig {
  kettle: HeatSpec;
  kettleLossLid: number;
  kettleLossOpen: number;
  /** null: unheated mash tun (cooler), steps by infusion. */
  mash: HeatSpec | null;
  mashLossLid: number;
  mashLossOpen: number;
  strike: { heat: HeatSpec; lossLid: number; name: string; vessel: 'hlt' | 'mash' | 'kettle' };
  /** Vessel that heats the sparge water in parallel with the mash (HLT, or the free kettle of a multi-vessel system). */
  sparge: { heat: HeatSpec; vessel: Pick<Vessel, 'heat' | 'lossWPerK'>; name: string } | null;
  /**
   * HERMS: the mash is heated through the HLT coil, so mash heating and sparge heating share the HLT element:
   * while the mash draws heat the HLT water does not heat (no double counting of the element).
   */
  mashSharesHlt: boolean;
  boilPowerW: number;
  singleVessel: boolean;
  names: { mash: string; kettle: string };
}

const heatSpec = (v: Pick<Vessel, 'heat'>): HeatSpec => ({
  maxW: v.heat.kind === 'none' ? 0 : Math.max(0, v.heat.powerW),
  eff: v.heat.kind === 'none' ? 0 : Math.max(0, Math.min(1, v.heat.efficiency)),
});

function legacyRig(heaterW: number): Rig {
  const h = { maxW: heaterW, eff: HEATER_EFFICIENCY };
  return {
    kettle: h,
    kettleLossLid: LOSS_W_PER_K_LID,
    kettleLossOpen: LOSS_W_PER_K_OPEN,
    mash: h,
    mashLossLid: LOSS_W_PER_K_LID,
    mashLossOpen: LOSS_W_PER_K_OPEN,
    strike: { heat: h, lossLid: LOSS_W_PER_K_LID, name: 'la olla', vessel: 'mash' },
    sparge: null,
    mashSharesHlt: false,
    boilPowerW: heaterW,
    singleVessel: true,
    names: { mash: 'la olla', kettle: 'la olla' },
  };
}

function systemRig(sys: BrewSystem): Rig {
  const single = isSingleVessel(sys);
  const kettle = heatSpec(sys.kettle);
  const mashHeat = heatSpec(sys.mashTun);
  const mash = mashHeat.maxW * mashHeat.eff > 0 ? mashHeat : null;
  const kettleRig = { heat: kettle, lossLid: sys.kettle.lossWPerK, name: sys.kettle.name, vessel: 'kettle' as const };
  const strike = sys.hlt
    ? { heat: heatSpec(sys.hlt), lossLid: sys.hlt.lossWPerK, name: sys.hlt.name, vessel: 'hlt' as const }
    : mash
      ? { heat: mash, lossLid: sys.mashTun.lossWPerK, name: sys.mashTun.name, vessel: 'mash' as const }
      : kettleRig;
  const sparge = sys.hlt
    ? { heat: heatSpec(sys.hlt), vessel: sys.hlt, name: sys.hlt.name }
    : single
      ? null
      : { heat: kettle, vessel: sys.kettle, name: sys.kettle.name };
  return {
    kettle,
    kettleLossLid: sys.kettle.lossWPerK,
    kettleLossOpen: openLossWPerK(sys.kettle),
    mash,
    mashLossLid: sys.mashTun.lossWPerK,
    mashLossOpen: openLossWPerK(sys.mashTun),
    strike,
    sparge,
    mashSharesHlt: !!sys.hlt && sys.mashTun.recirculation === 'herms' && !!mash,
    boilPowerW: kettle.maxW * Math.max(0, Math.min(100, sys.kettle.boilPowerPct ?? 100)) / 100,
    singleVessel: single,
    names: { mash: sys.mashTun.name, kettle: sys.kettle.name },
  };
}

/** Share (0–1] of the mash-liquor extract collected in the kettle; see {@link FLY_SPARGE_RINSE}. */
export function lauterExtractFraction(o: { mashL: number; spargeL: number; retainedL: number; fly: boolean }): number {
  const mashL = Math.max(o.mashL, 1e-6);
  const retained = Math.min(Math.max(0, o.retainedL), mashL);
  /** Fraction of the extract left in the grain after the first runnings. */
  const left = retained / mashL;
  const sparge = Math.max(0, o.spargeL);
  if (sparge <= 1e-9 || retained <= 1e-9) return Math.max(1e-3, 1 - left);
  const batch = 1 - left * (retained / (retained + sparge));
  if (!o.fly) return batch;
  const fly = 1 - left * (1 - FLY_SPARGE_RINSE * Math.min(1, sparge / retained));
  return Math.max(batch, fly);
}

/** Kettle of the legacy single-vessel model (lid off, legacy loss constants), for heat-balance checks. */
function systemFromEquipmentProfileKettle(volumeL: number): Kettle {
  return {
    id: 'kettle',
    name: 'Olla',
    volumeL,
    deadspaceL: 0,
    heat: { kind: 'electric', powerW: 0, efficiency: HEATER_EFFICIENCY },
    lossWPerK: LOSS_W_PER_K_LID,
    lid: 'off',
    diameterCm: 33.7,
    boilOffMode: 'fixed',
    trubLossL: 0,
    hopAbsorptionLPer100g: 0,
  };
}

/** Simulates a brew day minute by minute. Pure and deterministic. */
export function simulateBrewDay(input: BrewDayInput): BrewDaySimResult {
  // Systems from JSON/API callers may carry unknown enums or bad numbers: fall back to safe values, with warnings.
  const sane = input.system ? sanitizeSystem(input.system) : undefined;
  const sys = sane?.system;
  const eq = sys ? equipmentProfileFromSystem(sys, { ambientC: input.ambientC }) : input.equipment;
  const rig = sys ? systemRig(sys) : legacyRig(eq.heaterW);
  const hl = input.volumeUnit === 'hL';
  /** Volume for event and warning text, in the caller's display unit (L by default). */
  const vol = (l: number): string => (hl ? `${fmt(l / 100, Math.abs(l) < 1000 ? 2 : 1)} hL` : `${fmt(l)} L`);
  const dtOut = input.timeStepMin && input.timeStepMin > 0 ? input.timeStepMin : 1;
  const sub = Math.min(SUBSTEP_MIN, dtOut);
  const shrink = (eq.coolingShrinkagePct ?? DEFAULT_COOLING_SHRINKAGE_PCT) / 100;
  const warnings: string[] = [];
  const events: SimEvent[] = [];
  const series: BrewDayPoint[] = [];
  const sysWarnings = sane?.warnings ?? [];

  const grainKg = input.fermentables.filter((f) => f.mashed).reduce((s, f) => s + f.amountKg, 0);
  const kettleHops = input.hops.filter((h) => h.use !== 'dryhop');
  const hopsG = kettleHops.reduce((s, h) => s + h.amountG, 0);
  const plan: VolumePlan | undefined = sys
    ? planVolumes({
      system: sys,
      grainKg,
      batchVolumeL: input.batchVolumeL,
      boilMin: input.boilMin,
      method: (input.method ?? 'biab-full') === 'sparge' && grainKg > 0 ? 'sparge' : 'biab-full',
      overrides: input.volumeOverrides,
      hopsG,
      mashRatioLPerKg: input.mashRatioLPerKg,
      ambientC: input.ambientC,
      volumeUnit: input.volumeUnit,
    })
    : undefined;
  // With overrides the sparge can appear even in 'biab-full' (e.g. a fixed mash water below the total).
  const useSparge = plan ? grainKg > 0 && plan.spargeWaterL > 0.05 : (input.method ?? 'biab-full') === 'sparge' && grainKg > 0;
  const wb = plan ?? waterBalance({
    grainKg,
    batchVolumeL: input.batchVolumeL,
    boilMin: input.boilMin,
    equipment: eq,
    method: useSparge ? 'sparge' : 'biab-full',
    mashRatioLPerKg: input.mashRatioLPerKg,
    hopsG,
  });
  /** Volume into the fermenter: the batch, or the planned one when overrides move it. */
  const batchL = plan ? plan.intoFermenterL : input.batchVolumeL;

  // Extract bookkeeping (points·L, cold-equivalent volumes from waterBalance, so water mass is conserved).
  // Efficiency = brewhouse efficiency into the fermenter, so mashed kettle extract is OG points × cold
  // post-boil volume (same concentration as estimateOg).
  const coldPostBoil = wb.postBoilColdL;
  const coldPreBoil = wb.preBoilColdL;
  const mashed = input.fermentables.filter((f) => f.mashed);
  const unmashed = input.fermentables.filter((f) => !f.mashed);
  const ptsMashed = mashed.length ? gravityPoints(mashed, batchL, input.efficiency) * coldPostBoil : 0;
  // Unmashed sugar/extract: exactly what goes into the kettle (points conserved). It shares the kettle losses,
  // so its OG contribution is ∝ 1/coldPostBoil, a bit lower than estimateOg (which assumes it all reaches the fermenter).
  const ptsUnmashed = unmashed.length ? gravityPoints(unmashed, 1, 1) : 0;

  // Extract dissolved in the mash liquor at full conversion: kettle extract scaled up by the wort retained
  // in the grain (uniform concentration), capped at 100% of the laboratory potential.
  const potentialMashedPts = mashed.length ? gravityPoints(mashed, 1, 1) : 0;
  const lauterYield = lauterExtractFraction({
    mashL: wb.mashWaterL,
    spargeL: useSparge ? wb.spargeWaterL : 0,
    retainedL: Math.max(0, wb.totalWaterL - coldPreBoil),
    fly: useSparge && !!sys && !isSingleVessel(sys),
  });
  const mashExtractPts = Math.min(ptsMashed / lauterYield, potentialMashedPts);
  if (ptsMashed / lauterYield > potentialMashedPts * 1.001) {
    warnings.push(`La eficiencia indicada (${fmt(input.efficiency * 100, 0)}%) no es alcanzable con estas pérdidas de equipo: el macerado debería extraer más del 100% del potencial.`);
  }

  // Capacity / sanity warnings (Spanish). With a system the planner already checked every vessel.
  if (plan) warnings.push(...sysWarnings, ...plan.warnings);
  else if (grainKg > eq.maxGrainKg) warnings.push(`La molienda (${fmt(grainKg, 2)} kg) supera el máximo del equipo (${eq.maxGrainKg} kg).`);
  const mashCapacityL = eq.mashTunVolumeL ?? eq.maxVolumeL;
  if (!plan && wb.mashVolumeL > mashCapacityL) warnings.push(`El macerado ocupa ${vol(wb.mashVolumeL)} y el macerador admite ${vol(mashCapacityL)}.`);
  if (!plan && useSparge && wb.spargeWaterL <= 0) warnings.push('Con esta relación agua/grano no queda agua para lavar: bajá la relación o usá BIAB a volumen completo.');
  if (!plan && wb.preBoilVolumeL > eq.maxVolumeL) warnings.push(`El volumen pre-hervor (${vol(wb.preBoilVolumeL)}) supera la capacidad (${vol(eq.maxVolumeL)}): riesgo de rebalse.`);
  if (!plan && eq.verified === false) warnings.push(`El perfil "${eq.name}" usa pérdidas estimadas: medilas en el equipo real y recalibrá.`);
  if (grainKg > 0 && input.mashSteps.length === 0) warnings.push('Hay granos para macerar pero no hay escalones de macerado.');

  // State.
  let t = 0; // min
  let tempC = input.startWaterTempC ?? input.ambientC;
  let coldVolume = grainKg > 0 ? wb.mashWaterL : coldPreBoil; // liquid in the vessel, cold-equivalent L
  let grainInVessel = 0;
  let points = 0; // points·L dissolved in the vessel
  let conversion = 0; // 0–1
  let fermentableConverted = 0; // Σ dC·share (percent-weighted)
  let energyJ = 0;
  let heatingMin = 0;
  let chillMin = 0;
  let heaterOn = false;
  let nextOut = 0;
  let outEnergyJ = 0;
  let outTime = 0;
  let maxHoldOvershoot = 0;
  let phase: BrewPhase = 'heat-strike';
  const hopStates: HopState[] = kettleHops.map((h) => ({
    hop: h,
    added: false,
    tau: 0,
    isoMg: 0,
    // No first-wort bonus here: FWH isomerize during lauter + heat-up + boil, which the integration already covers
    // (the static IbuOptions.firstWortFactor = 1.1 approximates exactly that extra time).
    factor: 1,
  }));

  const ev = (label: string, kind: SimEvent['kind'] = 'info') => events.push({ tMin: round(t, 1), phase, label, kind });
  const sg = (): number => (coldVolume > 0 ? 1 + points / coldVolume / 1000 : 1);
  const hotVolume = (): number => coldVolume / shrinkAt(tempC, shrink);
  const ibu = (): number => (coldVolume > 0 ? hopStates.reduce((s, h) => s + h.isoMg, 0) / coldVolume : 0);
  const thermalMass = (): number => coldVolume * sg() * CP_WATER + grainInVessel * CP_GRAIN; // J/K
  const emit = (force = false) => {
    if (!force && t + 1e-9 < nextOut) return;
    if (series.length && series[series.length - 1].tMin >= round(t, 2)) series.pop();
    series.push({
      tMin: round(t, 2),
      phase,
      tempC: round(tempC, 2),
      volumeL: round(hotVolume(), 2),
      sg: round(sg(), 4),
      ibu: round(ibu(), 1),
      powerW: round(outTime > 0 ? outEnergyJ / (outTime * 60) : 0, 0),
      conversionPct: round(conversion * 100, 1),
    });
    outEnergyJ = 0;
    outTime = 0;
    nextOut = round(t + dtOut, 6);
  };

  /**
   * Parallel vessel (HLT, or the free kettle) heating sparge/infusion water during the mash: its own lumped
   * temperature, integrated with its source and losses until `targetC`. Energy is counted in the totals.
   */
  const hltW = { active: false, tempC: 0, targetC: 0, volumeL: 0 };
  let parallelW = 0;
  /** Advances one substep. `powerW` from the source (electric or fuel) at efficiency `eff`; `lossWPerK` passive loss; optional Newton chill toward `coolant` with τ. */
  const step = (powerW: number, lossWPerK: number, chill?: { coolantC: number; tauMin: number }, eff = rig.kettle.eff) => {
    const dtS = sub * 60;
    const p = sys ? Math.max(0, powerW) : Math.min(powerW, eq.heaterW);
    const net = p * eff - lossWPerK * (tempC - input.ambientC);
    tempC += (net * dtS) / thermalMass();
    if (chill) tempC = chill.coolantC + (tempC - chill.coolantC) * Math.exp(-sub / chill.tauMin);
    if (tempC > BOIL_POINT_C) tempC = BOIL_POINT_C;
    parallelW = 0;
    if (hltW.active && rig.sparge && !(rig.mashSharesHlt && p > 0)) {
      const hs = rig.sparge;
      parallelW = hs.heat.maxW;
      const net = hs.heat.maxW * hs.heat.eff - hs.vessel.lossWPerK * (hltW.tempC - input.ambientC);
      hltW.tempC += (net * dtS) / (Math.max(hltW.volumeL, 0.5) * CP_WATER);
      if (hltW.tempC >= hltW.targetC) {
        hltW.tempC = hltW.targetC;
        hltW.active = false;
      }
    }
    energyJ += (p + parallelW) * dtS;
    outEnergyJ += (p + parallelW) * dtS;
    outTime += sub;
    // Enzymes act while grain is present (or wort not yet boiled).
    if (grainInVessel > 0 || (phase === 'lauter' && tempC < 85)) {
      if (grainInVessel > 0) points = mashExtractPts * clamp(conversion / 0.97, 0, 1);
      const kb = betaAmylaseRate(tempC);
      const ka = alphaAmylaseRate(tempC);
      const k = kb + ka;
      if (k > 0) {
        const dC = (1 - conversion) * (1 - Math.exp(-k * sub));
        conversion += dC;
        fermentableConverted += dC * ((kb * BETA_FERMENTABILITY + ka * ALPHA_FERMENTABILITY) / k);
      }
    }
    isomerize(tempC);
    t = round(t + sub, 6);
    emit();
  };
  /** Hop isomerization over one substep at `T` (Tinseth kinetics, temperature-weighted with Malowicki–Shellhammer factor). */
  const isomerize = (T: number) => {
    if (T <= 60) return;
    const tf = hopstandTemperatureFactor(T);
    const bigness = 1.65 * 0.000125 ** (sg() - 1);
    for (const h of hopStates) {
      if (!h.added) continue;
      const dTau = tf * sub;
      const dU = (bigness / 4.15) * (Math.exp(-0.04 * h.tau) - Math.exp(-0.04 * (h.tau + dTau)));
      h.tau += dTau;
      h.isoMg += (h.hop.alphaPct / 100) * h.hop.amountG * 1000 * dU * h.factor;
    }
  };

  /** Mash liquor extract concentration as a function of conversion (see README). */
  const mashLiquorPoints = (): number => mashExtractPts * conversionYield();
  const conversionYield = (): number => clamp(conversion / 0.97, 0, 1);

  emit(true);

  // 1) Heat strike water.
  const firstStep = input.mashSteps[0];
  const strikeC = grainKg > 0 && firstStep ? strikeTemp(wb.mashWaterL / grainKg, input.grainTempC, firstStep.tempC) : tempC;
  const tapC = input.startWaterTempC ?? input.ambientC;
  // Sparge (and infusion) water still to heat in a parallel vessel, and the time that takes.
  let spargeLeftL = useSparge ? wb.spargeWaterL : 0;
  /** Infusion water whose extra heating (sparge → infusion temperature) is not simulated in a vessel, L. */
  let infusedUncountedL = 0;
  /** Minutes until the parallel vessel reaches `targetC` from its current temperature. */
  const hltMinutesTo = (targetC: number): number =>
    rig.sparge ? heatUpMinutes(rig.sparge.vessel, Math.max(spargeLeftL, 0.5), hltW.tempC, targetC, input.ambientC) : Infinity;
  /** Mash rests (thermostat on `holdC`, or unheated) while the parallel vessel heats. */
  const restWhileHltHeats = (holdC: number) => {
    const waitStart = t;
    while (hltW.active && t - waitStart < MAX_HEAT_MIN) {
      if (tempC < holdC - THERMOSTAT_HYST_C) heaterOn = true;
      if (tempC >= holdC) heaterOn = false;
      if (rig.mash) step(heaterOn ? rig.mash.maxW : 0, rig.mashLossLid, undefined, rig.mash.eff);
      else step(0, rig.mashLossLid, undefined, 0);
    }
    hltW.active = false;
  };
  if (grainKg > 0 && firstStep) {
    if (!sys) {
      ev(useSparge
        ? `Cargá ${vol(wb.mashWaterL)} de agua (${fmt(wb.mashWaterL / grainKg)} L/kg) y calentá a ${fmt(strikeC)} °C (temperatura de empaste).`
        : `Cargá toda el agua, ${vol(wb.mashWaterL)} (BIAB a volumen completo), y calentá a ${fmt(strikeC)} °C (temperatura de empaste).`, 'action');
    } else {
      ev(`Calentá ${vol(wb.mashWaterL)} de agua${useSparge ? ` (${fmt(wb.mashWaterL / grainKg)} L/kg)` : ' (toda el agua, sin lavado)'} en ${rig.strike.name} a ${fmt(strikeC)} °C (temperatura de empaste).`, 'action');
    }
    const start = t;
    while (tempC < strikeC && t - start < MAX_HEAT_MIN) step(rig.strike.heat.maxW, rig.strike.lossLid, undefined, rig.strike.heat.eff);
    heatingMin += t - start;
    if (tempC < strikeC) warnings.push('No se alcanzó la temperatura de empaste en 4 h: revisá la potencia del equipo.');
    if (sys && rig.strike.vessel !== 'mash') ev(`Pasá el agua de ${rig.strike.name} a ${rig.names.mash}.`, 'action');

    // Sparge water: heated in the HLT (or the free kettle) while the mash rests.
    if (rig.sparge && spargeLeftL > 0) {
      Object.assign(hltW, { tempC: tapC, targetC: SPARGE_TEMP_C, volumeL: spargeLeftL });
      const minutes = hltMinutesTo(SPARGE_TEMP_C);
      if (!Number.isFinite(minutes)) {
        warnings.push(`${rig.sparge.name} no llega a ${SPARGE_TEMP_C} °C con el agua de lavado: revisá la potencia.`);
      } else {
        hltW.active = true;
        ev(`Mientras macera: calentá ${vol(spargeLeftL)} de agua de lavado en ${rig.sparge.name} a ${SPARGE_TEMP_C} °C (~${fmt(minutes, 0)} min${rig.mashSharesHlt ? ', se pausa mientras el HERMS calienta el macerado' : ''}).`, 'action');
      }
    }

    // 2) Dough-in: energy balance water + grain.
    const mw = coldVolume * CP_WATER;
    const mg = grainKg * CP_GRAIN;
    tempC = (mw * tempC + mg * input.grainTempC) / (mw + mg);
    grainInVessel = grainKg;
    ev(`Empaste: agregá ${fmt(grainKg, 2)} kg de grano${sys ? ` en ${rig.names.mash}` : ''}. Macerado a ${fmt(tempC)} °C.`, 'action');
    if (sys && !rig.mash) ev(`${rig.names.mash} no tiene calefacción: tapalo bien; la temperatura cae según su aislación.`, 'info');

    // 3) Mash steps.
    for (const [i, ms] of input.mashSteps.entries()) {
      const isMashout = ms.tempC >= 75 || /mash\s*-?out/i.test(ms.name);
      const holdPhase: BrewPhase = isMashout ? 'mashout' : 'mash';
      if (i > 0 || tempC < ms.tempC - THERMOSTAT_HYST_C) {
        if (tempC < ms.tempC - THERMOSTAT_HYST_C && !rig.mash) {
          // Unheated mash tun: step infusion with near-boiling water taken from the sparge water.
          phase = 'step-ramp';
          // The infusion water must be at INFUSION_TEMP_C: the parallel vessel heats its water up to it first.
          let simulatedHeat = false;
          if (rig.sparge && spargeLeftL > 0 && hltW.tempC < INFUSION_TEMP_C - 0.05) {
            const wait = hltMinutesTo(INFUSION_TEMP_C);
            if (Number.isFinite(wait)) {
              Object.assign(hltW, { active: true, targetC: INFUSION_TEMP_C, volumeL: spargeLeftL });
              ev(`Esperá ~${fmt(wait, 0)} min a que ${rig.sparge.name} llegue a ${INFUSION_TEMP_C} °C para la infusión (${ms.name}).`, 'warning');
              restWhileHltHeats(input.mashSteps[Math.max(0, i - 1)].tempC);
              simulatedHeat = true;
            } else {
              warnings.push(`${rig.sparge.name} no llega a ${INFUSION_TEMP_C} °C para la infusión de "${ms.name}": calentá esa agua aparte.`);
            }
          } else if (rig.sparge && hltW.tempC >= INFUSION_TEMP_C - 0.05) {
            simulatedHeat = true;
          }
          const mwg = coldVolume * CP_WATER + grainInVessel * CP_GRAIN;
          let needL = ((ms.tempC - tempC) * mwg) / (CP_WATER * (INFUSION_TEMP_C - ms.tempC));
          if (needL > spargeLeftL) {
            warnings.push(`La infusión para "${ms.name}" pide ${vol(needL)} de agua a ${INFUSION_TEMP_C} °C y solo quedan ${vol(spargeLeftL)} de lavado: el escalón queda corto.`);
            needL = Math.max(0, spargeLeftL);
          }
          tempC = (mwg * tempC + needL * CP_WATER * INFUSION_TEMP_C) / (mwg + needL * CP_WATER);
          coldVolume += needL;
          spargeLeftL -= needL;
          hltW.volumeL = spargeLeftL;
          if (!simulatedHeat) infusedUncountedL += needL;
          ev(`Infusión: agregá ${vol(needL)} de agua a ${INFUSION_TEMP_C} °C para subir a ${fmt(ms.tempC)} °C (${ms.name}).`, 'action');
          step(0, rig.mashLossLid, undefined, 0);
        } else if (tempC < ms.tempC - THERMOSTAT_HYST_C && rig.mash) {
          phase = 'step-ramp';
          ev(`Rampa a ${fmt(ms.tempC)} °C (${ms.name}).`, 'action');
          const start = t;
          while (tempC < ms.tempC && t - start < MAX_HEAT_MIN) step(rig.mash.maxW, rig.mashLossLid, undefined, rig.mash.eff);
          heatingMin += t - start;
        } else if (tempC > ms.tempC + 1) {
          warnings.push(`El escalón "${ms.name}" (${fmt(ms.tempC)} °C) es más frío que el anterior: hay que enfriar (agua fría o tapa abierta).`);
          phase = 'step-ramp';
          ev(`Bajá a ${fmt(ms.tempC)} °C con la tapa abierta y revolviendo.`, 'action');
          const start = t;
          while (tempC > ms.tempC && t - start < MAX_HEAT_MIN) step(0, rig.mashLossOpen);
        }
      }
      phase = holdPhase;
      ev(`${ms.name}: ${ms.durationMin} min a ${fmt(ms.tempC)} °C.`);
      const holdStart = t;
      heaterOn = false;
      while (t - holdStart < ms.durationMin - 1e-9) {
        if (tempC < ms.tempC - THERMOSTAT_HYST_C) heaterOn = true;
        if (tempC >= ms.tempC) heaterOn = false;
        maxHoldOvershoot = Math.max(maxHoldOvershoot, tempC - ms.tempC);
        if (rig.mash) step(heaterOn ? rig.mash.maxW : 0, rig.mashLossLid, undefined, rig.mash.eff);
        else step(0, rig.mashLossLid, undefined, 0);
      }
      points = mashLiquorPoints();
    }
    // The lauter waits for the sparge water: the mash keeps resting meanwhile.
    if (hltW.active && spargeLeftL > 0.05) {
      const lastStep = input.mashSteps[input.mashSteps.length - 1];
      ev(`Esperá ${fmt(hltMinutesTo(hltW.targetC), 0)} min a que ${rig.sparge?.name ?? 'el agua de lavado'} llegue a ${fmt(hltW.targetC, 0)} °C.`, 'warning');
      restWhileHltHeats(lastStep.tempC);
      points = mashLiquorPoints();
    }
    hltW.active = false;
    parallelW = 0;
    if (maxHoldOvershoot > 1.5) warnings.push(`Sobrepaso de temperatura en el macerado (+${fmt(maxHoldOvershoot)} °C): bajá la temperatura de empaste o la potencia.`);
    if (conversion < 0.95) warnings.push(`Conversión incompleta (${fmt(conversion * 100, 0)}%): alargá el macerado o hacé la prueba de yodo.`);

    // 4) Lauter / sparge.
    phase = 'lauter';
    if (sys && !rig.singleVessel) {
      ev(useSparge
        ? `Recirculá hasta que salga claro y pasá el mosto de ${rig.names.mash} a ${rig.names.kettle}; lavá con ${vol(spargeLeftL)} a ${SPARGE_TEMP_C} °C.`
        : `Recirculá y pasá el mosto de ${rig.names.mash} a ${rig.names.kettle} (sin lavado).`, 'action');
    } else {
      ev(useSparge
        ? `Levantá la bolsa/canasto y lavá con ${vol(sys ? spargeLeftL : wb.spargeWaterL)} a ${SPARGE_TEMP_C} °C.`
        : 'Levantá la bolsa/canasto y dejá escurrir (BIAB sin lavado).', 'action');
    }
    for (const h of hopStates) {
      if (h.hop.use === 'firstwort') {
        h.added = true;
        ev(`Lúpulo de primer mosto: ${h.hop.amountG} g de ${h.hop.name}.`, 'action');
      }
    }
    const lauterMin = sys && !rig.singleVessel
      ? LAUTER_MULTI_RUNOFF_MIN + (useSparge ? LAUTER_MULTI_SPARGE_MIN : 0)
      : LAUTER_DRAIN_MIN + (useSparge ? LAUTER_SPARGE_EXTRA_MIN : 0);
    const startVol = coldVolume;
    const startPts = mashLiquorPoints();
    grainInVessel = 0;
    if (!sys && useSparge) energyJ += (wb.spargeWaterL * CP_WATER * (SPARGE_TEMP_C - (input.startWaterTempC ?? input.ambientC))) / HEATER_EFFICIENCY;
    if (sys && !rig.sparge && useSparge) energyJ += (wb.spargeWaterL * CP_WATER * (SPARGE_TEMP_C - tapC)) / Math.max(0.05, rig.kettle.eff);
    // Infusion water was heated beyond the sparge temperature.
    if (sys && infusedUncountedL > 0) energyJ += (infusedUncountedL * CP_WATER * (INFUSION_TEMP_C - SPARGE_TEMP_C)) / Math.max(0.05, (rig.sparge ?? rig.strike).heat.eff);
    const startT = tempC;
    const nSteps = Math.round(lauterMin / sub);
    for (let i = 1; i <= nSteps; i++) {
      const f = i / nSteps;
      coldVolume = startVol + (coldPreBoil - startVol) * f;
      points = startPts + (ptsMashed * conversionYield() - startPts) * f;
      if (useSparge) tempC += ((startT * startVol + SPARGE_TEMP_C * (coldVolume - startVol)) / coldVolume - tempC) * 0.2;
      step(0, rig.kettleLossOpen);
    }
    coldVolume = coldPreBoil;
    points = ptsMashed * conversionYield();
  } else {
    coldVolume = coldPreBoil;
  }
  const preBoilSg = sg() + ptsUnmashed / coldVolume / 1000;

  // 5) Heat to boil.
  phase = 'heat-boil';
  ev(sys ? `Calentá ${vol(hotVolume())} en ${rig.names.kettle} hasta el hervor.` : `Calentá ${vol(hotVolume())} hasta el hervor.`, 'action');
  {
    const start = t;
    while (tempC < BOIL_POINT_C - 0.05 && t - start < MAX_HEAT_MIN) step(rig.kettle.maxW, rig.kettleLossLid);
    heatingMin += t - start;
    if (tempC < BOIL_POINT_C - 0.05) {
      warnings.push(`No se alcanzó el hervor (máx. ${fmt(tempC)} °C): potencia insuficiente o pérdidas altas.`);
    }
  }
  if (!sys || sys.kettle.boilOffMode === 'fixed') {
    // A measured boil-off must fit the heat balance: evaporation + wall/surface losses at the boil ≤ net power.
    const evapW = (eq.boilOffLPerHour / 3600) * 2.257e6;
    const kettleForLoss: Kettle = sys?.kettle ?? { ...systemFromEquipmentProfileKettle(eq.maxVolumeL) };
    const lossesW = boilOffFromPower(kettleForLoss, input.ambientC).lossesW;
    const netW = rig.boilPowerW * rig.kettle.eff;
    if (netW + 1e-6 < evapW + lossesW) {
      warnings.push(`La evaporación fija (${vol(eq.boilOffLPerHour)}/h) es mayor a lo que permite la potencia: necesita ~${fmt(evapW + lossesW, 0)} W (${fmt(evapW, 0)} W de evaporación + ${fmt(lossesW, 0)} W de pérdidas) y la olla entrega ${fmt(netW, 0)} W al líquido; medila de nuevo.`);
    }
  }

  // 6) Boil.
  phase = 'boil';
  ev(`Hervor: ${input.boilMin} min. Destapá la olla.`, 'info');
  if (ptsUnmashed > 0) {
    points += ptsUnmashed;
    ev(`Agregá ${unmashed.map((f) => `${fmt(f.amountKg, 2)} kg de ${f.name}`).join(', ')}.`, 'action');
  }
  const boilStart = t;
  // boilOffLPerHour is cold-equivalent L/h (same convention as waterBalance).
  const boilColdOffPerMin = plan
    ? (input.boilMin > 0 ? (plan.boilOffL / input.boilMin) * sub : 0)
    : (eq.boilOffLPerHour / 60) * sub;
  const boilReached = tempC >= BOIL_POINT_C - 0.05;
  const announceHops = (elapsed: number) => {
    for (const h of hopStates) {
      if (h.added || h.hop.use !== 'boil') continue;
      const addAt = input.boilMin - Math.min(h.hop.timeMin, input.boilMin);
      if (h.hop.timeMin > 0 && elapsed + 1e-9 >= addAt) {
        h.added = true;
        if (h.hop.timeMin > input.boilMin) warnings.push(`El lúpulo ${h.hop.name} pide ${h.hop.timeMin} min y el hervor dura ${input.boilMin} min.`);
        ev(`Lúpulo: ${h.hop.amountG} g de ${h.hop.name} (${h.hop.timeMin} min).`, 'action');
      }
    }
  };
  announceHops(0);
  while (t - boilStart < input.boilMin - 1e-9) {
    coldVolume -= boilColdOffPerMin;
    if (boilReached) {
      // At a rolling boil the extra power goes into evaporation: temperature stays at the boiling point.
      step(rig.boilPowerW, 0);
      tempC = Math.max(tempC, BOIL_POINT_C - 0.01);
    } else {
      // Boil never reached (weak heater): lid off, the wort just simmers at whatever the heater sustains.
      step(rig.kettle.maxW, rig.kettleLossOpen);
    }
    tempC = Math.min(tempC, BOIL_POINT_C);
    announceHops(t - boilStart);
  }
  coldVolume = coldPostBoil;
  const postBoilHot = hotVolume();
  ev('Fin del hervor: apagá la resistencia.', 'action');

  const coolTapC = Math.max(4, input.ambientC - TAP_BELOW_AMBIENT_C);
  const volScale = Math.max(coldVolume, 1) / 20;
  const ch = sys?.chiller;
  const inline = !!ch && (ch.kind === 'counterflow' || ch.kind === 'plate' || ch.kind === 'glycol-plate');
  /** Lumped kettle chill: Newton cooling toward the coolant inlet with τ = m·c / G. */
  const chillSpec = (): { coolantC: number; tauMin: number } | undefined => {
    if (ch) {
      if (ch.kind === 'none') return undefined;
      // In-line chillers recirculating back to the kettle (whirlpool cooling): G = ε·C_min.
      let g: number;
      if (inline) {
        const cHot = flowCapacityWPerK(inlineMaxWortFlowLPerMin(ch));
        const cCold = flowCapacityWPerK(ch.flowLPerMin);
        g = counterflowEffectiveness(chillerUaWPerK(ch), cHot, cCold) * Math.min(cHot, cCold);
      } else {
        g = immersionConductanceWPerK(ch);
      }
      return g > 0 ? { coolantC: ch.coolantTempC, tauMin: (Math.max(coldVolume, 1) * CP_WATER) / g / 60 } : undefined;
    }
    return input.chillMethod === 'immersion'
      ? { coolantC: coolTapC, tauMin: IMMERSION_TAU_MIN_20L * volScale }
      : input.chillMethod === 'counterflow'
        ? { coolantC: coolTapC, tauMin: COUNTERFLOW_TAU_MIN_20L * volScale }
        : undefined;
  };

  // Flame-out hops (boil hops at 0 min) go in now and isomerize during whirlpool/chill.
  for (const h of hopStates) {
    if (!h.added && h.hop.use === 'boil') {
      h.added = true;
      ev(`Lúpulo al apagar: ${h.hop.amountG} g de ${h.hop.name}.`, 'action');
    }
  }

  // 7) Whirlpool / hop stand.
  const wpHops = hopStates.filter((h) => h.hop.use === 'whirlpool');
  if (wpHops.length > 0) {
    phase = 'whirlpool';
    const requested = Math.min(...wpHops.map((h) => h.hop.whirlpoolTempC ?? DEFAULT_WHIRLPOOL_TEMP_C));
    // Lowest stand temperature reachable in reasonable time: coolant + 2 °C with a chiller; with no-chill the
    // open kettle cools asymptotically (τ ≈ 1.5 h), so ambient + WHIRLPOOL_NOCHILL_MARGIN_C.
    const coolant = chillSpec()?.coolantC;
    const wpFloor = coolant !== undefined ? coolant + 2 : input.ambientC + WHIRLPOOL_NOCHILL_MARGIN_C;
    const wpTarget = Math.max(requested, wpFloor);
    if (requested < wpFloor) {
      warnings.push(`El whirlpool pide ${fmt(requested, 0)} °C pero el mosto no baja de ~${fmt(wpFloor, 0)} °C con este enfriado: los lúpulos se agregan a ${fmt(wpTarget, 0)} °C.`);
    }
    ev(`Whirlpool / hop stand a ~${fmt(wpTarget, 0)} °C.`, 'action');
    const start = t;
    const pending = new Map<HopState, number>(); // hop → minute it was added
    while (t - start < MAX_HEAT_MIN) {
      if (tempC > wpTarget + 1) {
        step(0, rig.kettleLossOpen, wpTarget < 95 ? chillSpec() : undefined);
      } else {
        step(0, rig.kettleLossLid);
      }
      for (const h of wpHops) {
        if (!h.added && tempC <= wpTarget + 1) {
          h.added = true;
          pending.set(h, t);
          ev(`Lúpulo de whirlpool: ${h.hop.amountG} g de ${h.hop.name} (${h.hop.timeMin} min).`, 'action');
        }
      }
      if (wpHops.every((h) => h.added && t - (pending.get(h) ?? t) >= h.hop.timeMin - 1e-9)) break;
    }
  } else if (sys?.kettle.whirlpool) {
    // Whirlpool rest to build the trub cone: the wort stays hot and boil hops keep isomerizing.
    phase = 'whirlpool';
    ev(`Whirlpool: hacé girar el mosto y dejá reposar ${WHIRLPOOL_REST_MIN} min para formar el cono de trub.`, 'action');
    const start = t;
    while (t - start < WHIRLPOOL_REST_MIN - 1e-9) step(0, rig.kettleLossLid);
  }

  // 8) Chill.
  phase = 'chill';
  let transferred = false;
  if (sys && ch && inline) {
    // In-line chiller: the wort leaves the kettle through the exchanger straight into the fermenter. The kettle
    // stays hot (hops keep isomerizing in what is left); the wort flow is throttled to hit the target.
    const target = input.chillTargetC ?? 20;
    const maxFlow = inlineMaxWortFlowLPerMin(ch);
    const exact = inlineFlowForTarget(ch, tempC, target);
    // Coolant at or above the target: no flow reaches it, so run at full flow (the wort leaves near the coolant).
    // A weak chiller with cold coolant crawls at 0.2 L/min to get as close as it can.
    const coolantTooWarm = ch.coolantTempC >= target - 1e-9;
    const flow = exact ?? (coolantTooWarm ? maxFlow : Math.min(maxFlow, 0.2));
    // A chiller that overchills at full wort flow gets its coolant throttled instead.
    const coolantFlow = exact !== null ? inlineCoolantFlowForTarget(ch, tempC, target, flow) : ch.flowLPerMin;
    const chx = { ...ch, flowLPerMin: coolantFlow };
    const label = ch.kind === 'counterflow' ? 'contraflujo' : ch.kind === 'plate' ? 'intercambiador de placas' : 'placas con glicol';
    if (exact === null) {
      warnings.push(coolantTooWarm
        ? `El refrigerante (${fmt(ch.coolantTempC)} °C) no está más frío que el objetivo (${fmt(target)} °C): el ${label} trabaja a caudal máximo y el mosto sale a ~${fmt(inlineOutletC(chx, tempC, flow))} °C; usá agua más fría o glicol.`
        : `Con refrigerante a ${fmt(ch.coolantTempC)} °C el ${label} no baja el mosto a ${fmt(target)} °C: sale a ~${fmt(inlineOutletC(chx, tempC, flow))} °C.`);
    }
    const hint = exact !== null && flow < maxFlow - 1e-6
      ? ' (cerrá la válvula del mosto para no pasarte)'
      : coolantFlow < ch.flowLPerMin - 1e-6 ? ` (regulá el refrigerante a ${fmt(coolantFlow)} L/min para no pasarte)` : '';
    ev(`Enfriá en línea con ${label} hacia el fermentador: ${fmt(flow)} L/min de mosto, sale a ~${fmt(inlineOutletC(chx, tempC, flow))} °C${hint}.`, 'action');
    const start = t;
    const residualL = Math.max(0, coldVolume - batchL);
    const fermIso = hopStates.map(() => 0);
    let fermPts = 0;
    let fermVol = 0;
    let fermT = 0;
    let kettleT = tempC;
    while (coldVolume > residualL + 1e-9 && t - start < MAX_CHILL_MIN) {
      const dtS = sub * 60;
      const dV = Math.min(flow * sub, coldVolume - residualL);
      kettleT -= (rig.kettleLossLid * (kettleT - input.ambientC) * dtS) / (Math.max(coldVolume, 0.5) * sg() * CP_WATER);
      isomerize(kettleT);
      const r = dV / coldVolume;
      hopStates.forEach((h, i) => {
        fermIso[i] += h.isoMg * r;
        h.isoMg *= 1 - r;
      });
      fermPts += points * r;
      points *= 1 - r;
      coldVolume -= dV;
      const outC = inlineOutletC(chx, kettleT, flow);
      fermT = fermVol + dV > 0 ? (fermT * fermVol + outC * dV) / (fermVol + dV) : outC;
      fermVol += dV;
      tempC = outC;
      outTime += sub;
      t = round(t + sub, 6);
      emit();
    }
    chillMin = t - start;
    coldVolume = fermVol;
    points = fermPts;
    hopStates.forEach((h, i) => {
      h.isoMg = fermIso[i];
    });
    tempC = fermT;
    transferred = true;
    phase = 'transfer';
    ev(`En el fermentador: ${vol(batchL)} a ${fmt(fermT)} °C. Oxigená. OG ${sg().toFixed(3)}.`, 'action');
  }
  const spec = chillSpec();
  const target = input.chillTargetC ?? (spec ? 20 : input.ambientC + 3);
  const floor = (spec ? spec.coolantC : input.ambientC) + 0.5;
  const reachable = target > floor;
  if (!reachable && !transferred) warnings.push(`No se puede enfriar a ${fmt(target)} °C con agua a ${fmt(spec ? spec.coolantC : input.ambientC)} °C: se corta a ${fmt(floor + 0.5)} °C.`);
  const stopAt = reachable ? target : floor + 0.5;
  if (!transferred) ev(spec
    ? `Enfriá con ${ch ? `serpentina de inmersión (${fmt(ch.flowLPerMin)} L/min de agua a ${fmt(ch.coolantTempC)} °C)` : input.chillMethod === 'immersion' ? 'serpentina de inmersión' : 'contraflujo/placas'} hasta ${fmt(stopAt)} °C.`
    : `Sin enfriador (no-chill): tapá y dejá enfriar a temperatura ambiente hasta ${fmt(stopAt)} °C.`, 'action');
  if (!transferred) {
    const start = t;
    while (tempC > stopAt && t - start < MAX_CHILL_MIN) step(0, spec ? 0 : LOSS_W_PER_K_NOCHILL, spec);
    chillMin = t - start;
    if (tempC > stopAt) warnings.push(`El enfriado no llegó a ${fmt(stopAt)} °C en 24 h.`);
  }

  // 9) Transfer.
  phase = 'transfer';
  if (!transferred) {
    ev(`Trasvasá ${vol(batchL)} al fermentador y oxigená. OG ${sg().toFixed(3)}.`, 'action');
    // Wort leaves the kettle at constant concentration: scale dissolved extract and iso-α-acids with volume.
    const startVol = coldVolume;
    const n = Math.round(TRANSFER_MIN / sub);
    for (let i = 1; i <= n; i++) {
      const newVol = startVol + (batchL - startVol) * (i / n);
      const ratio = newVol / coldVolume;
      points *= ratio;
      for (const h of hopStates) h.isoMg *= ratio;
      coldVolume = newVol;
      step(0, 0);
    }
  }
  for (const h of input.hops.filter((x) => x.use === 'dryhop')) {
    ev(`Dry hop pendiente en fermentador: ${h.amountG} g de ${h.name} (${h.timeMin} días).`);
  }
  phase = 'done';
  ev('Fin de la cocción. Limpiá el equipo.');
  emit(true);

  const og = round(sg(), 4);
  const mashFermPct = grainKg > 0 && conversion > 0 ? fermentableConverted / conversion : REFERENCE_WORT_FERMENTABILITY_PCT;
  // Blend the mash fermentability with the unmashed items (lactose 0, extract ≈ 65%, sugar 100%), weighted by
  // the extract actually in the kettle (see gravity.wortFermentability).
  const kettleMashedPts = ptsMashed * conversionYield();
  const fermPct = kettleMashedPts + ptsUnmashed > 0
    ? (kettleMashedPts * mashFermPct + ptsUnmashed * wortFermentability(unmashed)) / (kettleMashedPts + ptsUnmashed)
    : mashFermPct;
  return {
    series,
    events,
    summary: {
      totalMin: round(t, 1),
      energyKWh: round(energyJ / 3.6e6, 3),
      og,
      ibu: round(ibu(), 1),
      preBoilL: round(wb.preBoilVolumeL, 2),
      postBoilL: round(postBoilHot, 2),
      intoFermenterL: round(batchL, 2),
      heatingMin: round(heatingMin, 1),
      chillMin: round(chillMin, 1),
      estimatedFermentabilityPct: round(fermPct, 1),
      strikeTempC: round(strikeC, 1),
      strikeWaterL: round(wb.mashWaterL, 2),
      spargeWaterL: round(wb.spargeWaterL, 2),
      preBoilSg: round(preBoilSg, 4),
    },
    warnings,
  };
}
