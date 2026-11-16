import test from 'node:test';
import assert from 'node:assert/strict';
import { VEVOR_SYSTEM, findSystemPreset, planProduction, type BrewSystem } from '../src/system/index.js';

const twoFv: BrewSystem = {
  ...VEVOR_SYSTEM,
  fermenters: [{ ...VEVOR_SYSTEM.fermenters[0], count: 2 }],
};
const base = { system: twoFv, batchVolumeL: 15, brewDayHours: 5, fermentationDays: 14, conditioningDays: 0, packagingHoursPerBatch: 2, weeks: 12 };

test('2 fermenters × 14 days vs brewing twice a week: fermenters are the bottleneck', () => {
  const p = planProduction({ ...base, brewDaysPerWeek: 2 });
  assert.equal(p.bottleneck, 'fermenters');
  assert.ok(p.skippedBrewDays > 0);
  assert.ok(p.warnings.some((w) => /fermentador libre/.test(w)));
  // ≈ 2 × 30.44 / 14.5 ≈ 4.2 batches/month at most (steady state); the simulated rate counts only the batches
  // packaged within the 12 weeks, so the ramp-up (first packaging on day ~14) lowers it.
  assert.ok(Math.abs(p.steadyStateBatchesPerMonth - (2 * 30.44) / 14.5) < 0.01, `${p.steadyStateBatchesPerMonth}`);
  assert.ok(p.batchesPerMonth > 2.5 && p.batchesPerMonth <= p.steadyStateBatchesPerMonth, `${p.batchesPerMonth}`);
  assert.ok(p.batchesFinished < p.batchesBrewed);
  assert.ok(p.fermenterUtilizationPct > 80);
  for (const g of p.schedule) assert.ok(g.endDay >= g.startDay);
  // A fermenter never holds two batches at once.
  for (const fv of ['FV 1', 'FV 2']) {
    const rows = p.schedule.filter((g) => g.resource === fv && g.kind === 'ferment').sort((a, b) => a.startDay - b.startDay);
    for (let i = 1; i < rows.length; i++) assert.ok(rows[i].startDay >= rows[i - 1].endDay - 1e-9, `${fv} overlap`);
  }
});

test('weekly brewing with 4 fermenters: the brewhouse is the bottleneck', () => {
  const p = planProduction({ ...base, system: { ...twoFv, fermenters: [{ ...twoFv.fermenters[0], count: 4 }] }, brewDaysPerWeek: 1 });
  assert.equal(p.bottleneck, 'brewhouse');
  assert.equal(p.skippedBrewDays, 0);
  assert.equal(p.batchesBrewed, 12);
  assert.ok(Math.abs(p.steadyStateBatchesPerMonth - 30.44 / 7) < 0.01);
  // Simulated rate: batches packaged within the horizon (the last two are still fermenting at week 12).
  const months = p.horizonDays / 30.44;
  assert.equal(p.batchesFinished, 10);
  assert.ok(Math.abs(p.batchesPerMonth - 10 / months) < 0.01);
  assert.ok(Math.abs(p.litersPerMonth - (10 / months) * 15) < 0.2);
});

test('slow packaging line becomes the bottleneck', () => {
  const p = planProduction({ ...base, system: { ...twoFv, fermenters: [{ ...twoFv.fermenters[0], count: 10 }] }, brewDaysPerWeek: 5, packagingHoursPerBatch: 16, fermentationDays: 7 });
  assert.equal(p.bottleneck, 'packaging');
});

test('SolarPunk plant: bright tank, cans at 300/h, Gantt rows', () => {
  const plant = findSystemPreset('solarpunk-plant')!;
  const p = planProduction({ system: plant, batchVolumeL: 100, brewDayHours: 8, fermentationDays: 10, conditioningDays: 7, brewDaysPerWeek: 2, weeks: 8 });
  assert.ok(p.resources.includes('BBT 1'));
  assert.ok(p.schedule.some((g) => g.resource === 'BBT 1' && g.kind === 'condition'));
  // 97 L / (300 × 0.473 L/h) + 1 h setup.
  assert.ok(Math.abs(p.packagingHoursPerBatch - (97 / (300 * 0.473) + 1)) < 0.01);
  assert.equal(p.bottleneck, 'bright-tanks');
  assert.ok(p.capacities.find((c) => c.resource === 'packaging')!.batchesPerMonth > 50);
});
