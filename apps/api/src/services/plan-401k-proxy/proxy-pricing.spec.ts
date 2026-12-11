import {
  estimateProxyPrice,
  smoothHistoricalProxyPrice
} from './proxy-pricing';

describe('401(k) proxy pricing', () => {
  it('rejects invalid price data', () => {
    expect(() =>
      estimateProxyPrice({
        anchorNav: 10,
        anchorProxyPrice: 0,
        proxyPrice: 11
      })
    ).toThrow('Invalid inputs');
  });

  it('anchors forward estimates and smooths historical gaps to both actual NAVs', () => {
    const inputs = {
      anchorNav: 10,
      anchorProxyPrice: 100,
      endNav: 12,
      endProxyPrice: 110
    };
    expect(estimateProxyPrice({ ...inputs, proxyPrice: 110 })).toBeCloseTo(11);
    expect(
      smoothHistoricalProxyPrice({ ...inputs, proxyPrice: 100, fraction: 0 })
    ).toBeCloseTo(10);
    expect(
      smoothHistoricalProxyPrice({ ...inputs, proxyPrice: 110, fraction: 1 })
    ).toBeCloseTo(12);
    expect(
      smoothHistoricalProxyPrice({ ...inputs, proxyPrice: 105, fraction: 0.5 })
    ).toBeCloseTo(10.5 * Math.sqrt(12 / 11));
  });
});
