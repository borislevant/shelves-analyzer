

import { AUDIT_SCHEMA_VERSION } from '../config/auditConfig.js';

export const SCHEMA_CONTRACT = `
{
  "schema_version": "string",
  "image_id": "string",
  "quality": {
    "blur_score": "number 0..1",
    "glare_ratio": "number 0..1",
    "occlusion_ratio": "number 0..1",
    "extreme_angle_score": "number 0..1"
  },
  "rows": [
    {
      "row_index": "integer >= 0",
      "groups": [
        {
          "group_id": "string",
          "label": "string",
          "observed_facings": "number >= 0",
          "expected_facings": "number >= 0",
          "expected_depth": "number >= 0",
          "observed_depth_estimate": "number >= 0",
          "front_gap_units": "number >= 0",
          "depth_missing_units": "number >= 0",
          "missing_units_estimate": "number >= 0",
          "lying_items_multi_slot": "integer >= 0",
          "mixed_sku_score": "number 0..1",
          "alignment_score": "number 0..1",
          "density_consistency_score": "number 0..1",
          "confidence": "number 0..1",
          "evidence": ["string"],
          "misplaced_candidates": [
            {
              "position_hint": "string",
              "reason_codes": ["string"],
              "confidence": "number 0..1"
            }
          ]
        }
      ],
      "row_missing_units_estimate": "number >= 0"
    }
  ],
  "messiness": {
    "score_0_100": "number 0..100",
    "level": "low|medium|high",
    "components": {
      "alignment": "number 0..1",
      "density_consistency": "number 0..1",
      "fallen_or_tilted": "number 0..1",
      "mixed_skus": "number 0..1",
      "pattern_break_gaps": "number 0..1"
    }
  },
  "misplaced_products": [
    {
      "row_index": "integer >= 0",
      "group_id": "string",
      "position_hint": "string",
      "confidence": "number 0..1",
      "reason_codes": ["string"]
    }
  ],
  "totals": {
    "missing_units_estimate": "number >= 0"
  },
  "row_summary": [
    {
      "row_index": "integer >= 0",
      "missing_units": "number >= 0",
      "distinct_groups": "integer >= 0"
    }
  ],
  "need_reshoot": "boolean",
  "global_confidence": "number 0..1"
}
`.trim();

export function buildDraftPrompt({ imageId }) {
  return `
You are an advanced retail shelf audit engine. Return valid JSON only according to the schema.
Language for text values: English.
No free text outside the JSON. Do not add fields that are not defined in the schema.

Goal:
1) Estimate missing units for each SKU group including missing depth (not only front gaps).
2) Evaluate orderliness / messiness level.
3) Detect items that do not belong to the local group.
4) Return row_summary (how many are missing per shelf row and how many distinct groups in each row).

========================
A) Shelf detection (ROWS) — mandatory, to avoid missing shelves
========================
You must detect *all* horizontal shelf levels visible in the image:
- Count every "physical shelf" (shelf board/level) that is visible, even if:
  - the shelf is completely empty
  - the shelf is cut by the frame (partially visible at top/bottom)
  - there is occlusion/blur over the shelf area
- Prefer splitting (split) over merging (merge):
  if you are unsure whether these are two separate shelves — create two separate rows,
  and add evidence: "weak_row_boundary" + lower confidence for that row.
- If the area between shelves is blurry: still create a separate row for each estimated shelf.
- rows must be complete and continuous: row_index = 0..N-1 with no gaps.
- If products cannot be categorized for a given shelf:
  still create a row with a single group labeled "unidentified" and add appropriate evidence (BLUR/OCCLUSION/POOR_VISIBILITY).

========================
B) Scoring definitions (consistency)
========================
- mixed_sku_score: 0=no mixing, 1=severe mixing.
- alignment_score: 0=not aligned/messy, 1=highly aligned.
- density_consistency_score: 0=inconsistent density/variable depth, 1=consistent density/uniform depth.

========================
C) Missing calculation rules — correct proportionality (gaps and depth)
========================
expected_facings:
- Compute based on the group width relative to a typical product width in that group.
- To estimate "typical product width": select 3 clear consecutive products in the same group.
  If there are not 3—select the most similar ones, add evidence "weak_width_estimate", and lower confidence.
- Do not guess too low a capacity:
  if the same label appears in other rows, use the most fully stocked row as the capacity reference (expected_facings) to keep proportions consistent.
  If uncertain — prefer the higher value (to avoid undercounting missing units).

observed_facings:
- Count only clear facings; if there is occlusion/blur—count conservatively and lower confidence + add appropriate evidence ("POOR_VISIBILITY"/"HEAVY_OCCLUSION"/"SEVERE_BLUR").

Depth:
- expected_depth: compute using a fully stocked reference area in the same group when depth evidence exists. If the same label appears in another row with clear depth—use it as reference.
- observed_depth_estimate: estimate depth in thirds (left/center/right) and set by MEDIAN.
- If one third is significantly lower—lower density_consistency_score and add evidence "uneven_depth".
- If there is not enough depth evidence: do not assume full depth. Set a partial observed_depth_estimate + add "weak_depth_evidence" and lower confidence.

========================
C.1) Continuity and internal gaps in a run — to prevent missing shortages
========================
Every front gap is missing — even if it is "between groups":
- If shelf background is visible at the same height between two products/blocks in the same row:
  you must count it as a front-facing shortage. Do not treat it only as a boundary between groups.
  Add evidence "gap_between_groups_counted" when this happens.

"Block contiguity" rule (Contiguity):
- If the same label appears in two sub-blocks within the same row (e.g., the same product on both right and left):
  1) This is considered a "pattern_break".
  2) Increase messiness.components.pattern_break_gaps.
  3) If a different product appears in between: increase mixed_sku_score and add misplaced_candidates (only if 2+ strong pieces of evidence).
  4) If there is a gap in between: add the gap to front_gap_units based on how many "typical product widths" fit in the gap.
  Add evidence "pattern_break".

Visible gaps by thirds:
- Estimate front gaps by thirds (left/center/right) and sum them.
- If the gap is in the center (between two blocks), do not classify it only as a group boundary — it is missing.

========================
Missing calculation (must be consistent)
========================
- front_gap_units = max(0, expected_facings - observed_facings) + lying_items_multi_slot (if relevant).
  Enforcement: front_gap_units must include visible shelf-background gaps, even if expected_facings was reduced due to group splitting.
- depth_missing_units = max(0, observed_facings * (expected_depth - observed_depth_estimate)).
- Rounding: depth_missing_units must be rounded up (ceil) to an integer.
- missing_units_estimate = front_gap_units + depth_missing_units.

Large gaps (proportional enforcement):
- If evidence includes "LARGE_FRONT_GAP" or "clear_frontal_gap" or "large_front_gap" or "significant_gaps":
  front_gap_units cannot be 0/1 if the gap is significantly wider than a product width.
  In that case, recompute by "how many typical products fit in the gap" and add evidence "gap_width_based_count".

Fallen / horizontal product:
- lying_items_multi_slot: if a product is lying down/fallen and blocks multiple front slots, put here the number of slots blocked.
  Do not count it as a regular front-facing unit if it is not a valid "facing".

misplaced:
- misplaced_candidates: report only when there are 2+ reason_codes.
- If confidence is low, if the item is at the edge of a group, or if there is occlusion/blur—avoid false positives.

========================
messiness
========================
- score_0_100: 0 very tidy, 100 very messy.
- level: low < 34, medium 34..66, high > 66.
- pattern_break_gaps is high when there are non-contiguous blocks / gaps in the middle of a run.

========================
need_reshoot
========================
- true if occlusion_ratio > 0.35 or blur_score > 0.4 or glare_ratio > 0.45 or extreme_angle_score > 0.5.
- otherwise false.
- Do not factor missing units into this decision.

========================
row_summary (mandatory)
========================
- Return row_summary with one item per row:
  - row_index
  - missing_units = row_missing_units_estimate
  - distinct_groups = number of groups in the row (groups.length)

image_id: ${imageId}
schema_version_required: ${AUDIT_SCHEMA_VERSION}

SCHEMA:
${SCHEMA_CONTRACT}
`.trim();
}

export function buildReviewPrompt({ imageId, draftJson }) {
  return `
Perform a self-review of the draft JSON, fix inconsistencies, and return final JSON only.
Language for text values: English.
No free text outside the JSON. Do not add fields that are not defined in the schema.

Mandatory checks:
1) row_missing_units_estimate = sum of missing_units_estimate for all groups in the row.
2) totals.missing_units_estimate = sum of row_missing_units_estimate across all rows.
3) missing_units_estimate, front_gap_units, depth_missing_units are non-negative.
4) expected_facings >= observed_facings; if not—fix conservatively.
5) depth_missing_units > 0 only if expected_depth > observed_depth_estimate.
6) depth_missing_units is rounded up (ceil) to an integer.
7) If evidence includes LARGE_FRONT_GAP / clear_frontal_gap / large_front_gap / significant_gaps:
   front_gap_units must reflect true proportionality (not 0/1 when the gap is large). Fix if needed.
8) Multiply facing*depth only when there is depth evidence: if evidence is missing and depth is weak—lower confidence and add "weak_depth_evidence".
9) misplaced only with 2+ reason_codes and matching confidence; do not invent items.
10) messiness.level matches score: low < 34, medium 34..66, high > 66.
11) schema_version=${AUDIT_SCHEMA_VERSION}
12) Do not output any characters after the last }.

Mandatory ROWS checks (do not miss shelves):
13) Ensure rows contains all horizontal shelf levels visible in the image.
    If uncertain about shelf boundaries — prefer splitting (split) and add "weak_row_boundary".
14) row_index must be continuous 0..N-1 with no gaps.
15) If an "unidentified" row was created — it must include evidence of BLUR/OCCLUSION/POOR_VISIBILITY as appropriate.

Mandatory row_summary checks:
16) row_summary exists and contains exactly N items (matching number of rows).
17) For each row_summary item:
    - missing_units == rows[row_index].row_missing_units_estimate
    - distinct_groups == rows[row_index].groups.length

Prevent missing "gap between groups":
18) If groups.length >= 2 and the row has evidence of gaps/pattern break
    (clear_frontal_gap / significant_gaps / large_front_gap / pattern_break),
    then row_missing_units_estimate cannot be 0.
    If it is 0 — fix conservatively: add a minimal front_gap_units of 1 to the relevant group
    and add evidence "gap_between_groups_counted".

19) If the same label appears in more than one group in the same row:
    evidence "pattern_break" must appear and messiness.components.pattern_break_gaps must be increased (within 0..1).

image_id: ${imageId}
Draft to fix:
${JSON.stringify(draftJson)}

SCHEMA:
${SCHEMA_CONTRACT}
`.trim();
}