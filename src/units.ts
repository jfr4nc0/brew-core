/**
 * Unit conversions and density helpers.
 *
 * Internal convention for the whole library: liters, kilograms, grams, °C,
 * specific gravity (SG, e.g. 1.050), minutes, ppm (mg/L), EBC color.
 */

/** Liters per US gallon (exact by definition: 231 in³). */
export const LITERS_PER_GALLON = 3.785411784;
/** Kilograms per avoirdupois pound (exact). */
export const KG_PER_POUND = 0.45359237;
/** Grams per avoirdupois ounce (exact). */
export const GRAMS_PER_OUNCE = 28.349523125;
/** Default refractometer wort correction factor (Brix of wort / true °P). */
export const DEFAULT_WORT_CORRECTION_FACTOR = 1.04;

/**
 * Specific gravity to degrees Plato.
 * ASBC cubic polynomial: °P = -616.868 + 1111.14·SG − 630.272·SG² + 135.997·SG³.
 * Source: ASBC Methods of Analysis (Table "Extract in wort and beer"), polynomial fit.
 */
export function sgToPlato(sg: number): number {
  return -616.868 + 1111.14 * sg - 630.272 * sg ** 2 + 135.997 * sg ** 3;
}

/**
 * Degrees Plato to specific gravity.
 * SG = 1 + °P / (258.6 − (°P / 258.2) · 227.1).
 * Source: common inverse approximation used in brewing literature (e.g. Palmer, How To Brew; brewersfriend).
 */
export function platoToSg(plato: number): number {
  return 1 + plato / (258.6 - (plato / 258.2) * 227.1);
}

/**
 * Refractometer Brix reading to SG for unfermented wort.
 * °P = Brix / WCF, then {@link platoToSg}. WCF defaults to 1.04 (Terrill / Brewer's Friend typical).
 */
export function brixToSg(brix: number, wortCorrectionFactor = DEFAULT_WORT_CORRECTION_FACTOR): number {
  return platoToSg(brix / wortCorrectionFactor);
}

/** SG to refractometer Brix (inverse of {@link brixToSg}). */
export function sgToBrix(sg: number, wortCorrectionFactor = DEFAULT_WORT_CORRECTION_FACTOR): number {
  return sgToPlato(sg) * wortCorrectionFactor;
}

export const cToF = (c: number): number => (c * 9) / 5 + 32;
export const fToC = (f: number): number => ((f - 32) * 5) / 9;
export const litersToGallons = (l: number): number => l / LITERS_PER_GALLON;
export const gallonsToLiters = (gal: number): number => gal * LITERS_PER_GALLON;
export const kgToLb = (kg: number): number => kg / KG_PER_POUND;
export const lbToKg = (lb: number): number => lb * KG_PER_POUND;
export const gToOz = (g: number): number => g / GRAMS_PER_OUNCE;
export const ozToG = (oz: number): number => oz * GRAMS_PER_OUNCE;

/** Relative water density polynomial in °F used by the classic hydrometer correction. */
function hydrometerDensityTerm(tempF: number): number {
  return 1.00130346 - 0.000134722124 * tempF + 0.00000204052596 * tempF ** 2 - 0.00000000232820948 * tempF ** 3;
}

/**
 * Corrects a hydrometer reading taken at a temperature different from its calibration temperature.
 * corrected = SG · D(T_sample) / D(T_cal), where D(T°F) = 1.00130346 − 1.34722124e-4·T + 2.04052596e-6·T² − 2.32820948e-9·T³.
 * Source: widely published fit of water density (e.g. Brewer's Friend / MoreBeer hydrometer correction).
 */
export function hydrometerTempCorrection(sg: number, sampleTempC: number, calibrationTempC = 20): number {
  return (sg * hydrometerDensityTerm(cToF(sampleTempC))) / hydrometerDensityTerm(cToF(calibrationTempC));
}

/**
 * Final gravity from refractometer readings in fermenting/fermented beer (alcohol skews Brix).
 * Sean Terrill's cubic (2011), with Brix values first divided by the wort correction factor:
 * FG = 1 − 0.0044993·Bi + 0.011774·Bf + 0.00027581·Bi² − 0.0012717·Bf² − 0.0000072800·Bi³ + 0.000063293·Bf³.
 * Source: S. Terrill, "Refractometer FG results" (seanterrill.com, 2011).
 */
export function refractometerFg(originalBrix: number, finalBrix: number, wortCorrectionFactor = DEFAULT_WORT_CORRECTION_FACTOR): number {
  const bi = originalBrix / wortCorrectionFactor;
  const bf = finalBrix / wortCorrectionFactor;
  return 1 - 0.0044993 * bi + 0.011774 * bf + 0.00027581 * bi ** 2 - 0.0012717 * bf ** 2 - 0.00000728 * bi ** 3 + 0.000063293 * bf ** 3;
}
