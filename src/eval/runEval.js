import fs from 'fs';
import path from 'path';
import { mae, rmse, wmape, classificationAccuracy, precisionRecallF1 } from './metrics.js';

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, 'utf-8'));
}

function toMessinessLabel(score) {
  if (score < 30) {
    return 'low';
  }
  if (score < 60) {
    return 'medium';
  }
  return 'high';
}

function main() {
  const gtPath = process.argv[2];
  const predPath = process.argv[3];
  if (!gtPath || !predPath) {
    // eslint-disable-next-line no-console
    console.error('Usage: node src/eval/runEval.js <ground_truth.json> <predictions.json>');
    process.exit(1);
  }

  const gt = readJson(path.resolve(gtPath));
  const pred = readJson(path.resolve(predPath));

  const gtByImage = new Map(gt.map((x) => [x.image_id, x]));
  const predByImage = new Map(pred.map((x) => [x.image_id, x]));
  const imageIds = [...gtByImage.keys()].filter((id) => predByImage.has(id));

  const missingErrors = [];
  const missingActuals = [];
  const messinessErrors = [];
  const messinessExpectedLabels = [];
  const messinessPredLabels = [];
  let tp = 0;
  let fp = 0;
  let fn = 0;

  for (const imageId of imageIds) {
    const g = gtByImage.get(imageId);
    const p = predByImage.get(imageId);

    const gMissing = Number(g?.totals?.missing_units_estimate || 0);
    const pMissing = Number(p?.totals?.missing_units_estimate || 0);
    missingErrors.push(pMissing - gMissing);
    missingActuals.push(gMissing);

    const gMessiness = Number(g?.messiness?.score_0_100 || 0);
    const pMessiness = Number(p?.messiness?.score_0_100 || 0);
    messinessErrors.push(pMessiness - gMessiness);
    messinessExpectedLabels.push(toMessinessLabel(gMessiness));
    messinessPredLabels.push(toMessinessLabel(pMessiness));

    const gtSet = new Set((g?.misplaced_products || []).map((x) => x.position_hint));
    const predSet = new Set((p?.misplaced_products || []).map((x) => x.position_hint));
    for (const pos of predSet) {
      if (gtSet.has(pos)) {
        tp += 1;
      } else {
        fp += 1;
      }
    }
    for (const pos of gtSet) {
      if (!predSet.has(pos)) {
        fn += 1;
      }
    }
  }

  const prf = precisionRecallF1(tp, fp, fn);

  const report = {
    compared_images: imageIds.length,
    missing_units: {
      mae: mae(missingErrors),
      rmse: rmse(missingErrors),
      wmape: wmape(missingErrors, missingActuals),
    },
    messiness: {
      score_mae: mae(messinessErrors),
      score_rmse: rmse(messinessErrors),
      level_accuracy: classificationAccuracy(messinessExpectedLabels, messinessPredLabels),
    },
    misplaced_detection: prf,
  };

  // eslint-disable-next-line no-console
  console.log(JSON.stringify(report, null, 2));
}

main();
