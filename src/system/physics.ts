/**
 * Heat-transfer helpers shared by the volume planner, the brew-day simulator and the UI.
 * Lumped-parameter physics, documented constant by constant (see ../simulation/README.md).
 */
import type { Chiller, ChillerKind, HeatSource, Kettle, Vessel } from './types.js';

/** Specific heat of water, J/(kg·K). */
export const CP_WATER_J = 4186;
/** Latent heat of vaporization of water at 100 °C, J/kg (2257 kJ/kg). */
export const LATENT_HEAT_J_PER_KG = 2.257e6;
/** Boiling point used by the planner, °C (sea level). */
export const PLAN_BOIL_POINT_C = 100;
/**
 * Extra loss of an open liquid surface below the boil (convection + evaporation), W/(m²·K).
 * Calibrated so a 30 L kettle (Ø ≈ 33.7 cm, 0.089 m²) loses 12 W/K lid-off, the legacy simulator constant.
 */
export const OPEN_SURFACE_W_PER_M2K = 118;
/** Sensible (convective + radiative) loss of the open surface at a rolling boil, W/(m²·K); evaporation is computed apart. */
export const BOIL_SURFACE_W_PER_M2K = 10;
/** Fraction of the evaporated vapor that leaves the kettle with the lid partially on / fully on (the rest refluxes). */
export const LID_EVAPORATION_FACTOR = { off: 1, partial: 0.6, on: 0.15 } as const;
/** Default heat-transfer coefficient × area per chiller kind, W/K. Immersion: 10 m of 3/8″ copper with stirring. */
export const DEFAULT_CHILLER_UA: Record<ChillerKind, number> = {
  none: 0,
  immersion: 225,
  counterflow: 450,
  plate: 1000,
  'glycol-plate': 1000,
};
/** Default max wort flow through an in-line chiller, L/min (gravity/pump homebrew). */
export const DEFAULT_WORT_FLOW_L_PER_MIN: Record<ChillerKind, number> = {
  none: 0,
  immersion: 0,
  counterflow: 3,
  plate: 4,
  'glycol-plate': 4,
};
/** Upper sanity bound for the computed boil-off, fraction of the kettle volume per hour. */
export const MAX_BOIL_OFF_FRACTION_PER_HOUR = 0.2;

const fmt = (n: number, d = 1): string => n.toFixed(d).replace('.', ',');

/** Max wort flow through an in-line chiller, L/min: the configured one when > 0, else the kind default (4 L/min if unknown). */
export function inlineMaxWortFlowLPerMin(ch: Pick<Chiller, 'kind' | 'wortFlowLPerMin'>): number {
  if (ch.wortFlowLPerMin !== undefined && Number.isFinite(ch.wortFlowLPerMin) && ch.wortFlowLPerMin > 0) return ch.wortFlowLPerMin;
  return DEFAULT_WORT_FLOW_L_PER_MIN[ch.kind] || DEFAULT_WORT_FLOW_L_PER_MIN.plate;
}

/** UA of a chiller, W/K: the configured one, else the kind default (0 for an unknown kind). */
export function chillerUaWPerK(ch: Pick<Chiller, 'kind' | 'uaWPerK'>): number {
  if (ch.uaWPerK !== undefined && Number.isFinite(ch.uaWPerK) && ch.uaWPerK > 0) return ch.uaWPerK;
  return DEFAULT_CHILLER_UA[ch.kind] ?? 0;
}

/** Inner diameter, m: the given one, or a cylinder with height = diameter holding `volumeL`. */
export function vesselDiameterM(v: Pick<Vessel, 'volumeL' | 'diameterCm'>): number {
  if (v.diameterCm && v.diameterCm > 0) return v.diameterCm / 100;
  return Math.cbrt((4 * Math.max(v.volumeL, 0.1)) / 1000 / Math.PI);
}

/** Open liquid surface, m². */
export function vesselSurfaceM2(v: Pick<Vessel, 'volumeL' | 'diameterCm'>): number {
  const d = vesselDiameterM(v);
  return (Math.PI * d * d) / 4;
}

/** Heat-loss coefficient with the lid off (lid-on loss + open surface), W/K. */
export function openLossWPerK(v: Pick<Vessel, 'volumeL' | 'diameterCm' | 'lossWPerK'>): number {
  return v.lossWPerK + OPEN_SURFACE_W_PER_M2K * vesselSurfaceM2(v);
}

/** Heat actually delivered to the liquid at full power, W. */
export function netHeatW(h: HeatSource): number {
  return h.kind === 'none' ? 0 : Math.max(0, h.powerW) * Math.max(0, Math.min(1, h.efficiency));
}

export interface BoilOffEstimate {
  /** Cold-equivalent L/h (kg of water evaporated per hour). */
  lPerHour: number;
  /** Heat going into evaporation, W. */
  evaporationW: number;
  /** Losses through walls and the open surface at the boil, W. */
  lossesW: number;
  canBoil: boolean;
  warnings: string[];
}

/**
 * Evaporation at a rolling boil from the kettle heat balance:
 * evaporation (kg/h) = (P·η·boilPower − hA_wall·ΔT − h_surf·A·ΔT) / 2257 kJ/kg · 3600, × lid factor.
 * Clamped to [0, 20% of the kettle volume per hour] with a warning.
 */
export function boilOffFromPower(kettle: Kettle, ambientC = 20): BoilOffEstimate {
  const warnings: string[] = [];
  const pct = kettle.boilPowerPct ?? 100;
  const heatW = netHeatW(kettle.heat) * Math.max(0, Math.min(100, pct)) / 100;
  const dT = PLAN_BOIL_POINT_C - ambientC;
  const lossesW = kettle.lossWPerK * dT + BOIL_SURFACE_W_PER_M2K * vesselSurfaceM2(kettle) * dT;
  const evaporationW = Math.max(0, heatW - lossesW);
  const lidFactor = LID_EVAPORATION_FACTOR[kettle.lid] ?? LID_EVAPORATION_FACTOR.off;
  if (LID_EVAPORATION_FACTOR[kettle.lid] === undefined) warnings.push(`Posición de tapa desconocida (${String(kettle.lid)}): se calcula sin tapa.`);
  let lPerHour = (evaporationW / LATENT_HEAT_J_PER_KG) * 3600 * lidFactor;
  const canBoil = evaporationW > 0;
  if (!canBoil) warnings.push(`La olla no llega a hervir: entrega ${fmt(heatW, 0)} W y pierde ${fmt(lossesW, 0)} W a 100 °C.`);
  const maxL = kettle.volumeL * MAX_BOIL_OFF_FRACTION_PER_HOUR;
  if (lPerHour > maxL) {
    warnings.push(`La evaporación calculada (${fmt(lPerHour)} L/h) es irreal para ${fmt(kettle.volumeL, 0)} L: se limita a ${fmt(maxL)} L/h; bajá la potencia de hervor.`);
    lPerHour = maxL;
  }
  if (kettle.lid === 'on') warnings.push('Hervir con la tapa puesta retiene DMS (gusto a choclo): dejala al menos entreabierta.');
  return { lPerHour, evaporationW, lossesW, canBoil, warnings };
}

/** Boil-off actually used by a kettle: measured value ('fixed') or the heat balance ('from-power'). */
export function kettleBoilOffLPerHour(kettle: Kettle, ambientC = 20): number {
  if (kettle.boilOffMode === 'fixed') return Math.max(0, kettle.boilOffLPerHour ?? 0);
  return boilOffFromPower(kettle, ambientC).lPerHour;
}

/**
 * Minutes to heat `volumeL` of water from `fromC` to `toC` in a vessel with heat source and lid-on losses
 * (closed form of dT/dt = (P·η − hA·(T − T_amb)) / (m·c)). Infinity when the target is not reachable.
 */
export function heatUpMinutes(
  vessel: Pick<Vessel, 'heat' | 'lossWPerK'>,
  volumeL: number,
  fromC: number,
  toC: number,
  ambientC = 20,
): number {
  if (toC <= fromC) return 0;
  const p = netHeatW(vessel.heat);
  const mc = volumeL * CP_WATER_J;
  const L = vessel.lossWPerK;
  if (p <= 0) return Infinity;
  if (L <= 0) return (mc * (toC - fromC)) / p / 60;
  const tInf = ambientC + p / L;
  if (tInf <= toC) return Infinity;
  return ((mc / L) * Math.log((tInf - fromC) / (tInf - toC))) / 60;
}

/** Heat-exchanger effectiveness of a counterflow exchanger (ε-NTU). */
export function counterflowEffectiveness(ua: number, cHot: number, cCold: number): number {
  const cMin = Math.min(cHot, cCold);
  const cMax = Math.max(cHot, cCold);
  if (cMin <= 0 || ua <= 0) return 0;
  const ntu = ua / cMin;
  const cr = cMin / cMax;
  if (Math.abs(1 - cr) < 1e-6) return ntu / (1 + ntu);
  const e = Math.exp(-ntu * (1 - cr));
  return (1 - e) / (1 - cr * e);
}

/** Capacity rate of a water flow, W/K. */
export const flowCapacityWPerK = (lPerMin: number): number => (Math.max(0, lPerMin) / 60) * CP_WATER_J;

/**
 * Immersion chiller: the coil is a single-stream exchanger against a well-mixed kettle, ε = 1 − e^(−UA/ṁc).
 * Returns the effective conductance between the wort and the coolant inlet, W/K (Q = G·(T − T_coolant)).
 */
export function immersionConductanceWPerK(ch: Chiller): number {
  const c = flowCapacityWPerK(ch.flowLPerMin);
  const ua = chillerUaWPerK(ch);
  if (c <= 0 || ua <= 0) return 0;
  return c * (1 - Math.exp(-ua / c));
}

/** Outlet temperature of the wort through an in-line chiller (counterflow/plate) at `wortLPerMin`. */
export function inlineOutletC(ch: Chiller, hotC: number, wortLPerMin: number): number {
  const cHot = flowCapacityWPerK(wortLPerMin);
  const cCold = flowCapacityWPerK(ch.flowLPerMin);
  const eps = counterflowEffectiveness(chillerUaWPerK(ch), cHot, cCold);
  if (cHot <= 0) return ch.coolantTempC;
  return hotC - (eps * Math.min(cHot, cCold) * (hotC - ch.coolantTempC)) / cHot;
}

/**
 * Wort flow (L/min) that makes an in-line chiller deliver `targetC` from `hotC`, capped at the chiller's
 * max wort flow. Brewers throttle the wort valve to hit pitching temperature. null when not reachable.
 */
export function inlineFlowForTarget(ch: Chiller, hotC: number, targetC: number): number | null {
  const maxFlow = inlineMaxWortFlowLPerMin(ch);
  if (inlineOutletC(ch, hotC, maxFlow) <= targetC) return maxFlow;
  const minFlow = Math.min(0.2, maxFlow);
  if (inlineOutletC(ch, hotC, minFlow) > targetC) return null;
  let lo = minFlow;
  let hi = maxFlow;
  for (let i = 0; i < 40; i++) {
    const mid = (lo + hi) / 2;
    if (inlineOutletC(ch, hotC, mid) <= targetC) lo = mid;
    else hi = mid;
  }
  return lo;
}

/**
 * Coolant flow (L/min, ≤ the chiller's) that makes an in-line chiller deliver `targetC` at `wortLPerMin`:
 * with a strong chiller (glycol) brewers throttle the coolant instead of overchilling. Returns the full
 * coolant flow when even that does not reach the target.
 */
export function inlineCoolantFlowForTarget(ch: Chiller, hotC: number, targetC: number, wortLPerMin: number): number {
  const at = (q: number) => inlineOutletC({ ...ch, flowLPerMin: q }, hotC, wortLPerMin);
  if (ch.flowLPerMin <= 0 || at(ch.flowLPerMin) >= targetC) return Math.max(0, ch.flowLPerMin);
  // Never above the available coolant flow, even when it is below the 0.05 L/min search floor.
  let lo = Math.min(0.05, ch.flowLPerMin);
  let hi = ch.flowLPerMin;
  if (at(lo) <= targetC) return lo;
  for (let i = 0; i < 40; i++) {
    const mid = (lo + hi) / 2;
    if (at(mid) > targetC) lo = mid;
    else hi = mid;
  }
  return hi;
}
