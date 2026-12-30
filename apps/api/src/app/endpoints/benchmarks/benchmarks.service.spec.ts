import { parseRequiredDate } from '@ghostfolio/api/helper/date.test-utils';
import { ActivitiesService } from '@ghostfolio/api/services/activities/activities.service';
import { BenchmarkService } from '@ghostfolio/api/services/benchmark/benchmark.service';
import { DataProviderService } from '@ghostfolio/api/services/data-provider/data-provider.service';
import { ExchangeRateDataService } from '@ghostfolio/api/services/exchange-rate-data/exchange-rate-data.service';
import { MarketDataService } from '@ghostfolio/api/services/market-data/market-data.service';
import { PortfolioService } from '@ghostfolio/api/services/portfolio/portfolio.service';
import { PrismaService } from '@ghostfolio/api/services/prisma/prisma.service';
import { PropertyService } from '@ghostfolio/api/services/property/property.service';
import { RedisCacheService } from '@ghostfolio/api/services/redis-cache/redis-cache.service';
import { SymbolProfileService } from '@ghostfolio/api/services/symbol-profile/symbol-profile.service';
import { SymbolService } from '@ghostfolio/api/services/symbol/symbol.service';
import { SubscriptionType } from '@ghostfolio/common/enums';
import { parseDate } from '@ghostfolio/common/helper';
import { UserWithSettings } from '@ghostfolio/common/types';

import { DataSource } from '@prisma/client';

import { BenchmarksService } from './benchmarks.service';

describe('BenchmarksService', () => {
  let benchmarksService: BenchmarksService;
  let get: jest.Mock;
  let getExchangeRatesByCurrency: jest.Mock;
  let getPerformance: jest.Mock;
  let getRange: jest.Mock;
  let marketDataItems: jest.Mock;
  let getBenchmarkTrades: jest.Mock;
  let toCurrencyAtDate: jest.Mock;

  beforeEach(() => {
    get = jest.fn().mockResolvedValue({ currency: 'USD', marketPrice: 200 });
    getExchangeRatesByCurrency = jest.fn().mockResolvedValue({});
    getPerformance = jest.fn().mockResolvedValue({
      chart: [
        { date: '2009-01-01' },
        { date: '2009-06-01' },
        { date: '2010-07-18' },
        { date: '2010-07-19' }
      ]
    });
    getRange = jest.fn().mockResolvedValue([]);
    marketDataItems = jest.fn();
    getBenchmarkTrades = jest.fn().mockResolvedValue([]);
    toCurrencyAtDate = jest.fn().mockImplementation((value) => value);

    benchmarksService = new BenchmarksService(
      new BenchmarkService(
        {} as DataProviderService,
        {} as MarketDataService,
        {} as PrismaService,
        {} as PropertyService,
        {} as RedisCacheService,
        {} as SymbolProfileService
      ),
      {
        getExchangeRatesByCurrency,
        toCurrencyAtDate
      } as unknown as ExchangeRateDataService,
      { getRange, marketDataItems } as unknown as MarketDataService,
      { getPerformance } as unknown as PortfolioService,
      { get } as unknown as SymbolService,
      { getBenchmarkTrades } as unknown as ActivitiesService
    );
  });

  describe('getMarketDataForUser', () => {
    const getMarketDataForUser = ({
      endDate = parseDate('2010-07-19'),
      includeValues = false,
      subscription
    }: {
      endDate?: Date;
      includeValues?: boolean;
      subscription?: UserWithSettings['subscription'];
    } = {}) => {
      return benchmarksService.getMarketDataForUser({
        endDate,
        includeValues,
        subscription,
        dataSource: DataSource.COINGECKO,
        dateRange: 'max',
        startDate: parseRequiredDate('2009-01-02'),
        symbol: 'bitcoin',
        userId: 'user-id',
        userSettings: { baseCurrency: 'CHF' }
      });
    };

    it('gets the current market price with the subscription of the user', async () => {
      const subscription = {
        type: SubscriptionType.Basic
      } as UserWithSettings['subscription'];

      marketDataItems.mockResolvedValue([]);

      await getMarketDataForUser({ subscription });

      expect(get).toHaveBeenCalledWith({
        subscription,
        dataGatheringItem: {
          dataSource: DataSource.COINGECKO,
          symbol: 'bitcoin'
        }
      });
    });

    it('calculates the change since the baseline date', async () => {
      marketDataItems.mockResolvedValue([
        { date: new Date('2009-01-01'), marketPrice: 50 },
        { date: new Date('2009-06-01'), marketPrice: 25 },
        { date: new Date('2010-07-18'), marketPrice: 75 },
        { date: new Date('2010-07-19'), marketPrice: 100 }
      ]);

      await expect(getMarketDataForUser()).resolves.toEqual({
        marketData: [
          { date: '2009-01-01', value: 0 },
          { date: '2009-06-01', value: -50 },
          { date: '2010-07-18', value: 50 },
          { date: '2010-07-19', value: 100 }
        ]
      });

      expect(getRange).not.toHaveBeenCalled();
    });

    it('returns no values before the market data of the benchmark starts', async () => {
      marketDataItems.mockResolvedValue([
        { date: new Date('2010-07-18'), marketPrice: 50 },
        { date: new Date('2010-07-19'), marketPrice: 100 }
      ]);

      await expect(getMarketDataForUser()).resolves.toEqual({
        marketData: [
          { date: '2010-07-18', value: 0 },
          { date: '2010-07-19', value: 100 }
        ]
      });

      expect(getRange).toHaveBeenCalledWith({
        assetProfileIdentifiers: [
          { dataSource: DataSource.COINGECKO, symbol: 'bitcoin' }
        ],
        dateQuery: { lt: new Date('2009-01-01') },
        take: 1
      });

      expect(marketDataItems).toHaveBeenCalledWith(
        expect.objectContaining({ orderBy: { date: 'asc' } })
      );
    });

    it('uses the exchange rate at the start of the market data', async () => {
      getExchangeRatesByCurrency.mockResolvedValue({
        USDCHF: {
          '2009-01-01': 2,
          '2009-06-01': 2,
          '2010-07-18': 1,
          '2010-07-19': 1.5
        }
      });

      marketDataItems.mockResolvedValue([
        { date: new Date('2010-07-18'), marketPrice: 50 },
        { date: new Date('2010-07-19'), marketPrice: 100 }
      ]);

      await expect(getMarketDataForUser()).resolves.toEqual({
        marketData: [
          { date: '2010-07-18', value: 0 },
          { date: '2010-07-19', value: 200 }
        ]
      });
    });

    it('calculates the value at the end date since the start of the market data', async () => {
      getExchangeRatesByCurrency.mockResolvedValue({
        USDCHF: {
          '2009-01-01': 2,
          '2010-07-18': 1,
          '2010-07-19': 1,
          '2010-07-20': 1.5
        }
      });

      marketDataItems.mockResolvedValue([
        { date: new Date('2010-07-18'), marketPrice: 50 },
        { date: new Date('2010-07-19'), marketPrice: 100 }
      ]);

      await expect(
        getMarketDataForUser({ endDate: parseDate('2010-07-20') })
      ).resolves.toEqual({
        marketData: [
          { date: '2010-07-18', value: 0 },
          { date: '2010-07-19', value: 100 },
          { date: '2010-07-20', value: 500 }
        ]
      });
    });

    it('returns no market data if the market data at the baseline date is missing', async () => {
      getRange.mockResolvedValue([
        { date: new Date('2008-12-31'), marketPrice: 40 }
      ]);

      marketDataItems.mockResolvedValue([
        { date: new Date('2010-07-18'), marketPrice: 50 },
        { date: new Date('2010-07-19'), marketPrice: 100 }
      ]);

      await expect(getMarketDataForUser()).resolves.toEqual({
        marketData: []
      });

      expect(getExchangeRatesByCurrency).not.toHaveBeenCalled();
    });

    it('returns no market data if the benchmark has none', async () => {
      marketDataItems.mockResolvedValue([]);

      await expect(getMarketDataForUser()).resolves.toEqual({
        marketData: []
      });
    });

    it('simulates filtered buys and sells with fees at benchmark prices', async () => {
      getPerformance.mockResolvedValue({
        chart: [
          { date: '2010-07-17', valueWithCurrencyEffect: 1000 },
          { date: '2010-07-18' },
          { date: '2010-07-19' }
        ],
        hasErrors: false
      });
      marketDataItems.mockResolvedValue([
        { date: parseDate('2010-07-17'), marketPrice: 100 },
        { date: parseDate('2010-07-18'), marketPrice: 110 },
        { date: parseDate('2010-07-19'), marketPrice: 120 }
      ]);
      getBenchmarkTrades.mockResolvedValue([
        {
          date: parseDate('2010-07-18'),
          type: 'BUY',
          quantity: 1,
          unitPrice: 100,
          fee: 10,
          currency: 'CHF'
        },
        {
          date: parseDate('2010-07-19'),
          type: 'SELL',
          quantity: 1,
          unitPrice: 125,
          fee: 5,
          currency: 'CHF'
        }
      ]);

      const result = await getMarketDataForUser({ includeValues: true });

      expect(result.hypotheticalGain).toEqual([
        { date: '2010-07-17', value: 0 },
        { date: '2010-07-18', value: 90 },
        { date: '2010-07-19', value: expect.closeTo(194.090909, 5) }
      ]);
      expect(result.hypotheticalValue).toEqual([
        { date: '2010-07-17', value: 1000 },
        { date: '2010-07-18', value: 1200 },
        { date: '2010-07-19', value: expect.closeTo(1184.090909, 5) }
      ]);
      expect(getBenchmarkTrades).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: 'user-id',
          after: new Date('2010-07-18T00:00:00Z'),
          before: new Date('2010-07-20T00:00:00Z')
        })
      );
      expect(toCurrencyAtDate).toHaveBeenCalledWith(
        110,
        'USD',
        'CHF',
        parseDate('2010-07-18'),
        { requireHistoricalRate: true }
      );
    });

    it('uses date-specific exchange rates and does not invent missing rates', async () => {
      getPerformance.mockResolvedValue({
        chart: [
          { date: '2010-07-17', valueWithCurrencyEffect: 100 },
          { date: '2010-07-18' },
          { date: '2010-07-19' }
        ],
        hasErrors: false
      });
      marketDataItems.mockResolvedValue([
        { date: parseDate('2010-07-17'), marketPrice: 100 },
        { date: parseDate('2010-07-18'), marketPrice: 100 },
        { date: parseDate('2010-07-19'), marketPrice: 100 }
      ]);
      toCurrencyAtDate.mockImplementation((value, _from, _to, date) =>
        date.getDate() === 17
          ? value
          : date.getDate() === 18
            ? value * 2
            : undefined
      );

      const result = await getMarketDataForUser({ includeValues: true });
      expect(result.hypotheticalGain).toEqual([
        { date: '2010-07-17', value: 0 },
        { date: '2010-07-18', value: 100 },
        { date: '2010-07-19', value: null }
      ]);
      expect(result.hypotheticalValue).toEqual([
        { date: '2010-07-17', value: 100 },
        { date: '2010-07-18', value: 200 },
        { date: '2010-07-19', value: null }
      ]);
    });

    it('marks the simulation unavailable after a missing trade price or excessive withdrawal', async () => {
      getPerformance.mockResolvedValue({
        chart: [
          { date: '2010-07-17', valueWithCurrencyEffect: 100 },
          { date: '2010-07-19' }
        ],
        hasErrors: false
      });
      marketDataItems.mockResolvedValue([
        { date: parseDate('2010-07-17'), marketPrice: 100 },
        { date: parseDate('2010-07-19'), marketPrice: 120 }
      ]);
      const sell = {
        date: parseDate('2010-07-18'),
        type: 'SELL',
        quantity: 1,
        unitPrice: 200,
        fee: 0,
        currency: 'CHF'
      };
      getBenchmarkTrades.mockResolvedValue([sell]);

      const missingPrice = await getMarketDataForUser({ includeValues: true });
      expect(missingPrice.hypotheticalGain).toEqual([
        { date: '2010-07-17', value: 0 },
        { date: '2010-07-19', value: null }
      ]);
      expect(missingPrice.hypotheticalValue).toEqual([
        { date: '2010-07-17', value: 100 },
        { date: '2010-07-19', value: null }
      ]);

      sell.date = parseDate('2010-07-19');
      const excessiveWithdrawal = await getMarketDataForUser({
        includeValues: true
      });
      expect(excessiveWithdrawal.hypotheticalGain).toEqual([
        { date: '2010-07-17', value: 0 },
        { date: '2010-07-19', value: null }
      ]);
      expect(excessiveWithdrawal.hypotheticalValue).toEqual([
        { date: '2010-07-17', value: 100 },
        { date: '2010-07-19', value: null }
      ]);
    });

    it('does not guess when a trade exchange rate is missing', async () => {
      getPerformance.mockResolvedValue({
        chart: [
          { date: '2010-07-17', valueWithCurrencyEffect: 100 },
          { date: '2010-07-19' }
        ],
        hasErrors: false
      });
      marketDataItems.mockResolvedValue([
        { date: parseDate('2010-07-17'), marketPrice: 100 },
        { date: parseDate('2010-07-19'), marketPrice: 120 }
      ]);
      getBenchmarkTrades.mockResolvedValue([
        {
          date: parseDate('2010-07-19'),
          type: 'BUY',
          quantity: 1,
          unitPrice: 10,
          fee: 0,
          currency: 'EUR'
        }
      ]);
      toCurrencyAtDate.mockImplementation((value, from) =>
        from === 'EUR' ? undefined : value
      );

      const result = await getMarketDataForUser({ includeValues: true });
      expect(result.hypotheticalGain).toEqual([
        { date: '2010-07-17', value: 0 },
        { date: '2010-07-19', value: null }
      ]);
      expect(result.hypotheticalValue).toEqual([
        { date: '2010-07-17', value: 100 },
        { date: '2010-07-19', value: null }
      ]);
    });

    it('returns a zero balance rather than unavailable for an empty portfolio', async () => {
      getPerformance.mockResolvedValue({
        chart: [
          { date: '2010-07-17', valueWithCurrencyEffect: 0 },
          { date: '2010-07-19' }
        ],
        hasErrors: false
      });
      marketDataItems.mockResolvedValue([
        { date: parseDate('2010-07-17'), marketPrice: 100 },
        { date: parseDate('2010-07-19'), marketPrice: 120 }
      ]);

      const result = await getMarketDataForUser({ includeValues: true });
      expect(result.hypotheticalGain).toEqual([
        { date: '2010-07-17', value: 0 },
        { date: '2010-07-19', value: 0 }
      ]);
      expect(result.hypotheticalValue).toEqual([
        { date: '2010-07-17', value: 0 },
        { date: '2010-07-19', value: 0 }
      ]);
    });

    it('marks both amounts unavailable when the opening value is missing', async () => {
      getPerformance.mockResolvedValue({
        chart: [{ date: '2010-07-17' }, { date: '2010-07-19' }],
        hasErrors: false
      });
      marketDataItems.mockResolvedValue([
        { date: parseDate('2010-07-17'), marketPrice: 100 },
        { date: parseDate('2010-07-19'), marketPrice: 120 }
      ]);

      const result = await getMarketDataForUser({ includeValues: true });
      const unavailable = [
        { date: '2010-07-17', value: null },
        { date: '2010-07-19', value: null }
      ];
      expect(result.hypotheticalGain).toEqual(unavailable);
      expect(result.hypotheticalValue).toEqual(unavailable);
      expect(getBenchmarkTrades).not.toHaveBeenCalled();
    });

    it('does not fetch or return hypothetical values when they are not authorized', async () => {
      marketDataItems.mockResolvedValue([
        { date: parseDate('2009-01-01'), marketPrice: 100 },
        { date: parseDate('2010-07-19'), marketPrice: 120 }
      ]);

      const result = await getMarketDataForUser();
      expect(result).not.toHaveProperty('hypotheticalGain');
      expect(result).not.toHaveProperty('hypotheticalValue');
      expect(getBenchmarkTrades).not.toHaveBeenCalled();
    });
  });
});
