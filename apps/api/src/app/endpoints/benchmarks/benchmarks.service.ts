import { ActivitiesService } from '@ghostfolio/api/services/activities/activities.service';
import { BenchmarkService } from '@ghostfolio/api/services/benchmark/benchmark.service';
import { ExchangeRateDataService } from '@ghostfolio/api/services/exchange-rate-data/exchange-rate-data.service';
import { MarketDataService } from '@ghostfolio/api/services/market-data/market-data.service';
import { PortfolioService } from '@ghostfolio/api/services/portfolio/portfolio.service';
import { SymbolService } from '@ghostfolio/api/services/symbol/symbol.service';
import { DEFAULT_CURRENCY } from '@ghostfolio/common/config';
import { DATE_FORMAT, parseDate, resetHours } from '@ghostfolio/common/helper';
import {
  AssetProfileIdentifier,
  BenchmarkMarketDataDetailsResponse,
  Filter,
  HistoricalDataItem,
  NullableLineChartItem,
  UserSettings
} from '@ghostfolio/common/interfaces';
import { DateRange, UserWithSettings } from '@ghostfolio/common/types';

import { utc } from '@date-fns/utc';
import { Injectable, Logger } from '@nestjs/common';
import { Big } from 'big.js';
import { format, isSameDay, min } from 'date-fns';
import { isNumber } from 'lodash-es';

@Injectable()
export class BenchmarksService {
  private readonly logger = new Logger(BenchmarksService.name);

  public constructor(
    private readonly benchmarkService: BenchmarkService,
    private readonly exchangeRateDataService: ExchangeRateDataService,
    private readonly marketDataService: MarketDataService,
    private readonly portfolioService: PortfolioService,
    private readonly symbolService: SymbolService,
    private readonly activitiesService: ActivitiesService
  ) {}

  public async getMarketDataForUser({
    dataSource,
    dateRange,
    endDate = new Date(),
    filters,
    includeValues = false,
    startDate,
    subscription,
    symbol,
    userId,
    userSettings,
    withExcludedAccounts
  }: {
    dateRange: DateRange;
    endDate?: Date;
    filters?: Filter[];
    includeValues?: boolean;
    startDate: Date;
    subscription: UserWithSettings['subscription'];
    userId: string;
    userSettings: UserSettings;
    withExcludedAccounts?: boolean;
  } & AssetProfileIdentifier): Promise<BenchmarkMarketDataDetailsResponse> {
    const marketData: { date: string; value: number }[] = [];
    const pricesByDate = new Map<string, number>();
    const userCurrency = userSettings.baseCurrency ?? DEFAULT_CURRENCY;

    const { chart = [], hasErrors } =
      await this.portfolioService.getPerformance({
        dateRange,
        filters,
        userId,
        withExcludedAccounts
      });

    const chartDates = chart.flatMap(({ date }) => {
      const parsedDate = parseDate(date);

      return parsedDate ? [resetHours(parsedDate)] : [];
    });

    const [currentSymbolItem, marketDataItems] = await Promise.all([
      this.symbolService.get({
        subscription,
        dataGatheringItem: {
          dataSource,
          symbol
        }
      }),
      this.marketDataService.marketDataItems({
        orderBy: {
          date: 'asc'
        },
        where: {
          dataSource,
          symbol,
          date: {
            in: chartDates
          }
        }
      })
    ]);

    if (!currentSymbolItem) {
      this.logger.error(
        `No current market price is available for ${symbol} (${dataSource})`
      );

      return { marketData };
    }

    const [baselineDate] = chartDates;

    if (!baselineDate) {
      return { marketData };
    }

    // The market data of the benchmark can start after the baseline date.
    // In this case, the first market data item is the start and there is no
    // value before it.
    const [firstMarketDataItem] = marketDataItems;
    const marketPriceAtStartDate = firstMarketDataItem?.marketPrice;

    if (!marketPriceAtStartDate) {
      this.logger.error(
        `No historical market data has been found for ${symbol} (${dataSource}) since ${format(
          baselineDate,
          DATE_FORMAT,
          { in: utc }
        )}`
      );

      return { marketData };
    }

    if (!isSameDay(firstMarketDataItem.date, baselineDate)) {
      // If market data exists before the baseline date, the market data at
      // the baseline date is missing and the benchmark does not start later
      const [marketDataItemBeforeBaselineDate] =
        await this.marketDataService.getRange({
          assetProfileIdentifiers: [{ dataSource, symbol }],
          dateQuery: { lt: baselineDate },
          take: 1
        });

      if (marketDataItemBeforeBaselineDate) {
        this.logger.error(
          `No historical market data has been found for ${symbol} (${dataSource}) at ${format(
            baselineDate,
            DATE_FORMAT,
            { in: utc }
          )}`
        );

        return { marketData };
      }

      this.logger.warn(
        `The market data of ${symbol} (${dataSource}) starts at ${format(
          firstMarketDataItem.date,
          DATE_FORMAT,
          { in: utc }
        )}, after the baseline date ${format(baselineDate, DATE_FORMAT, { in: utc })}`
      );
    }

    const exchangeRates =
      await this.exchangeRateDataService.getExchangeRatesByCurrency({
        currencies: currentSymbolItem.currency
          ? [currentSymbolItem.currency]
          : [],
        startDate: min([baselineDate, startDate]),
        targetCurrency: userCurrency
      });

    // TODO: Format the keys of the exchange rates in UTC, together with the
    // market data in the portfolio calculator
    const exchangeRateAtStartDate =
      exchangeRates[`${currentSymbolItem.currency}${userCurrency}`]?.[
        format(firstMarketDataItem.date, DATE_FORMAT)
      ];

    for (const marketDataItem of marketDataItems) {
      const exchangeRate =
        exchangeRates[`${currentSymbolItem.currency}${userCurrency}`]?.[
          format(marketDataItem.date, DATE_FORMAT)
        ];

      const exchangeRateFactor =
        isNumber(exchangeRateAtStartDate) && isNumber(exchangeRate)
          ? exchangeRate / exchangeRateAtStartDate
          : 1;

      marketData.push({
        date: format(marketDataItem.date, DATE_FORMAT, { in: utc }),
        value:
          marketPriceAtStartDate === 0
            ? 0
            : this.benchmarkService.calculateChangeInPercentage(
                marketPriceAtStartDate,
                marketDataItem.marketPrice * exchangeRateFactor
              ) * 100
      });
      pricesByDate.set(
        format(marketDataItem.date, DATE_FORMAT, { in: utc }),
        marketDataItem.marketPrice
      );
    }

    const lastMarketDataItem = marketData.at(-1);
    const lastMarketDataDate = lastMarketDataItem
      ? parseDate(lastMarketDataItem.date)
      : undefined;
    const includesEndDate = lastMarketDataDate
      ? isSameDay(lastMarketDataDate, endDate)
      : false;

    if (currentSymbolItem?.marketPrice && !includesEndDate) {
      const exchangeRate =
        exchangeRates[`${currentSymbolItem.currency}${userCurrency}`]?.[
          format(endDate, DATE_FORMAT)
        ];

      const exchangeRateFactor =
        isNumber(exchangeRateAtStartDate) && isNumber(exchangeRate)
          ? exchangeRate / exchangeRateAtStartDate
          : 1;

      marketData.push({
        date: format(endDate, DATE_FORMAT),
        value:
          this.benchmarkService.calculateChangeInPercentage(
            marketPriceAtStartDate,
            currentSymbolItem.marketPrice * exchangeRateFactor
          ) * 100
      });
      pricesByDate.set(
        format(endDate, DATE_FORMAT),
        currentSymbolItem.marketPrice
      );
    }

    return {
      marketData,
      ...(includeValues
        ? await this.getHypotheticalPerformance({
            benchmarkCurrency: currentSymbolItem.currency,
            chart,
            filters,
            hasErrors,
            marketData,
            pricesByDate,
            userCurrency,
            userId
          })
        : {})
    };
  }

  private async getHypotheticalPerformance({
    benchmarkCurrency,
    chart,
    filters,
    hasErrors,
    marketData,
    pricesByDate,
    userCurrency,
    userId
  }: {
    benchmarkCurrency?: string;
    chart: HistoricalDataItem[];
    filters?: Filter[];
    hasErrors: boolean;
    marketData: { date: string; value: number }[];
    pricesByDate: Map<string, number>;
    userCurrency: string;
    userId: string;
  }): Promise<{
    hypotheticalGain: NullableLineChartItem[];
    hypotheticalValue: NullableLineChartItem[];
  }> {
    const unavailable = () => ({
      hypotheticalGain: marketData.map(({ date }) => ({ date, value: null })),
      hypotheticalValue: marketData.map(({ date }) => ({ date, value: null }))
    });
    const baseline = chart[0];
    const openingValue = baseline?.valueWithCurrencyEffect;

    if (
      hasErrors ||
      !benchmarkCurrency ||
      !Number.isFinite(openingValue) ||
      openingValue! < 0 ||
      marketData[0]?.date !== baseline?.date
    ) {
      return unavailable();
    }

    const lastDate = marketData[marketData.length - 1].date;
    const trades = await this.activitiesService.getBenchmarkTrades({
      after: new Date(
        new Date(`${baseline!.date}T00:00:00.000Z`).getTime() + 86_400_000
      ),
      before: new Date(
        new Date(`${lastDate}T00:00:00.000Z`).getTime() + 86_400_000
      ),
      filters,
      userId
    });

    const convertedPrices = new Map<string, number | undefined>();
    for (let i = 0; i < marketData.length; i += 25) {
      await Promise.all(
        marketData.slice(i, i + 25).map(async ({ date }) => {
          const price = pricesByDate.get(date);
          const converted =
            price && price > 0
              ? await this.exchangeRateDataService.toCurrencyAtDate(
                  price,
                  benchmarkCurrency,
                  userCurrency,
                  parseDate(date)!,
                  { requireHistoricalRate: true }
                )
              : undefined;
          convertedPrices.set(date, converted);
        })
      );
    }

    const convertedTrades: {
      date: string;
      type: string;
      value: number | undefined;
      fee: number | undefined;
    }[] = [];
    for (let i = 0; i < trades.length; i += 25) {
      const batch = await Promise.all(
        trades.slice(i, i + 25).map(async (trade) => {
          const amount = new Big(trade.quantity).mul(trade.unitPrice);
          const currency = trade.currency ?? trade.SymbolProfile.currency;
          const date = format(trade.date, DATE_FORMAT, { in: utc });
          const rate = currency
            ? await this.exchangeRateDataService.toCurrencyAtDate(
                1,
                currency,
                userCurrency,
                parseDate(date)!,
                { requireHistoricalRate: true }
              )
            : undefined;
          const validRate =
            typeof rate === 'number' && Number.isFinite(rate) && rate > 0
              ? rate
              : undefined;
          return {
            date,
            value:
              validRate === undefined
                ? undefined
                : amount.mul(validRate).toNumber(),
            fee:
              validRate === undefined
                ? undefined
                : new Big(trade.fee).mul(validRate).toNumber(),
            type: trade.type
          };
        })
      );
      convertedTrades.push(...batch);
    }

    let units: Big | undefined;
    let netInvestment = new Big(openingValue!);
    let tradeIndex = 0;
    let valid = true;

    const items = marketData.map(({ date }, index) => {
      const price = convertedPrices.get(date);
      if (!Number.isFinite(price) || price! <= 0) {
        valid = false;
      }

      if (index === 0 && valid) {
        units = netInvestment.div(price!);
      }

      while (
        tradeIndex < convertedTrades.length &&
        convertedTrades[tradeIndex].date <= date
      ) {
        const trade = convertedTrades[tradeIndex++];
        if (
          trade.date !== date ||
          !Number.isFinite(trade.value) ||
          !Number.isFinite(trade.fee) ||
          trade.value! < 0 ||
          trade.fee! < 0
        ) {
          valid = false;
        }
        if (valid) {
          const flow = new Big(trade.value!).mul(trade.type === 'BUY' ? 1 : -1);
          const nextUnits = units!.plus(flow.div(price!));
          if (nextUnits.lt(0)) {
            valid = false;
          } else {
            units = nextUnits;
            netInvestment = netInvestment.plus(flow).plus(trade.fee!);
          }
        }
      }

      const balance = valid ? units!.mul(price!) : undefined;
      return {
        date,
        gain: balance ? balance.minus(netInvestment).toNumber() : null,
        value: balance ? balance.toNumber() : null
      };
    });

    return {
      hypotheticalGain: items.map(({ date, gain }) => ({ date, value: gain })),
      hypotheticalValue: items.map(({ date, value }) => ({ date, value }))
    };
  }
}
