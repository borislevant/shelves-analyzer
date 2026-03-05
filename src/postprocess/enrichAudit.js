function clamp(num, min, max) {
  return Math.min(max, Math.max(min, num));
}

function computeMessinessLevel(score) {
  if (score < 30) {
    return 'low';
  }
  if (score < 60) {
    return 'medium';
  }
  return 'high';
}

export function enrichAudit(audit) {
  const rows = Array.isArray(audit.rows) ? audit.rows : [];
  const components = {
    alignment: 0,
    density_consistency: 0,
    fallen_or_tilted: 0,
    mixed_skus: 0,
    pattern_break_gaps: 0,
  };

  let groupCount = 0;
  let fallenEstimate = 0;
  for (const row of rows) {
    for (const group of row.groups || []) {
      groupCount += 1;
      components.alignment += 1 - clamp(group.alignment_score ?? 0.5, 0, 1);
      components.density_consistency += 1 - clamp(group.density_consistency_score ?? 0.5, 0, 1);
      components.mixed_skus += clamp(group.mixed_sku_score ?? 0, 0, 1);
      components.pattern_break_gaps += clamp(group.front_gap_units > 0 ? 0.7 : 0.15, 0, 1);
      fallenEstimate += group.lying_items_multi_slot > 0 ? 0.7 : 0.15;
    }
  }

  if (groupCount > 0) {
    components.alignment /= groupCount;
    components.density_consistency /= groupCount;
    components.mixed_skus /= groupCount;
    components.pattern_break_gaps /= groupCount;
    components.fallen_or_tilted = fallenEstimate / groupCount;
  }

  const score = clamp(
    100 *
      (0.25 * components.alignment +
        0.2 * components.density_consistency +
        0.2 * components.fallen_or_tilted +
        0.2 * components.mixed_skus +
        0.15 * components.pattern_break_gaps),
    0,
    100
  );

  const q = audit.quality || {};
  const needReshoot =
    Boolean(audit.need_reshoot) ||
    (q.blur_score ?? 0) > 0.75 ||
    (q.glare_ratio ?? 0) > 0.15 ||
    (q.occlusion_ratio ?? 0) > 0.25 ||
    (q.extreme_angle_score ?? 0) > 0.75 ||
    (audit.global_confidence ?? 1) < 0.55;

  const totalMissing =
    rows.reduce((sum, row) => sum + Number(row.row_missing_units_estimate || 0), 0) || 0;

  return {
    ...audit,
    messiness: {
      score_0_100: score,
      level: computeMessinessLevel(score),
      components,
    },
    totals: {
      missing_units_estimate: totalMissing,
    },
    need_reshoot: needReshoot,
  };
}
