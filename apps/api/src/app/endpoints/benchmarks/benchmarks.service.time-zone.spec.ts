/**
 * @jest-environment <rootDir>/jest-environment-tz.js
 * @jest-environment-options {"timeZone": "America/New_York"}
 */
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
import { parseDate } from '@ghostfolio/common/helper';

import { DataSource } from '@prisma/client';

import { BenchmarksService } from './benchmarks.service';

describe('BenchmarksService in a time zone behind UTC', () => {
  let benchmarksService: BenchmarksService;
  let toCurrencyAtDate: jest.Mock;
  let getBenchmarkTrades: jest.Mock;

  beforeEach(() => {
    toCurrencyAtDate = jest.fn().mockImplementation((value) => value);
    getBenchmarkTrades = jest.fn().mockResolvedValue([]);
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
        getExchangeRatesByCurrency: jest.fn().mockResolvedValue({}),
        toCurrencyAtDate
      } as unknown as ExchangeRateDataService,
      {
        getRange: jest.fn().mockResolvedValue([]),
        // The market data is stored at midnight (UTC)
        marketDataItems: jest.fn().mockResolvedValue([
          { date: new Date('2010-07-18T00:00:00.000Z'), marketPrice: 50 },
          { date: new Date('2010-07-19T00:00:00.000Z'), marketPrice: 100 }
        ])
      } as unknown as MarketDataService,
      {
        getPerformance: jest.fn().mockResolvedValue({
          chart: [
            { date: '2010-07-18', valueWithCurrencyEffect: 100 },
            { date: '2010-07-19' }
          ]
        })
      } as unknown as PortfolioService,
      {
        get: jest.fn().mockResolvedValue({ currency: 'USD', marketPrice: 200 })
      } as unknown as SymbolService,
      { getBenchmarkTrades } as unknown as ActivitiesService
    );
  });

  describe('getMarketDataForUser', () => {
    const getMarketDataForUser = ({
      endDate = parseDate('2010-07-19'),
      includeValues = false
    }: { endDate?: Date; includeValues?: boolean } = {}) => {
      return benchmarksService.getMarketDataForUser({
        endDate,
        includeValues,
        dataSource: DataSource.COINGECKO,
        dateRange: 'max',
        startDate: parseRequiredDate('2010-07-18'),
        subscription: undefined,
        symbol: 'bitcoin',
        userId: 'user-id',
        userSettings: { baseCurrency: 'USD' }
      });
    };

    it('returns the dates of the market data without a shift', async () => {
      await expect(getMarketDataForUser()).resolves.toEqual({
        marketData: [
          { date: '2010-07-18', value: 0 },
          { date: '2010-07-19', value: 100 }
        ]
      });
    });

    it('returns the end date after the market data without a shift', async () => {
      await expect(
        getMarketDataForUser({ endDate: parseDate('2010-07-20') })
      ).resolves.toEqual({
        marketData: [
          { date: '2010-07-18', value: 0 },
          { date: '2010-07-19', value: 100 },
          { date: '2010-07-20', value: 300 }
        ]
      });
    });

    it('converts a UTC trade using its calendar date', async () => {
      getBenchmarkTrades.mockResolvedValue([
        {
          date: new Date('2010-07-19T00:00:00.000Z'),
          type: 'BUY',
          quantity: 1,
          unitPrice: 10,
          fee: 0,
          currency: 'EUR'
        }
      ]);

      await getMarketDataForUser({ includeValues: true });

      expect(toCurrencyAtDate).toHaveBeenCalledWith(
        1,
        'EUR',
        'USD',
        parseDate('2010-07-19'),
        { requireHistoricalRate: true }
      );
    });
  });
});
