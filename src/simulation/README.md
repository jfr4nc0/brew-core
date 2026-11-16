# brew-core / simulation

Deterministic, dependency-free simulators for teaching and planning:

- `simulateBrewDay(input)` — minute-by-minute brew day on a single-vessel electric system (BIAB / all-in-one such as the VEVOR 30 L).
- `simulateFermentation(input)` — hour-by-hour fermentation with lag, growth, attenuation, off-flavour indices and arrested fermentation.

They are lumped-parameter **educational models** calibrated against typical homebrew behaviour, not fitted kinetic models. Event and warning labels are in rioplatense Spanish. Same input → same output (no randomness).

## Brew day

Integration substep 0.1 min; output every `timeStepMin` (default 1). Phases:
`heat-strike → mash / step-ramp / mashout → lauter → heat-boil → boil → whirlpool (only with whirlpool hops) → chill → transfer → done`.

### Thermal model

`dT/dt = (P·η − hA·(T − T_amb)) / (m_w·c_w + m_g·c_g)`

| constant | value | rationale |
|---|---|---|
| `CP_WATER` | 4186 J/kg·K | water |
| `CP_GRAIN` | 1716 J/kg·K | 0.41 × water, same constant as `mash.strikeTemp`, so dough-in lands on the rest temperature |
| `HEATER_EFFICIENCY` η | 0.98 | immersed element: almost all power goes into the liquid |
| `LOSS_W_PER_K_LID` | 1.5 W/K | calibrated: 20 L from 20 °C on 1500 W reaches boil in ≈ 79 min (6.6 MJ at ≈ 1.41 kW net), within the 60–80 min reported for the VEVOR 30 L/1500 W |
| `LOSS_W_PER_K_OPEN` | 12 W/K | lid off (lauter, whirlpool): ≈ 0.8–1 °C/min near 95 °C |
| `LOSS_W_PER_K_NOCHILL` | 4 W/K | closed cube overnight: τ ≈ 5.8 h for 20 L, ~16–20 h to pitching temperature |
| `THERMOSTAT_HYST_C` | 0.5 °C | rests: heater on below target − 0.5, off at target (on/off controller) |
| `BOIL_POINT_C` | 100 °C | sea level; at boil extra power goes into evaporation |

Power is capped at `equipment.heaterW`; energy integrates electrical power (kWh). Sparge water is assumed heated in a separate pot to 76 °C; its energy (÷ η) is added to `energyKWh` but not to the timeline.

### Volumes and gravity

- Volumes come from `volumes.waterBalance` with `input.method` (default `biab-full`: all the water in the mash, strike ratio = total water / grain; `sparge`: mash at `mashRatioLPerKg`, the rest is sparge).
- All bookkeeping is in **cold-equivalent** liters (20 °C), the same convention as `waterBalance`: total water − grain absorption − mash tun deadspace = cold pre-boil; cold pre-boil − boil-off = cold post-boil = fermenter + kettle deadspace + trub + hop absorption. Thermal shrinkage is not lost water. Displayed `volumeL` is hot volume = cold / (1 − shrink·(T−20)/80); `summary.preBoilL`/`postBoilL` are hot.
- `efficiency` has the same meaning as `gravity.estimateOg` (brewhouse efficiency into the fermenter), so kettle extract = OG points × cold post-boil volume. OG therefore matches `estimateOg` when conversion is complete.
- During the mash, liquor extract = kettle extract × totalWater / preBoil (wort retained by the grain has the same concentration), capped at 100% of lab potential (warning when the requested efficiency would need more).
- Boil-off at `boilOffLPerHour` (cold-equivalent L/h) concentrates the wort by mass balance. Unmashed fermentables (sugar, extract) go in at boil start with their full extract (points conserved), so they share the kettle losses; `estimateOg(..., { postBoilColdL })` reproduces this (without the option it assumes everything reaches the fermenter).
- If the boil is never reached, the temperature is not forced to 100 °C (open-lid simmer with a warning).
- A warning is raised if the profile's boil-off needs more evaporation power (2.257 MJ/kg) than the heater can provide.

### Mash conversion

First-order conversion `dC/dt = (k_β(T) + k_α(T))·(1 − C)`:

- β-amylase: `0.08·exp(−(T−63)²/32)` min⁻¹, converted extract ≈ 88% fermentable.
- α-amylase: `0.06·exp(−(T−71)²/32)` min⁻¹, converted extract ≈ 60% fermentable.

Mash fermentability ≈ 86% at 62 °C, 80% at 66 °C, 73% at 68 °C, 63% at 72 °C. `summary.estimatedFermentabilityPct` blends it with the unmashed items' own `fermentability` (lactose/maltodextrin 0, malt extract 65%, sugars 100%), weighted by kettle extract (`gravity.wortFermentability`); an extract-only wort reports ≈ 65%, not 100%. Pass it to `simulateFermentation({ wortFermentabilityPct })`. Extract yield scales with `min(1, C/0.97)`.

### Hops (IBU)

Tinseth kinetics integrated over time per addition: `dU = bigness(G_now)/4.15 · 0.04·e^(−0.04τ) dτ`, with `dτ = f(T)·dt` and `f(T)` = `bitterness.hopstandTemperatureFactor` (Malowicki & Shellhammer 2005, 1 at 100 °C). Isomerized α-acids are divided by the current cold volume. Consequences, all intentional:

- boil hops keep isomerizing during whirlpool and chill (no-chill gives noticeably more IBU);
- 0-min boil hops (flame-out) contribute some IBU;
- first-wort hops go in at lauter with **no** extra factor (the integration already covers lauter + heat-up; the static `firstWortFactor` 1.1 approximates that same extra time); whirlpool hops go in when the wort has cooled to `whirlpoolTempC` (default 90 °C; with a chiller it is used to reach the stand temperature quickly). If the target is below what the wort can reach (coolant + 2 °C, or ambient + 15 °C with no-chill) the hops go in at that floor with a warning;
- dry hops only produce an event.

The result matches static `ibuTinseth(hops, meanBoilGravity, waterBalance(...).postBoilColdL)` within ~3% for typical boil-only schedules (tested for VEVOR 12 L).

### Chill

Newton cooling `T = T_c + (T − T_c)·e^(−dt/τ)` with tap water `T_c = max(4, ambient − 4 °C)`:

- immersion τ = 7.5 min × (V/20 L) → 20 L from 100 °C to 20 °C in ≈ 23 min;
- counterflow/plate τ = 3 min × (V/20 L);
- `none`: passive cooling with `LOSS_W_PER_K_NOCHILL`, default target ambient + 3 °C, capped at 24 h.

### Warnings

Grain > `maxGrainKg`, mash or pre-boil volume > `maxVolumeL`, unverified profile, strike/boil not reached in 4 h, rest overshoot > 1.5 °C, colder next step, incomplete conversion (< 95%), unreachable efficiency, unreachable chill target.

## Fermentation

Internal substep 0.05 h; output every `stepHours` (default 1).

| element | model |
|---|---|
| Pitch rate | `billion cells / (L · °P)` = M cells/mL/°P. Underpitch when < 0.75 (ale) or < 1.5 (lager) (`yeast.PITCH_RATES`) |
| Lager detection | `tempMaxC ≤ 16` or name matches lager/W-34/70/S-23 |
| Lag | `8 h · (target/rate)^0.6 / f(T0)^0.5`, × 1/0.75 for lagers, clamped to 2–96 h; smooth ramp over 25% of the lag |
| Temperature | `f(T) = 2.1^((T − T_mid)/10)`, T_mid = mid of the yeast range; extra `exp(−ΔT/2.5)` below `tempMinC`; plateau above `tempMaxC + 6`. Lagers × 0.75 |
| Growth | logistic, μ_max = 0.15 h⁻¹, carrying capacity 90 M cells/mL; growth stops progressively after 40% of the fermentable extract is used (oxygen/sterol depletion) |
| Uptake | Monod: `dS/dt = −0.0022·f(T)·X·S/(0.6 + S)` (°P/h, X in M cells/mL) |
| Terminal gravity | `FG = 1 + (OG−1)·(1 − A)`, `A = min(mean(yeast attenuation) × fermentability/80, attenuationMax)` (80% = reference lab wort). Maltose-negative strains: `A = min(yeast mean, 0.18, 0.3)` (≈15% simple sugars × 1.2); alcohol tolerance caps A |
| Terminal | ≤ 1% of fermentable extract left → `daysToTerminal` |
| ABV / CO₂ | `gravity.abvSimple`; CO₂ L at 20 °C = ethanol g × 44/46 / 44 × 24.05 |
| Diacetyl index | `+1.2 × growth fraction`, reabsorbed at `0.02·f(T)·(X/90)·D` per h. Lagers: rest suggested when 75% of attenuation is reached (`diacetylRestDay`) |
| Ester index | `Σ growth fraction × 0.35·e^(0.18(T − T_mid))` × `(target/rate)^0.35` when underpitched; bajo < 0.4 ≤ medio < 0.7 ≤ alto |
| Fusel risk | max temperature excess over `tempMaxC` while < 80% attenuated: > 2 °C alto, > 0 °C (or underpitched within 1 °C) medio |
| `stopAtAbv` | ignored when ≤ 0; when ABV ≥ target: crash to 2 °C, fermentation frozen, `stoppedEarly`, event "Cortar fermentación: pasteurizar/crash" |

Calibration targets (all covered by tests): US-05, 1.050, 19 °C, proper pitch → FG 1.010, terminal in ≈ 4.6 days; LoNa 1.030 → ≈ 0.7% ABV; underpitched lager → lag 29 h vs 14 h; stopAtAbv 0.5 → 0.50%.

## Known simplifications

- No vessel heat capacity, no altitude correction of the boiling point, no evaporation during the mash.
- Mash liquor is measured cold; its ~2% expansion at mash temperature is ignored in the mash capacity check.
- The fermentation cap at `attenuationMax` is conservative for worts with a lot of simple sugar (which can attenuate beyond the datasheet).
- Enzymes do not denature over time beyond the temperature curves; no pH effect on conversion.
- The fermentation is one lumped sugar pool (no separate glucose/maltose/maltotriose kinetics) except for the maltose-negative cap.

## Brewery systems (`../system`)

`BrewSystem` describes the real equipment: optional HLT, mash tun, kettle (each a `Vessel` with volume, deadspace, heat source, heat-loss W/K, lid, diameter), chiller, fermenters (count, headspace, temperature control) and packaging (loss, rate, bright tanks). `systemFromEquipmentProfile` / `equipmentProfileFromSystem` convert to and from the old `EquipmentProfile`; profile → system → profile keeps every number `waterBalance` uses (volumes, deadspaces, boil-off, absorption, losses, heater, max grain; a missing `hopAbsorptionLPer100g` comes back as 0), so `waterBalance` keeps working. Presets (`BREW_SYSTEM_PRESETS`, all `verified: false`): VEVOR 30 L (same id and the same volumes, losses, boil-off 2.0 L/h, heater and max grain as the `vevor-hjeb-35a` profile; it adds two 20 L buckets, an immersion chiller and a bottling rate), gas BIAB 40 L, electric BIAB 50 L, all-in-one 35 L with pump, three-vessel 50 L gas with cooler mash tun, HERMS 100 L, SolarPunk Nivel 1 plant.

Passing `system` to `simulateBrewDay` switches on the vessel-level model; without it the legacy single-vessel model runs byte-for-byte unchanged (tested).

| element | model | constant / source |
|---|---|---|
| Heat source | `P·η` into the liquid; energy reported is source energy (electric or fuel) | η: immersed element 0.98, induction/steam 0.85, gas 0.35–0.5 (flame heat lost up the pot sides) |
| Open-lid loss | `hA_lid + 118 W/m²K · A_surface` | 118 calibrated so a Ø 33.7 cm kettle gives the legacy 12 W/K |
| Boil-off `from-power` | `(P·η·boilPower% − hA·ΔT − 10 W/m²K·A·ΔT) / 2257 kJ/kg · 3600` × lid factor (off 1, partial 0.6, on 0.15); clamped at 20% of the kettle/h | latent heat of water at 100 °C. VEVOR 1500 W lid off → 2.0 L/h |
| Strike / sparge | strike heated in the HLT (or the heated mash tun, or the kettle); sparge heated in the HLT (or the free kettle) **in parallel** with the mash (its own lumped temperature, source and losses); the lauter waits if it is not ready | `heatUpMinutes` for the estimates |
| HERMS | `recirculation: 'herms'` with an HLT: the mash heats through the HLT coil, so the HLT element is shared: while the mash draws heat the sparge water does not heat (no double counting of the element's power or energy) | mash `heat.efficiency` = coil exchange |
| Unheated mash tun | no thermostat, cools by `lossWPerK`; step-ups by infusion of 95 °C water taken from the sparge; the HLT first heats its water to 95 °C (the mash rests meanwhile) | cooler ≈ 1.2 W/K → 1–3 °C/h |
| Lauter | share of the mash-liquor extract reaching the kettle. No sparge: first runnings `(V_mash − V_retained)/V_mash` (retained = grain absorption + mash deadspace). Batch sparge (single vessel): retained wort at first-runnings concentration diluted once by the sparge water. Fly sparge (multi-vessel): rinses `FLY_SPARGE_RINSE` = 90% of the extract left after the first runnings (× min(1, sparge/retained)), never below the batch value. "Efficiency not achievable" fires when the target needs > 100% of the potential with that lauter | `lauterExtractFraction` |
| Fixed boil-off check | `boilOffMode: 'fixed'`: warns when evaporation (L/h × 2257 kJ/kg) + wall/surface losses at the boil exceed the net power | same losses as `boilOffFromPower` |
| Bad input | `sanitizeSystem` replaces unknown enums (lid, heat kind, chiller kind, control…) and non-finite/negative numbers with safe defaults, with a warning each; every simulator and planner runs it | |
| Multi-vessel lauter | 20 min vorlauf/runoff + 30 min sparge | |
| Whirlpool rest | 15 min, lid on, when `kettle.whirlpool` and no whirlpool hops (hops keep isomerizing) | |
| Immersion chiller | Newton cooling with `G = ṁc·(1 − e^(−UA/ṁc))` | UA 225 W/K, 8 L/min reproduces the legacy τ (7.5 min / 20 L) |
| Counterflow / plate | ε-NTU counterflow; wort goes straight to the fermenter, wort flow throttled (bisection) to hit the target, or coolant throttled (never above the available flow) if it overchills; coolant at or above the target → full wort flow + warning; kettle stays hot and hops keep isomerizing in what is left | UA: counterflow 450, plate 1000 W/K; max wort flow ≤ 0 → kind default (3 / 4 L/min) |
| Volumes | `planVolumes` (cold-equivalent chain total → pre-boil → post-boil → fermenter → package, losses between nodes). Fixed values pin nodes: unpinned nodes follow from the nearest pin upstream, else downstream; between two pins the loss is implied (pre + post fixed → implied boil-off). Mash/sparge split from the overrides; a mash water alone above the total becomes the total (no sparge) and the chain follows from it. Pre-boil, post-boil and fermenter never go below 0.1 L (warning naming the fixed stage that caused it). Capacity: mash tun (water + 0.67 L/kg grain), kettle hot pre-boil + 10% foam headroom, HLT, fermenter usable volume (headspace %) with automatic split | |
| Efficiency | still the brewhouse efficiency into the fermenter, applied to the planned fermenter volume | |

### Fermenter heat balance (`FermentationInput.fermenter`, `ambientC`)

`M·c·dT/dt = Q_ferm − L·(T − T_env) + P_ctrl`, with `M·c = V·OG·4186 J/K`.

- `Q_ferm = 0.8192 · dAE · 10 · SG · V · 586 J/g`: 586 kJ per kg of real extract fermented (≈ 140 kcal/kg), the design figure for fermenter cooling (e.g. Kunze, *Technology Brewing and Malting*); thermodynamics of glucose → 2 ethanol + 2 CO₂ gives 0.38–0.78 kJ/g depending on dissolved/gas states, so it is a reasonable conservative value. 0.8192 converts apparent to real extract (Balling).
- `none`: room air, `L = lossWPerK`. `swamp`: bath at ambient − 3 °C with 4× coupling. `fridge` / `chamber-heat-cool`: 25% of the room coupling crosses the cabinet. `glycol-jacket`: room coupling.
- Controller: ideal with τ = 0.5 h, feed-forward of losses and fermentation heat, clamped to `[−coolingW, +heatingW]` (0 for none/swamp).
- The simulated `wortTempC` drives all the kinetics (rates, esters, fusels); `tempC` stays the setpoint. Warnings when the wort runs > 1 °C over ("El control no da abasto…") or under the setpoint.
- `pitchTempC` (e.g. the brew-day chill result) starts the balance; the initial pull-down to the setpoint is reported apart, not as a controller shortfall.
- A batch above the usable volume of one fermenter is split evenly over `ceil(V / usable)` vessels of that model (up to `count`): the balance is per vessel (its volume, losses and controller); heat and energy totals are for the whole batch.

### Production (`planProduction`)

Capacity per resource alone (batches/month, 30.44 days): brewhouse = brew days/week × batches/day (brew day ≤ 24 h; batches/day reduced to what fits in 24 h); fermenters = Σ over the fermenter models that can hold the batch of ⌊count / ceil(batch / usable)⌋ × 30.44 / (fermentation + conditioning without BBT + 0.5 d turnaround) — a batch is never put in vessels too small for it; bright tanks likewise with conditioning; packaging = 8 h/day × 5 days/week / hours per batch (rate × unit volume + 1 h setup; SolarPunk filler 300 cans/h × 0.473 L (design estimate)). The lowest is the bottleneck. The lowest one is also returned as `steadyStateBatchesPerMonth`. A greedy day-by-day schedule over whole weeks (brew days spread over the week, skipped when no fermenter set of one model is free, beer waits in the tank for a free BBT or packaging line, packaging only on the first `packagingDaysPerWeek` days of each week inside `packagingHoursPerDay`) gives the simulated batches/month — only batches **packaged** within the horizon count, so the ramp-up lowers it — utilization and a Gantt array. Skipped brew days are attributed either to fermenters holding finished beer waiting for the BBT/packaging, or to a lack of fermenters.

### Known simplifications (systems)

No vessel heat capacity (a cold cooler steals 1–2 °C at dough-in), no hose losses on transfers between vessels, no kettle heating during the runoff, no altitude, glycol treated as water in the exchanger, one controller per fermenter type, packaging line runs at its nominal rate.
