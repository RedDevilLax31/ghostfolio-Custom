export function estimateProxyPrice({
  anchorNav,
  anchorProxyPrice,
  proxyPrice
}: {
  anchorNav: number;
  anchorProxyPrice: number;
  proxyPrice: number;
}) {
  if (
    !Number.isFinite(anchorNav) ||
    !Number.isFinite(anchorProxyPrice) ||
    !Number.isFinite(proxyPrice) ||
    anchorNav <= 0 ||
    anchorProxyPrice <= 0 ||
    proxyPrice <= 0
  ) {
    throw new Error('Invalid inputs for proxy price estimation');
  }

  const estimate = anchorNav * (proxyPrice / anchorProxyPrice);
  if (!Number.isFinite(estimate) || estimate <= 0) {
    throw new Error('Proxy price estimate is not finite and positive');
  }
  return estimate;
}

export function smoothHistoricalProxyPrice({
  endNav,
  endProxyPrice,
  fraction,
  ...inputs
}: Parameters<typeof estimateProxyPrice>[0] & {
  endNav: number;
  endProxyPrice: number;
  fraction: number;
}) {
  if (
    !Number.isFinite(endNav) ||
    endNav <= 0 ||
    !Number.isFinite(fraction) ||
    fraction < 0 ||
    fraction > 1
  ) {
    throw new Error('Invalid inputs for historical proxy smoothing');
  }

  const estimate = estimateProxyPrice(inputs);
  const endEstimate = estimateProxyPrice({
    ...inputs,
    proxyPrice: endProxyPrice
  });
  const smoothed =
    estimate * Math.exp(fraction * Math.log(endNav / endEstimate));
  if (!Number.isFinite(smoothed) || smoothed <= 0) {
    throw new Error('Smoothed proxy price is not finite and positive');
  }
  return smoothed;
}
