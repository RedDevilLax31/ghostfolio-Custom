import {
  calculateFundEstimates,
  getProxyMovement,
  ProxyFund,
  ProxyHistory
} from './proxy-series';

describe('401(k) proxy series', () => {
  const fund: ProxyFund = {
    observations: [
      { date: new Date('2024-01-02T00:00:00Z'), marketPrice: 10 },
      { date: new Date('2024-01-04T00:00:00Z'), marketPrice: 15 }
    ],
    distributions: [],
    proxySymbol: 'ETF',
    priorProxySymbol: null,
    proxyEffectiveDate: null
  };
  const history: ProxyHistory = {
    prices: [
      { date: '2024-01-02', price: 100 },
      { date: '2024-01-03', price: 110 },
      { date: '2024-01-04', price: 120 },
      { date: '2024-01-05', price: 125 },
      { date: '2024-01-06', price: 132 }
    ],
    quote: {
      date: '2024-01-06',
      price: 132,
      quoteAt: new Date('2024-01-06T16:00:00Z')
    }
  };

  it('smooths gaps to actual endpoints and reanchors forward estimates', () => {
    const result = calculateFundEstimates({
      fund,
      histories: { ETF: history }
    });
    expect(result.map(({ date }) => date.toISOString().slice(0, 10))).toEqual([
      '2024-01-03',
      '2024-01-05',
      '2024-01-06'
    ]);
    expect(result[0].kind).toBe('RETROSPECTIVE');
    expect(result[0].marketPrice).toBeCloseTo(11 * Math.sqrt(15 / 12));
    expect(result[1].marketPrice).toBeCloseTo((15 * 125) / 120);
    expect(result[2].marketPrice).toBeCloseTo((15 * 132) / 120);
    expect(result[2].kind).toBe('DIRECT');
  });

  it('continues estimating across fund distributions', () => {
    const result = calculateFundEstimates({
      fund: {
        ...fund,
        distributions: [
          { date: new Date('2024-01-03T00:00:00Z') },
          { date: new Date('2024-01-06T00:00:00Z') }
        ]
      },
      histories: { ETF: history }
    });
    expect(result.map(({ date }) => date.toISOString().slice(0, 10))).toEqual([
      '2024-01-03',
      '2024-01-05',
      '2024-01-06'
    ]);
    expect(result[0].marketPrice).toBeCloseTo(11 * Math.sqrt(15 / 12));
    expect(result[2].marketPrice).toBeCloseTo(16.5);
  });

  it('uses split-adjusted price returns without reinvesting proxy dividends', () => {
    const result = calculateFundEstimates({
      fund: { ...fund, observations: [fund.observations[0]] },
      histories: {
        ETF: {
          prices: [
            { date: '2024-01-02', price: 100 },
            { date: '2024-01-03', price: 99 },
            { date: '2024-01-04', price: 105 }
          ],
          quote: {
            date: '2024-01-04',
            price: 105,
            quoteAt: new Date('2024-01-04T16:00:00Z')
          }
        }
      }
    });
    expect(result.map(({ marketPrice }) => marketPrice)).toEqual([
      expect.closeTo(9.9),
      expect.closeTo(10.5)
    ]);
  });

  it('does not use a proxy observation more than four days before an anchor', () => {
    expect(
      calculateFundEstimates({
        fund: {
          ...fund,
          observations: [
            { date: new Date('2024-01-10T00:00:00Z'), marketPrice: 10 }
          ]
        },
        histories: {
          ETF: {
            prices: [
              { date: '2024-01-05', price: 100 },
              { date: '2024-01-11', price: 105 }
            ],
            quote: {
              date: '2024-01-11',
              price: 105,
              quoteAt: new Date('2024-01-11T16:00:00Z')
            }
          }
        }
      })
    ).toEqual([]);
  });

  it('follows proxy changes one-for-one even with extensive NAV history', () => {
    const date = (offset: number) => new Date(Date.UTC(2024, 0, 1 + offset));
    const observations = Array.from({ length: 17 }, (_, index) => ({
      date: date(index),
      marketPrice: 10 * 1.015 ** index
    }));
    const prices = observations.map(({ date: day }, index) => ({
      date: day.toISOString().slice(0, 10),
      price: 100 * 1.01 ** index
    }));
    const quote = {
      date: date(17).toISOString().slice(0, 10),
      price: 100 * 1.01 ** 17,
      quoteAt: new Date('2024-01-18T16:00:00Z')
    };
    const result = calculateFundEstimates({
      fund: { ...fund, observations },
      histories: { ETF: { prices: [...prices, quote], quote } }
    });
    expect(result.at(-1)).toEqual(
      expect.objectContaining({
        kind: 'DIRECT',
        marketPrice: expect.closeTo(observations[16].marketPrice * 1.01)
      })
    );
  });

  it('links proxy returns across a dated benchmark change without mixing prices', () => {
    expect(
      getProxyMovement({
        fund: {
          priorProxySymbol: 'OLD',
          proxyEffectiveDate: new Date('2023-12-29T00:00:00Z'),
          proxySymbol: 'NEW'
        },
        histories: {
          OLD: {
            prices: [
              { date: '2023-12-27', price: 100 },
              { date: '2023-12-28', price: 110 }
            ]
          },
          NEW: {
            prices: [
              { date: '2023-12-28', price: 200 },
              { date: '2023-12-29', price: 220 }
            ]
          }
        },
        start: '2023-12-27',
        end: '2023-12-29'
      })
    ).toBeCloseTo(1.21);
  });
});
