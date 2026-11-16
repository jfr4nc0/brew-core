import test from 'node:test';
import assert from 'node:assert/strict';
import { EQUIPMENT_PROFILES, waterBalance } from '../src/index.js';
import {
  BREW_SYSTEM_PRESETS,
  VEVOR_SYSTEM,
  boilOffFromPower,
  equipmentProfileFromSystem,
  findSystemPreset,
  grainKgPerLiter,
  heatUpMinutes,
  maxBatchVolumeL,
  planVolumes,
  systemFromEquipmentProfile,
  type BrewSystem,
} from '../src/system/index.js';

const near = (a: number, b: number, tol: number, msg?: string) => assert.ok(Math.abs(a - b) <= tol, `${msg ?? ''} ${a} vs ${b} (±${tol})`);

test('profile → system → profile round-trip is lossless for every EQUIPMENT_PROFILE', () => {
  for (const p of EQUIPMENT_PROFILES) {
    const back = equipmentProfileFromSystem(systemFromEquipmentProfile(p));
    assert.deepEqual(back, p, p.id);
    const args = { grainKg: 4, batchVolumeL: 15, boilMin: 60, method: 'sparge' as const, hopsG: 50 };
    assert.deepEqual(waterBalance({ ...args, equipment: back }), waterBalance({ ...args, equipment: p }));
  }
});

test('VEVOR preset matches the current VEVOR equipment profile numbers', () => {
  const profile = EQUIPMENT_PROFILES.find((e) => e.id === 'vevor-hjeb-35a')!;
  const fromSystem = equipmentProfileFromSystem(VEVOR_SYSTEM);
  for (const k of ['maxVolumeL', 'mashTunDeadspaceL', 'kettleDeadspaceL', 'boilOffLPerHour', 'grainAbsorptionLPerKg', 'trubLossL', 'fermenterLossL', 'heaterW', 'maxGrainKg', 'coolingShrinkagePct', 'hopAbsorptionLPer100g'] as const) {
    assert.equal(fromSystem[k], profile[k], k);
  }
  assert.equal(fromSystem.mashTunVolumeL, undefined);
  assert.equal(VEVOR_SYSTEM.fermenters[0].count, 2);
  assert.equal(VEVOR_SYSTEM.fermenters[0].tempControl, 'none');
});

test('all presets are unverified, well-formed and plan a nominal batch', () => {
  assert.ok(BREW_SYSTEM_PRESETS.length >= 7);
  const ids = new Set(BREW_SYSTEM_PRESETS.map((s) => s.id));
  assert.equal(ids.size, BREW_SYSTEM_PRESETS.length);
  for (const s of BREW_SYSTEM_PRESETS) {
    assert.equal(s.verified, false, s.id);
    const v = maxBatchVolumeL({ system: s, grainKgPerL: grainKgPerLiter(1.05, 0.7), boilMin: 60, method: s.hlt ? 'sparge' : 'biab-full' });
    assert.ok(v > 5 && v < s.kettle.volumeL, `${s.id} max batch ${v}`);
  }
  const plant = findSystemPreset('solarpunk-plant')!;
  assert.equal(plant.mashTun.volumeL, 100);
  assert.equal(plant.kettle.volumeL, 120);
  assert.equal(plant.fermenters[0].count, 4);
  assert.equal(plant.fermenters[0].volumeL, 150);
  assert.equal(plant.packaging.brightTanks?.volumeL, 200);
});

test('boil-off from power: 1500 W lid off ≈ 1.5–2.5 L/h, partial lid less, weak gas warns', () => {
  const kettle = { ...VEVOR_SYSTEM.kettle, boilOffMode: 'from-power' as const };
  const off = boilOffFromPower(kettle, 20);
  assert.ok(off.lPerHour >= 1.5 && off.lPerHour <= 2.5, `lid off ${off.lPerHour}`);
  assert.ok(off.canBoil);
  const partial = boilOffFromPower({ ...kettle, lid: 'partial' }, 20);
  assert.ok(partial.lPerHour < off.lPerHour * 0.7);
  const weak = boilOffFromPower({ ...kettle, heat: { kind: 'gas', powerW: 400, efficiency: 0.4 } }, 20);
  assert.equal(weak.canBoil, false);
  assert.equal(weak.lPerHour, 0);
  assert.ok(weak.warnings.some((w) => /no llega a hervir/.test(w)));
  // More power evaporates more; the profile conversion uses the heat balance.
  const s: BrewSystem = { ...VEVOR_SYSTEM, kettle: { ...kettle, heat: { ...kettle.heat, powerW: 3000 } } };
  assert.ok(equipmentProfileFromSystem(s).boilOffLPerHour > off.lPerHour * 1.8);
});

test('heat-up time: gas 3.5 kW (η 0.4) is much slower than electric 3.5 kW', () => {
  const gas = findSystemPreset('biab-gas-40')!.kettle;
  const el = findSystemPreset('biab-electric-50')!.kettle;
  const tGas = heatUpMinutes(gas, 25, 20, 100);
  const tEl = heatUpMinutes(el, 25, 20, 100);
  assert.ok(tGas > tEl * 2, `${tGas} vs ${tEl}`);
  assert.ok(tEl > 35 && tEl < 50, `electric ${tEl}`);
  assert.equal(heatUpMinutes({ heat: { kind: 'none', powerW: 0, efficiency: 0 }, lossWPerK: 1 }, 10, 20, 70), Infinity);
});

test('planVolumes without overrides reproduces waterBalance', () => {
  const args = { grainKg: 3, batchVolumeL: 12, boilMin: 60, method: 'biab-full' as const, hopsG: 40 };
  const plan = planVolumes({ ...args, system: VEVOR_SYSTEM });
  const wb = waterBalance({ ...args, equipment: equipmentProfileFromSystem(VEVOR_SYSTEM) });
  near(plan.totalWaterL, wb.totalWaterL, 1e-9);
  near(plan.preBoilColdL, wb.preBoilColdL, 1e-9);
  near(plan.postBoilColdL, wb.postBoilColdL, 1e-9);
  near(plan.preBoilVolumeL, wb.preBoilVolumeL, 1e-9);
  assert.equal(plan.intoFermenterL, 12);
  near(plan.packagedL, 11.5, 1e-9);
  assert.ok(plan.stages.every((s) => !s.overridden && Math.abs(s.coldL - s.autoL) < 1e-9));
  assert.ok(plan.capacity.every((c) => !c.overflow));
});

test('overrides propagate up and down the chain', () => {
  const sys = findSystemPreset('three-vessel-50-gas')!;
  const base = { system: sys, grainKg: 5, batchVolumeL: 22, boilMin: 60, method: 'sparge' as const };
  const auto = planVolumes(base);

  // Fixed pre-boil → more sparge, everything downstream follows.
  const pre = planVolumes({ ...base, overrides: { preBoilL: auto.preBoilColdL + 3 } });
  near(pre.spargeWaterL, auto.spargeWaterL + 3, 1e-9, 'sparge');
  near(pre.mashWaterL, auto.mashWaterL, 1e-9, 'mash');
  near(pre.intoFermenterL, auto.intoFermenterL + 3, 1e-9, 'into');
  assert.ok(pre.stages.find((s) => s.id === 'preBoil')!.overridden);

  // Fixed volume into the fermenter → upstream recomputed.
  const into = planVolumes({ ...base, overrides: { intoFermenterL: 25 } });
  near(into.preBoilColdL, auto.preBoilColdL + 3, 1e-9, 'pre from into');
  near(into.packagedL, 25 - sys.packaging.lossL, 1e-9);

  // Fixed packaged volume → into = packaged + packaging loss.
  const pk = planVolumes({ ...base, overrides: { packagedL: 20 } });
  near(pk.intoFermenterL, 20 + sys.packaging.lossL, 1e-9);

  // Pre and post fixed → implied boil-off with an info warning.
  const both = planVolumes({ ...base, overrides: { preBoilL: 32, postBoilL: 28 } });
  near(both.boilOffLPerHour, 4, 1e-9);
  assert.ok(both.warnings.some((w) => /evaporación implícita/.test(w)));

  // Mash water fixed → sparge is the rest; mash ratio follows.
  const mash = planVolumes({ ...base, overrides: { mashWaterL: 20 } });
  near(mash.mashWaterL + mash.spargeWaterL, auto.totalWaterL, 1e-9);
  near(mash.mashRatioLPerKg, (20 - sys.mashTun.deadspaceL) / 5, 1e-9);

  // Inconsistent downstream pin → warning.
  const bad = planVolumes({ ...base, overrides: { postBoilL: 20, intoFermenterL: 25 } });
  assert.ok(bad.warnings.some((w) => /no cierra/.test(w)));
});

test('capacity checks: kettle foam headroom, mash tun, fermenter split and overflow', () => {
  const vevor = planVolumes({ system: VEVOR_SYSTEM, grainKg: 4, batchVolumeL: 12, boilMin: 60, method: 'biab-full', overrides: { preBoilL: 27 } });
  const kettle = vevor.capacity.find((c) => c.vesselId === 'kettle')!;
  near(kettle.requiredL, (27 / 0.96) * 1.1, 1e-9);
  assert.ok(kettle.overflow);
  assert.ok(vevor.warnings.some((w) => /rebalse/.test(w)));

  const split = planVolumes({ system: VEVOR_SYSTEM, grainKg: 4, batchVolumeL: 18, boilMin: 60, method: 'biab-full' });
  assert.equal(split.fermentersNeeded, 2);
  assert.ok(split.warnings.some((w) => /dividilo en 2/.test(w)));
  assert.ok(!split.capacity.find((c) => c.vesselId === 'fermenter')!.overflow);

  const tooBig = planVolumes({ system: VEVOR_SYSTEM, grainKg: 4, batchVolumeL: 40, boilMin: 60, method: 'biab-full' });
  assert.ok(tooBig.capacity.find((c) => c.vesselId === 'fermenter')!.overflow);
  assert.ok(tooBig.capacity.find((c) => c.vesselId === 'mash')!.overflow);
});
