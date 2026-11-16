/**
 * Defensive guard for systems that come from outside the type system (JSON files, localStorage, API callers):
 * unknown enum values and non-finite or negative numbers are replaced by safe defaults, with a warning each,
 * so the simulators never produce NaN. A valid system comes back unchanged (same object, no warnings).
 */
import type { BrewSystem, ChillerKind, FermenterTempControl, HeatSourceKind, Kettle, MashTun, PackagingLine, ProductionScale, SystemType, Vessel } from './types.js';

export const SYSTEM_TYPES: readonly SystemType[] = ['all-in-one', 'biab', 'two-vessel', 'three-vessel', 'herms', 'rims', 'extract-stovetop', 'plant'];
export const HEAT_SOURCE_KINDS: readonly HeatSourceKind[] = ['electric', 'gas', 'induction', 'steam', 'thermal-oil', 'none'];
export const PRODUCTION_SCALES: readonly ProductionScale[] = ['homebrew', 'chica', 'mediana', 'grande', 'industrial'];
export const LID_POSITIONS: readonly Vessel['lid'][] = ['on', 'off', 'partial'];
export const BOIL_OFF_MODES: readonly Kettle['boilOffMode'][] = ['fixed', 'from-power'];
export const CHILLER_KINDS: readonly ChillerKind[] = ['none', 'immersion', 'counterflow', 'plate', 'glycol-plate'];
export const TEMP_CONTROLS: readonly FermenterTempControl[] = ['none', 'swamp', 'fridge', 'chamber-heat-cool', 'glycol-jacket'];
export const PACKAGING_KINDS: readonly PackagingLine['kind'][] = ['bottles', 'kegs', 'cans', 'mixed'];
export const RECIRCULATIONS: readonly NonNullable<MashTun['recirculation']>[] = ['none', 'rims', 'herms', 'pump'];

export interface SanitizedSystem {
  system: BrewSystem;
  warnings: string[];
}

/** Returns a system safe to simulate; `warnings` lists every replaced value (Spanish). Pure. */
export function sanitizeSystem(sys: BrewSystem): SanitizedSystem {
  const warnings: string[] = [];
  let changed = false;
  const bad = (path: string, value: unknown, used: unknown) => {
    changed = true;
    warnings.push(`Dato inválido en el equipo: ${path} = ${JSON.stringify(value) ?? String(value)}; se usa ${JSON.stringify(used)}.`);
  };
  const oneOf = <T extends string>(path: string, value: T, allowed: readonly T[], fallback: T): T => {
    if (allowed.includes(value)) return value;
    bad(path, value, fallback);
    return fallback;
  };
  /** Finite number in [min, max]; non-finite → fallback, out of range → clamped. */
  const num = (path: string, value: number, fallback: number, min = 0, max = Infinity): number => {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      bad(path, value, fallback);
      return fallback;
    }
    if (value < min || value > max) {
      const used = Math.min(max, Math.max(min, value));
      bad(path, value, used);
      return used;
    }
    return value;
  };
  const int = (path: string, value: number, fallback: number): number => {
    const n = num(path, value, fallback);
    if (Number.isInteger(n)) return n;
    bad(path, value, Math.round(n));
    return Math.round(n);
  };
  const optNum = (path: string, value: number | undefined, min = 0, max = Infinity): number | undefined => {
    if (value === undefined) return undefined;
    if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
      bad(path, value, 'valor típico');
      return undefined;
    }
    return value;
  };
  const vessel = <V extends Vessel>(path: string, v: V): V => {
    const heatKind = oneOf(`${path}.heat.kind`, v.heat?.kind, HEAT_SOURCE_KINDS, 'none');
    const out: V = {
      ...v,
      volumeL: num(`${path}.volumeL`, v.volumeL, 30, 0.1),
      deadspaceL: num(`${path}.deadspaceL`, v.deadspaceL, 0),
      heat: {
        kind: heatKind,
        powerW: num(`${path}.heat.powerW`, v.heat?.powerW, 0),
        efficiency: num(`${path}.heat.efficiency`, v.heat?.efficiency, heatKind === 'gas' ? 0.4 : 0.9, 0, 1),
      },
      lossWPerK: num(`${path}.lossWPerK`, v.lossWPerK, 3),
      lid: oneOf(`${path}.lid`, v.lid, LID_POSITIONS, 'on'),
    };
    const d = optNum(`${path}.diameterCm`, v.diameterCm, 1e-3);
    if (d === undefined) delete out.diameterCm;
    return out;
  };

  const mt = vessel('macerador', sys.mashTun);
  mt.grainAbsorptionLPerKg = num('macerador.grainAbsorptionLPerKg', sys.mashTun.grainAbsorptionLPerKg, 0.9);
  mt.maxGrainKg = num('macerador.maxGrainKg', sys.mashTun.maxGrainKg, 10);
  if (sys.mashTun.recirculation !== undefined) mt.recirculation = oneOf('macerador.recirculation', sys.mashTun.recirculation, RECIRCULATIONS, 'none');

  const k = vessel('olla', sys.kettle);
  k.boilOffMode = oneOf('olla.boilOffMode', sys.kettle.boilOffMode, BOIL_OFF_MODES, 'from-power');
  k.trubLossL = num('olla.trubLossL', sys.kettle.trubLossL, 1);
  k.hopAbsorptionLPer100g = num('olla.hopAbsorptionLPer100g', sys.kettle.hopAbsorptionLPer100g, 0.7);
  const bo = optNum('olla.boilOffLPerHour', sys.kettle.boilOffLPerHour);
  if (bo === undefined) delete k.boilOffLPerHour;
  else k.boilOffLPerHour = bo;
  if (k.boilOffMode === 'fixed' && k.boilOffLPerHour === undefined) {
    k.boilOffMode = 'from-power';
    bad('olla.boilOffLPerHour', sys.kettle.boilOffLPerHour, 'evaporación calculada por potencia');
  }
  const pct = optNum('olla.boilPowerPct', sys.kettle.boilPowerPct, 1, 100);
  if (pct === undefined) delete k.boilPowerPct;
  else k.boilPowerPct = pct;

  const chKind = oneOf('enfriador.kind', sys.chiller?.kind, CHILLER_KINDS, 'immersion');
  const ch = {
    ...sys.chiller,
    kind: chKind,
    coolantTempC: num('enfriador.coolantTempC', sys.chiller?.coolantTempC, 16, -10, 100),
    flowLPerMin: num('enfriador.flowLPerMin', sys.chiller?.flowLPerMin, 8),
  };
  const ua = optNum('enfriador.uaWPerK', sys.chiller?.uaWPerK);
  if (ua === undefined) delete ch.uaWPerK;
  else ch.uaWPerK = ua;
  const wf = optNum('enfriador.wortFlowLPerMin', sys.chiller?.wortFlowLPerMin);
  if (wf === undefined) delete ch.wortFlowLPerMin;
  else ch.wortFlowLPerMin = wf;

  const fermenters = (Array.isArray(sys.fermenters) ? sys.fermenters : []).map((f, i) => ({
    ...f,
    volumeL: num(`fermentador ${i + 1}.volumeL`, f.volumeL, 20, 0.1),
    headspacePct: num(`fermentador ${i + 1}.headspacePct`, f.headspacePct, 20, 0, 95),
    count: int(`fermentador ${i + 1}.count`, f.count, 1),
    tempControl: oneOf(`fermentador ${i + 1}.tempControl`, f.tempControl, TEMP_CONTROLS, 'none'),
    coolingW: num(`fermentador ${i + 1}.coolingW`, f.coolingW, 0),
    heatingW: num(`fermentador ${i + 1}.heatingW`, f.heatingW, 0),
    lossWPerK: num(`fermentador ${i + 1}.lossWPerK`, f.lossWPerK, 2.5),
  }));

  const pk: PackagingLine = {
    ...sys.packaging,
    kind: oneOf('envasado.kind', sys.packaging?.kind, PACKAGING_KINDS, 'bottles'),
    lossL: num('envasado.lossL', sys.packaging?.lossL, 0.5),
  };
  const rate = optNum('envasado.ratePerHour', sys.packaging?.ratePerHour);
  if (rate === undefined) delete pk.ratePerHour;
  else pk.ratePerHour = rate;
  const unit = optNum('envasado.unitVolumeL', sys.packaging?.unitVolumeL, 1e-3);
  if (unit === undefined) delete pk.unitVolumeL;
  else pk.unitVolumeL = unit;
  const bt = sys.packaging?.brightTanks;
  if (bt !== undefined) {
    pk.brightTanks = { volumeL: num('envasado.brightTanks.volumeL', bt.volumeL, 0), count: int('envasado.brightTanks.count', bt.count, 0) };
  }

  const out: BrewSystem = {
    ...sys,
    type: oneOf('tipo', sys.type, SYSTEM_TYPES, 'biab'),
    mashTun: mt,
    kettle: k,
    chiller: ch,
    fermenters,
    packaging: pk,
    transferLossL: num('transferLossL', sys.transferLossL, 0),
  };
  const shrink = optNum('coolingShrinkagePct', sys.coolingShrinkagePct, 0, 20);
  if (shrink === undefined) delete out.coolingShrinkagePct;
  else out.coolingShrinkagePct = shrink;
  if (sys.hlt) out.hlt = vessel('HLT', sys.hlt);
  if (sys.production !== undefined) {
    const p = sys.production;
    out.production = {
      scale: oneOf('producción.scale', p?.scale, PRODUCTION_SCALES, 'homebrew'),
      brewsPerDay: int('producción.brewsPerDay', p?.brewsPerDay, 1),
      brewsPerTank: int('producción.brewsPerTank', p?.brewsPerTank, 1),
      brewHours: num('producción.brewHours', p?.brewHours, 6, 0.1, 24),
      cipHours: num('producción.cipHours', p?.cipHours, 0, 0, 24),
      brewDaysPerWeek: int('producción.brewDaysPerWeek', p?.brewDaysPerWeek, 1),
    };
    const bl = optNum('producción.batchL', p?.batchL, 1e-3);
    if (bl !== undefined) out.production.batchL = bl;
    const ph = optNum('producción.packagingHoursPerDay', p?.packagingHoursPerDay, 0.1, 24);
    if (ph !== undefined) out.production.packagingHoursPerDay = ph;
    const pd = optNum('producción.packagingDaysPerWeek', p?.packagingDaysPerWeek, 1, 7);
    if (pd !== undefined) out.production.packagingDaysPerWeek = Math.round(pd);
    if (out.production.brewsPerDay < 1) bad('producción.brewsPerDay', p.brewsPerDay, (out.production.brewsPerDay = 1));
    if (out.production.brewsPerTank < 1) bad('producción.brewsPerTank', p.brewsPerTank, (out.production.brewsPerTank = 1));
    if (out.production.brewDaysPerWeek > 7) bad('producción.brewDaysPerWeek', p.brewDaysPerWeek, (out.production.brewDaysPerWeek = 7));
  }
  if (!Array.isArray(sys.fermenters)) bad('fermentadores', sys.fermenters, []);
  return changed ? { system: out, warnings } : { system: sys, warnings: [] };
}
