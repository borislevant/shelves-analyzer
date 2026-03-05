export const AUDIT_PROMPT = `
You are an expert retail shelf auditor with computer vision expertise. Analyze this supermarket shelf image.
Your task: identify ALL gaps, missing products, and issues on the shelf, and provide their PRECISE LOCATIONS as bounding boxes.
The image coordinate system: x=0,y=0 is TOP-LEFT. x=1.0,y=1.0 is BOTTOM-RIGHT.
Use normalized coordinates (0.0 to 1.0) for all bounding boxes.

Return ONLY valid JSON with this exact structure (no markdown, no explanation):
{
  "shelf_rows": <integer>,
  "total_products_detected": <integer>,
  "compliance_score": <0-100>,
  "osa_score": <0-100>,
  "overall_condition": "EXCELLENT|GOOD|FAIR|POOR",
  "gaps": [
    {
      "id": <integer>,
      "type": "OUT_OF_STOCK|LOW_STOCK|MISPLACED|PRICE_TAG_MISSING|WRONG_ORIENTATION",
      "severity": "HIGH|MEDIUM|LOW",
      "bbox": { "x": <0-1>, "y": <0-1>, "w": <0-1>, "h": <0-1> },
      "row": <shelf row number, 1=top>,
      "description": "<concise description>",
      "recommended_action": "<specific action to fix this>"
    }
  ],
  "recommendations": ["<action 1>", "<action 2>", "<action 3>"]
}
Be precise with bounding boxes. A gap bbox should tightly surround the empty space or problematic area.
If no gaps found, return an empty gaps array.`;



// import { AUDIT_SCHEMA_VERSION } from '../config/auditConfig.js';

// export const SCHEMA_CONTRACT = `
// {
//   "schema_version": "string",
//   "image_id": "string",
//   "quality": {
//     "blur_score": "number 0..1",
//     "glare_ratio": "number 0..1",
//     "occlusion_ratio": "number 0..1",
//     "extreme_angle_score": "number 0..1"
//   },
//   "rows": [
//     {
//       "row_index": "integer >= 0",
//       "groups": [
//         {
//           "group_id": "string",
//           "label": "string",
//           "observed_facings": "number >= 0",
//           "expected_facings": "number >= 0",
//           "expected_depth": "number >= 0",
//           "observed_depth_estimate": "number >= 0",
//           "front_gap_units": "number >= 0",
//           "depth_missing_units": "number >= 0",
//           "missing_units_estimate": "number >= 0",
//           "lying_items_multi_slot": "integer >= 0",
//           "mixed_sku_score": "number 0..1",
//           "alignment_score": "number 0..1",
//           "density_consistency_score": "number 0..1",
//           "confidence": "number 0..1",
//           "evidence": ["string"],
//           "misplaced_candidates": [
//             {
//               "position_hint": "string",
//               "reason_codes": ["string"],
//               "confidence": "number 0..1"
//             }
//           ]
//         }
//       ],
//       "row_missing_units_estimate": "number >= 0"
//     }
//   ],
//   "messiness": {
//     "score_0_100": "number 0..100",
//     "level": "low|medium|high",
//     "components": {
//       "alignment": "number 0..1",
//       "density_consistency": "number 0..1",
//       "fallen_or_tilted": "number 0..1",
//       "mixed_skus": "number 0..1",
//       "pattern_break_gaps": "number 0..1"
//     }
//   },
//   "misplaced_products": [
//     {
//       "row_index": "integer >= 0",
//       "group_id": "string",
//       "position_hint": "string",
//       "confidence": "number 0..1",
//       "reason_codes": ["string"]
//     }
//   ],
//   "totals": {
//     "missing_units_estimate": "number >= 0"
//   },
//   "need_reshoot": "boolean",
//   "global_confidence": "number 0..1"
// }
// `.trim();

// export function buildDraftPrompt({ imageId }) {
//   return `
// אתה מנוע ביקורת מדף קמעונאי מתקדם. החזר JSON תקין בלבד לפי הסכמה.
// השפה בערכי טקסט: עברית.
// אין טקסט חופשי מחוץ ל-JSON. אין להוסיף שדות שלא קיימים בסכמה.

// מטרה:
// 1) לאמוד חוסר יחידות לכל קבוצת SKU כולל עומק חסר (לא רק פער חזיתי).
// 2) להעריך רמת סדר/בלגן.
// 3) לזהות פריטים שאינם שייכים לקבוצה המקומית.

// הגדרות ניקוד (עקביות):
// - mixed_sku_score: 0=אין ערבוב, 1=ערבוב חמור.
// - alignment_score: 0=לא מיושר/מבולגן, 1=מיושר מאוד.
// - density_consistency_score: 0=צפיפות לא עקבית/עומק משתנה, 1=צפיפות עקבית/עומק אחיד.

// חוקי חישוב חסרים:
// - expected_facings: חשב לפי רוחב הקבוצה ביחס לרוחב מוצר טיפוסי באותה קבוצה (אל תגזים).
// - expected_depth: חשב לפי אזור ייחוס מלא באותה קבוצה כשיש ראיות עומק.
// - observed_facings: ספר רק חזיתות ברורות; אם יש חסימה/טשטוש—ספר שמרני והורד confidence.

// עומק (כדי לא לפספס חוסרים בצדדים):
// - הערך עומק פנימית בשלישים (שמאל/מרכז/ימין) ואז קבע observed_depth_estimate לפי MEDIAN (רוב השלישים).
// - אם שליש אחד חסר משמעותית—הורד density_consistency_score וציין זאת ב-evidence.
// - אם אין ראיות עומק מספיקות: אל תניח עומק מלא. בחר הערכת עומק חלקית (למשל 2–3 אם expected_depth=4)
//   והורד confidence + הוסף evidence "weak_depth_evidence".

// חישוב חסר (חובה להיות עקבי):
// - front_gap_units = max(0, expected_facings - observed_facings) + lying_items_multi_slot (אם רלוונטי).
// - depth_missing_units = max(0, observed_facings * (expected_depth - observed_depth_estimate)).
// - missing_units_estimate = front_gap_units + depth_missing_units.

// מוצר שוכב:
// - lying_items_multi_slot: אם מוצר שוכב/נפל חוסם כמה סלוטים חזיתיים, תן כאן את מספר הסלוטים שנחסמו.
//   אל תספור אותו כחזית רגילה אם הוא לא "facing" תקין.

// חוקי misplaced:
// - misplaced_candidates: דווח רק כשיש 2+ ראיות חזקות (למשל DIFFERENT_PRODUCT_TYPE + FALLEN_ITEM / OUT_OF_SECTION).
// - אם confidence נמוך, אם הפריט בקצה קבוצה, או אם יש חסימה/טשטוש—הימנע מהתרעת שווא.

// messiness:
// - score_0_100: 0 מסודר מאוד, 100 מבולגן מאוד.
// - level: low < 34, medium 34..66, high > 66.

// need_reshoot:
// - true אם occlusion_ratio > 0.35 או blur_score > 0.4 או glare_ratio > 0.45 או extreme_angle_score > 0.5.

// image_id: ${imageId}
// schema_version_required: ${AUDIT_SCHEMA_VERSION}
// SCHEMA:
// ${SCHEMA_CONTRACT}
// `.trim();
// }

// export function buildReviewPrompt({ imageId, draftJson }) {
//   return `
// בצע ביקורת עצמית ל-JSON מהטיוטה, תקן סתירות והחזר JSON סופי בלבד.
// השפה בערכי טקסט: עברית.
// אין טקסט חופשי מחוץ ל-JSON. אל תוסיף שדות שלא קיימים בסכמה.

// בדיקות חובה:
// 1) row_missing_units_estimate = סכום missing_units_estimate של כל הקבוצות בשורה.
// 2) totals.missing_units_estimate = סכום row_missing_units_estimate של כל השורות.
// 3) missing_units_estimate, front_gap_units, depth_missing_units לא שליליים.
// 4) expected_facings >= observed_facings; אם לא—תקן expected_facings/observed_facings באופן שמרני.
// 5) depth_missing_units > 0 רק אם expected_depth > observed_depth_estimate.
// 6) כפל facing*depth רק כשיש ראיות עומק: אם evidence חסר והעומק "חלש"—הורד confidence והוסף "weak_depth_evidence".
// 7) misplaced רק עם 2+ reason_codes ו-confidence תואם; אל תמציא פריטים.
// 8) messiness.level תואם score: low < 34, medium 34..66, high > 66.
// 9) schema_version=${AUDIT_SCHEMA_VERSION}
// 10) אל תחזיר שום תווים אחרי ה-} האחרון.

// image_id: ${imageId}
// טיוטה לתיקון:
// ${JSON.stringify(draftJson)}

// SCHEMA:
// ${SCHEMA_CONTRACT}
// `.trim();
// }

// src/prompts/auditPrompts.js
// import { AUDIT_SCHEMA_VERSION } from '../config/auditConfig.js';

// export const SCHEMA_CONTRACT = `
// {
//   "schema_version": "string",
//   "image_id": "string",
//   "quality": {
//     "blur_score": "number 0..1",
//     "glare_ratio": "number 0..1",
//     "occlusion_ratio": "number 0..1",
//     "extreme_angle_score": "number 0..1"
//   },
//   "rows": [
//     {
//       "row_index": "integer >= 0",
//       "groups": [
//         {
//           "group_id": "string",
//           "label": "string",
//           "observed_facings": "number >= 0",
//           "expected_facings": "number >= 0",
//           "expected_depth": "number >= 0",
//           "observed_depth_estimate": "number >= 0",
//           "front_gap_units": "number >= 0",
//           "depth_missing_units": "number >= 0",
//           "missing_units_estimate": "number >= 0",
//           "lying_items_multi_slot": "integer >= 0",
//           "mixed_sku_score": "number 0..1",
//           "alignment_score": "number 0..1",
//           "density_consistency_score": "number 0..1",
//           "confidence": "number 0..1",
//           "evidence": ["string"],
//           "misplaced_candidates": [
//             {
//               "position_hint": "string",
//               "reason_codes": ["string"],
//               "confidence": "number 0..1"
//             }
//           ]
//         }
//       ],
//       "row_missing_units_estimate": "number >= 0"
//     }
//   ],
//   "messiness": {
//     "score_0_100": "number 0..100",
//     "level": "low|medium|high",
//     "components": {
//       "alignment": "number 0..1",
//       "density_consistency": "number 0..1",
//       "fallen_or_tilted": "number 0..1",
//       "mixed_skus": "number 0..1",
//       "pattern_break_gaps": "number 0..1"
//     }
//   },
//   "misplaced_products": [
//     {
//       "row_index": "integer >= 0",
//       "group_id": "string",
//       "position_hint": "string",
//       "confidence": "number 0..1",
//       "reason_codes": ["string"]
//     }
//   ],
//   "totals": {
//     "missing_units_estimate": "number >= 0"
//   },
//   "row_summary": [
//     {
//       "row_index": "integer >= 0",
//       "missing_units": "number >= 0",
//       "distinct_groups": "integer >= 0"
//     }
//   ],
//   "need_reshoot": "boolean",
//   "global_confidence": "number 0..1"
// }
// `.trim();

// export function buildDraftPrompt({ imageId }) {
//   return `
// אתה מנוע ביקורת מדף קמעונאי מתקדם. החזר JSON תקין בלבד לפי הסכמה.
// השפה בערכי טקסט: עברית.
// אין טקסט חופשי מחוץ ל-JSON. אין להוסיף שדות שלא קיימים בסכמה.

// מטרה:
// 1) לאמוד חוסר יחידות לכל קבוצת SKU כולל עומק חסר (לא רק פער חזיתי).
// 2) להעריך רמת סדר/בלגן.
// 3) לזהות פריטים שאינם שייכים לקבוצה המקומית.
// 4) להחזיר row_summary (כמה חסר לכל מדף וכמה קבוצות שונות בכל מדף).

// ========================
// A) זיהוי מדפים (ROWS) — חובה, כדי לא לפספס מדפים
// ========================
// אתה חייב לזהות את *כל* המדפים האופקיים שנראים בתמונה:
// - ספור כל "מדף פיזי" (לוח מדף/מפלס) שנראה, גם אם:
//   - המדף ריק לגמרי
//   - המדף חתוך בפריים (נראה חלקית למעלה/למטה)
//   - יש חסימה/טשטוש על אזור המדף
// - העדף פיצול (split) על פני מיזוג (merge):
//   אם יש ספק אם מדובר בשני מדפים שונים — צור שני rows נפרדים,
//   והוסף evidence: "weak_row_boundary" + הורד confidence לאותו row.
// - אם יש אזור בין-מדפים מטושטש: עדיין צור row נפרד לכל מדף משוער.
// - rows חייב להיות מלא ורציף: row_index = 0..N-1 ללא דילוגים.
// - אם לא ניתן לקטלג מוצרים במדף כלשהו:
//   עדיין צור row עם group יחיד label "לא ניתן לזיהוי" והוסף evidence מתאים (BLUR/OCCLUSION/POOR_VISIBILITY).

// ========================
// B) הגדרות ניקוד (עקביות)
// ========================
// - mixed_sku_score: 0=אין ערבוב, 1=ערבוב חמור.
// - alignment_score: 0=לא מיושר/מבולגן, 1=מיושר מאוד.
// - density_consistency_score: 0=צפיפות לא עקבית/עומק משתנה, 1=צפיפות עקבית/עומק אחיד.

// ========================
// C) חוקי חישוב חסרים — פרופורציה נכונה (חורים ועומק)
// ========================
// expected_facings:
// - חשב לפי רוחב הקבוצה ביחס לרוחב מוצר טיפוסי באותה קבוצה.
// - כדי לאמוד "רוחב מוצר טיפוסי": בחר 3 מוצרים ברורים ורציפים באותה קבוצה.
//   אם אין 3—בחר את הכי דומים והוסף evidence "weak_width_estimate" והורד confidence.
// - אל תנחש קיבולת נמוכה מדי:
//   אם אותו label חוזר בשורות אחרות, השתמש בשורה המלאה ביותר כרפרנס קיבולת (expected_facings) כדי לשמור על פרופורציה עקבית.
//   במקרה ספק — העדף את הערך הגבוה יותר (כדי לא להמעיט חוסרים).

// observed_facings:
// - ספר רק חזיתות ברורות; אם יש חסימה/טשטוש—ספר שמרני והורד confidence + הוסף evidence מתאים ("POOR_VISIBILITY"/"HEAVY_OCCLUSION"/"SEVERE_BLUR").

// עומק:
// - expected_depth: חשב לפי אזור ייחוס מלא באותה קבוצה כשיש ראיות עומק. אם אותו label מופיע בשורה אחרת עם עומק ברור—השתמש בו כרפרנס.
// - observed_depth_estimate: הערך עומק בשלישים (שמאל/מרכז/ימין) וקבע לפי MEDIAN.
// - אם שליש אחד חסר משמעותית—הורד density_consistency_score והוסף evidence "uneven_depth".
// - אם אין ראיות עומק מספיקות: אל תניח עומק מלא. קבע observed_depth_estimate חלקי + הוסף "weak_depth_evidence" והורד confidence.

// ========================
// C.1) חוק רציפות ופערים בתוך רצף — למניעת פספוס חוסר
// ========================
// כל פער חזיתי הוא חוסר — גם אם הוא "בין קבוצות":
// - אם רואים רקע מדף (shelf background) באותו גובה בין שני מוצרים/בלוקים באותה שורה:
//   חייבים לספור זאת כחוסר חזיתי. אל תתייחס לזה רק כגבול בין קבוצות.
//   הוסף evidence "gap_between_groups_counted" כאשר זה קורה.

// חוק "רציפות בלוק" (Contiguity):
// - אם אותו label מופיע בשני תתי-בלוקים באותה שורה (למשל אותו מוצר גם מימין וגם משמאל):
//   1) זה נחשב "pattern_break" (שבירת דפוס).
//   2) העלה messiness.components.pattern_break_gaps.
//   3) אם באמצע יש מוצר אחר: העלה mixed_sku_score והוסף misplaced_candidates (רק אם 2+ ראיות חזקות).
//   4) אם באמצע יש פער: הוסף את הפער ל-front_gap_units לפי מספר "רוחבי מוצר טיפוסי" שנכנסים בפער.
//   הוסף evidence "pattern_break".

// חורים גלויים בשלישים:
// - הערך פערים חזיתיים בשלישים (שמאל/מרכז/ימין) וסכם אותם.
// - אם הפער נמצא במרכז (בין שני בלוקים), אל תסווג אותו כגבול קבוצות בלבד — הוא חוסר.

// ========================
// חישוב חסר (חובה להיות עקבי)
// ========================
// - front_gap_units = max(0, expected_facings - observed_facings) + lying_items_multi_slot (אם רלוונטי).
//   אכיפה: front_gap_units חייב לכלול גם פערים גלויים ברקע המדף, גם אם expected_facings "הוקטן" בגלל פיצול קבוצות.
// - depth_missing_units = max(0, observed_facings * (expected_depth - observed_depth_estimate)).
// - עיגול: depth_missing_units עגל כלפי מעלה (ceil) למספר שלם.
// - missing_units_estimate = front_gap_units + depth_missing_units.

// חורים גדולים (אכיפה פרופורציונלית):
// - אם evidence כולל "LARGE_FRONT_GAP" או "clear_frontal_gap" או "large_front_gap" או "significant_gaps":
//   front_gap_units לא יכול להיות 0/1 אם החור רחב משמעותית מרוחב מוצר.
//   במקרה כזה, חשב מחדש לפי "כמה מוצרים טיפוסיים נכנסים בחור" והוסף evidence "gap_width_based_count".

// מוצר שוכב:
// - lying_items_multi_slot: אם מוצר שוכב/נפל חוסם כמה סלוטים חזיתיים, תן כאן את מספר הסלוטים שנחסמו.
//   אל תספור אותו כחזית רגילה אם הוא לא "facing" תקין.

// misplaced:
// - misplaced_candidates: דווח רק כשיש 2+ reason_codes.
// - אם confidence נמוך, אם הפריט בקצה קבוצה, או אם יש חסימה/טשטוש—הימנע מהתרעת שווא.

// ========================
// messiness
// ========================
// - score_0_100: 0 מסודר מאוד, 100 מבולגן מאוד.
// - level: low < 34, medium 34..66, high > 66.
// - pattern_break_gaps גבוה כשיש בלוקים לא רציפים/פערים באמצע רצף.

// ========================
// need_reshoot
// ========================
// - true אם occlusion_ratio > 0.35 או blur_score > 0.4 או glare_ratio > 0.45 או extreme_angle_score > 0.5.
// - אחרת false.
// - אין לשקלל חוסרים בהחלטה זו.

// ========================
// row_summary (חובה)
// ========================
// - החזר row_summary עם פריט לכל row:
//   - row_index
//   - missing_units = row_missing_units_estimate
//   - distinct_groups = מספר הקבוצות ב-row (groups.length)

// image_id: ${imageId}
// schema_version_required: ${AUDIT_SCHEMA_VERSION}

// SCHEMA:
// ${SCHEMA_CONTRACT}
// `.trim();
// }

// export function buildReviewPrompt({ imageId, draftJson }) {
//   return `
// בצע ביקורת עצמית ל-JSON מהטיוטה, תקן סתירות והחזר JSON סופי בלבד.
// השפה בערכי טקסט: עברית.
// אין טקסט חופשי מחוץ ל-JSON. אל תוסיף שדות שלא קיימים בסכמה.

// בדיקות חובה:
// 1) row_missing_units_estimate = סכום missing_units_estimate של כל הקבוצות בשורה.
// 2) totals.missing_units_estimate = סכום row_missing_units_estimate של כל השורות.
// 3) missing_units_estimate, front_gap_units, depth_missing_units לא שליליים.
// 4) expected_facings >= observed_facings; אם לא—תקן באופן שמרני.
// 5) depth_missing_units > 0 רק אם expected_depth > observed_depth_estimate.
// 6) depth_missing_units מעוגל כלפי מעלה (ceil) למספר שלם.
// 7) אם evidence כולל LARGE_FRONT_GAP / clear_frontal_gap / large_front_gap / significant_gaps:
//    front_gap_units חייב לשקף פרופורציה אמיתית (לא 0/1 כשיש חור גדול). תקן אם צריך.
// 8) כפל facing*depth רק כשיש ראיות עומק: אם evidence חסר והעומק חלש—הורד confidence והוסף "weak_depth_evidence".
// 9) misplaced רק עם 2+ reason_codes ו-confidence תואם; אל תמציא פריטים.
// 10) messiness.level תואם score: low < 34, medium 34..66, high > 66.
// 11) schema_version=${AUDIT_SCHEMA_VERSION}
// 12) אל תחזיר שום תווים אחרי ה-} האחרון.

// בדיקות חובה ל-ROWS (שלא יפספס מדפים):
// 13) ודא ש-rows מכיל את כל המדפים האופקיים שנראים בתמונה.
//     אם יש ספק לגבי גבול בין מדפים — העדף פיצול (split) והוסף "weak_row_boundary".
// 14) row_index חייב להיות רציף 0..N-1 ללא דילוגים.
// 15) אם נוצר row "לא ניתן לזיהוי" — חייב לכלול evidence של BLUR/OCCLUSION/POOR_VISIBILITY לפי המצב.

// בדיקות חובה ל-row_summary:
// 16) row_summary קיים ומכיל בדיוק N פריטים (כמספר ה-rows).
// 17) לכל row_summary item:
//     - missing_units == rows[row_index].row_missing_units_estimate
//     - distinct_groups == rows[row_index].groups.length

// בדיקות מניעת פספוס "פער בין קבוצות":
// 18) אם groups.length >= 2 ובשורה קיימות ראיות לפערים/שבירת דפוס
//     (clear_frontal_gap / significant_gaps / large_front_gap / pattern_break),
//     אז row_missing_units_estimate לא יכול להיות 0.
//     אם יצא 0 — תקן באופן שמרני: הוסף front_gap_units מינימלי 1 לקבוצה הרלוונטית
//     והוסף evidence "gap_between_groups_counted".

// 19) אם אותו label מופיע ביותר מקבוצה אחת באותה שורה:
//     חייב להופיע evidence "pattern_break" והגדלת messiness.components.pattern_break_gaps (במסגרת 0..1).

// image_id: ${imageId}
// טיוטה לתיקון:
// ${JSON.stringify(draftJson)}

// SCHEMA:
// ${SCHEMA_CONTRACT}
// `.trim();
// }