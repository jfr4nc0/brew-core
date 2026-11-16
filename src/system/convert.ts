/**
 * Conversion between the simple {@link EquipmentProfile} (one heater, aggregated losses) and the full
 * {@link BrewSystem}, so `waterBalance` and the legacy code keep working with configurable systems.
 */
import type { EquipmentProfile } from '../volumes.js';
import { kettleBoilOffLPerHour } from './physics.js';
import type { BrewSystem, SystemType } from './types.js';

/** Lid-on heat loss of the legacy single-vessel model, W/K (simulation LOSS_W_PER_K_LID). */
const LEGACY_LOSS_W_PER_K = 1.5;
/** Diameter that gives the legacy lid-off loss (12 W/K) with OPEN_SURFACE_W_PER_M2K, cm. */
const LEGACY_DIAMETER_CM = 33.7;
/** Tap water ≈ ambient (20 °C) − 4 °C, as the legacy simulator assumes. */
const LEGACY_COOLANT_C = 16;

/**
 * Builds a system that behaves like the legacy simulator for that profile: one electric heater (η 0.98)
 * that heats mash and kettle, legacy heat-loss constants, immersion chiller and one fermenter.
 */
export function systemFromEquipmentProfile(p: EquipmentProfile): BrewSystem {
  const multi = p.mashTunVolumeL !== undefined || p.mashTunDeadspaceL > 0;
  const type: SystemType = multi ? 'three-vessel' : /all-in-one|todo.en.uno/i.test(p.name) ? 'all-in-one' : 'biab';
  const heat = { kind: 'electric' as const, powerW: p.heaterW, efficiency: 0.98 };
  const system: BrewSystem = {
    id: p.id,
    name: p.name,
    type,
    mashTun: {
      id: 'mash',
      name: multi ? 'Macerador' : 'Olla (macerado)',
      volumeL: p.mashTunVolumeL ?? p.maxVolumeL,
      deadspaceL: p.mashTunDeadspaceL,
      heat: { ...heat },
      lossWPerK: LEGACY_LOSS_W_PER_K,
      lid: 'on',
      diameterCm: LEGACY_DIAMETER_CM,
      recirculation: 'none',
      grainAbsorptionLPerKg: p.grainAbsorptionLPerKg,
      maxGrainKg: p.maxGrainKg,
    },
    kettle: {
      id: 'kettle',
      name: 'Olla de hervor',
      volumeL: p.maxVolumeL,
      deadspaceL: p.kettleDeadspaceL,
      heat: { ...heat },
      lossWPerK: LEGACY_LOSS_W_PER_K,
      lid: 'off',
      diameterCm: LEGACY_DIAMETER_CM,
      boilOffMode: 'fixed',
      boilOffLPerHour: p.boilOffLPerHour,
      trubLossL: p.trubLossL,
      hopAbsorptionLPer100g: p.hopAbsorptionLPer100g ?? 0,
    },
    chiller: { kind: 'immersion', coolantTempC: LEGACY_COOLANT_C, flowLPerMin: 8 },
    fermenters: [
      { name: 'Fermentador', volumeL: p.maxVolumeL, headspacePct: 20, count: 1, tempControl: 'none', coolingW: 0, heatingW: 0, lossWPerK: 2.5 },
    ],
    packaging: { kind: 'bottles', lossL: p.fermenterLossL },
    transferLossL: 0,
    verified: p.verified ?? false,
  };
  if (p.coolingShrinkagePct !== undefined) system.coolingShrinkagePct = p.coolingShrinkagePct;
  if (p.notes !== undefined) system.notes = p.notes;
  return system;
}

/**
 * Collapses a system into the aggregated profile used by `waterBalance`: kettle volume and power, kettle
 * deadspace + transfer loss, packaging loss as fermenter loss, boil-off measured or from power at `ambientC`.
 */
export function equipmentProfileFromSystem(s: BrewSystem, opts: { ambientC?: number } = {}): EquipmentProfile {
  const p: EquipmentProfile = {
    id: s.id,
    name: s.name,
    maxVolumeL: s.kettle.volumeL,
    mashTunDeadspaceL: s.mashTun.deadspaceL,
    kettleDeadspaceL: s.kettle.deadspaceL + s.transferLossL,
    boilOffLPerHour: kettleBoilOffLPerHour(s.kettle, opts.ambientC ?? 20),
    grainAbsorptionLPerKg: s.mashTun.grainAbsorptionLPerKg,
    trubLossL: s.kettle.trubLossL,
    fermenterLossL: s.packaging.lossL,
    heaterW: s.kettle.heat.powerW,
    maxGrainKg: s.mashTun.maxGrainKg,
    hopAbsorptionLPer100g: s.kettle.hopAbsorptionLPer100g,
    verified: s.verified,
  };
  if (s.mashTun.volumeL !== s.kettle.volumeL) p.mashTunVolumeL = s.mashTun.volumeL;
  if (s.coolingShrinkagePct !== undefined) p.coolingShrinkagePct = s.coolingShrinkagePct;
  if (s.notes !== undefined) p.notes = s.notes;
  return p;
}

/** true when mash and boil happen in the same vessel (all-in-one, BIAB, extract on the stove). */
export function isSingleVessel(s: Pick<BrewSystem, 'type'>): boolean {
  return s.type === 'all-in-one' || s.type === 'biab' || s.type === 'extract-stovetop';
}
