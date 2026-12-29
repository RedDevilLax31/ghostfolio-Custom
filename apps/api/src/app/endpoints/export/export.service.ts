import { environment } from '@ghostfolio/api/environments/environment';
import { AccountService } from '@ghostfolio/api/services/account/account.service';
import { ActivitiesService } from '@ghostfolio/api/services/activities/activities.service';
import { MarketDataService } from '@ghostfolio/api/services/market-data/market-data.service';
import { PrismaService } from '@ghostfolio/api/services/prisma/prisma.service';
import { TagService } from '@ghostfolio/api/services/tag/tag.service';
import { DEFAULT_CURRENCY } from '@ghostfolio/common/config';
import {
  ExportResponse,
  Filter,
  UserSettings
} from '@ghostfolio/common/interfaces';

import { Injectable } from '@nestjs/common';
import {
  DataSource,
  Platform,
  Prisma,
  Type as ActivityType
} from '@prisma/client';
import { groupBy, uniqBy } from 'lodash-es';

@Injectable()
export class ExportService {
  public constructor(
    private readonly accountService: AccountService,
    private readonly activitiesService: ActivitiesService,
    private readonly marketDataService: MarketDataService,
    private readonly tagService: TagService,
    private readonly prismaService: PrismaService
  ) {}

  public async export({
    activityIds,
    activityTypes,
    draftsOnly,
    endDate,
    filters,
    includeEquityAwards = false,
    startDate,
    userId,
    userSettings
  }: {
    activityIds?: string[];
    activityTypes?: ActivityType[];
    draftsOnly?: boolean;
    endDate?: Date;
    filters?: Filter[];
    includeEquityAwards?: boolean;
    startDate?: Date;
    userId: string;
    userSettings: UserSettings;
  }): Promise<ExportResponse> {
    const { ACCOUNT: filtersByAccount = [] } = groupBy(filters, ({ type }) => {
      return type;
    });
    const platformsMap: { [platformId: string]: Platform } = {};
    const userCurrency = userSettings?.baseCurrency ?? DEFAULT_CURRENCY;

    let { activities } = await this.activitiesService.getActivities({
      draftsOnly,
      endDate,
      filters,
      startDate,
      userCurrency,
      userId,
      includeDrafts: true,
      sortColumn: 'date',
      sortDirection: 'asc',
      types: activityTypes,
      withExcludedAccountsAndActivities: true
    });

    if (activityIds?.length) {
      activities = activities.filter(({ id }) => {
        return activityIds.includes(id);
      });
    }

    const where: Prisma.AccountWhereInput = { userId };

    if (filtersByAccount.length > 0) {
      where.id = {
        in: filtersByAccount.map(({ id }) => {
          return id;
        })
      };
    }

    const isFilteredExport =
      (activityIds?.length ?? 0) > 0 ||
      (activityTypes?.length ?? 0) > 0 ||
      (filters?.length ?? 0) > 0 ||
      Boolean(draftsOnly) ||
      Boolean(endDate) ||
      Boolean(startDate);

    const equityAwards =
      includeEquityAwards && !isFilteredExport
        ? await this.prismaService.equityAward.findMany({
            where: { userId },
            include: {
              symbolProfile: true,
              vesting: true,
              adjustments: true,
              backupPrices: true
            }
          })
        : [];

    const accounts = (
      await this.accountService.accounts({
        where,
        include: {
          balances: true,
          platform: true,
          tags: true
        },
        orderBy: {
          name: 'asc'
        }
      })
    )
      .filter(({ id }) => {
        return isFilteredExport
          ? activities.some(({ accountId }) => {
              return accountId === id;
            })
          : true;
      })
      .map(
        ({
          balances = [],
          accountType,
          comment,
          currency,
          id,
          name,
          platform,
          platformId,
          tags = []
        }): ExportResponse['accounts'][number] => {
          if (platformId && platform) {
            platformsMap[platformId] = platform;
          }

          return {
            balances: balances.map(
              ({ comment: balanceComment, date, value }) => {
                return {
                  ...(balanceComment ? { comment: balanceComment } : {}),
                  value,
                  date: date.toISOString()
                };
              }
            ),
            accountType,
            comment,
            currency,
            id,
            name,
            platformId,
            tags: tags.map(({ id: tagId }) => {
              return tagId;
            })
          };
        }
      );

    const customAssetProfiles = uniqBy(
      [
        ...activities.map(({ assetProfile }) => assetProfile),
        ...equityAwards.map(({ symbolProfile }) => symbolProfile)
      ].filter(({ userId: assetProfileUserId }) => {
        return assetProfileUserId === userId;
      }),
      ({ id }) => {
        return id;
      }
    );

    const marketDataByAssetProfile = Object.fromEntries(
      await Promise.all(
        customAssetProfiles.map(async ({ dataSource, id, symbol }) => {
          const marketData = (
            await this.marketDataService.marketDataItems({
              where: { dataSource, symbol }
            })
          ).map(({ date, isCarriedForward, marketPrice }) => ({
            date: date.toISOString(),
            isCarriedForward,
            marketPrice
          }));

          return [id, marketData] as const;
        })
      )
    );

    const plan401kFunds = customAssetProfiles.length
      ? await this.prismaService.plan401kFund.findMany({
          where: {
            symbolProfileId: { in: customAssetProfiles.map(({ id }) => id) },
            symbolProfile: { userId }
          },
          include: { observations: true, estimates: true, distributions: true }
        })
      : [];
    const plan401kByProfile = new Map(
      plan401kFunds.map((fund) => [
        fund.symbolProfileId,
        {
          proxySymbol: fund.proxySymbol,
          priorProxySymbol: fund.priorProxySymbol,
          proxyEffectiveDate: fund.proxyEffectiveDate?.toISOString() ?? null,
          lastRefreshAt: fund.lastRefreshAt?.toISOString() ?? null,
          lastError: fund.lastError,
          observations: fund.observations.map(({ date, marketPrice }) => ({
            date: date.toISOString(),
            marketPrice
          })),
          estimates: fund.estimates.map(
            ({ date, kind, marketPrice, proxyQuoteAt, proxySymbol }) => ({
              date: date.toISOString(),
              kind,
              marketPrice,
              proxyQuoteAt: proxyQuoteAt?.toISOString() ?? null,
              proxySymbol
            })
          ),
          distributions: fund.distributions.map(({ date }) =>
            date.toISOString()
          )
        }
      ])
    );

    const publicAwardMarketData = Object.fromEntries(
      await Promise.all(
        uniqBy(
          equityAwards
            .map(({ symbolProfile }) => symbolProfile)
            .filter(({ dataSource }) => dataSource !== DataSource.MANUAL),
          'id'
        ).map(
          async ({ dataSource, id, symbol }) =>
            [
              id,
              await this.marketDataService.marketDataItems({
                where: { dataSource, symbol }
              })
            ] as const
        )
      )
    );

    const tags = (await this.tagService.getTagsForUser(userId))
      .filter(({ id, isUsed }) => {
        return (
          isUsed &&
          (accounts.some(({ tags: tagIds = [] }) => {
            return tagIds.includes(id);
          }) ||
            activities.some((activity) => {
              return (activity.tags ?? []).some(({ id: tagId }) => {
                return tagId === id;
              });
            }))
        );
      })
      .map(({ id, name }) => {
        return {
          id,
          name
        };
      });

    return {
      meta: { date: new Date().toISOString(), version: environment.version },
      ...(includeEquityAwards && !isFilteredExport
        ? {
            equityAwards: equityAwards.map((award) => {
              const restoredDays = new Set(
                award.backupPrices
                  .filter(({ isCarriedForward }) => !isCarriedForward)
                  .map(({ date }) => date.toISOString().slice(0, 10))
              );
              return {
                backupId: award.backupId,
                accountId: award.accountId,
                employer: award.employer,
                type: award.type,
                grantDate: award.grantDate.toISOString(),
                quantity: award.quantity,
                grantPrice: award.grantPrice,
                strikePrice: award.strikePrice,
                expirationDate: award.expirationDate?.toISOString() ?? null,
                comment: award.comment,
                dataSource: award.symbolProfile.dataSource,
                symbol: award.symbolProfile.symbol,
                ...(award.symbolProfile.dataSource !== DataSource.MANUAL
                  ? {
                      marketData: [
                        ...new Map(
                          [
                            ...award.backupPrices,
                            ...publicAwardMarketData[
                              award.symbolProfile.id
                            ].filter(
                              ({ date, isCarriedForward }) =>
                                !isCarriedForward ||
                                !restoredDays.has(
                                  date.toISOString().slice(0, 10)
                                )
                            )
                          ].map(({ date, isCarriedForward, marketPrice }) => [
                            date.toISOString().slice(0, 10),
                            {
                              date: date.toISOString(),
                              isCarriedForward,
                              marketPrice
                            }
                          ])
                        ).values()
                      ]
                    }
                  : {}),
                vesting: award.vesting.map(({ date, quantity }) => ({
                  date: date.toISOString(),
                  quantity
                })),
                adjustments: award.adjustments.map(
                  ({ date, quantity, type }) => ({
                    date: date.toISOString(),
                    quantity,
                    type
                  })
                )
              };
            })
          }
        : {}),
      accounts,
      assetProfiles: customAssetProfiles.map(
        ({
          assetClass,
          assetSubClass,
          comment,
          countries,
          currency,
          cusip,
          dataSource,
          figi,
          figiComposite,
          figiShareClass,
          holdings,
          id,
          isActive,
          isin,
          name,
          sectors,
          symbol,
          url
        }) => {
          return {
            assetClass,
            assetSubClass,
            comment: comment ?? null,
            countries: countries as unknown as Prisma.JsonArray,
            currency: currency ?? '',
            cusip: cusip ?? null,
            dataSource,
            figi: figi ?? null,
            figiComposite: figiComposite ?? null,
            figiShareClass: figiShareClass ?? null,
            holdings: holdings as unknown as Prisma.JsonArray,
            isActive,
            isin: isin ?? null,
            marketData: marketDataByAssetProfile[id],
            ...(plan401kByProfile.has(id)
              ? { plan401k: plan401kByProfile.get(id) }
              : {}),
            name: name ?? null,
            sectors: sectors as unknown as Prisma.JsonArray,
            symbol,
            url: url ?? null
          };
        }
      ),
      platforms: Object.values(platformsMap),
      tags,
      activities: activities.map(
        ({
          accountId,
          assetProfile,
          comment,
          currency,
          date,
          fee,
          id,
          personalContribution,
          quantity,
          tags: currentTags = [],
          type,
          unitPrice
        }) => {
          return {
            accountId,
            comment,
            fee,
            id,
            personalContribution,
            quantity,
            type,
            unitPrice,
            currency: currency ?? assetProfile.currency ?? null,
            dataSource: assetProfile.dataSource,
            date: date.toISOString(),
            symbol: assetProfile.symbol,
            tags: currentTags.map(({ id: tagId }) => {
              return tagId;
            })
          };
        }
      ),
      user: {
        settings: {
          currency: userCurrency,
          performanceCalculationType: userSettings?.performanceCalculationType
        }
      }
    };
  }
}
