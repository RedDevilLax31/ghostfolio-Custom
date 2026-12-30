import { AssetProfileChangedEvent } from '@ghostfolio/api/events/asset-profile-changed.event';
import { PortfolioChangedEvent } from '@ghostfolio/api/events/portfolio-changed.event';
import { WHERE_ACCOUNT_NOT_EXCLUDED } from '@ghostfolio/api/helper/account.helper';
import {
  getTagsWithDraftTag,
  isActivityInFuture,
  isDraftTagToBeAssigned,
  WHERE_ACTIVITY_NOT_DRAFT
} from '@ghostfolio/api/helper/activity.helper';
import { LogPerformance } from '@ghostfolio/api/interceptors/performance-logging/performance-logging.interceptor';
import { AccountBalanceService } from '@ghostfolio/api/services/account-balance/account-balance.service';
import { AccountService } from '@ghostfolio/api/services/account/account.service';
import { CashDetails } from '@ghostfolio/api/services/account/interfaces/cash-details.interface';
import { adjustActivityBySplits } from '@ghostfolio/api/services/asset-profile-split/asset-profile-split.helper';
import { AssetProfileSplitService } from '@ghostfolio/api/services/asset-profile-split/asset-profile-split.service';
import { BenchmarkService } from '@ghostfolio/api/services/benchmark/benchmark.service';
import { DataProviderService } from '@ghostfolio/api/services/data-provider/data-provider.service';
import { ExchangeRateDataService } from '@ghostfolio/api/services/exchange-rate-data/exchange-rate-data.service';
import { MarketDataService } from '@ghostfolio/api/services/market-data/market-data.service';
import { PrismaService } from '@ghostfolio/api/services/prisma/prisma.service';
import { DataGatheringService } from '@ghostfolio/api/services/queues/data-gathering/data-gathering.service';
import { SymbolProfileService } from '@ghostfolio/api/services/symbol-profile/symbol-profile.service';
import { TagService } from '@ghostfolio/api/services/tag/tag.service';
import {
  DATA_GATHERING_QUEUE_PRIORITY_HIGH,
  GATHER_ASSET_PROFILE_COOLDOWN_IN_MS,
  GATHER_ASSET_PROFILE_PROCESS_JOB_NAME,
  GATHER_ASSET_PROFILE_PROCESS_JOB_OPTIONS,
  NON_INVESTMENT_ACTIVITY_TYPES,
  TAG_ID_DRAFT,
  TAG_ID_DIVIDEND_REINVESTMENT,
  TAG_ID_EXCLUDE_FROM_ANALYSIS
} from '@ghostfolio/common/config';
import {
  canDeleteAssetProfile,
  canUseCustomAssetProfileSymbol,
  getAssetProfileIdentifier,
  getStartOfUtcDateOfTomorrow,
  hasGhostfolioPrefix,
  isAccountBalanceInFuture,
  isDraftActivity,
  resetHours
} from '@ghostfolio/common/helper';
import {
  ActivitiesResponse,
  ActivityAssetOption,
  Activity,
  AssetProfileIdentifier,
  DividendReinvestmentCandidate,
  DividendReinvestmentReviewResponse,
  DividendReinvestmentSubmitResponse,
  EnhancedAssetProfile,
  Filter
} from '@ghostfolio/common/interfaces';
import { OrderWithAccount } from '@ghostfolio/common/types';

import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import {
  AssetClass,
  AssetSubClass,
  DataSource,
  Order,
  Prisma,
  Tag,
  Type as ActivityType
} from '@prisma/client';
import { Big } from 'big.js';
import { endOfDay, isAfter } from 'date-fns';
import { groupBy, omit, uniqBy } from 'lodash-es';
import { randomUUID } from 'node:crypto';

@Injectable()
export class ActivitiesService {
  public constructor(
    private readonly accountBalanceService: AccountBalanceService,
    private readonly accountService: AccountService,
    private readonly assetProfileSplitService: AssetProfileSplitService,
    private readonly benchmarkService: BenchmarkService,
    private readonly dataGatheringService: DataGatheringService,
    private readonly dataProviderService: DataProviderService,
    private readonly eventEmitter: EventEmitter2,
    private readonly exchangeRateDataService: ExchangeRateDataService,
    private readonly marketDataService: MarketDataService,
    private readonly prismaService: PrismaService,
    private readonly symbolProfileService: SymbolProfileService,
    private readonly tagService: TagService
  ) {}

  /**
   * Permanently adjusts the BUY and SELL activities of an asset profile before
   * the split date: the quantity is multiplied by numerator / denominator and
   * the unit price divided by it. A note is appended to each comment.
   */
  public async applyStockSplit({
    dataSource,
    date,
    denominator,
    numerator,
    symbol,
    userId
  }: {
    date: Date;
    denominator: number;
    numerator: number;
    userId: string;
  } & AssetProfileIdentifier): Promise<{ count: number }> {
    const ratio = new Big(numerator).div(denominator);
    const note = `${numerator}-for-${denominator} stock split on ${date.toISOString().slice(0, 10)} (qty x${ratio.toNumber()}, price /${ratio.toNumber()})`;

    const activities = await this.prismaService.order.findMany({
      select: { comment: true, id: true, quantity: true, unitPrice: true },
      where: {
        date: { lt: resetHours(date) },
        SymbolProfile: { dataSource, symbol },
        type: { in: [ActivityType.BUY, ActivityType.SELL] },
        userId
      }
    });

    if (activities.length === 0) {
      return { count: 0 };
    }

    await this.prismaService.$transaction(
      activities.map(({ comment, id, quantity, unitPrice }) => {
        return this.prismaService.order.update({
          data: {
            comment: comment ? `${comment}\n${note}` : note,
            quantity: new Big(quantity).mul(ratio).toNumber(),
            unitPrice: new Big(unitPrice).div(ratio).toNumber()
          },
          where: { id }
        });
      })
    );

    this.eventEmitter.emit(
      PortfolioChangedEvent.getName(),
      new PortfolioChangedEvent({ userId })
    );

    return { count: activities.length };
  }

  public async reviewDividendReinvestments({
    activityTypes,
    draftsOnly,
    endDate,
    filters,
    startDate,
    userId
  }: {
    activityTypes?: ActivityType[];
    draftsOnly?: boolean;
    endDate?: Date;
    filters?: Filter[];
    startDate?: Date;
    userId: string;
  }): Promise<DividendReinvestmentReviewResponse> {
    if (
      activityTypes?.length &&
      !activityTypes.includes(ActivityType.DIVIDEND)
    ) {
      return { activities: [] };
    }

    const dividends = await this.prismaService.order.findMany({
      include: {
        account: { select: { name: true } },
        SymbolProfile: {
          select: { currency: true, dataSource: true, name: true, symbol: true }
        }
      },
      orderBy: [{ date: 'asc' }, { id: 'asc' }],
      where: this.getWhereClause({
        draftsOnly,
        endDate,
        filters,
        includeDrafts: true,
        startDate,
        types: [ActivityType.DIVIDEND],
        userId,
        withExcludedAccountsAndActivities: true
      })
    });

    if (dividends.length === 0) {
      return { activities: [] };
    }

    const dateRanges = dividends.map(({ date }) => this.getUtcDateRange(date));
    const minDate = new Date(
      Math.min(...dateRanges.map(({ start }) => start.getTime()))
    );
    const maxDate = new Date(
      Math.max(...dateRanges.map(({ end }) => end.getTime()))
    );
    const assetProfiles = uniqBy(
      dividends.map(({ SymbolProfile }) => ({
        dataSource: SymbolProfile.dataSource,
        symbol: SymbolProfile.symbol
      })),
      ({ dataSource, symbol }) => `${dataSource}:${symbol}`
    );
    const buys = await this.prismaService.order.findMany({
      include: {
        account: { select: { name: true } },
        SymbolProfile: {
          select: { currency: true, dataSource: true, symbol: true }
        }
      },
      where: {
        date: { gte: minDate, lte: maxDate },
        SymbolProfile: {
          OR: assetProfiles.map(({ dataSource, symbol }) => ({
            dataSource,
            symbol
          }))
        },
        type: ActivityType.BUY,
        userId
      }
    });

    const allLinks = await this.prismaService.dividendReinvestmentLink.findMany(
      {
        include: {
          buyActivity: {
            include: {
              account: { select: { name: true } },
              SymbolProfile: {
                select: { currency: true, dataSource: true, symbol: true }
              },
              tags: { select: { id: true } }
            }
          }
        },
        where: {
          OR: [
            { dividendActivityId: { in: dividends.map(({ id }) => id) } },
            { buyActivityId: { in: buys.map(({ id }) => id) } }
          ]
        }
      }
    );
    const linkedByDividendId = new Map(
      allLinks.map((link) => [link.dividendActivityId, link])
    );
    const linkedDividendByBuyId = new Map(
      allLinks.map((link) => [link.buyActivityId, link.dividendActivityId])
    );
    let linkedCount = 0;
    for (const link of allLinks) {
      if (
        !link.buyActivity.tags.some(
          ({ id }) => id === TAG_ID_DIVIDEND_REINVESTMENT
        )
      ) {
        await this.prismaService.order.update({
          data: { tags: { connect: { id: TAG_ID_DIVIDEND_REINVESTMENT } } },
          where: { id: link.buyActivityId }
        });
        linkedCount++;
      }
    }
    const matchingBuysByDividend = new Map(
      dividends.map((dividend) => [
        dividend.id,
        buys.filter((buy) => {
          return this.isMatchingDividendBuy(dividend, buy);
        })
      ])
    );
    const dividendsByMatchingBuyId = new Map<string, number>();

    for (const [dividendId, matchingBuys] of matchingBuysByDividend) {
      if (linkedByDividendId.has(dividendId)) {
        continue;
      }

      for (const buy of matchingBuys) {
        if (!linkedDividendByBuyId.has(buy.id)) {
          dividendsByMatchingBuyId.set(
            buy.id,
            (dividendsByMatchingBuyId.get(buy.id) ?? 0) + 1
          );
        }
      }
    }

    for (const dividend of dividends) {
      const matchingBuys = matchingBuysByDividend.get(dividend.id) ?? [];
      if (
        linkedByDividendId.has(dividend.id) ||
        matchingBuys.length !== 1 ||
        dividendsByMatchingBuyId.get(matchingBuys[0].id) !== 1 ||
        linkedDividendByBuyId.has(matchingBuys[0].id)
      ) {
        continue;
      }

      if (
        await this.tagAndLinkDividendReinvestment({
          buyId: matchingBuys[0].id,
          dividendId: dividend.id
        })
      ) {
        linkedCount += 1;
      }
    }

    const currentLinks =
      await this.prismaService.dividendReinvestmentLink.findMany({
        include: {
          buyActivity: {
            include: {
              account: { select: { name: true } },
              SymbolProfile: {
                select: { currency: true, dataSource: true, symbol: true }
              },
              tags: { select: { id: true } }
            }
          }
        },
        where: {
          dividendActivityId: { in: dividends.map(({ id }) => id) }
        }
      });
    for (const link of currentLinks) {
      linkedByDividendId.set(link.dividendActivityId, link);
      linkedDividendByBuyId.set(link.buyActivityId, link.dividendActivityId);
    }

    if (linkedCount > 0) {
      this.eventEmitter.emit(
        PortfolioChangedEvent.getName(),
        new PortfolioChangedEvent({ userId })
      );
    }

    const dividendsNeedingEstimates = dividends.filter((dividend) => {
      return (
        !linkedByDividendId.has(dividend.id) &&
        (dividend.currency ?? dividend.SymbolProfile.currency) ===
          dividend.SymbolProfile.currency &&
        new Big(dividend.quantity).mul(dividend.unitPrice).gt(0)
      );
    });
    const historicalPrices = dividendsNeedingEstimates.length
      ? await this.prismaService.marketData.findMany({
          orderBy: { date: 'desc' },
          select: {
            dataSource: true,
            date: true,
            marketPrice: true,
            symbol: true
          },
          where: {
            OR: dividendsNeedingEstimates.map((dividend) => {
              const { end, start } = this.getUtcDateRange(dividend.date);

              return {
                dataSource: dividend.SymbolProfile.dataSource,
                date: {
                  gte: new Date(start.getTime() - 7 * 24 * 60 * 60 * 1000),
                  lte: end
                },
                marketPrice: { gt: 0 },
                symbol: dividend.SymbolProfile.symbol
              };
            })
          }
        })
      : [];
    const priceEstimateByDividendId = new Map(
      dividendsNeedingEstimates.flatMap((dividend) => {
        const { end, start } = this.getUtcDateRange(dividend.date);
        const price = historicalPrices.find(
          ({ dataSource, date, marketPrice, symbol }) => {
            return (
              dataSource === dividend.SymbolProfile.dataSource &&
              symbol === dividend.SymbolProfile.symbol &&
              date >= new Date(start.getTime() - 7 * 24 * 60 * 60 * 1000) &&
              date <= end &&
              Number.isFinite(marketPrice) &&
              marketPrice > 0
            );
          }
        );

        return price ? [[dividend.id, price] as const] : [];
      })
    );

    const activities: DividendReinvestmentCandidate[] = dividends.map(
      (dividend) => {
        const link = linkedByDividendId.get(dividend.id);
        const matchingBuys = matchingBuysByDividend.get(dividend.id) ?? [];
        const linkedBuy = link?.buyActivity;
        const displayedBuys = linkedBuy ? [linkedBuy] : matchingBuys;
        const priceEstimate = priceEstimateByDividendId.get(dividend.id);
        const hasAmbiguousMatch =
          matchingBuys.some((buy) => {
            return (
              linkedDividendByBuyId.has(buy.id) &&
              linkedDividendByBuyId.get(buy.id) !== dividend.id
            );
          }) ||
          matchingBuys.some((buy) => {
            return (
              !linkedDividendByBuyId.has(buy.id) &&
              dividendsByMatchingBuyId.get(buy.id) !== 1
            );
          });

        return {
          accountName: dividend.account?.name ?? null,
          currency: dividend.currency ?? dividend.SymbolProfile.currency,
          dataSource: dividend.SymbolProfile.dataSource,
          date: dividend.date.toISOString(),
          id: dividend.id,
          matchingBuys: displayedBuys.map((buy) => ({
            accountName: buy.account?.name ?? null,
            currency: buy.currency ?? buy.SymbolProfile.currency,
            date: buy.date.toISOString(),
            fee: buy.fee,
            id: buy.id,
            isLinkedToOtherDividend:
              linkedDividendByBuyId.has(buy.id) &&
              linkedDividendByBuyId.get(buy.id) !== dividend.id,
            quantity: buy.quantity,
            unitPrice: buy.unitPrice
          })),
          name: dividend.SymbolProfile.name ?? dividend.SymbolProfile.symbol,
          payout: new Big(dividend.quantity).mul(dividend.unitPrice).toNumber(),
          priceDate: priceEstimate?.date?.toISOString(),
          priceEstimate: priceEstimate?.marketPrice,
          quantityEstimate: priceEstimate
            ? new Big(dividend.quantity)
                .mul(dividend.unitPrice)
                .div(priceEstimate.marketPrice)
                .toNumber()
            : undefined,
          status: link
            ? 'LINKED'
            : matchingBuys.length || hasAmbiguousMatch
              ? 'AMBIGUOUS'
              : 'ELIGIBLE',
          symbol: dividend.SymbolProfile.symbol
        };
      }
    );

    return { activities };
  }

  public async getDividendReinvestmentEstimate({
    dividendId,
    userId
  }: {
    dividendId: string;
    userId: string;
  }) {
    const dividend = await this.prismaService.order.findFirst({
      include: {
        SymbolProfile: {
          select: { currency: true, dataSource: true, symbol: true }
        },
        dividendReinvestmentDividend: { select: { buyActivityId: true } }
      },
      where: { id: dividendId, type: ActivityType.DIVIDEND, userId }
    });

    if (!dividend) {
      throw new NotFoundException('Dividend not found');
    }

    const price = await this.getDividendPriceEstimate(dividend);
    return {
      hasDividendReinvestment: !!dividend.dividendReinvestmentDividend,
      priceDate: price?.date.toISOString(),
      unitPrice: price?.marketPrice,
      quantity: price
        ? new Big(dividend.quantity)
            .mul(dividend.unitPrice)
            .div(price.marketPrice)
            .toNumber()
        : undefined
    };
  }

  public async createDividendReinvestmentActivity({
    allowUnlinked,
    data,
    dividendId
  }: {
    allowUnlinked: boolean;
    data: Parameters<ActivitiesService['createActivity']>[0];
    dividendId: string;
  }) {
    const userId = data.userId;
    if (data.type !== ActivityType.BUY || data.updateAccountBalance) {
      throw new ConflictException(
        'A reinvestment must be a buy without a cash balance update'
      );
    }

    const activity = await this.prismaService.$transaction(async (prisma) => {
      const dividend = await prisma.order.findFirst({
        include: {
          SymbolProfile: {
            select: { currency: true, dataSource: true, symbol: true }
          },
          dividendReinvestmentDividend: { select: { buyActivityId: true } }
        },
        where: { id: dividendId, type: ActivityType.DIVIDEND, userId }
      });
      if (!dividend) {
        throw new NotFoundException('Dividend not found');
      }
      if (dividend.dividendReinvestmentDividend && !allowUnlinked) {
        throw new ConflictException({
          code: 'REINVESTMENT_ALREADY_LINKED',
          message: 'A linked reinvestment buy already exists'
        });
      }
      const profile =
        data.SymbolProfile.connectOrCreate?.where.dataSource_symbol;
      if (
        profile?.dataSource !== dividend.SymbolProfile.dataSource ||
        profile?.symbol !== dividend.SymbolProfile.symbol
      ) {
        throw new ConflictException(
          'The buy must match the dividend account, asset, currency, date, and payout'
        );
      }
      if (
        data.quantity <= 0 ||
        data.unitPrice <= 0 ||
        !this.isMatchingDividendBuy(dividend, {
          accountId: data.accountId ?? null,
          currency: data.currency ?? null,
          date: data.date instanceof Date ? data.date : new Date(data.date),
          fee: data.fee,
          quantity: data.quantity,
          SymbolProfile: dividend.SymbolProfile,
          symbolProfileId: dividend.symbolProfileId,
          unitPrice: data.unitPrice
        })
      ) {
        throw new ConflictException(
          'The buy must match the dividend account, asset, currency, date, and payout'
        );
      }

      data.tags = [
        ...(data.tags ?? []).filter(
          ({ id }) => id !== TAG_ID_DIVIDEND_REINVESTMENT
        ),
        { id: TAG_ID_DIVIDEND_REINVESTMENT }
      ];
      const buy = await this.createActivity(data, {
        deferEvents: true,
        reuseManualAssetProfile: true,
        transaction: prisma
      });
      if (
        buy.quantity <= 0 ||
        buy.unitPrice <= 0 ||
        !this.isMatchingDividendBuy(dividend, buy)
      ) {
        throw new ConflictException(
          'The buy must match the dividend account, asset, currency, date, and payout'
        );
      }
      if (!dividend.dividendReinvestmentDividend) {
        try {
          await prisma.dividendReinvestmentLink.create({
            data: { buyActivityId: buy.id, dividendActivityId: dividend.id }
          });
        } catch (error) {
          if (
            error instanceof Prisma.PrismaClientKnownRequestError &&
            error.code === 'P2002'
          ) {
            throw new ConflictException({
              code: 'REINVESTMENT_ALREADY_LINKED',
              message: 'A linked reinvestment buy already exists'
            });
          }
          throw error;
        }
      }
      return buy;
    });
    this.emitActivityCreated(activity);
    return activity;
  }

  public async createDividendReinvestments({
    dividendIds,
    userId
  }: {
    dividendIds: string[];
    userId: string;
  }): Promise<DividendReinvestmentSubmitResponse> {
    const dividends = await this.prismaService.order.findMany({
      include: {
        account: { select: { name: true } },
        SymbolProfile: {
          select: { currency: true, dataSource: true, name: true, symbol: true }
        }
      },
      where: {
        id: { in: dividendIds },
        type: ActivityType.DIVIDEND,
        userId
      }
    });

    if (dividends.length !== dividendIds.length) {
      throw new NotFoundException(
        'One or more selected dividends were not found'
      );
    }

    let created = 0;
    for (const dividend of dividends) {
      const existingLink =
        await this.prismaService.dividendReinvestmentLink.findUnique({
          where: { dividendActivityId: dividend.id }
        });
      if (existingLink) {
        continue;
      }

      const matchingBuys = await this.getMatchingBuysForDividend(
        dividend,
        userId
      );
      if (matchingBuys.length === 1) {
        throw new ConflictException(
          'A matching buy already exists; review the dividend again before creating another'
        );
      }

      const priceEstimate = await this.getDividendPriceEstimate(dividend);
      const comment = priceEstimate
        ? `Estimated using historical price from ${priceEstimate.date.toISOString().slice(0, 10)}. This is an estimate.`
        : 'No usable historical price was available within seven days before this dividend date. Please correct quantity and price manually.';

      try {
        const activity = await this.prismaService.$transaction(
          async (prisma) => {
            const createdActivity = await this.createActivity(
              {
                accountId: dividend.accountId ?? undefined,
                comment,
                currency: dividend.currency ?? dividend.SymbolProfile.currency,
                date: dividend.date,
                fee: 0,
                quantity: priceEstimate
                  ? new Big(dividend.quantity)
                      .mul(dividend.unitPrice)
                      .div(priceEstimate.marketPrice)
                      .toNumber()
                  : 0,
                symbol: dividend.SymbolProfile.symbol,
                tags: [
                  { id: TAG_ID_DRAFT },
                  { id: TAG_ID_DIVIDEND_REINVESTMENT }
                ],
                type: ActivityType.BUY,
                unitPrice: priceEstimate?.marketPrice ?? 0,
                updateAccountBalance: false,
                userId,
                user: { connect: { id: userId } },
                SymbolProfile: {
                  connectOrCreate: {
                    create: {
                      currency: dividend.SymbolProfile.currency,
                      dataSource: dividend.SymbolProfile.dataSource,
                      name: dividend.SymbolProfile.name,
                      symbol: dividend.SymbolProfile.symbol
                    },
                    where: {
                      dataSource_symbol: {
                        dataSource: dividend.SymbolProfile.dataSource,
                        symbol: dividend.SymbolProfile.symbol
                      }
                    }
                  }
                }
              },
              { deferEvents: true, transaction: prisma }
            );

            await prisma.dividendReinvestmentLink.create({
              data: {
                buyActivityId: createdActivity.id,
                dividendActivityId: dividend.id
              }
            });

            return createdActivity;
          }
        );

        created += 1;
        this.emitActivityCreated(activity);
      } catch (error) {
        if (
          error instanceof Prisma.PrismaClientKnownRequestError &&
          error.code === 'P2002'
        ) {
          continue;
        }

        throw error;
      }
    }

    if (created > 0) {
      this.eventEmitter.emit(
        PortfolioChangedEvent.getName(),
        new PortfolioChangedEvent({ userId })
      );
    }

    return { created, linked: 0 };
  }

  public async linkDividendReinvestments({
    links,
    userId
  }: {
    links: { buyId: string; dividendId: string }[];
    userId: string;
  }): Promise<DividendReinvestmentSubmitResponse> {
    let linked = 0;

    for (const { buyId, dividendId } of links) {
      const [dividend, buy] = await Promise.all([
        this.prismaService.order.findFirst({
          include: {
            SymbolProfile: {
              select: { currency: true, dataSource: true, symbol: true }
            }
          },
          where: { id: dividendId, type: ActivityType.DIVIDEND, userId }
        }),
        this.prismaService.order.findFirst({
          include: {
            SymbolProfile: {
              select: { currency: true, dataSource: true, symbol: true }
            }
          },
          where: { id: buyId, type: ActivityType.BUY, userId }
        })
      ]);

      if (!dividend || !buy) {
        throw new NotFoundException(
          'The selected dividend or buy was not found'
        );
      }
      if (!this.isMatchingDividendBuy(dividend, buy)) {
        throw new ConflictException(
          'The selected buy does not match the dividend account, asset, currency, date, and payout'
        );
      }

      const existingLink =
        await this.prismaService.dividendReinvestmentLink.findUnique({
          where: { dividendActivityId: dividendId }
        });
      if (existingLink?.buyActivityId === buyId) {
        await this.prismaService.order.update({
          data: { tags: { connect: { id: TAG_ID_DIVIDEND_REINVESTMENT } } },
          where: { id: buyId }
        });
        continue;
      }
      if (existingLink) {
        throw new ConflictException('This dividend is already linked to a buy');
      }

      if (await this.tagAndLinkDividendReinvestment({ buyId, dividendId })) {
        linked += 1;
      } else {
        const currentLink =
          await this.prismaService.dividendReinvestmentLink.findUnique({
            where: { dividendActivityId: dividendId }
          });
        if (currentLink?.buyActivityId !== buyId) {
          throw new ConflictException(
            'This buy is already linked to a dividend'
          );
        }
      }
    }

    if (linked > 0) {
      this.eventEmitter.emit(
        PortfolioChangedEvent.getName(),
        new PortfolioChangedEvent({ userId })
      );
    }

    return { created: 0, linked };
  }

  private async getMatchingBuysForDividend(
    dividend: {
      accountId: string | null;
      currency: string | null;
      date: Date;
      quantity: number;
      unitPrice: number;
      symbolProfileId: string;
      SymbolProfile: { currency: string };
    },
    userId: string
  ) {
    const { end, start } = this.getUtcDateRange(dividend.date);
    const buys = await this.prismaService.order.findMany({
      include: { SymbolProfile: { select: { currency: true } } },
      where: {
        accountId: dividend.accountId,
        date: { gte: start, lte: end },
        symbolProfileId: dividend.symbolProfileId,
        type: ActivityType.BUY,
        userId
      }
    });

    return buys.filter((buy) => this.isMatchingDividendBuy(dividend, buy));
  }

  private async getDividendPriceEstimate(dividend: {
    currency: string | null;
    date: Date;
    quantity: number;
    unitPrice: number;
    SymbolProfile: {
      currency: string;
      dataSource: DataSource;
      symbol: string;
    };
  }): Promise<{ date: Date; marketPrice: number } | null> {
    const currency = dividend.currency ?? dividend.SymbolProfile.currency;
    if (
      currency !== dividend.SymbolProfile.currency ||
      new Big(dividend.quantity).mul(dividend.unitPrice).lte(0)
    ) {
      return null;
    }

    const { end, start } = this.getUtcDateRange(dividend.date);
    const price = await this.prismaService.marketData.findFirst({
      orderBy: { date: 'desc' },
      select: { date: true, marketPrice: true },
      where: {
        dataSource: dividend.SymbolProfile.dataSource,
        date: {
          gte: new Date(start.getTime() - 7 * 24 * 60 * 60 * 1000),
          lte: end
        },
        marketPrice: { gt: 0 },
        symbol: dividend.SymbolProfile.symbol
      }
    });

    return price;
  }

  private getUtcDateRange(date: Date) {
    const start = new Date(
      Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate())
    );

    return {
      end: new Date(start.getTime() + 24 * 60 * 60 * 1000 - 1),
      start
    };
  }

  private isMatchingDividendBuy(
    dividend: {
      accountId: string | null;
      currency: string | null;
      date: Date;
      quantity: number;
      unitPrice: number;
      symbolProfileId: string;
      SymbolProfile: { currency: string };
    },
    buy: {
      accountId: string | null;
      currency: string | null;
      date: Date;
      fee: number;
      quantity: number;
      unitPrice: number;
      symbolProfileId: string;
      SymbolProfile: { currency: string };
    }
  ) {
    const dividendDate = this.getUtcDateRange(dividend.date).start;
    const buyDate = this.getUtcDateRange(buy.date).start;
    const dividendPayout = new Big(dividend.quantity).mul(dividend.unitPrice);
    const buyValue = new Big(buy.quantity).mul(buy.unitPrice).plus(buy.fee);

    return (
      dividend.accountId === buy.accountId &&
      dividend.symbolProfileId === buy.symbolProfileId &&
      (dividend.currency ?? dividend.SymbolProfile.currency) ===
        (buy.currency ?? buy.SymbolProfile.currency) &&
      dividendDate.getTime() === buyDate.getTime() &&
      buyValue.minus(dividendPayout).abs().lte(0.01)
    );
  }

  private async tagAndLinkDividendReinvestment({
    buyId,
    dividendId
  }: {
    buyId: string;
    dividendId: string;
  }) {
    try {
      await this.prismaService.$transaction(async (prisma) => {
        await prisma.dividendReinvestmentLink.create({
          data: { buyActivityId: buyId, dividendActivityId: dividendId }
        });
        await prisma.order.update({
          data: { tags: { connect: { id: TAG_ID_DIVIDEND_REINVESTMENT } } },
          where: { id: buyId }
        });
      });

      return true;
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        return false;
      }

      throw error;
    }
  }

  public areCashActivitiesExcludedByFilters(filters: Filter[] = []) {
    const {
      DATA_SOURCE: [filterByDataSource] = [],
      SYMBOL: [filterBySymbol] = [],
      TAG: filtersByTag = []
    } = groupBy(filters, ({ type }) => {
      return type;
    });

    const isFilteredByAssetClassOtherThanLiquidity =
      this.isFilteredByAssetClassOtherThanLiquidity(filters);

    const isFilteredByAssetProfile = !!(filterByDataSource || filterBySymbol);
    const isFilteredByTag = filtersByTag.length > 0;

    const isFilteredByUnsupportedType = filters.some(({ type }) => {
      return ![
        'ACCOUNT',
        'ASSET_CLASS',
        'DATA_SOURCE',
        'SYMBOL',
        'TAG'
      ].includes(type);
    });

    return (
      isFilteredByAssetClassOtherThanLiquidity ||
      isFilteredByAssetProfile ||
      isFilteredByTag ||
      isFilteredByUnsupportedType
    );
  }

  public async assignTags({
    dataSource,
    symbol,
    tags,
    userId
  }: { tags: Tag[]; userId: string } & AssetProfileIdentifier) {
    await this.tagService.validateTagIdsWithoutDraftTag({
      userId,
      tagIds: tags.map(({ id }) => {
        return id;
      })
    });

    const activities = await this.prismaService.order.findMany({
      include: { tags: { select: { id: true } } },
      where: {
        userId,
        SymbolProfile: {
          dataSource,
          symbol
        }
      }
    });

    const tagsToAssign = tags.map(({ id }) => {
      return { id };
    });

    await Promise.all(
      activities.map((activity) => {
        // The set operation replaces all existing connections with the provided
        // ones, hence the "Draft" tag of an individual activity is carried over
        const tagsToSet = isDraftActivity(activity)
          ? [...tagsToAssign, { id: TAG_ID_DRAFT }]
          : tagsToAssign;

        return this.prismaService.order.update({
          data: {
            tags: {
              set: tagsToSet
            }
          },
          where: { id: activity.id }
        });
      })
    );

    this.eventEmitter.emit(
      PortfolioChangedEvent.getName(),
      new PortfolioChangedEvent({
        userId
      })
    );
  }

  public async createActivity(
    data: Prisma.OrderCreateInput & {
      accountId?: string;
      assetClass?: AssetClass;
      assetSubClass?: AssetSubClass;
      symbol?: string;
      SymbolProfile: {
        connectOrCreate: Prisma.SymbolProfileCreateOrConnectWithoutActivitiesInput;
      };
      tags?: { id: string }[];
      updateAccountBalance?: boolean;
      userId: string;
    },
    options: {
      transaction?: Prisma.TransactionClient;
      deferEvents?: boolean;
      reuseManualAssetProfile?: boolean;
    } = {}
  ): Promise<Prisma.OrderGetPayload<{ include: { SymbolProfile: true } }>> {
    if (data.type !== ActivityType.BUY && data.personalContribution != null) {
      throw new BadRequestException(
        'Personal contribution is only supported for BUY activities'
      );
    }

    const {
      accountId,
      assetClass,
      assetSubClass,
      tags = [],
      updateAccountBalance = false,
      userId,
      ...orderInput
    } = data;
    const prisma = options.transaction ?? this.prismaService;

    await this.tagService.validateTagIds({
      userId,
      tagIds: tags.map(({ id }) => {
        return id;
      }),
      transaction: options.transaction
    });

    let account:
      Prisma.AccountCreateNestedOneWithoutActivitiesInput | undefined;

    if (accountId) {
      account = {
        connect: {
          id_userId: {
            userId,
            id: accountId
          }
        }
      };
    }

    if (options.transaction && updateAccountBalance) {
      throw new Error(
        'Transactional activity creation cannot update account balances'
      );
    }

    const connectOrCreateSymbolProfile =
      orderInput.SymbolProfile.connectOrCreate;

    if (
      NON_INVESTMENT_ACTIVITY_TYPES.includes(orderInput.type) ||
      (!options.reuseManualAssetProfile &&
        connectOrCreateSymbolProfile.create.dataSource === 'MANUAL' &&
        orderInput.type === 'BUY')
    ) {
      const dataSource: DataSource = 'MANUAL';

      const requestedSymbol = connectOrCreateSymbolProfile.create.symbol;

      let name = connectOrCreateSymbolProfile.create.name;
      let symbol: string;

      const existingAssetProfile = hasGhostfolioPrefix(requestedSymbol)
        ? await prisma.symbolProfile.findUnique({
            select: { id: true },
            where: {
              dataSource_symbol: { dataSource, symbol: requestedSymbol }
            }
          })
        : null;

      if (
        canUseCustomAssetProfileSymbol({
          assetProfile: existingAssetProfile,
          symbol: requestedSymbol
        })
      ) {
        // Connect custom asset profile (clone)
        symbol = requestedSymbol;
      } else {
        // Create custom asset profile
        name = name ?? requestedSymbol;
        symbol = randomUUID();
      }

      connectOrCreateSymbolProfile.create.assetClass = assetClass;
      connectOrCreateSymbolProfile.create.assetSubClass = assetSubClass;
      connectOrCreateSymbolProfile.create.dataSource = dataSource;
      connectOrCreateSymbolProfile.create.name = name;
      connectOrCreateSymbolProfile.create.symbol = symbol;
      connectOrCreateSymbolProfile.create.userId = userId;
      connectOrCreateSymbolProfile.where.dataSource_symbol = {
        dataSource,
        symbol
      };
    }

    if (connectOrCreateSymbolProfile.create.dataSource !== 'MANUAL') {
      this.dataGatheringService.addJobToQueue({
        data: {
          dataSource: connectOrCreateSymbolProfile.create.dataSource,
          symbol: connectOrCreateSymbolProfile.create.symbol
        },
        name: GATHER_ASSET_PROFILE_PROCESS_JOB_NAME,
        opts: {
          ...GATHER_ASSET_PROFILE_PROCESS_JOB_OPTIONS,
          jobId: getAssetProfileIdentifier({
            dataSource: connectOrCreateSymbolProfile.create.dataSource,
            symbol: connectOrCreateSymbolProfile.create.symbol
          }),
          priority: DATA_GATHERING_QUEUE_PRIORITY_HIGH,
          removeOnComplete: {
            age: GATHER_ASSET_PROFILE_COOLDOWN_IN_MS / 1000
          }
        }
      });
    }

    if (!orderInput.comment) {
      delete orderInput.comment;
    }

    const assetProfile = await prisma.symbolProfile.findUnique({
      select: { currency: true },
      where: connectOrCreateSymbolProfile.where
    });

    const assetProfileCurrency =
      assetProfile?.currency ?? connectOrCreateSymbolProfile.create.currency;

    if (orderInput.currency === assetProfileCurrency) {
      delete orderInput.currency;
    }

    delete orderInput.symbol;

    const orderData: Prisma.OrderCreateInput = orderInput;

    const tagsToConnect = getTagsWithDraftTag({
      tags,
      date: orderInput.date as Date,
      draftTag: { id: TAG_ID_DRAFT },
      type: orderInput.type
    });

    let accountBalanceUpdate:
      | Awaited<ReturnType<AccountService['calculateAccountBalanceUpdate']>>
      | undefined;

    if (accountId && updateAccountBalance === true) {
      let amount = new Big(data.unitPrice).mul(data.quantity);

      if (['BUY', 'FEE'].includes(data.type)) {
        amount = amount.mul(-1);
      }

      amount = amount.minus(data.fee);

      accountBalanceUpdate =
        await this.accountService.calculateAccountBalanceUpdate({
          accountId,
          userId,
          amount: amount.toNumber(),
          currency: orderInput.currency ?? assetProfileCurrency,
          date: data.date as Date
        });
    }

    const activity = await prisma.order.create({
      data: {
        ...orderData,
        account,
        tags: {
          connect: tagsToConnect
        }
      },
      include: { SymbolProfile: true }
    });

    if (accountId && accountBalanceUpdate?.amountInCurrencyOfAccount) {
      await this.accountService.updateAccountBalance({
        accountId,
        userId,
        amount: accountBalanceUpdate.amountInCurrencyOfAccount,
        currency: accountBalanceUpdate.currencyOfAccount,
        date: data.date as Date
      });
    }

    if (!options.deferEvents) {
      this.emitActivityCreated(activity);
    }

    return activity;
  }

  public emitActivityCreated(
    activity: Prisma.OrderGetPayload<{ include: { SymbolProfile: true } }>
  ) {
    this.eventEmitter.emit(
      AssetProfileChangedEvent.getName(),
      new AssetProfileChangedEvent({
        currency: activity.SymbolProfile.currency,
        dataSource: activity.SymbolProfile.dataSource,
        symbol: activity.SymbolProfile.symbol
      })
    );

    this.eventEmitter.emit(
      PortfolioChangedEvent.getName(),
      new PortfolioChangedEvent({
        userId: activity.userId
      })
    );
  }

  public async deleteActivity(
    where: Prisma.OrderWhereUniqueInput
  ): Promise<Order> {
    const activity = await this.prismaService.order.delete({
      where
    });

    const [symbolProfile] =
      await this.symbolProfileService.getSymbolProfilesByIds([
        activity.symbolProfileId
      ]);

    const benchmarkAssetProfiles =
      await this.benchmarkService.getBenchmarkAssetProfiles();

    const isBenchmark = benchmarkAssetProfiles.some(({ id }) => {
      return id === symbolProfile.id;
    });

    const equityAwardCount = await this.prismaService.equityAward.count({
      where: { symbolProfileId: activity.symbolProfileId }
    });

    if (
      equityAwardCount === 0 &&
      canDeleteAssetProfile({
        isBenchmark,
        activitiesCount: symbolProfile.activitiesCount,
        symbol: symbolProfile.symbol,
        watchedByCount: symbolProfile.watchedByCount ?? 0
      })
    ) {
      await this.marketDataService.deleteMany({
        dataSource: symbolProfile.dataSource,
        symbol: symbolProfile.symbol
      });

      await this.symbolProfileService.deleteById(activity.symbolProfileId);
    }

    this.eventEmitter.emit(
      PortfolioChangedEvent.getName(),
      new PortfolioChangedEvent({
        userId: activity.userId
      })
    );

    return activity;
  }

  public async deleteActivities({
    draftsOnly,
    endDate,
    filters,
    startDate,
    types,
    userId
  }: {
    draftsOnly?: boolean;
    endDate?: Date;
    filters?: Filter[];
    startDate?: Date;
    types?: ActivityType[];
    userId: string;
  }): Promise<number> {
    const where = this.getWhereClause({
      draftsOnly,
      endDate,
      filters,
      startDate,
      types,
      userId,
      includeDrafts: true,
      withExcludedAccountsAndActivities: true
    });

    const activities = await this.prismaService.order.findMany({
      where,
      distinct: ['symbolProfileId'],
      select: { symbolProfileId: true }
    });

    const { count } = await this.prismaService.order.deleteMany({ where });

    const [benchmarkAssetProfiles, symbolProfiles] = await Promise.all([
      this.benchmarkService.getBenchmarkAssetProfiles(),
      this.symbolProfileService.getSymbolProfilesByIds(
        activities.map(({ symbolProfileId }) => {
          return symbolProfileId;
        })
      )
    ]);

    for (const {
      activitiesCount,
      dataSource,
      id,
      symbol,
      watchedByCount
    } of symbolProfiles) {
      const isBenchmark = benchmarkAssetProfiles.some(
        (benchmarkAssetProfile) => {
          return benchmarkAssetProfile.id === id;
        }
      );

      const equityAwardCount = await this.prismaService.equityAward.count({
        where: { symbolProfileId: id }
      });

      if (
        equityAwardCount === 0 &&
        canDeleteAssetProfile({
          activitiesCount,
          isBenchmark,
          symbol,
          watchedByCount: watchedByCount ?? 0
        })
      ) {
        await this.marketDataService.deleteMany({ dataSource, symbol });
        await this.symbolProfileService.deleteById(id);
      }
    }

    this.eventEmitter.emit(
      PortfolioChangedEvent.getName(),
      new PortfolioChangedEvent({ userId })
    );

    return count;
  }

  /**
   * Generates synthetic activities for cash holdings based on account balance history.
   * Treat currencies as assets with a fixed unit price of 1.0 (in their own currency) to allow
   * performance tracking based on exchange rate fluctuations.
   *
   * @param cashDetails - The cash balance details.
   * @param filters - Optional filters to apply.
   * @param userCurrency - The base currency of the user.
   * @param userId - The ID of the user.
   * @returns A response containing the list of synthetic cash activities.
   */
  public async getCashActivities({
    cashDetails,
    filters = [],
    userCurrency,
    userId
  }: {
    cashDetails: CashDetails;
    filters?: Filter[];
    userCurrency: string;
    userId: string;
  }): Promise<ActivitiesResponse> {
    if (this.areCashActivitiesExcludedByFilters(filters)) {
      return {
        activities: [],
        count: 0
      };
    }

    const activities: Activity[] = [];
    const startOfUtcDateOfTomorrow = getStartOfUtcDateOfTomorrow();

    for (const account of cashDetails.accounts) {
      const accountCurrency = account.currency ?? userCurrency;

      const { balances } = await this.accountBalanceService.getAccountBalances({
        userCurrency,
        userId,
        filters: [{ id: account.id, type: 'ACCOUNT' }]
      });

      let currentBalance = 0;
      let currentBalanceInBaseCurrency = 0;

      for (const balanceItem of balances) {
        if (
          isAccountBalanceInFuture({
            startOfUtcDateOfTomorrow,
            date: balanceItem.date
          })
        ) {
          continue;
        }

        const syntheticActivityTemplate: Activity = {
          userId,
          accountId: account.id,
          accountUserId: account.userId,
          assetProfile: {
            activitiesCount: 0,
            assetClass: AssetClass.LIQUIDITY,
            assetSubClass: AssetSubClass.CASH,
            countries: [],
            createdAt: new Date(balanceItem.date),
            currency: accountCurrency,
            dataSource:
              this.dataProviderService.getDataSourceForExchangeRates(),
            holdings: [],
            id: accountCurrency,
            isActive: true,
            name: accountCurrency,
            sectors: [],
            symbol: accountCurrency,
            updatedAt: new Date(balanceItem.date)
          },
          comment: account.name,
          createdAt: new Date(balanceItem.date),
          currency: accountCurrency,
          date: new Date(balanceItem.date),
          fee: 0,
          feeInAssetProfileCurrency: 0,
          feeInBaseCurrency: 0,
          id: balanceItem.id,
          personalContribution: null,
          quantity: 1,
          symbolProfileId: accountCurrency,
          type: ActivityType.BUY,
          unitPrice: 1,
          unitPriceInAssetProfileCurrency: 1,
          updatedAt: new Date(balanceItem.date),
          valueInBaseCurrency: 0,
          value: 0
        };

        if (currentBalance < balanceItem.value) {
          // BUY
          activities.push({
            ...syntheticActivityTemplate,
            quantity: balanceItem.value - currentBalance,
            type: ActivityType.BUY,
            value: balanceItem.value - currentBalance,
            valueInBaseCurrency:
              balanceItem.valueInBaseCurrency !== undefined
                ? balanceItem.valueInBaseCurrency - currentBalanceInBaseCurrency
                : undefined
          });
        } else if (currentBalance > balanceItem.value) {
          // SELL
          activities.push({
            ...syntheticActivityTemplate,
            quantity: currentBalance - balanceItem.value,
            type: ActivityType.SELL,
            value: currentBalance - balanceItem.value,
            valueInBaseCurrency:
              balanceItem.valueInBaseCurrency !== undefined
                ? currentBalanceInBaseCurrency - balanceItem.valueInBaseCurrency
                : undefined
          });
        }

        currentBalance = balanceItem.value;
        currentBalanceInBaseCurrency = balanceItem.valueInBaseCurrency ?? 0;
      }
    }

    return {
      activities,
      count: activities.length
    };
  }

  public async getLatestActivity({
    dataSource,
    symbol,
    types
  }: AssetProfileIdentifier & { types: ActivityType[] }) {
    return this.prismaService.order.findFirst({
      orderBy: [{ date: 'desc' }, { createdAt: 'desc' }],
      where: {
        ...WHERE_ACTIVITY_NOT_DRAFT,
        SymbolProfile: { dataSource, symbol },
        type: { in: types },
        unitPrice: { gt: 0 }
      }
    });
  }

  public getActivityAssetOptions({
    userId
  }: {
    userId: string;
  }): Promise<ActivityAssetOption[]> {
    return this.prismaService.symbolProfile.findMany({
      orderBy: [{ name: 'asc' }, { symbol: 'asc' }],
      select: {
        dataSource: true,
        name: true,
        symbol: true
      },
      where: {
        activities: {
          some: { userId }
        }
      }
    });
  }

  public async getGrossAcquisitionContributions({
    draftsOnly,
    endDate,
    filters,
    startDate,
    types,
    userCurrency,
    userId
  }: {
    draftsOnly?: boolean;
    endDate?: Date;
    filters?: Filter[];
    startDate?: Date;
    types?: ActivityType[];
    userCurrency: string;
    userId: string;
  }): Promise<number | null> {
    if (types?.length && !types.includes(ActivityType.BUY)) {
      return 0;
    }

    const where = this.getWhereClause({
      draftsOnly,
      endDate,
      filters,
      includeDrafts: true,
      startDate,
      types,
      userId,
      withExcludedAccountsAndActivities: true
    });

    const orders = await this.prismaService.order.findMany({
      where: {
        AND: [where, WHERE_ACTIVITY_NOT_DRAFT, { type: ActivityType.BUY }]
      },
      select: {
        currency: true,
        date: true,
        personalContribution: true,
        quantity: true,
        unitPrice: true,
        SymbolProfile: { select: { currency: true } }
      }
    });

    const rates = new Map<string, number>();
    let total = new Big(0);

    for (const order of orders) {
      const amount =
        order.personalContribution == null
          ? new Big(order.quantity).mul(order.unitPrice)
          : new Big(order.personalContribution);
      if (amount.eq(0)) continue;

      const currency = order.currency ?? order.SymbolProfile.currency;
      const key = `${currency}:${order.date.toISOString().slice(0, 10)}`;
      let rate = rates.get(key);
      if (rate === undefined) {
        rate = await this.exchangeRateDataService.toCurrencyAtDate(
          1,
          currency,
          userCurrency,
          order.date,
          { requireHistoricalRate: true }
        );
        if (rate === undefined || !Number.isFinite(rate) || rate <= 0) {
          return null;
        }
        rates.set(key, rate);
      }
      total = total.plus(amount.mul(rate));
    }

    return total.toNumber();
  }

  public async getActivities({
    draftsOnly,
    endDate,
    filters,
    includeDrafts = false,
    skip,
    sortColumn,
    sortDirection = 'asc',
    startDate,
    take = Number.MAX_SAFE_INTEGER,
    types,
    userCurrency,
    userId,
    withExcludedAccountsAndActivities = false
  }: {
    draftsOnly?: boolean;
    endDate?: Date;
    filters?: Filter[];
    includeDrafts?: boolean;
    skip?: number;
    sortColumn?: string;
    sortDirection?: Prisma.SortOrder;
    startDate?: Date;
    take?: number;
    types?: ActivityType[];
    userCurrency: string;
    userId: string;
    withExcludedAccountsAndActivities?: boolean;
  }): Promise<ActivitiesResponse> {
    let orderBy: Prisma.Enumerable<Prisma.OrderOrderByWithRelationInput> = [
      { date: 'asc' }
    ];

    if (sortColumn) {
      orderBy = [{ [sortColumn]: sortDirection }];
    }

    const where = this.getWhereClause({
      draftsOnly,
      endDate,
      filters,
      includeDrafts,
      startDate,
      types,
      userId,
      withExcludedAccountsAndActivities
    });

    const [orders, count] = await Promise.all([
      this.orders({
        skip,
        take,
        where,
        include: {
          account: {
            include: {
              platform: true,
              tags: {
                include: {
                  tag: true
                }
              }
            }
          },

          SymbolProfile: {
            select: {
              currency: true,
              dataSource: true,
              symbol: true
            }
          },
          tags: true
        },
        orderBy: [...orderBy, { id: sortDirection }]
      }),
      this.prismaService.order.count({ where })
    ]);

    const dividendIds = orders
      .filter(({ type }) => type === ActivityType.DIVIDEND)
      .map(({ id }) => id);
    const dividendLinks = dividendIds.length
      ? await this.prismaService.dividendReinvestmentLink.findMany({
          select: { dividendActivityId: true },
          where: { dividendActivityId: { in: dividendIds } }
        })
      : [];
    const linkedDividendIds = new Set(
      dividendLinks.map(({ dividendActivityId }) => dividendActivityId)
    );

    for (const order of orders) {
      if (order.account) {
        order.account.tags = (
          order.account.tags as unknown as { tag: Tag }[]
        ).map(({ tag }) => {
          return tag;
        });
      }
    }

    const ordersWithSymbolProfile = orders.filter(
      (
        order
      ): order is OrderWithAccount & {
        SymbolProfile: NonNullable<OrderWithAccount['SymbolProfile']>;
      } => {
        return Boolean(order.SymbolProfile);
      }
    );

    const assetProfileIdentifiers = uniqBy(
      ordersWithSymbolProfile.map(({ SymbolProfile }) => {
        return {
          dataSource: SymbolProfile.dataSource,
          symbol: SymbolProfile.symbol
        };
      }),
      ({ dataSource, symbol }) => {
        return getAssetProfileIdentifier({
          dataSource,
          symbol
        });
      }
    );

    const assetProfiles = await this.symbolProfileService.getSymbolProfiles(
      assetProfileIdentifiers
    );

    const activities: Activity[] = await Promise.all(
      ordersWithSymbolProfile.map(async (order) => {
        const assetProfile = assetProfiles.find(({ dataSource, symbol }) => {
          return (
            dataSource === order.SymbolProfile.dataSource &&
            symbol === order.SymbolProfile.symbol
          );
        });

        if (!assetProfile) {
          throw new Error(
            `Asset profile not found for ${order.SymbolProfile.dataSource}:${order.SymbolProfile.symbol}`
          );
        }

        const value = new Big(order.quantity).mul(order.unitPrice).toNumber();

        const [
          feeInAssetProfileCurrency,
          feeInBaseCurrency,
          unitPriceInAssetProfileCurrency,
          valueInBaseCurrency
        ] = await Promise.all([
          this.exchangeRateDataService.toCurrencyAtDate(
            order.fee,
            order.currency ?? order.SymbolProfile.currency,
            order.SymbolProfile.currency,
            order.date
          ),
          this.exchangeRateDataService.toCurrencyAtDate(
            order.fee,
            order.currency ?? order.SymbolProfile.currency,
            userCurrency,
            order.date
          ),
          this.exchangeRateDataService.toCurrencyAtDate(
            order.unitPrice,
            order.currency ?? order.SymbolProfile.currency,
            order.SymbolProfile.currency,
            order.date
          ),
          this.exchangeRateDataService.toCurrencyAtDate(
            value,
            order.currency ?? order.SymbolProfile.currency,
            userCurrency,
            order.date
          )
        ]);

        return {
          ...omit(order, ['SymbolProfile']),
          assetProfile,
          hasDividendReinvestment: linkedDividendIds.has(order.id),
          feeInAssetProfileCurrency,
          feeInBaseCurrency,
          unitPriceInAssetProfileCurrency,
          value,
          valueInBaseCurrency
        };
      })
    );

    return { activities, count };
  }

  public async getBenchmarkTrades({
    after,
    before,
    filters,
    userId
  }: {
    after: Date;
    before: Date;
    filters?: Filter[];
    userId: string;
  }) {
    const where = this.getWhereClause({
      filters,
      includeDrafts: false,
      types: [ActivityType.BUY, ActivityType.SELL],
      userId,
      withExcludedAccountsAndActivities: false
    });

    return this.prismaService.order.findMany({
      where: { AND: [where, { date: { gte: after, lt: before } }] },
      orderBy: [{ date: 'asc' }, { id: 'asc' }],
      select: {
        currency: true,
        date: true,
        fee: true,
        quantity: true,
        type: true,
        unitPrice: true,
        SymbolProfile: { select: { currency: true } }
      }
    });
  }

  /**
   * Retrieves all activities required for the portfolio calculator, including both standard asset activities
   * and optional synthetic activities representing cash activities.
   */
  @LogPerformance
  public async getActivitiesForPortfolioCalculator({
    filters,
    userCurrency,
    userId,
    withCash = false,
    withExcludedAccountsAndActivities = false
  }: {
    /** Optional filters to apply to the activities. */
    filters?: Filter[];
    /** The base currency of the user. */
    userCurrency: string;
    /** The ID of the user. */
    userId: string;
    /** Whether to include cash activities in the result. */
    withCash?: boolean;
    /** Whether to include activities that are excluded from analysis. */
    withExcludedAccountsAndActivities?: boolean;
  }) {
    const [activities, splits] = await Promise.all([
      this.getActivities({
        filters,
        userCurrency,
        userId,
        withExcludedAccountsAndActivities
      }),
      this.assetProfileSplitService.getSplitsByUserId({ userId })
    ]);

    if (splits.length > 0) {
      const splitsBySymbolProfileId = groupBy(splits, 'symbolProfileId');

      activities.activities = activities.activities.map((activity) => {
        return adjustActivityBySplits(
          activity,
          splitsBySymbolProfileId[activity.assetProfile.id] ?? []
        );
      });
    }

    if (withCash && !this.areCashActivitiesExcludedByFilters(filters)) {
      const cashDetails = await this.accountService.getCashDetails({
        filters,
        userId,
        currency: userCurrency
      });

      const cashActivities = await this.getCashActivities({
        cashDetails,
        filters,
        userCurrency,
        userId
      });

      activities.activities.push(...cashActivities.activities);
      activities.count += cashActivities.count;
    }

    return activities;
  }

  public async getStatisticsByCurrency(
    currency: EnhancedAssetProfile['currency']
  ): Promise<{
    activitiesCount: EnhancedAssetProfile['activitiesCount'];
    dateOfFirstActivity: EnhancedAssetProfile['dateOfFirstActivity'];
  }> {
    const { _count, _min } = await this.prismaService.order.aggregate({
      _count: true,
      _min: {
        date: true
      },
      where: { SymbolProfile: { currency } }
    });

    return {
      activitiesCount: _count as number,
      dateOfFirstActivity: _min.date ?? undefined
    };
  }

  /**
   * Returns the id of every user who has an activity for the given asset
   * profile, including draft activities and activities of excluded accounts
   */
  public async getUserIdsBySymbolProfileId(
    symbolProfileId: string
  ): Promise<string[]> {
    const activitiesByUser = await this.prismaService.order.groupBy({
      by: ['userId'],
      where: {
        symbolProfileId
      }
    });

    return activitiesByUser.map(({ userId }) => {
      return userId;
    });
  }

  public isFilteredByAssetClassOtherThanLiquidity(filters: Filter[] = []) {
    const { ASSET_CLASS: filtersByAssetClass = [] } = groupBy(
      filters,
      ({ type }) => {
        return type;
      }
    );

    return (
      filtersByAssetClass.length > 0 &&
      !filtersByAssetClass.some(({ id }) => {
        return id === AssetClass.LIQUIDITY;
      })
    );
  }

  public async order(
    orderWhereUniqueInput: Prisma.OrderWhereUniqueInput
  ): Promise<Order | null> {
    return this.prismaService.order.findUnique({
      where: orderWhereUniqueInput
    });
  }

  public async updateActivity({
    data,
    originalDate,
    userId,
    where
  }: {
    data: Prisma.OrderUpdateInput & {
      assetClass?: AssetClass;
      assetSubClass?: AssetSubClass;
      symbol?: string;
      tags?: { id: string }[];
      type: ActivityType;
    };
    originalDate: Date;
    userId: string;
    where: Prisma.OrderWhereUniqueInput;
  }): Promise<Order> {
    if (data.type && data.type !== ActivityType.BUY) {
      if (data.personalContribution != null) {
        throw new BadRequestException(
          'Personal contribution is only supported for BUY activities'
        );
      }
      data.personalContribution = null;
    }

    const areTagsProvided = data.tags !== undefined;
    const tags = data.tags ?? [];

    await this.tagService.validateTagIds({
      userId,
      tagIds: tags.map(({ id }) => {
        return id;
      })
    });

    if (data.comment === '' || data.comment === undefined) {
      data.comment = null;
    }

    let assetProfileCurrency: string | undefined;

    if (
      NON_INVESTMENT_ACTIVITY_TYPES.includes(data.type) ||
      (data.SymbolProfile?.connect?.dataSource_symbol?.dataSource ===
        'MANUAL' &&
        data.type === 'BUY')
    ) {
      delete data.SymbolProfile?.connect;

      const activityToUpdate = await this.prismaService.order.findUnique({
        select: { SymbolProfile: { select: { currency: true, userId: true } } },
        where
      });

      assetProfileCurrency = activityToUpdate?.SymbolProfile.currency;

      if (activityToUpdate?.SymbolProfile.userId === userId) {
        if (data.SymbolProfile) {
          data.SymbolProfile.update = {
            data: {
              assetClass: data.assetClass,
              assetSubClass: data.assetSubClass
            },
            where: { userId }
          };
        }
      } else {
        delete data.SymbolProfile;
      }
    } else if (data.SymbolProfile) {
      delete data.SymbolProfile.update;

      if (data.SymbolProfile.connect) {
        const assetProfile = await this.prismaService.symbolProfile.findUnique({
          select: { currency: true },
          where: data.SymbolProfile.connect
        });

        assetProfileCurrency = assetProfile?.currency;

        if (
          !isActivityInFuture({ date: data.date as Date }) &&
          data.SymbolProfile.connect.dataSource_symbol
        ) {
          // Gather symbol data of order in the background, if the date is not in
          // the future
          this.dataGatheringService.gatherSymbols({
            dataGatheringItems: [
              {
                dataSource:
                  data.SymbolProfile.connect.dataSource_symbol.dataSource,
                date: data.date as Date,
                symbol: data.SymbolProfile.connect.dataSource_symbol.symbol
              }
            ],
            priority: DATA_GATHERING_QUEUE_PRIORITY_HIGH
          });
        }
      }
    }

    delete data.assetClass;
    delete data.assetSubClass;

    if (data.currency === assetProfileCurrency) {
      data.currency = null;
    }

    delete data.symbol;
    delete data.tags;

    // Leave the tags untouched if the request does not provide them, so that a
    // partial update cannot drop the "Draft" tag
    let tagsToUpdate: Prisma.OrderUpdateInput['tags'];

    if (areTagsProvided) {
      tagsToUpdate = {
        set: getTagsWithDraftTag({
          originalDate,
          tags,
          date: data.date as Date,
          draftTag: { id: TAG_ID_DRAFT },
          type: data.type
        })
      };
    } else if (
      isDraftTagToBeAssigned({
        originalDate,
        date: data.date as Date,
        type: data.type
      })
    ) {
      tagsToUpdate = { connect: { id: TAG_ID_DRAFT } };
    }

    const activity = await this.prismaService.order.update({
      where,
      data: {
        ...data,
        tags: tagsToUpdate
      }
    });

    this.eventEmitter.emit(
      PortfolioChangedEvent.getName(),
      new PortfolioChangedEvent({
        userId: activity.userId
      })
    );

    return activity;
  }

  private getWhereClause({
    draftsOnly,
    endDate,
    filters,
    includeDrafts,
    startDate,
    types,
    userId,
    withExcludedAccountsAndActivities
  }: {
    draftsOnly?: boolean;
    endDate?: Date;
    filters?: Filter[];
    includeDrafts: boolean;
    startDate?: Date;
    types?: ActivityType[];
    userId: string;
    withExcludedAccountsAndActivities: boolean;
  }): Prisma.OrderWhereInput {
    const andConditions: Prisma.OrderWhereInput[] = [];
    const where: Prisma.OrderWhereInput = { userId, AND: andConditions };

    if (draftsOnly) {
      andConditions.push({ tags: { some: { id: TAG_ID_DRAFT } } });
    }

    if (endDate) {
      andConditions.push({ date: { lte: endDate } });
    }

    if (startDate) {
      andConditions.push({
        date: {
          gt: isAfter(startDate, new Date(0)) ? endOfDay(startDate) : startDate
        }
      });
    }

    const {
      ACCOUNT: filtersByAccount = [],
      ASSET_CLASS: filtersByAssetClass = [],
      DATA_SOURCE: [filterByDataSource] = [],
      SEARCH_QUERY: [filterBySearchQuery] = [],
      SYMBOL: [filterBySymbol] = [],
      TAG: filtersByTag = []
    } = groupBy(filters, ({ type }) => {
      return type;
    });

    if (filtersByAccount.length > 0) {
      where.accountId = {
        in: filtersByAccount.map(({ id }) => {
          return id;
        })
      };
    }

    const isFilteredByDraftTag = filtersByTag.some(({ id }) => {
      return id === TAG_ID_DRAFT;
    });

    if (includeDrafts === false && !isFilteredByDraftTag && !draftsOnly) {
      andConditions.push(WHERE_ACTIVITY_NOT_DRAFT);
    }

    if (filtersByAssetClass.length > 0) {
      where.SymbolProfile = {
        OR: [
          {
            AND: [
              {
                OR: filtersByAssetClass.map(({ id }) => {
                  return { assetClass: AssetClass[id] };
                })
              },
              {
                OR: [
                  { assetProfileOverrides: { assetClass: null } },
                  { assetProfileOverrides: { is: null } }
                ]
              }
            ]
          },
          {
            assetProfileOverrides: {
              OR: filtersByAssetClass.map(({ id }) => {
                return { assetClass: AssetClass[id] };
              })
            }
          }
        ]
      };
    }

    if (filterByDataSource && filterBySymbol) {
      if (where.SymbolProfile) {
        where.SymbolProfile = {
          AND: [
            where.SymbolProfile,
            {
              AND: [
                { dataSource: filterByDataSource.id as DataSource },
                { symbol: filterBySymbol.id }
              ]
            }
          ]
        };
      } else {
        where.SymbolProfile = {
          AND: [
            { dataSource: filterByDataSource.id as DataSource },
            { symbol: filterBySymbol.id }
          ]
        };
      }
    }

    if (filterBySearchQuery) {
      const searchQueryWhereInput: Prisma.SymbolProfileWhereInput[] = [
        { id: { mode: 'insensitive', startsWith: filterBySearchQuery.id } },
        { isin: { mode: 'insensitive', startsWith: filterBySearchQuery.id } },
        { name: { mode: 'insensitive', startsWith: filterBySearchQuery.id } },
        { symbol: { mode: 'insensitive', startsWith: filterBySearchQuery.id } }
      ];

      if (where.SymbolProfile) {
        where.SymbolProfile = {
          AND: [
            where.SymbolProfile,
            {
              OR: searchQueryWhereInput
            }
          ]
        };
      } else {
        where.SymbolProfile = {
          OR: searchQueryWhereInput
        };
      }
    }

    if (filtersByTag.length > 0) {
      andConditions.push({
        OR: [
          {
            tags: {
              some: {
                OR: filtersByTag.map(({ id }) => {
                  return { id };
                })
              }
            }
          },
          {
            account: {
              tags: {
                some: {
                  OR: filtersByTag.map(({ id }) => {
                    return { tagId: id };
                  })
                }
              }
            }
          }
        ]
      });
    }

    if (types && types.length > 0) {
      where.type = { in: types };
    }

    if (withExcludedAccountsAndActivities === false) {
      where.OR = [{ account: null }, { account: WHERE_ACCOUNT_NOT_EXCLUDED }];

      where.tags = {
        none: {
          id: TAG_ID_EXCLUDE_FROM_ANALYSIS
        }
      };
    }

    return where;
  }

  private async orders(params: {
    include?: Prisma.OrderInclude;
    skip?: number;
    take?: number;
    cursor?: Prisma.OrderWhereUniqueInput;
    where?: Prisma.OrderWhereInput;
    orderBy?: Prisma.Enumerable<Prisma.OrderOrderByWithRelationInput>;
  }): Promise<OrderWithAccount[]> {
    const { include, skip, take, cursor, where, orderBy } = params;

    return this.prismaService.order.findMany({
      cursor,
      include,
      orderBy,
      skip,
      take,
      where
    });
  }
}
