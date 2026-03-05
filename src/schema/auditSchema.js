import { AUDIT_SCHEMA_VERSION } from '../config/auditConfig.js';

function clamp(num, min, max) {
  return Math.min(max, Math.max(min, num));
}

function toNumber(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function normalizeReasonCodes(value) {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.map((v) => String(v)).filter(Boolean);
}

function normalizeCandidate(candidate) {
  return {
    position_hint: String(candidate?.position_hint || ''),
    reason_codes: normalizeReasonCodes(candidate?.reason_codes),
    confidence: clamp(toNumber(candidate?.confidence), 0, 1),
  };
}

function normalizeGroup(rowIndex, group, idx) {
  const observedFacings = Math.max(0, toNumber(group?.observed_facings));
  const expectedFacings = Math.max(observedFacings, toNumber(group?.expected_facings, observedFacings));
  const expectedDepth = Math.max(0, toNumber(group?.expected_depth, 1));
  const observedDepthEstimate = Math.max(0, toNumber(group?.observed_depth_estimate, expectedDepth));
  const frontGapUnits = Math.max(0, toNumber(group?.front_gap_units, expectedFacings - observedFacings));
  const depthMissingUnits = Math.max(0, toNumber(group?.depth_missing_units));
  const missingUnitsEstimate = Math.max(
    0,
    toNumber(group?.missing_units_estimate, frontGapUnits + depthMissingUnits)
  );

  return {
    group_id: String(group?.group_id || `r${rowIndex}-g${idx}`),
    label: String(group?.label || 'לא זוהה'),
    observed_facings: observedFacings,
    expected_facings: expectedFacings,
    expected_depth: expectedDepth,
    observed_depth_estimate: observedDepthEstimate,
    front_gap_units: frontGapUnits,
    depth_missing_units: depthMissingUnits,
    missing_units_estimate: missingUnitsEstimate,
    lying_items_multi_slot: Math.max(0, Math.round(toNumber(group?.lying_items_multi_slot))),
    mixed_sku_score: clamp(toNumber(group?.mixed_sku_score), 0, 1),
    alignment_score: clamp(toNumber(group?.alignment_score, 0.5), 0, 1),
    density_consistency_score: clamp(toNumber(group?.density_consistency_score, 0.5), 0, 1),
    confidence: clamp(toNumber(group?.confidence, 0.5), 0, 1),
    evidence: Array.isArray(group?.evidence) ? group.evidence.map((x) => String(x)) : [],
    misplaced_candidates: Array.isArray(group?.misplaced_candidates)
      ? group.misplaced_candidates.map(normalizeCandidate).filter((x) => x.reason_codes.length >= 2)
      : [],
  };
}

function normalizeRow(row, rowIndex) {
  const groups = Array.isArray(row?.groups)
    ? row.groups.map((g, idx) => normalizeGroup(rowIndex, g, idx))
    : [];
  const rowMissing = groups.reduce((sum, group) => sum + group.missing_units_estimate, 0);
  return {
    row_index: Math.max(0, Math.round(toNumber(row?.row_index, rowIndex))),
    groups,
    row_missing_units_estimate: Math.max(0, toNumber(row?.row_missing_units_estimate, rowMissing)),
  };
}

function normalizeMessiness(m) {
  const score = clamp(toNumber(m?.score_0_100, 0), 0, 100);
  let level = String(m?.level || '').toLowerCase();
  if (!['low', 'medium', 'high'].includes(level)) {
    level = score < 30 ? 'low' : score < 60 ? 'medium' : 'high';
  }
  return {
    score_0_100: score,
    level,
    components: {
      alignment: clamp(toNumber(m?.components?.alignment), 0, 1),
      density_consistency: clamp(toNumber(m?.components?.density_consistency), 0, 1),
      fallen_or_tilted: clamp(toNumber(m?.components?.fallen_or_tilted), 0, 1),
      mixed_skus: clamp(toNumber(m?.components?.mixed_skus), 0, 1),
      pattern_break_gaps: clamp(toNumber(m?.components?.pattern_break_gaps), 0, 1),
    },
  };
}

function normalizeMisplaced(list) {
  if (!Array.isArray(list)) {
    return [];
  }
  return list
    .map((item) => ({
      row_index: Math.max(0, Math.round(toNumber(item?.row_index))),
      group_id: String(item?.group_id || ''),
      position_hint: String(item?.position_hint || ''),
      confidence: clamp(toNumber(item?.confidence), 0, 1),
      reason_codes: normalizeReasonCodes(item?.reason_codes),
    }))
    .filter((item) => item.reason_codes.length >= 2 && item.confidence >= 0.55);
}

export function normalizeAuditJson(input, imageId) {
  const rows = Array.isArray(input?.rows) ? input.rows.map(normalizeRow) : [];
  const totalsMissing = rows.reduce((sum, row) => sum + row.row_missing_units_estimate, 0);
  const misplaced = normalizeMisplaced(input?.misplaced_products);
  const quality = {
    blur_score: clamp(toNumber(input?.quality?.blur_score), 0, 1),
    glare_ratio: clamp(toNumber(input?.quality?.glare_ratio), 0, 1),
    occlusion_ratio: clamp(toNumber(input?.quality?.occlusion_ratio), 0, 1),
    extreme_angle_score: clamp(toNumber(input?.quality?.extreme_angle_score), 0, 1),
  };

  return {
    schema_version: AUDIT_SCHEMA_VERSION,
    image_id: String(input?.image_id || imageId),
    quality,
    rows,
    messiness: normalizeMessiness(input?.messiness),
    misplaced_products: misplaced,
    totals: {
      missing_units_estimate: Math.max(0, toNumber(input?.totals?.missing_units_estimate, totalsMissing)),
    },
    need_reshoot: Boolean(input?.need_reshoot),
    global_confidence: clamp(toNumber(input?.global_confidence, 0.5), 0, 1),
  };
}

export function validateAuditJson(data) {
  const errors = [];
  if (!data || typeof data !== 'object') {
    errors.push('payload must be object');
    return { ok: false, errors };
  }
  if (data.schema_version !== AUDIT_SCHEMA_VERSION) {
    errors.push(`schema_version must be ${AUDIT_SCHEMA_VERSION}`);
  }
  if (!Array.isArray(data.rows)) {
    errors.push('rows must be array');
  }
  if (!data.messiness || typeof data.messiness !== 'object') {
    errors.push('messiness must exist');
  }
  if (!data.totals || typeof data.totals?.missing_units_estimate !== 'number') {
    errors.push('totals.missing_units_estimate must be number');
  }
  return { ok: errors.length === 0, errors };
}
