import {
  activityDummyData,
  assetProfileDummyData
} from '@ghostfolio/api/services/portfolio/calculator/portfolio-calculator-test-utils';
import { TAG_ID_DIVIDEND_REINVESTMENT } from '@ghostfolio/common/config';
import { Activity } from '@ghostfolio/common/interfaces';

import { DataSource } from '@prisma/client';

import { getPersonalContributionHistory } from './personal-contribution';

describe('getPersonalContributionHistory', () => {
  const makeActivity = (overrides: Partial<Activity> = {}): Activity => ({
    ...activityDummyData,
    assetProfile: {
      ...assetProfileDummyData,
      currency: 'USD',
      dataSource: DataSource.MANUAL,
      name: 'Fund',
      symbol: 'FUND',
      userId: undefined
    },
    date: new Date('2020-01-01T12:00:00Z'),
    fee: 0,
    quantity: 10,
    type: 'BUY',
    unitPrice: 10,
    ...overrides
  });
  const chart = [
    { date: '2019-12-31' },
    { date: '2020-01-02' },
    { date: '2020-01-03' }
  ];
  const tag = (id: string, name: string) => ({ id, name, userId: null });
  const toCurrencyAtDate = jest.fn().mockResolvedValue(1);
  const exchangeRateDataService = { toCurrencyAtDate };

  beforeEach(() => {
    toCurrencyAtDate.mockReset().mockResolvedValue(1);
  });

  it('accumulates personal buys, preserving zero, sale behavior and excluded transaction types', async () => {
    const companyMatch = tag('match', '401(k) Company Match');
    const activities = [
      makeActivity(),
      makeActivity({ personalContribution: 25 }),
      makeActivity({ personalContribution: 0 }),
      makeActivity({ tags: [companyMatch] }),
      makeActivity({ personalContribution: 5, tags: [companyMatch] }),
      makeActivity({
        tags: [tag(TAG_ID_DIVIDEND_REINVESTMENT, 'Dividend Reinvestment')]
      }),
      makeActivity({
        comment:
          '401(k) source: Pre-tax Contributions; activity: Fund Transfers; posting date: 2020-01-01'
      }),
      makeActivity({ type: 'SELL', date: new Date('2020-01-02T12:00:00Z') }),
      makeActivity({ date: new Date('2020-01-03T12:00:00Z') })
    ];

    await expect(
      getPersonalContributionHistory({
        activities,
        chart,
        exchangeRateDataService,
        userCurrency: 'USD'
      })
    ).resolves.toEqual([0, 130, 230]);
    expect(toCurrencyAtDate).toHaveBeenCalledTimes(2);
  });

  it('excludes untagged company match imports unless a contribution is entered', async () => {
    const comment =
      '401(k) source: Post-2003 Company Match (Restricted); activity: Other; posting date: 2020-01-01';

    await expect(
      getPersonalContributionHistory({
        activities: [
          makeActivity({ comment }),
          makeActivity({ comment, personalContribution: 5 })
        ],
        chart: [{ date: '2020-01-02' }],
        exchangeRateDataService,
        userCurrency: 'USD'
      })
    ).resolves.toEqual([5]);
  });

  it('includes pre-range transactions and converts explicit and inferred amounts using historical rates', async () => {
    toCurrencyAtDate.mockResolvedValue(0.8);
    await expect(
      getPersonalContributionHistory({
        activities: [
          makeActivity({ currency: 'EUR', personalContribution: 50 }),
          makeActivity({ currency: 'EUR' })
        ],
        chart: [{ date: '2020-01-02' }],
        exchangeRateDataService,
        userCurrency: 'USD'
      })
    ).resolves.toEqual([120]);
    expect(toCurrencyAtDate).toHaveBeenCalledTimes(1);
    expect(toCurrencyAtDate).toHaveBeenCalledWith(
      1,
      'EUR',
      'USD',
      expect.any(Date),
      { requireHistoricalRate: true }
    );
  });

  it('returns unavailable instead of partial totals when a historical rate is missing', async () => {
    toCurrencyAtDate.mockResolvedValue(undefined);
    await expect(
      getPersonalContributionHistory({
        activities: [makeActivity({ currency: 'EUR' })],
        chart,
        exchangeRateDataService,
        userCurrency: 'USD'
      })
    ).resolves.toBeUndefined();
  });
});
