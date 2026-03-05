function safeDiv(a, b) {
  return b === 0 ? 0 : a / b;
}

export function mae(values) {
  if (!values.length) {
    return 0;
  }
  return values.reduce((sum, value) => sum + Math.abs(value), 0) / values.length;
}

export function rmse(values) {
  if (!values.length) {
    return 0;
  }
  const mse = values.reduce((sum, value) => sum + value * value, 0) / values.length;
  return Math.sqrt(mse);
}

export function wmape(errors, actuals) {
  const absError = errors.reduce((sum, e) => sum + Math.abs(e), 0);
  const absActual = actuals.reduce((sum, a) => sum + Math.abs(a), 0);
  return safeDiv(absError, absActual);
}

export function classificationAccuracy(expected, predicted) {
  if (!expected.length || expected.length !== predicted.length) {
    return 0;
  }
  let correct = 0;
  for (let i = 0; i < expected.length; i += 1) {
    if (expected[i] === predicted[i]) {
      correct += 1;
    }
  }
  return correct / expected.length;
}

export function precisionRecallF1(tp, fp, fn) {
  const precision = safeDiv(tp, tp + fp);
  const recall = safeDiv(tp, tp + fn);
  const f1 = safeDiv(2 * precision * recall, precision + recall);
  return { precision, recall, f1 };
}
