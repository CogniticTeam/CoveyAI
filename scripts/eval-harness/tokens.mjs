// Fixed copy of the token estimate, so a change to the product's estimator cannot move the metric.
export function tokens(text) {
  const rest = text.replace(/[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]+/g, '').length;
  return Math.ceil((text.length - rest) * 0.9 + rest / 3.8);
}
