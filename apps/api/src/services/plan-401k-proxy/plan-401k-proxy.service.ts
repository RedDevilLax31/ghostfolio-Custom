import { YahooFinanceService } from '@ghostfolio/api/services/data-provider/yahoo-finance/yahoo-finance.service';
import { PrismaService } from '@ghostfolio/api/services/prisma/prisma.service';
import { RedisCacheService } from '@ghostfolio/api/services/redis-cache/redis-cache.service';
import { Plan401kPriceStatus } from '@ghostfolio/common/interfaces/plan-401k-price-status.interface';

import { Injectable, Logger } from '@nestjs/common';
import { DataSource, Prisma } from '@prisma/client';

import { PLAN_401K_PROXY_SYMBOLS } from './plan-401k-mappings';
import { calculateFundEstimates, ProxyHistory } from './proxy-series';

@Injectable()
export class Plan401kProxyService {
  private readonly logger = new Logger(Plan401kProxyService.name);

  public constructor(
    private readonly prisma: PrismaService,
    private readonly yahooFinance: YahooFinanceService,
    private readonly redisCache: RedisCacheService
  ) {}

  public async refresh({ userId }: { userId?: string } = {}) {
    const funds = await this.prisma.plan401kFund.findMany({
      where: {
        proxySymbol: { not: null },
        ...(userId ? { symbolProfile: { userId } } : {})
      },
      select: {
        symbolProfileId: true,
        proxySymbol: true,
        priorProxySymbol: true
      }
    });
    if (!funds.length) {
      return;
    }

    const results = await Promise.allSettled(
      PLAN_401K_PROXY_SYMBOLS.map(async (symbol) => ({
        symbol,
        history: await this.yahooFinance.getPlan401kProxyHistory(symbol)
      }))
    );
    const histories: Record<string, ProxyHistory> = {};
    for (const result of results) {
      if (result.status === 'rejected') {
        this.logger.warn(
          `Could not load a 401(k) proxy series: ${result.reason}`
        );
        continue;
      }
      const { history, symbol } = result.value;
      const prices = new Map(
        history.prices.map(({ date, price }) => [date, price])
      );
      if (history.quote) {
        prices.set(history.quote.date, history.quote.price);
      }
      histories[symbol] = {
        ...history,
        prices: [...prices]
          .map(([date, price]) => ({ date, price }))
          .sort((a, b) => a.date.localeCompare(b.date))
      };
    }

    for (const fund of funds) {
      if (!fund.proxySymbol || !histories[fund.proxySymbol]) {
        await this.prisma.plan401kFund.update({
          where: { symbolProfileId: fund.symbolProfileId },
          data: { lastError: 'Proxy price history is unavailable' }
        });
        continue;
      }
      try {
        await this.refreshFund(fund.symbolProfileId, histories);
      } catch (error) {
        this.logger.error('Could not refresh a 401(k) proxy fund', error);
        await this.prisma.plan401kFund.update({
          where: { symbolProfileId: fund.symbolProfileId },
          data: { lastError: 'Proxy recalculation failed' }
        });
      }
    }
  }

  public async getPriceStatuses(userId: string) {
    const now = new Date();
    const today = new Date(`${now.toISOString().slice(0, 10)}T00:00:00.000Z`);
    const funds = await this.prisma.plan401kFund.findMany({
      where: { symbolProfile: { userId } },
      include: {
        symbolProfile: { select: { symbol: true } },
        observations: {
          where: { date: { lte: today } },
          orderBy: { date: 'desc' },
          take: 1
        },
        estimates: {
          where: { date: { lte: today } },
          orderBy: { date: 'desc' },
          take: 1
        }
      }
    });
    if (!funds.length) {
      return new Map<string, Plan401kPriceStatus>();
    }

    const symbols = funds.map(({ symbolProfile }) => symbolProfile.symbol);
    const latestPrices = await this.prisma.$queryRaw<
      { symbol: string; date: Date; marketPrice: number }[]
    >(Prisma.sql`
      SELECT DISTINCT ON ("symbol") "symbol", "date", "marketPrice"
      FROM "MarketData"
      WHERE "dataSource" = 'MANUAL'::"DataSource"
        AND "symbol" IN (${Prisma.join(symbols)})
        AND "date" <= ${today}
      ORDER BY "symbol", "date" DESC
    `);
    const pricesBySymbol = new Map(
      latestPrices.map((price) => [price.symbol, price])
    );
    return new Map(
      funds.map((fund): [string, Plan401kPriceStatus] => {
        const nav = fund.observations[0];
        const estimate = fund.estimates[0];
        const price = pricesBySymbol.get(fund.symbolProfile.symbol);
        const matchesActual =
          !!price &&
          !!nav &&
          price.date.getTime() === nav.date.getTime() &&
          price.marketPrice === nav.marketPrice;
        const matchesEstimate =
          !!price &&
          !!estimate &&
          price.date.getTime() === estimate.date.getTime() &&
          price.marketPrice === estimate.marketPrice;
        let kind: Plan401kPriceStatus['kind'] = 'UNKNOWN';
        if (!fund.proxySymbol) {
          kind = 'UNPROXIED';
        } else if (matchesActual && nav.date.getTime() === today.getTime()) {
          kind = 'ACTUAL';
        } else if (fund.lastError) {
          kind = 'STALE';
        } else if (matchesActual) {
          kind = 'STALE';
        } else if (matchesEstimate) {
          kind =
            estimate.proxyQuoteAt &&
            now.getTime() - estimate.proxyQuoteAt.getTime() <= 72 * 3600000
              ? estimate.kind
              : 'STALE';
        }
        return [
          fund.symbolProfile.symbol,
          {
            kind,
            isEstimate: matchesEstimate && !matchesActual,
            ...(nav ? { lastNavDate: nav.date.toISOString() } : {}),
            ...(price ? { priceDate: price.date.toISOString() } : {}),
            ...(matchesEstimate && estimate?.proxyQuoteAt
              ? { proxyQuoteAt: estimate.proxyQuoteAt.toISOString() }
              : {}),
            ...(fund.proxySymbol
              ? {
                  proxySymbol: matchesEstimate
                    ? estimate.proxySymbol
                    : fund.proxySymbol
                }
              : {})
          }
        ];
      })
    );
  }

  public async invalidateCache({
    symbols,
    userId
  }: {
    symbols: string[];
    userId: string;
  }) {
    for (const symbol of new Set(symbols)) {
      await this.redisCache.remove(
        this.redisCache.getQuoteKey({ dataSource: DataSource.MANUAL, symbol })
      );
    }
    await this.redisCache.removePortfolioSnapshotsByUserId({ userId });
  }

  private async refreshFund(
    symbolProfileId: string,
    histories: Record<string, ProxyHistory>
  ) {
    const profile = await this.prisma.$transaction(
      async (transaction) => {
        const fund = await transaction.plan401kFund.findUniqueOrThrow({
          where: { symbolProfileId },
          include: {
            symbolProfile: true,
            observations: { orderBy: { date: 'asc' } },
            distributions: true,
            estimates: true
          }
        });
        if (!fund.proxySymbol) {
          return undefined;
        }

        const computed = calculateFundEstimates({
          fund: { ...fund, proxySymbol: fund.proxySymbol },
          histories
        });
        const latestNav = fund.observations.at(-1);
        const quote = histories[fund.proxySymbol]?.quote;
        const newestStoredQuote = fund.estimates.reduce(
          (latest, { proxyQuoteAt }) =>
            Math.max(latest, proxyQuoteAt?.getTime() ?? 0),
          0
        );
        const actualIsCurrent =
          latestNav &&
          quote &&
          latestNav.date.toISOString().slice(0, 10) >= quote.date;
        const hasCurrentCandidate = computed.some(({ proxyQuoteAt }) =>
          proxyQuoteAt
            ? proxyQuoteAt.getTime() === quote?.quoteAt.getTime()
            : false
        );
        if (
          !quote ||
          quote.quoteAt.getTime() < newestStoredQuote ||
          (!actualIsCurrent && !hasCurrentCandidate)
        ) {
          await transaction.plan401kFund.update({
            where: { symbolProfileId },
            data: {
              lastRefreshAt: new Date(),
              lastError: 'No comparable current proxy movement is available'
            }
          });
          return fund.symbolProfile;
        }

        const occupied = await transaction.marketData.findMany({
          where: {
            dataSource: DataSource.MANUAL,
            symbol: fund.symbolProfile.symbol,
            date: { in: computed.map(({ date }) => date) }
          },
          select: { date: true, marketPrice: true }
        });
        const occupiedByDate = new Map(
          occupied.map((item) => [item.date.getTime(), item.marketPrice])
        );
        const existingByDate = new Map(
          fund.estimates.map((estimate) => [estimate.date.getTime(), estimate])
        );
        const navDates = new Set(
          fund.observations.map(({ date }) => date.getTime())
        );
        const estimates = computed.filter(({ date }) => {
          const time = date.getTime();
          const existingPrice = occupiedByDate.get(time);
          const previousEstimate = existingByDate.get(time);
          return (
            !navDates.has(time) &&
            (existingPrice === undefined ||
              existingPrice === previousEstimate?.marketPrice)
          );
        });
        const replaced = estimates.flatMap(({ date }) => {
          const previous = existingByDate.get(date.getTime());
          return previous ? [previous] : [];
        });
        if (replaced.length) {
          await transaction.marketData.deleteMany({
            where: {
              dataSource: DataSource.MANUAL,
              symbol: fund.symbolProfile.symbol,
              OR: replaced.map(({ date, marketPrice }) => ({
                date,
                marketPrice
              }))
            }
          });
          await transaction.plan401kEstimate.deleteMany({
            where: {
              symbolProfileId,
              date: { in: replaced.map(({ date }) => date) }
            }
          });
        }
        if (estimates.length) {
          await transaction.marketData.createMany({
            data: estimates.map(({ date, marketPrice, proxyQuoteAt }) => ({
              dataSource: DataSource.MANUAL,
              date,
              marketPrice,
              state: proxyQuoteAt ? 'INTRADAY' : 'CLOSE',
              symbol: fund.symbolProfile.symbol
            }))
          });
          await transaction.plan401kEstimate.createMany({
            data: estimates.map((estimate) => ({
              ...estimate,
              symbolProfileId
            }))
          });
        }

        const hasCurrentEstimate =
          quote &&
          estimates.some(
            ({ proxyQuoteAt }) =>
              proxyQuoteAt?.getTime() === quote.quoteAt.getTime()
          );
        await transaction.plan401kFund.update({
          where: { symbolProfileId },
          data: {
            lastRefreshAt: new Date(),
            lastError:
              hasCurrentEstimate || actualIsCurrent
                ? null
                : 'No comparable current proxy movement is available'
          }
        });
        return fund.symbolProfile;
      },
      {
        isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
        timeout: 300000
      }
    );
    if (profile?.userId) {
      await this.invalidateCache({
        symbols: [profile.symbol],
        userId: profile.userId
      });
    }
  }
}
