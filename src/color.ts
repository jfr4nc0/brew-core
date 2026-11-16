/**
 * Beer color: EBC is the primary unit, SRM provided for compatibility.
 */
import type { Fermentable } from './gravity.js';
import { kgToLb, litersToGallons } from './units.js';

/** EBC = SRM · 1.97. Source: ASBC/EBC method relation (Palmer, How To Brew, ch. 18). */
export const ebcToSrm = (ebc: number): number => ebc / 1.97;
export const srmToEbc = (srm: number): number => srm * 1.97;

/** Degrees Lovibond from SRM: L = (SRM + 0.76) / 1.3546. Source: Daniels, Designing Great Beers. */
export const srmToLovibond = (srm: number): number => (srm + 0.76) / 1.3546;
export const lovibondToSrm = (lovibond: number): number => 1.3546 * lovibond - 0.76;
export const ebcToLovibond = (ebc: number): number => srmToLovibond(ebcToSrm(ebc));

/** Malt Color Units: MCU = Σ(°L_i · lb_i) / gal. */
export function mcu(fermentables: readonly Pick<Fermentable, 'amountKg' | 'colorEbc'>[], volumeL: number): number {
  const gal = litersToGallons(volumeL);
  return fermentables.reduce((s, f) => s + ebcToLovibond(f.colorEbc) * kgToLb(f.amountKg), 0) / gal;
}

/** Morey equation: SRM = 1.4922 · MCU^0.6859. Source: D. Morey, "Approximating Beer Color" (1990s, babblehomebrewers). */
export function srmMorey(mcuValue: number): number {
  return 1.4922 * Math.pow(mcuValue, 0.6859);
}

/** Estimated beer color in EBC from a grist, via MCU + Morey. */
export function estimateColorEbc(fermentables: readonly Pick<Fermentable, 'amountKg' | 'colorEbc'>[], volumeL: number): number {
  return srmToEbc(srmMorey(mcu(fermentables, volumeL)));
}

/**
 * Approximate sRGB swatch for SRM 1–40 (values clamp). Common reference table used by brewing
 * software for UI swatches; it is illustrative, not a colorimetric measurement.
 */
const SRM_HEX: readonly string[] = [
  '#FFE699', '#FFD878', '#FFCA5A', '#FFBF42', '#FBB123', '#F8A600', '#F39C00', '#EA8F00', '#E58500', '#DE7C00',
  '#D77200', '#CF6900', '#CB6200', '#C35900', '#BB5100', '#B54C00', '#B04500', '#A63E00', '#A13700', '#9B3200',
  '#952D00', '#8E2900', '#882300', '#821E00', '#7B1A00', '#771900', '#701400', '#6A0E00', '#660D00', '#5E0B00',
  '#5A0A02', '#600903', '#520907', '#4C0505', '#470606', '#440607', '#3F0708', '#3B0607', '#3A070B', '#36080A',
];

/** Hex color for an SRM value (rounded, clamped to 1–40). */
export function srmToHex(srm: number): string {
  const i = Math.min(40, Math.max(1, Math.round(srm))) - 1;
  return SRM_HEX[i];
}

/** Hex color for an EBC value. */
export function ebcToHex(ebc: number): string {
  return srmToHex(ebcToSrm(ebc));
}
