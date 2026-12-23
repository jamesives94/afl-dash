export type CareerBandInput = {
  estimate: number | null;
  lower: number | null;
  upper: number | null;
  Pessimistic?: number | null;
  Optimistic?: number | null;
  BandStatus?: string;
  NominalCoverage?: number | null;
};

export function careerOptimisticHorizon(finalSeasonOrYears: number | null, sourceSeason: number | null, fallback: number | null) {
  if (finalSeasonOrYears == null || !Number.isFinite(finalSeasonOrYears) || finalSeasonOrYears <= 0) return fallback;
  // Current exports contain a calendar year; older feeds can contain a year count.
  if (finalSeasonOrYears >= 1900) {
    return sourceSeason != null && Number.isFinite(sourceSeason) && sourceSeason >= 1900
      ? Math.max(0, finalSeasonOrYears - sourceSeason) : fallback;
  }
  return finalSeasonOrYears;
}

export function careerNextSeasonOutcomes(rows: Array<{ horizon: number; isActual: boolean; league?: string; AA: number | null; Games: number | null }>) {
  // Historical rows also use positive horizons, counting backwards from the source season.
  const row = rows.find((r) => r.isActual === false && r.horizon === 1 && r.league === "AFL");
  const probability = (n: unknown) => typeof n === "number" && Number.isFinite(n) && n >= 0 && n <= 1 ? n : null;
  // The career export's legacy Games field is season appearance, not a 100-game milestone.
  return { AA: probability(row?.AA), Games: probability(row?.Games) };
}

export function careerRatingView(row: CareerBandInput, outlook = "neutral", allowLegacyIntervals = false) {
  const finite = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n);
  const hasPoint = finite(row.estimate);
  // Explicitly unsupported bands override any residual legacy values.
  const certified = row.BandStatus === "calibrated";
  const legacy = allowLegacyIntervals && !row.BandStatus;
  const usable = hasPoint && (certified || legacy) && finite(row.lower) && finite(row.upper) && row.lower <= row.upper;
  const lower = usable ? row.lower : null;
  const upper = usable ? row.upper : null;
  const optimistic = usable && finite(row.Optimistic) ? row.Optimistic : upper;
  const pessimistic = usable && finite(row.Pessimistic) ? row.Pessimistic : lower;
  const estimate = !hasPoint ? null : outlook === "optimistic" && optimistic != null ? optimistic
    : outlook === "pessimistic" && pessimistic != null ? pessimistic : row.estimate;
  return { estimate, lower, upper, optimistic, pessimistic,
    status: !hasPoint ? "forecast_not_displayed" : certified && usable ? "calibrated" : "uncalibrated",
    nominalCoverage: certified && usable && finite(row.NominalCoverage) ? row.NominalCoverage : null };
}
