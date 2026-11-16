import test from 'node:test';
import assert from 'node:assert/strict';
import {
  EQUIPMENT_PROFILES, FERMENTABLES, SALTS, STYLES, WATER_PROFILES, HOPS, YEASTS,
  abvAlternate, abvSimple, acidAddition, applyAdditions, apparentAttenuation, brixToSg, buGuRatio, checkRecipeAgainstStyle,
  decoctionVolume, dryPackCells, ebcToSrm, estimateColorEbc, estimateFg, estimateMashPh, estimateOg, findStyle,
  hopstandTemperatureFactor, hydrometerTempCorrection, ibuRager, ibuTinseth, infusionStep, ionBalance, kegPressure,
  liquidViability, mashSteps, mcu, packsNeeded, pitchRate, platoToSg, primingSugar, realAttenuation, refractometerFg,
  requiredGrainForOg, residualAlkalinity, residualCo2, restTempFromStrike, saltContribution, sgToPlato, so4ClRatio,
  srmMorey, srmToEbc, srmToHex, starterGrowth, strikeTemp, totalIbu, waterBalance,
  type Fermentable, type Hop,
} from '../src/index.js';

const near = (actual: number, expected: number, tol: number, msg?: string) =>
  assert.ok(Math.abs(actual - expected) <= tol, `${msg ?? ''} expected ${expected} ±${tol}, got ${actual}`);

const fermentable = (id: string, amountKg: number): Fermentable => {
  const t = FERMENTABLES.find((f) => f.id === id);
  assert.ok(t, `missing fermentable ${id}`);
  return { ...t, amountKg };
};
const equipment = (id: string) => {
  const e = EQUIPMENT_PROFILES.find((p) => p.id === id);
  assert.ok(e);
  return e;
};

test('units: Plato/SG, Brix, hydrometer and Terrill', () => {
  near(sgToPlato(1.04), 10.0, 0.05);
  near(platoToSg(12), 1.0484, 0.0005);
  near(platoToSg(sgToPlato(1.065)), 1.065, 0.0003);
  near(brixToSg(10.4), 1.04, 0.0005); // 10.4 Brix / 1.04 WCF = 10 °P
  near(hydrometerTempCorrection(1.05, 20, 20), 1.05, 1e-9);
  assert.ok(hydrometerTempCorrection(1.05, 35, 20) > 1.053); // warm sample reads low
  near(refractometerFg(12, 6.5), 1.013, 0.002);
});

test('gravity: ABV, attenuation and OG estimate', () => {
  near(abvSimple(1.05, 1.01), 5.25, 1e-9);
  near(abvAlternate(1.05, 1.01), 5.34, 0.05);
  near(apparentAttenuation(1.05, 1.01), 0.8, 1e-9);
  near(realAttenuation(1.05, 1.01), 0.65, 0.01);
  near(estimateFg(1.05, 0.8), 1.01, 1e-9);
  // 4 kg pale (37 ppg) in 20 L at 72%: 4·37·8.3454·0.72/20 = 44.5 points
  near(estimateOg([fermentable('pale-ale', 4)], 20, 0.72), 1.0445, 0.0005);
  // sugars ignore efficiency
  near(estimateOg([fermentable('sucrose', 1)], 20, 0.5), 1 + (46 * 8.3454) / 20 / 1000, 1e-6);
});

test('gravity: inverse grist reproduces target OG', () => {
  const grist = [
    { fermentable: fermentable('pale-ale', 0), percent: 88 },
    { fermentable: fermentable('crystal-20', 0), percent: 8 },
    { fermentable: fermentable('carapils', 0), percent: 4 },
  ];
  const kg = requiredGrainForOg(1.052, 20, 0.72, grist);
  const total = kg.reduce((s, k) => s + k.amountKg, 0);
  near(total, 4.72, 0.05);
  const og = estimateOg(kg.map((k, i) => ({ ...grist[i].fermentable, amountKg: k.amountKg })), 20, 0.72);
  near(og, 1.052, 1e-6);
});

test('inconsistency detection: knowledge/02-recetas.md APA (12.5 kg → OG 1.052 in 20 L) is far too much grain', () => {
  const og = estimateOg([fermentable('pale-ale', 11), fermentable('crystal-20', 1), fermentable('carapils', 0.5)], 20, 0.72);
  assert.ok(og > 1.12, `12.5 kg in 20 L should give OG > 1.120, got ${og}`);
  assert.ok(Math.abs(og - 1.052) > 0.05);
});

test('bitterness: Tinseth, Rager, hop stand', () => {
  const hop: Hop = { name: 'Cascade', alphaPct: 6.4, amountG: 28, timeMin: 60, use: 'boil', form: 'pellet' };
  // Hand calc: mg/L α = 0.064·28000/19 = 94.3; U = 1.65·0.000125^0.05 · (1−e^−2.4)/4.15 = 0.2307 → 21.8 IBU
  near(ibuTinseth([hop], 1.05, 19), 21.8, 0.3);
  near(ibuTinseth([hop], 1.05, 19, { pelletFactor: 1.1 }), 23.9, 0.3);
  near(ibuRager([hop], 1.05, 19), 29.1, 0.3);
  assert.equal(totalIbu([{ ...hop, use: 'dryhop' }], 1.05, 19), 0);
  near(hopstandTemperatureFactor(100), 1, 1e-9);
  near(hopstandTemperatureFactor(80), 0.165, 0.01);
  const wp = totalIbu([{ ...hop, use: 'whirlpool', timeMin: 20, whirlpoolTempC: 80 }], 1.05, 19);
  const boil20 = totalIbu([{ ...hop, timeMin: 20 }], 1.05, 19);
  near(wp / boil20, hopstandTemperatureFactor(80), 1e-9);
  near(buGuRatio(40, 1.05), 0.8, 1e-9);
});

test('color: Morey, conversions and swatch', () => {
  near(srmMorey(10), 7.24, 0.02);
  near(srmToEbc(10), 19.7, 1e-9);
  near(ebcToSrm(19.7), 10, 1e-9);
  // 5 lb of 10 °L in 5 gal → MCU 10
  const tenL = srmToEbc(1.3546 * 10 - 0.76);
  near(mcu([{ amountKg: 5 * 0.45359237, colorEbc: tenL }], 5 * 3.785411784), 10, 1e-6);
  const ebc = estimateColorEbc([fermentable('pilsner', 4.5), fermentable('crystal-40', 0.3)], 20);
  assert.ok(ebc > 8 && ebc < 20, `got ${ebc}`);
  assert.match(srmToHex(5), /^#[0-9A-F]{6}$/);
  assert.equal(srmToHex(0), srmToHex(1));
  assert.equal(srmToHex(99), srmToHex(40));
});

test('mash: Palmer strike temperature reference reproduction', () => {
  // Example: 4.8 kg grist, 3.0 L/kg → 14.4 L strike water, absorption 0.8 L/kg → 3.84 L.
  near(4.8 * 3.0, 14.4, 1e-9);
  near(4.8 * 0.8, 3.84, 1e-9);
  // Correct metric Palmer: (0.41/3.0)·(63 − 20) + 63 = 68.9 °C for the 63 °C rest.
  near(strikeTemp(3.0, 20, 63), 68.88, 0.01);
  // The sheet's 75.2 °C would land the mash at ~68.6 °C, not 63 °C …
  near(restTempFromStrike(3.0, 20, 75.2), 68.56, 0.02);
  // … and it is reproduced by applying the metric constant 0.41 to the ratio in qt/lb (3.0 L/kg = 1.44 qt/lb): unit mix-up.
  near((0.41 / 1.44) * (63 - 20) + 63, 75.2, 0.05);
});

test('mash: infusion, steps and decoction', () => {
  // raise 5 kg + 15 L from 63 to 72 °C with 95 °C water: 9·(2.05+15)/23 = 6.67 L
  near(infusionStep(5, 15, 63, 72, 95), 6.67, 0.01);
  const plan = mashSteps({ grainKg: 4.8, initialRatioLPerKg: 3, grainTempC: 20, method: 'infusion', steps: [{ tempC: 63, durationMin: 40 }, { tempC: 68, durationMin: 20 }] });
  assert.equal(plan[0].action, 'strike');
  near(plan[0].waterAddedL, 14.4, 1e-9);
  assert.equal(plan[1].action, 'infuse');
  near(plan[1].totalWaterL, 14.4 + infusionStep(4.8, 14.4, 63, 68), 1e-9);
  const direct = mashSteps({ grainKg: 4.8, initialRatioLPerKg: 3, grainTempC: 20, method: 'direct-heat', steps: [{ tempC: 63, durationMin: 40 }, { tempC: 76, durationMin: 10 }] });
  assert.equal(direct[1].waterAddedL, 0);
  const d = decoctionVolume(5, 15, 50, 65);
  near(d.fraction, 15 / 40, 1e-9);
});

test('water: salt ppm, RA, acid, ion balance, mash pH', () => {
  const g = saltContribution('gypsum', 1, 1);
  near(g.ca, 232.8, 0.2);
  near(g.so4, 557.9, 0.3);
  const cc = saltContribution('calciumChloride', 1, 1);
  near(cc.ca, 272.6, 0.2);
  near(cc.cl, 482.3, 0.3);
  near(saltContribution('epsom', 1, 1).mg, 98.6, 0.2);
  near(saltContribution('sodiumChloride', 1, 1).na, 393.4, 0.3);
  near(saltContribution('bakingSoda', 1, 1).hco3, 726.3, 0.3);
  assert.ok(SALTS.chalk.caveat);
  const treated = applyAdditions(WATER_PROFILES[0], [{ salt: 'gypsum', grams: 5 }], 20);
  near(treated.ca, 58.2, 0.1);
  // Ca 50, Mg 10, HCO3 150: Alk 123.0 − 35.7 − 5.9 = 81.4 ppm as CaCO3
  near(residualAlkalinity({ ca: 50, mg: 10, hco3: 150 }), 81.4, 0.2);
  near(so4ClRatio({ so4: 150, cl: 50 }), 3, 1e-9);
  // 100 ppm alkalinity in 20 L = 40 mEq → 40/11.81 = 3.39 mL lactic 88%
  near(acidAddition(100, 20, 'lactic88'), 3.39, 0.02);
  for (const w of WATER_PROFILES) assert.ok(Number.isFinite(ionBalance(w).errorPct));
  assert.ok(ionBalance(WATER_PROFILES.find((w) => w.id === 'burton')!).balanced);
  const pale = [{ amountKg: 4.5, colorEbc: 3.5, maltType: 'base' as const }];
  const distilled = estimateMashPh(pale, WATER_PROFILES[0], 14);
  near(distilled.ph, 5.72, 0.05);
  const dark = estimateMashPh([...pale, { amountKg: 0.4, colorEbc: 1300, maltType: 'roast' as const }], WATER_PROFILES[0], 14);
  assert.ok(dark.ph < distilled.ph);
  const acid = estimateMashPh([...pale, { amountKg: 0.1, colorEbc: 5, maltType: 'acidulated' as const }], WATER_PROFILES[0], 14);
  assert.ok(acid.ph < distilled.ph - 0.1);
  const alkaline = estimateMashPh(pale, WATER_PROFILES.find((w) => w.id === 'dublin')!, 14);
  assert.ok(alkaline.ph > distilled.ph);
});

test('volumes: VEVOR 12 L BIAB batch sanity', () => {
  const r = waterBalance({ grainKg: 3, batchVolumeL: 12, boilMin: 60, equipment: equipment('vevor-hjeb-35a'), method: 'biab-full' });
  near(r.grainAbsorptionL, 2.4, 1e-9);
  near(r.totalWaterL, r.preBoilColdL + r.grainAbsorptionL, 1e-9);
  assert.equal(r.spargeWaterL, 0);
  assert.ok(r.postBoilVolumeL > 12 && r.preBoilVolumeL > r.postBoilVolumeL);
  assert.ok(r.mashVolumeL < 30);
  assert.ok(r.warnings.some((w) => w.includes('estimadas')));
  assert.ok(!r.warnings.some((w) => w.includes('supera')));
  const big = waterBalance({ grainKg: 6, batchVolumeL: 25, boilMin: 60, equipment: equipment('vevor-hjeb-35a'), method: 'biab-full' });
  assert.ok(big.warnings.some((w) => w.includes('carga de grano')));
  assert.ok(big.warnings.some((w) => w.includes('capacidad')));
});

test('volumes: sparge split matches expected strike volume', () => {
  const r = waterBalance({ grainKg: 4.8, batchVolumeL: 18, boilMin: 75, equipment: equipment('three-vessel-50'), method: 'sparge', mashRatioLPerKg: 3 });
  near(r.mashWaterL, 14.4 + 2.0, 1e-9); // includes mash tun deadspace
  near(r.mashWaterL + r.spargeWaterL, r.totalWaterL, 1e-9);
});

test('yeast: pitch rate, viability, dry cells, starter, packs', () => {
  // 0.75 M/mL/°P · 20 L · 12.39 °P = 185.8 B
  near(pitchRate(1.05, 20), 185.8, 0.5);
  near(pitchRate(1.05, 20, 1.5), 371.6, 1);
  near(liquidViability(new Date('2026-01-01'), new Date('2026-01-31')), 0.79, 1e-9);
  assert.equal(liquidViability(new Date('2025-01-01'), new Date('2026-01-01')), 0);
  near(dryPackCells(11.5), 69, 1e-9);
  const s = starterGrowth({ starterVolumeL: 1, starterGravity: 1.036, initialCellsBillion: 100, aeration: 'stir-plate' });
  near(s.extractG, 93.5, 0.5);
  near(s.finalCellsBillion, 100 + 1.4 * s.extractG, 1e-6);
  assert.ok(starterGrowth({ starterVolumeL: 1, starterGravity: 1.036, initialCellsBillion: 100, aeration: 'none' }).finalCellsBillion < s.finalCellsBillion);
  assert.equal(packsNeeded(185.8, 100, 0.79), 3);
  assert.equal(packsNeeded(138, 69), 2);
});

test('carbonation: residual CO2, priming, keg pressure', () => {
  near(residualCo2(20), 0.86, 0.01);
  // 19 L, 2.5 vols, 20 °C → 4.0·19·1.64 ≈ 124.5 g dextrose (classic 15.195 g/gal/vol)
  near(primingSugar(2.5, 20, 19, 'dextrose'), 124.5, 1);
  assert.ok(primingSugar(2.5, 20, 19, 'sucrose') < primingSugar(2.5, 20, 19, 'dextrose'));
  assert.equal(primingSugar(0.5, 20, 19), 0);
  // 2.5 vols at 38 °F (3.3 °C) ≈ 11 psi on standard charts
  near(kegPressure(2.5, 3.33).psi, 11.2, 0.5);
  near(kegPressure(2.5, 3.33).bar, kegPressure(2.5, 3.33).psi * 0.0689476, 1e-6);
});

test('styles: dataset and recipe check', () => {
  assert.ok(STYLES.length >= 25);
  assert.equal(new Set(STYLES.map((s) => s.id)).size, STYLES.length);
  for (const s of STYLES) for (const k of ['og', 'fg', 'ibu', 'srm', 'abv'] as const) assert.ok(s[k].min <= s[k].max, `${s.id}.${k}`);
  const apa = findStyle('american-pale-ale');
  assert.ok(apa);
  const ok = checkRecipeAgainstStyle({ og: 1.052, fg: 1.012, ibu: 35, srm: 7, abv: 5.25 }, apa);
  assert.equal(ok.allOk, true);
  const bad = checkRecipeAgainstStyle({ og: 1.138, fg: 1.012, ibu: 20, srm: 7, abv: 16.5 }, apa);
  assert.equal(bad.og.status, 'high');
  assert.equal(bad.ibu.status, 'low');
  assert.equal(bad.allOk, false);
  assert.ok(findStyle('low-alcohol'));
});

test('data: reference datasets are complete and typed', () => {
  assert.ok(FERMENTABLES.length >= 30);
  assert.ok(HOPS.length >= 30);
  assert.ok(YEASTS.length >= 20);
  assert.ok(YEASTS.filter((y) => y.maltoseNegative).map((y) => y.id).includes('lona'));
  assert.ok(HOPS.some((h) => h.origin === 'AR'));
  for (const h of HOPS) assert.ok(h.alphaMin <= h.alphaMax, h.id);
  for (const y of YEASTS) assert.ok(y.attenuationMin <= y.attenuationMax && y.tempMinC <= y.tempMaxC, y.id);
  assert.equal(equipment('vevor-hjeb-35a').verified, false);
  assert.equal(equipment('vevor-hjeb-35a').maxVolumeL, 30);
  assert.ok(WATER_PROFILES.find((w) => w.id === 'buenos-aires')?.approximate);
});
