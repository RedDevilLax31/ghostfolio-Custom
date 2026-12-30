import { EquityAwardsService } from '@ghostfolio/api/app/endpoints/equity-awards/equity-awards.service';
import { getTagsWithDraftTag } from '@ghostfolio/api/helper/activity.helper';
import { getMaskedGhostfolioDataSource } from '@ghostfolio/api/helper/data-source.helper';
import { AccountService } from '@ghostfolio/api/services/account/account.service';
import { ActivitiesService } from '@ghostfolio/api/services/activities/activities.service';
import { ApiService } from '@ghostfolio/api/services/api/api.service';
import { ConfigurationService } from '@ghostfolio/api/services/configuration/configuration.service';
import { DataProviderService } from '@ghostfolio/api/services/data-provider/data-provider.service';
import { ExchangeRateDataService } from '@ghostfolio/api/services/exchange-rate-data/exchange-rate-data.service';
import { MarketDataService } from '@ghostfolio/api/services/market-data/market-data.service';
import {
  getPlan401kProxyMapping,
  PLAN_401K_PROXY_SYMBOLS
} from '@ghostfolio/api/services/plan-401k-proxy/plan-401k-mappings';
import { Plan401kProxyService } from '@ghostfolio/api/services/plan-401k-proxy/plan-401k-proxy.service';
import { PlatformService } from '@ghostfolio/api/services/platform/platform.service';
import { PortfolioService } from '@ghostfolio/api/services/portfolio/portfolio.service';
import { PrismaService } from '@ghostfolio/api/services/prisma/prisma.service';
import { DataGatheringService } from '@ghostfolio/api/services/queues/data-gathering/data-gathering.service';
import { SymbolProfileService } from '@ghostfolio/api/services/symbol-profile/symbol-profile.service';
import { TagService } from '@ghostfolio/api/services/tag/tag.service';
import {
  DATA_GATHERING_QUEUE_PRIORITY_HIGH,
  DEFAULT_CURRENCY,
  ghostfolioPrefix,
  NON_INVESTMENT_ACTIVITY_TYPES,
  TAG_ID_DRAFT,
  TAG_ID_EXCLUDE_FROM_ANALYSIS
} from '@ghostfolio/common/config';
import {
  CreateAccountWithBalancesDto,
  CreateAssetProfileDto,
  CreateAssetProfileWithMarketDataDto,
  CreateOrderDto,
  CreateTagDto
} from '@ghostfolio/common/dtos';
import { SubscriptionType } from '@ghostfolio/common/enums';
import {
  getAssetProfileIdentifier,
  hasGhostfolioPrefix,
  isValidCustomAssetProfileSymbol,
  parseDate
} from '@ghostfolio/common/helper';
import {
  Activity,
  ActivityError,
  AssetProfileIdentifier,
  EnhancedAssetProfile
} from '@ghostfolio/common/interfaces';
import { hasPermission, permissions } from '@ghostfolio/common/permissions';
import {
  AccountWithPlatform,
  AccountWithValue,
  OrderWithAccount,
  UserWithSettings
} from '@ghostfolio/common/types';

import { Injectable, Logger } from '@nestjs/common';
import {
  Account,
  DataSource,
  Prisma,
  SymbolProfile,
  Type as ActivityType
} from '@prisma/client';
import { Big } from 'big.js';
import { isISIN } from 'class-validator';
import { isSameSecond, parseISO, subDays } from 'date-fns';
import { omit, uniqBy } from 'lodash-es';
import { randomUUID } from 'node:crypto';

import { ImportValidationError } from './errors/import-validation.error';
import { ImportDataDto } from './import-data.dto';
import { AssetProfileToCreate } from './interfaces/asset-profile-to-create.interface';

interface ImportOptions {
  accountsWithBalancesDto: ImportDataDto['accounts'];
  activitiesDto: ImportDataDto['activities'];
  assetProfilesWithMarketDataDto: ImportDataDto['assetProfiles'];
  equityAwardsDto?: ImportDataDto['equityAwards'];
  includeSkipped?: boolean;
  isDryRun?: boolean;
  isPlan401k?: boolean;
  isPlan401kNavOnly?: boolean;
  platformsDto: ImportDataDto['platforms'];
  tagsDto: ImportDataDto['tags'];
  user: UserWithSettings;
}

function getDuplicateKey({
  accountId,
  comment,
  currency,
  dataSource,
  date,
  fee,
  quantity,
  symbol,
  type,
  unitPrice
}: {
  accountId?: string | null;
  comment?: string | null;
  currency?: string | null;
  dataSource: DataSource;
  date: Date;
  fee: number;
  quantity: number;
  symbol: string;
  type: Activity['type'];
  unitPrice: number;
}) {
  return JSON.stringify([
    accountId ?? null,
    currency ?? null,
    dataSource,
    Math.floor(date.getTime() / 1000),
    fee,
    quantity,
    symbol,
    type,
    unitPrice,
    comment?.startsWith('401(k) source: ') ? comment : null
  ]);
}

@Injectable()
export class ImportService {
  private readonly logger = new Logger(ImportService.name);

  public constructor(
    private readonly accountService: AccountService,
    private readonly activitiesService: ActivitiesService,
    private readonly apiService: ApiService,
    private readonly configurationService: ConfigurationService,
    private readonly dataGatheringService: DataGatheringService,
    private readonly dataProviderService: DataProviderService,
    private readonly exchangeRateDataService: ExchangeRateDataService,
    private readonly marketDataService: MarketDataService,
    private readonly platformService: PlatformService,
    private readonly portfolioService: PortfolioService,
    private readonly symbolProfileService: SymbolProfileService,
    private readonly tagService: TagService,
    private readonly equityAwardsService: EquityAwardsService,
    private readonly prismaService: PrismaService,
    private readonly plan401kProxyService: Plan401kProxyService
  ) {}

  public async getDividends({
    dataSource,
    subscription,
    symbol,
    userCurrency,
    userId
  }: AssetProfileIdentifier & {
    subscription: UserWithSettings['subscription'];
    userCurrency: string;
    userId: string;
  }): Promise<Activity[]> {
    try {
      if (
        this.dataProviderService.isPremiumRequired({ dataSource, subscription })
      ) {
        return [];
      }

      const holding = await this.portfolioService.getHolding({
        dataSource,
        symbol,
        userId
      });

      if (!holding) {
        return [];
      }

      const filters = this.apiService.buildFiltersFromQueryParams({
        filterByDataSource: dataSource,
        filterBySymbol: symbol
      });

      const { dateOfFirstActivity, historicalData } = holding;
      const firstActivityDate = parseDate(dateOfFirstActivity);

      if (!firstActivityDate) {
        return [];
      }

      const [{ accounts }, { activities }, [assetProfile], dividends] =
        await Promise.all([
          this.portfolioService.getAccountsWithAggregations({
            filters,
            userId,
            withExcludedAccounts: true
          }),
          this.activitiesService.getActivities({
            filters,
            userCurrency,
            userId,
            includeDrafts: true,
            startDate: subDays(firstActivityDate, 1),
            withExcludedAccountsAndActivities: true
          }),
          this.symbolProfileService.getSymbolProfiles([
            {
              dataSource,
              symbol
            }
          ]),
          this.dataProviderService.getDividends({
            dataSource,
            symbol,
            from: firstActivityDate,
            granularity: 'day',
            to: new Date()
          })
        ]);

      const account = this.isUniqueAccount(accounts) ? accounts[0] : undefined;

      return await Promise.all(
        Object.entries(dividends).flatMap(([dateString, { marketPrice }]) => {
          const date = parseDate(dateString);

          if (!date) {
            return [];
          }

          const quantity =
            historicalData.find((historicalDataItem) => {
              return historicalDataItem.date === dateString;
            })?.quantity ?? 0;

          const value = new Big(quantity).mul(marketPrice).toNumber();

          const isDuplicate = activities.some((activity) => {
            return (
              activity.assetProfile.currency === assetProfile.currency &&
              activity.assetProfile.dataSource === assetProfile.dataSource &&
              isSameSecond(activity.date, date) &&
              activity.quantity === quantity &&
              activity.assetProfile.symbol === assetProfile.symbol &&
              activity.type === 'DIVIDEND' &&
              activity.unitPrice === marketPrice
            );
          });

          const error: ActivityError | undefined = isDuplicate
            ? { code: 'IS_DUPLICATE' }
            : undefined;

          return [
            {
              account,
              assetProfile,
              date,
              error,
              quantity,
              userId,
              value,
              accountId: account?.id ?? null,
              accountUserId: null,
              comment: null,
              currency: null,
              createdAt: new Date(),
              fee: 0,
              feeInAssetProfileCurrency: 0,
              feeInBaseCurrency: 0,
              id: assetProfile.id,
              personalContribution: null,
              symbolProfileId: assetProfile.id,
              type: 'DIVIDEND',
              unitPrice: marketPrice,
              unitPriceInAssetProfileCurrency: marketPrice,
              updatedAt: new Date(),
              valueInBaseCurrency: value
            }
          ];
        })
      );
    } catch {
      return [];
    }
  }

  public getMaxActivitiesToImport({ user }: { user: UserWithSettings }) {
    if (
      this.configurationService.get('ENABLE_FEATURE_SUBSCRIPTION') &&
      user.subscription?.type === SubscriptionType.Premium
    ) {
      return Number.MAX_SAFE_INTEGER;
    }

    return this.configurationService.get('MAX_ACTIVITIES_TO_IMPORT');
  }

  public async import(options: ImportOptions): Promise<Activity[]> {
    const { activities } = await this.importInternal(options);
    return activities;
  }

  public async importBackup(options: ImportOptions) {
    return this.importInternal(options);
  }

  private async importInternal({
    accountsWithBalancesDto = [],
    activitiesDto,
    assetProfilesWithMarketDataDto,
    equityAwardsDto = [],
    includeSkipped = false,
    isDryRun = false,
    isPlan401k = false,
    isPlan401kNavOnly = false,
    platformsDto = [],
    tagsDto = [],
    user
  }: ImportOptions): Promise<{
    activities: Activity[];
    equityAwards: { imported: number; skipped: number };
  }> {
    const accountIdMapping: { [oldAccountId: string]: string } = {};
    const assetProfileSymbolMapping: { [oldSymbol: string]: string } = {};
    const ghostfolioDataSources = this.configurationService.get(
      'DATA_SOURCES_GHOSTFOLIO_DATA_PROVIDER'
    );
    const maxActivitiesToImport = this.getMaxActivitiesToImport({ user });
    const platformIdMapping: { [oldPlatformId: string]: string } = {};
    const tagIdMapping: { [oldTagId: string]: string } = {};
    const userCurrency =
      user.settings.settings.baseCurrency ?? DEFAULT_CURRENCY;
    const existingAwardIds = new Set<string>();
    const pendingPlanTags: CreateTagDto[] = [];
    const awardsToImport: NonNullable<ImportDataDto['equityAwards']> = [];
    const existingAwardPricesToRestore: {
      awardId: string;
      date: Date;
      marketPrice: number;
      isCarriedForward: boolean;
    }[] = [];
    let skippedAwards = 0;
    const hasPlan401kBackup = assetProfilesWithMarketDataDto?.some(
      ({ plan401k }) => !!plan401k
    );

    if (
      isPlan401kNavOnly &&
      ((!isPlan401k && !hasPlan401kBackup) ||
        !activitiesDto.length ||
        accountsWithBalancesDto.length > 0 ||
        platformsDto.length > 0 ||
        tagsDto.length > 0 ||
        equityAwardsDto.length > 0)
    ) {
      throw new ImportValidationError('Invalid 401(k) NAV-only import');
    }
    if (isPlan401k && hasPlan401kBackup) {
      throw new ImportValidationError('Invalid 401(k) backup data');
    }
    if (
      isPlan401k &&
      ((assetProfilesWithMarketDataDto ?? []).some(
        ({ dataSource, symbol }) =>
          dataSource !== DataSource.MANUAL ||
          !activitiesDto.some(
            (activity) =>
              activity.symbol === symbol &&
              activity.dataSource === DataSource.MANUAL &&
              activity.comment?.startsWith('401(k) source: ')
          )
      ) ||
        activitiesDto.some(
          ({ symbol }) =>
            !(assetProfilesWithMarketDataDto ?? []).some(
              (profile) => profile.symbol === symbol
            )
        ))
    ) {
      throw new ImportValidationError('Invalid 401(k) fund selection');
    }
    if (
      isPlan401kNavOnly &&
      !isPlan401k &&
      ((assetProfilesWithMarketDataDto ?? []).some(
        ({ plan401k, symbol }) =>
          !plan401k ||
          !activitiesDto.some((activity) => activity.symbol === symbol)
      ) ||
        activitiesDto.some(
          ({ dataSource, symbol }) =>
            dataSource !== DataSource.MANUAL ||
            !(assetProfilesWithMarketDataDto ?? []).some(
              (profile) => profile.symbol === symbol && profile.plan401k
            )
        ))
    ) {
      throw new ImportValidationError('Invalid 401(k) backup fund selection');
    }
    for (const profile of assetProfilesWithMarketDataDto ?? []) {
      if (profile.plan401k) {
        this.validatePlan401kBackup(profile);
      }
    }

    if (
      isPlan401k &&
      (accountsWithBalancesDto.length > 0 ||
        platformsDto.length > 0 ||
        equityAwardsDto.length > 0 ||
        activitiesDto.some(
          ({ accountId, comment, dataSource, updateAccountBalance }) =>
            !accountId ||
            dataSource !== DataSource.MANUAL ||
            !comment?.startsWith('401(k) source: ') ||
            updateAccountBalance === true
        ))
    ) {
      throw new ImportValidationError('Invalid 401(k) import data');
    }

    if (equityAwardsDto.length) {
      const existingAwards = await this.prismaService.equityAward.findMany({
        where: {
          userId: user.id,
          backupId: { in: equityAwardsDto.map(({ backupId }) => backupId) }
        },
        select: {
          id: true,
          backupId: true,
          symbolProfile: { select: { dataSource: true, symbol: true } }
        }
      });
      const existingAwardsByBackupId = new Map(
        existingAwards.map((award) => [award.backupId, award])
      );
      for (const { backupId } of existingAwards) {
        existingAwardIds.add(backupId);
      }
      for (const award of equityAwardsDto) {
        this.equityAwardsService.validate(award);
        if (existingAwardIds.has(award.backupId)) {
          const existingAward = existingAwardsByBackupId.get(award.backupId);
          if (existingAward && award.marketData?.length) {
            if (
              existingAward.symbolProfile.dataSource !== award.dataSource ||
              existingAward.symbolProfile.symbol !== award.symbol
            ) {
              throw new ImportValidationError(
                'Cannot restore price history because the existing award uses a different asset'
              );
            }
            existingAwardPricesToRestore.push(
              ...award.marketData.map(
                ({ date, marketPrice, isCarriedForward }) => ({
                  awardId: existingAward.id,
                  date: new Date(`${date.slice(0, 10)}T00:00:00.000Z`),
                  marketPrice,
                  isCarriedForward
                })
              )
            );
          }
          skippedAwards++;
        } else {
          existingAwardIds.add(award.backupId);
          awardsToImport.push({ ...award });
        }
      }
      for (const award of awardsToImport) {
        await this.equityAwardsService.validateProviderAccess(
          user.id,
          award,
          user.subscription
        );
      }
    }

    // Validate the symbols before any data is persisted
    for (const [index, assetProfileWithMarketData] of (
      assetProfilesWithMarketDataDto ?? []
    ).entries()) {
      const { dataSource, symbol } = assetProfileWithMarketData;

      if (
        dataSource === DataSource.MANUAL &&
        !isValidCustomAssetProfileSymbol(symbol)
      ) {
        throw new ImportValidationError(
          `assetProfiles.${index}.symbol ("${symbol}") must be a UUID or start with the prefix "${ghostfolioPrefix}_" for the data source ("${DataSource.MANUAL}")`
        );
      } else if (
        dataSource !== DataSource.MANUAL &&
        isValidCustomAssetProfileSymbol(symbol)
      ) {
        const maskedDataSource = getMaskedGhostfolioDataSource({
          dataSource,
          ghostfolioDataSources
        });

        throw new ImportValidationError(
          `assetProfiles.${index}.symbol ("${symbol}") is not valid for the data source ("${maskedDataSource}")`
        );
      }
    }

    // Validate the symbols before any data is persisted. Activities without an
    // explicit data source are excluded from the first check, since a symbol is
    // generated in createActivity() if needed.
    for (const [index, activity] of activitiesDto.entries()) {
      const hasDataSource = Boolean(activity.dataSource);

      if (!hasDataSource) {
        activity.dataSource = NON_INVESTMENT_ACTIVITY_TYPES.includes(
          activity.type
        )
          ? DataSource.MANUAL
          : this.dataProviderService.getDataSourceForImport();
      }

      if (
        hasDataSource &&
        activity.dataSource === DataSource.MANUAL &&
        !isValidCustomAssetProfileSymbol(activity.symbol)
      ) {
        throw new ImportValidationError(
          `activities.${index}.symbol ("${activity.symbol}") must be a UUID or start with the prefix "${ghostfolioPrefix}_" for the data source ("${DataSource.MANUAL}")`
        );
      } else if (
        activity.dataSource &&
        activity.dataSource !== DataSource.MANUAL &&
        isValidCustomAssetProfileSymbol(activity.symbol)
      ) {
        const maskedDataSource = getMaskedGhostfolioDataSource({
          ghostfolioDataSources,
          dataSource: activity.dataSource
        });

        throw new ImportValidationError(
          `activities.${index}.symbol ("${activity.symbol}") is not valid for the data source ("${maskedDataSource}")`
        );
      }
    }

    // Resolve the symbols with an ISIN to the symbol of the data provider
    // before the asset profiles are created and the duplicates are detected
    const assetProfileIdentifiersWithIsin: AssetProfileIdentifier[] = uniqBy(
      [
        ...(assetProfilesWithMarketDataDto ?? []),
        ...activitiesDto,
        ...awardsToImport
      ].flatMap(({ dataSource, symbol }) => {
        return dataSource && dataSource !== DataSource.MANUAL && isISIN(symbol)
          ? [{ dataSource, symbol }]
          : [];
      }),
      getAssetProfileIdentifier
    );

    const resolvedAssetProfileIdentifiers = await Promise.all(
      assetProfileIdentifiersWithIsin.map(async ({ dataSource, symbol }) => {
        try {
          const assetProfile = await this.dataProviderService
            .getDataProvider(dataSource)
            .getAssetProfile({ symbol });

          return { dataSource, symbol, resolvedSymbol: assetProfile?.symbol };
        } catch {
          return { dataSource, symbol, resolvedSymbol: undefined };
        }
      })
    );

    for (const {
      dataSource,
      resolvedSymbol,
      symbol
    } of resolvedAssetProfileIdentifiers) {
      if (!resolvedSymbol || resolvedSymbol === symbol) {
        continue;
      }

      for (const activity of activitiesDto) {
        if (activity.dataSource === dataSource && activity.symbol === symbol) {
          activity.symbol = resolvedSymbol;
        }
      }

      for (const award of awardsToImport) {
        if (award.dataSource === dataSource && award.symbol === symbol) {
          award.symbol = resolvedSymbol;
        }
      }

      for (const assetProfileWithMarketData of assetProfilesWithMarketDataDto ??
        []) {
        if (
          assetProfileWithMarketData.dataSource === dataSource &&
          assetProfileWithMarketData.symbol === symbol
        ) {
          assetProfileWithMarketData.symbol = resolvedSymbol;
        }
      }
    }

    if (platformsDto?.length) {
      const canCreatePlatform = hasPermission(
        user.permissions,
        permissions.createPlatform
      );

      const existingPlatforms = await this.platformService.getPlatforms();

      for (const platform of platformsDto) {
        // Check if there is any existing platform with the same ID, otherwise
        // fall back to a platform with the same URL
        const existingPlatform =
          existingPlatforms.find(({ id }) => {
            return id === platform.id;
          }) ??
          existingPlatforms.find(({ url }) => {
            return url === platform.url;
          });

        if (existingPlatform) {
          // Store the new to old platform ID mappings for creating accounts
          if (platform.id && existingPlatform.id !== platform.id) {
            platformIdMapping[platform.id] = existingPlatform.id;
          }
        } else {
          if (!canCreatePlatform) {
            throw new ImportValidationError(
              `Insufficient permissions to create platform ("${platform.name}")`
            );
          }

          if (!isDryRun) {
            await this.platformService.createPlatform(platform);
          }
        }
      }
    }

    const existingTagsOfUser =
      tagsDto?.length || (!isDryRun && accountsWithBalancesDto?.length)
        ? await this.tagService.getTagsForUser(user.id)
        : [];

    if (tagsDto?.length) {
      const canCreateOwnTag = hasPermission(
        user.permissions,
        permissions.createOwnTag
      );

      for (const tag of tagsDto) {
        const existingTagOfUser = existingTagsOfUser.find(({ id }) => {
          return id === tag.id;
        });

        if (!existingTagOfUser) {
          if (!canCreateOwnTag) {
            throw new ImportValidationError(
              `Insufficient permissions to create custom tag ("${tag.name}")`
            );
          }

          if (!isDryRun && isPlan401k) {
            pendingPlanTags.push(tag);
          } else if (!isDryRun) {
            const existingTag = await this.tagService.getTag({ id: tag.id });
            let oldTagId: string | undefined;

            if (existingTag) {
              oldTagId = tag.id;
              delete tag.id;
            }

            const tagObject: Prisma.TagCreateInput = {
              ...tag,
              user: { connect: { id: user.id } }
            };

            const newTag = await this.tagService.createTag(tagObject);

            if (existingTag && oldTagId) {
              tagIdMapping[oldTagId] = newTag.id;
            }

            existingTagsOfUser.push({
              id: newTag.id,
              isUsed: false,
              name: newTag.name,
              userId: newTag.userId
            });
          }
        }
      }
    }

    if (accountsWithBalancesDto?.length) {
      const [
        existingAccountsOfOtherUsers,
        existingAccountsOfUser,
        existingPlatforms
      ] = await Promise.all([
        this.accountService.accounts({
          where: {
            id: {
              in: accountsWithBalancesDto
                .map(({ id }) => {
                  return id;
                })
                .filter((id): id is string => {
                  return Boolean(id);
                })
            },
            userId: { not: user.id }
          }
        }),
        this.accountService.accounts({
          where: { userId: user.id }
        }),
        this.platformService.getPlatforms()
      ]);

      const existingTagIds = new Set(
        existingTagsOfUser.map(({ id }) => {
          return id;
        })
      );

      for (const accountWithBalances of accountsWithBalancesDto) {
        // Skip the account if it already belongs to the user
        if (
          existingAccountsOfUser.some(({ id }) => {
            return id === accountWithBalances.id;
          })
        ) {
          continue;
        }

        // If there is no account or if the account belongs to a different
        // user, then reuse an existing account of the user with the same name
        // and currency or create a new account
        const accountToReuse = this.getAccountToReuse({
          accountWithBalances,
          accountsWithBalancesDto,
          existingAccountsOfUser
        });

        if (accountToReuse) {
          // Reuse the account of the user instead of creating a duplicate. The
          // balances, the platform and the tags of the import are deliberately
          // not applied to leave the existing account of the user untouched.
          if (
            accountWithBalances.id &&
            accountWithBalances.id !== accountToReuse.id
          ) {
            // Store the new to old account ID mappings for updating activities
            accountIdMapping[accountWithBalances.id] = accountToReuse.id;
          }

          continue;
        }

        if (isDryRun) {
          continue;
        }

        // Check if there is any existing account of a different user with the
        // same ID, since the ID cannot be reused in this case
        const accountWithSameIdOfOtherUser = existingAccountsOfOtherUsers.find(
          ({ id }) => {
            return id === accountWithBalances.id;
          }
        );

        const account = omit(accountWithBalances, [
          'balance',
          'balances',
          'isExcluded',
          'platformId',
          'tags'
        ]);

        let oldAccountId: string | undefined;
        const platformId = accountWithBalances.platformId
          ? (platformIdMapping[accountWithBalances.platformId] ??
            accountWithBalances.platformId)
          : undefined;

        if (accountWithSameIdOfOtherUser) {
          oldAccountId = account.id;
          delete account.id;
        }

        const tagIds = (accountWithBalances.tags ?? [])
          .map((tagId) => {
            return tagIdMapping[tagId] ?? tagId;
          })
          .filter((tagId) => {
            return existingTagIds.has(tagId);
          });

        // Map the legacy isExcluded attribute of old export files to
        // the "Exclude from Analysis" tag
        if (
          accountWithBalances.isExcluded &&
          existingTagIds.has(TAG_ID_EXCLUDE_FROM_ANALYSIS) &&
          !tagIds.includes(TAG_ID_EXCLUDE_FROM_ANALYSIS)
        ) {
          tagIds.push(TAG_ID_EXCLUDE_FROM_ANALYSIS);
        }

        let accountObject: Prisma.AccountCreateInput = {
          ...account,
          balances: {
            create: accountWithBalances.balances ?? []
          },
          user: { connect: { id: user.id } }
        };

        if (
          platformId &&
          existingPlatforms.some(({ id }) => {
            return id === platformId;
          })
        ) {
          accountObject = {
            ...accountObject,
            platform: { connect: { id: platformId } }
          };
        }

        const newAccount = await this.accountService.createAccount({
          tagIds,
          balance: accountWithBalances.balance,
          data: accountObject,
          userId: user.id
        });

        // Store the new to old account ID mappings for updating activities
        if (accountWithSameIdOfOtherUser && oldAccountId) {
          accountIdMapping[oldAccountId] = newAccount.id;
        }
      }
    }

    const assetProfilesToCreate: AssetProfileToCreate[] = [];
    const existingMarketDataToUpdate: Prisma.MarketDataUpdateInput[] = [];

    if (assetProfilesWithMarketDataDto?.length) {
      const customAssetProfileNames = assetProfilesWithMarketDataDto
        .filter(
          (
            assetProfile
          ): assetProfile is typeof assetProfile & { name: string } => {
            return (
              assetProfile.dataSource === DataSource.MANUAL &&
              Boolean(assetProfile.name)
            );
          }
        )
        .map(({ name }) => {
          return name;
        });

      const [existingAssetProfiles, existingCustomAssetProfilesOfUser] =
        await Promise.all([
          this.symbolProfileService.getSymbolProfiles(
            assetProfilesWithMarketDataDto.map(({ dataSource, symbol }) => {
              return { dataSource, symbol };
            })
          ),
          this.symbolProfileService.getCustomSymbolProfilesByNames({
            names: customAssetProfileNames,
            userId: user.id
          })
        ]);

      for (const assetProfileWithMarketData of assetProfilesWithMarketDataDto) {
        let assetProfileToCreate: Prisma.SymbolProfileCreateInput | undefined;
        let symbol = assetProfileWithMarketData.symbol;
        const is401kFund = activitiesDto.some(
          (activity) =>
            activity.symbol === symbol &&
            activity.dataSource === DataSource.MANUAL &&
            activity.comment?.startsWith('401(k) source: ')
        );
        if (isPlan401k && is401kFund) {
          const pricesByDate = new Map<string, number>();
          for (const {
            date,
            marketPrice
          } of assetProfileWithMarketData.marketData ?? []) {
            const day = typeof date === 'string' ? date.slice(0, 10) : '';
            const parsedDate = new Date(`${day}T00:00:00.000Z`);
            if (
              !/^\d{4}-\d{2}-\d{2}$/.test(day) ||
              !Number.isFinite(parsedDate.getTime()) ||
              parsedDate.toISOString().slice(0, 10) !== day ||
              parsedDate.getTime() <= 0 ||
              !Number.isFinite(marketPrice) ||
              marketPrice <= 0
            ) {
              throw new ImportValidationError('Invalid 401(k) NAV observation');
            }
            const previousPrice = pricesByDate.get(day);
            if (previousPrice !== undefined && previousPrice !== marketPrice) {
              throw new ImportValidationError(
                `Conflicting imported NAVs for "${assetProfileWithMarketData.name ?? symbol}" on ${day}`
              );
            }
            pricesByDate.set(day, marketPrice);
          }
        }

        // Check if there is any existing asset profile
        const existingAssetProfile = existingAssetProfiles.find(
          (assetProfile) => {
            return (
              assetProfile.dataSource ===
                assetProfileWithMarketData.dataSource &&
              assetProfile.symbol === assetProfileWithMarketData.symbol
            );
          }
        );
        let isExistingOwnedProfile = existingAssetProfile?.userId === user.id;

        // If there is no asset profile or if the asset profile belongs to a
        // different user, then reuse the custom asset profile of the user or
        // create a new asset profile
        if (existingAssetProfile?.userId !== user.id) {
          // Check if the user has a custom asset profile with the same name.
          // Skip asset profiles with a legacy free-text symbol as they would
          // fail the symbol validation on a future import.
          const existingCustomAssetProfileOfUser =
            assetProfileWithMarketData.dataSource === DataSource.MANUAL
              ? existingCustomAssetProfilesOfUser.find((customAssetProfile) => {
                  return (
                    customAssetProfile.name ===
                      assetProfileWithMarketData.name &&
                    isValidCustomAssetProfileSymbol(customAssetProfile.symbol)
                  );
                })
              : undefined;

          if (existingCustomAssetProfileOfUser) {
            // Reuse the custom asset profile of the user instead of creating a duplicate
            symbol = existingCustomAssetProfileOfUser.symbol;
            isExistingOwnedProfile = true;
          } else {
            const assetProfile: CreateAssetProfileDto = omit(
              assetProfileWithMarketData,
              'marketData',
              'plan401kDistributionDates',
              'plan401k'
            );

            if (
              (existingAssetProfile ||
                (hasGhostfolioPrefix(symbol) && !(isPlan401k && is401kFund))) &&
              !isDryRun
            ) {
              const isSymbolOfAssetProfileToCreate = assetProfilesToCreate.some(
                ({ assetProfile: { symbol: symbolToCreate } }) => {
                  return symbolToCreate === assetProfileSymbolMapping[symbol];
                }
              );

              if (hasGhostfolioPrefix(symbol)) {
                assetProfile.name ??= symbol;
              }

              symbol = isSymbolOfAssetProfileToCreate
                ? assetProfileSymbolMapping[symbol]
                : randomUUID();
            }

            assetProfile.symbol = symbol;

            if (!isDryRun) {
              assetProfileToCreate = {
                ...assetProfile,
                user: { connect: { id: user.id } }
              };
            }
          }

          if (symbol !== assetProfileWithMarketData.symbol) {
            assetProfileSymbolMapping[assetProfileWithMarketData.symbol] =
              symbol;

            // Keep the asset profile in sync with the activities to validate
            assetProfileWithMarketData.symbol = symbol;
          }
        }

        if (
          is401kFund &&
          !assetProfileWithMarketData.plan401k &&
          isExistingOwnedProfile &&
          assetProfileWithMarketData.marketData?.length
        ) {
          const importedDates = assetProfileWithMarketData.marketData.map(
            ({ date }) => new Date(`${date.slice(0, 10)}T00:00:00.000Z`)
          );
          const [observations, estimates] = isPlan401k
            ? await Promise.all([
                this.prismaService.plan401kNav.findMany({
                  where: {
                    fund: { symbolProfile: { userId: user.id, symbol } },
                    date: { in: importedDates }
                  }
                }),
                this.prismaService.plan401kEstimate.findMany({
                  where: {
                    fund: { symbolProfile: { userId: user.id, symbol } },
                    date: { in: importedDates }
                  }
                })
              ])
            : [[], []];
          const existingPrices = await this.marketDataService.marketDataItems({
            where: {
              dataSource: DataSource.MANUAL,
              symbol,
              date: {
                in: assetProfileWithMarketData.marketData.map(
                  ({ date }) => new Date(`${date.slice(0, 10)}T00:00:00.000Z`)
                )
              }
            }
          });
          const pricesByDate = new Map(
            existingPrices.map(({ date, marketPrice }) => [
              date.toISOString().slice(0, 10),
              marketPrice
            ])
          );
          const observationsByDate = new Map(
            observations.map(({ date, marketPrice }) => [
              date.toISOString().slice(0, 10),
              marketPrice
            ])
          );
          const estimatesByDate = new Map(
            estimates.map(({ date, marketPrice }) => [
              date.toISOString().slice(0, 10),
              marketPrice
            ])
          );
          for (const {
            date,
            marketPrice
          } of assetProfileWithMarketData.marketData) {
            const existingPrice = pricesByDate.get(date.slice(0, 10));
            const actualPrice = observationsByDate.get(date.slice(0, 10));
            const estimatePrice = estimatesByDate.get(date.slice(0, 10));
            if (
              (actualPrice !== undefined && actualPrice !== marketPrice) ||
              (existingPrice !== undefined &&
                existingPrice !== marketPrice &&
                existingPrice !== estimatePrice)
            ) {
              throw new ImportValidationError(
                `The imported NAV for "${assetProfileWithMarketData.name ?? symbol}" on ${date.slice(0, 10)} conflicts with an existing price`
              );
            }
          }
        }

        if (!isDryRun) {
          const marketDataObjects = (
            assetProfileWithMarketData.plan401k
              ? []
              : (assetProfileWithMarketData.marketData ?? [])
          ).map((marketData) => {
            return {
              ...marketData,
              symbol,
              dataSource: assetProfileWithMarketData.dataSource,
              ...(is401kFund
                ? {
                    date: new Date(
                      `${marketData.date.slice(0, 10)}T00:00:00.000Z`
                    )
                  }
                : {})
            };
          });

          if (assetProfileToCreate) {
            const assetProfileToCreateIdentifier =
              getAssetProfileIdentifier(assetProfileToCreate);

            const duplicateAssetProfileToCreate = assetProfilesToCreate.find(
              ({ assetProfile }) => {
                return (
                  getAssetProfileIdentifier(assetProfile) ===
                  assetProfileToCreateIdentifier
                );
              }
            );

            if (duplicateAssetProfileToCreate) {
              // The import contains the same asset profile more than once,
              // which would fail with a unique constraint violation. Keep the
              // first asset profile and merge the market data into it.
              duplicateAssetProfileToCreate.marketDataObjects.push(
                ...marketDataObjects
              );
            } else {
              // Create the new asset profile and its market data later, once it
              // is known which activities are imported
              assetProfilesToCreate.push({
                marketDataObjects,
                assetProfile: assetProfileToCreate
              });
            }
          } else {
            existingMarketDataToUpdate.push(...marketDataObjects);
          }
        }
      }
    }

    for (const activity of activitiesDto) {
      // If an asset profile is created or reused, then update the symbol in all activities
      if (assetProfileSymbolMapping[activity.symbol]) {
        activity.symbol = assetProfileSymbolMapping[activity.symbol];
      }

      // If an account is created or reused, then update the accountId in all activities
      if (activity.accountId && accountIdMapping[activity.accountId]) {
        activity.accountId = accountIdMapping[activity.accountId];
      }

      if (!isDryRun) {
        // If a new tag is created, then update the tag ID in all activities
        activity.tags = (activity.tags ?? []).map((tagId) => {
          return tagIdMapping[tagId] ?? tagId;
        });
      }
    }

    for (const award of awardsToImport) {
      if (award.dataSource === DataSource.MANUAL) {
        award.symbol = assetProfileSymbolMapping[award.symbol] ?? award.symbol;
      }
      if (award.accountId) {
        award.accountId = accountIdMapping[award.accountId] ?? award.accountId;
      }
    }

    const assetProfiles = await this.dataProviderService.validateActivities({
      activitiesDto,
      assetProfilesWithMarketDataDto,
      maxActivitiesToImport,
      subscription: user.subscription,
      userId: user.id
    });

    const activitiesExtendedWithErrors = await this.extendActivitiesWithErrors({
      activitiesDto,
      assetProfiles,
      userCurrency,
      userId: user.id
    });

    if (
      isPlan401kNavOnly &&
      activitiesExtendedWithErrors.some(
        ({ error }) => error?.code !== 'IS_DUPLICATE'
      )
    ) {
      throw new ImportValidationError(
        'Previously imported activities changed; preview the file again'
      );
    }

    const accounts: Pick<AccountWithPlatform, 'id' | 'name' | 'platform'>[] = (
      await this.accountService.accounts({
        include: { platform: true },
        where: { userId: user.id }
      })
    ).map(({ id, name, platform }) => {
      return { id, name, platform };
    });

    if (isDryRun && accountsWithBalancesDto?.length) {
      accountsWithBalancesDto
        .filter(
          (
            account
          ): account is CreateAccountWithBalancesDto & { id: string } => {
            if (!account.id) {
              return false;
            }

            return (
              !accountIdMapping[account.id] &&
              !accounts.some(({ id: accountId }) => {
                return accountId === account.id;
              })
            );
          }
        )
        .forEach(({ id, name }) => {
          accounts.push({ id, name });
        });
    }

    // Validate the accounts before any activity is created, since an account
    // which does not belong to the user is dropped without a notice otherwise
    for (const [index, { accountId }] of activitiesDto.entries()) {
      if (
        accountId &&
        !accounts.some(({ id }) => {
          return id === accountId;
        })
      ) {
        throw new ImportValidationError(
          `activities.${index}.accountId ("${accountId}") is not valid`
        );
      }
    }

    for (const [index, { accountId }] of awardsToImport.entries()) {
      if (accountId && !accounts.some(({ id }) => id === accountId)) {
        throw new ImportValidationError(
          `equityAwards.${index}.accountId ("${accountId}") is not valid`
        );
      }
    }

    const tags = (await this.tagService.getTagsForUser(user.id)).map(
      ({ id, name }) => {
        return { id, name };
      }
    );

    if ((isDryRun || isPlan401k) && tagsDto?.length) {
      tagsDto
        .filter((tag): tag is typeof tag & { id: string } => {
          return (
            Boolean(tag.id) &&
            !tags.some(({ id: tagId }) => {
              return tagId === tag.id;
            })
          );
        })
        .forEach(({ id, name }) => {
          tags.push({ id, name });
        });
    }

    // Preview the "Draft" tag which createActivity() assigns in a real run
    const draftTag = tags.find(({ id }) => {
      return id === TAG_ID_DRAFT;
    }) ?? { id: TAG_ID_DRAFT, name: 'DRAFT' };

    const deferredEvents: Prisma.OrderGetPayload<{
      include: { SymbolProfile: true };
    }>[] = [];
    const saveActivities = async (transaction?: Prisma.TransactionClient) => {
      if (transaction && (isPlan401k || isPlan401kNavOnly)) {
        const newProfileNames = assetProfilesToCreate
          .map(({ assetProfile }) => assetProfile.name)
          .filter((name): name is string => Boolean(name));
        if (
          newProfileNames.length &&
          (await transaction.symbolProfile.count({
            where: {
              userId: user.id,
              dataSource: DataSource.MANUAL,
              name: { in: newProfileNames }
            }
          })) > 0
        ) {
          throw new ImportValidationError(
            'A fund was created during import; preview the file again'
          );
        }
        const currentOrders = await transaction.order.findMany({
          where: {
            userId: user.id,
            SymbolProfile: {
              dataSource: DataSource.MANUAL,
              symbol: {
                in: activitiesExtendedWithErrors.map(
                  ({ assetProfile }) => assetProfile.symbol
                )
              }
            }
          },
          include: { SymbolProfile: true }
        });
        const currentKeys = new Set(
          currentOrders.map((order) =>
            getDuplicateKey({
              ...order,
              currency: order.currency ?? order.SymbolProfile.currency,
              dataSource: order.SymbolProfile.dataSource,
              symbol: order.SymbolProfile.symbol
            })
          )
        );
        for (const [
          index,
          activity
        ] of activitiesExtendedWithErrors.entries()) {
          if (activity.error && !isPlan401kNavOnly) {
            continue;
          }
          const { assetProfile } = activity;
          const source = activitiesDto[index];
          const validatedProfile =
            assetProfiles[getAssetProfileIdentifier(assetProfile)];
          const exists = currentKeys.has(
            getDuplicateKey({
              ...source,
              date: parseISO(source.date),
              currency: source.currency ?? validatedProfile?.currency,
              dataSource: assetProfile.dataSource,
              symbol: assetProfile.symbol
            })
          );
          if (isPlan401kNavOnly ? !exists : exists) {
            throw new ImportValidationError(
              'Activities changed during import; preview the file again'
            );
          }
        }
        for (const tag of pendingPlanTags) {
          const existing = await transaction.tag.findUnique({
            where: { id: tag.id }
          });
          const id = existing ? randomUUID() : tag.id!;
          if (id !== tag.id) {
            tagIdMapping[tag.id!] = id;
            const previewTag = tags.find((item) => item.id === tag.id);
            if (previewTag) {
              previewTag.id = id;
            }
          }
          await transaction.tag.create({
            data: { id, name: tag.name, user: { connect: { id: user.id } } }
          });
        }
        for (const activity of activitiesExtendedWithErrors) {
          activity.tagIds = activity.tagIds?.map(
            (id) => tagIdMapping[id] ?? id
          );
        }
        const pricesBySymbol = new Map<
          string,
          { date: Date; marketPrice: number }[]
        >();
        for (const item of existingMarketDataToUpdate) {
          const symbol = item.symbol as string;
          const prices = pricesBySymbol.get(symbol) ?? [];
          prices.push({
            date: item.date as Date,
            marketPrice: item.marketPrice as number
          });
          pricesBySymbol.set(symbol, prices);
        }
        for (const [symbol, prices] of pricesBySymbol) {
          const dates = prices.map(({ date }) => date);
          const [existing, observations, estimates] = await Promise.all([
            transaction.marketData.findMany({
              where: {
                dataSource: DataSource.MANUAL,
                symbol,
                date: { in: dates }
              }
            }),
            transaction.plan401kNav.findMany({
              where: {
                fund: { symbolProfile: { userId: user.id, symbol } },
                date: { in: dates }
              }
            }),
            transaction.plan401kEstimate.findMany({
              where: {
                fund: { symbolProfile: { userId: user.id, symbol } },
                date: { in: dates }
              }
            })
          ]);
          for (const { date, marketPrice } of observations) {
            if (
              prices.some(
                (price) =>
                  price.date.getTime() === date.getTime() &&
                  price.marketPrice !== marketPrice
              )
            ) {
              throw new ImportValidationError(
                `The imported NAV for "${symbol}" on ${date.toISOString().slice(0, 10)} conflicts with an existing NAV`
              );
            }
          }
          for (const { date, marketPrice } of existing) {
            if (
              prices.some(
                (price) =>
                  price.date.getTime() === date.getTime() &&
                  price.marketPrice !== marketPrice &&
                  !estimates.some(
                    (estimate) =>
                      estimate.date.getTime() === date.getTime() &&
                      estimate.marketPrice === marketPrice
                  )
              )
            ) {
              throw new ImportValidationError(
                `The imported NAV for "${symbol}" on ${date.toISOString().slice(0, 10)} conflicts with an existing price`
              );
            }
          }
        }
      }
      // Create the new asset profiles of the activities to import only, so that
      // no unused asset profile remains, for example if no activity refers to
      // the asset profile. An asset profile which is created before the
      // validation of the activities would stay behind, because the import is
      // not rolled back on an error.
      if (!isDryRun) {
        if (existingMarketDataToUpdate.length) {
          await this.marketDataService.updateMany({
            data: existingMarketDataToUpdate,
            ...(transaction ? { transaction } : {})
          });
        }
        for (const {
          assetProfile,
          marketDataObjects
        } of this.getAssetProfilesToCreate({
          activities: activitiesExtendedWithErrors,
          assetProfiles: assetProfilesToCreate,
          awardIdentifiers: awardsToImport
        })) {
          if (transaction) {
            await this.symbolProfileService.add(assetProfile, transaction);
          } else {
            await this.symbolProfileService.add(assetProfile);
          }

          await this.marketDataService.updateMany({
            data: marketDataObjects,
            ...(transaction ? { transaction } : {})
          });
        }
        if (transaction && hasPlan401kBackup) {
          for (const profile of assetProfilesWithMarketDataDto ?? []) {
            if (
              profile.plan401k &&
              activitiesDto.some(
                ({ dataSource, symbol }) =>
                  dataSource === DataSource.MANUAL && symbol === profile.symbol
              )
            ) {
              await this.restorePlan401kBackup(transaction, profile, user.id);
            }
          }
        }
        if (transaction && isPlan401k) {
          for (const assetProfile of assetProfilesWithMarketDataDto ?? []) {
            if (
              !activitiesDto.some(
                ({ comment, symbol }) =>
                  symbol === assetProfile.symbol &&
                  comment?.startsWith('401(k) source: ')
              )
            ) {
              continue;
            }
            const profile = await transaction.symbolProfile.findFirst({
              where: {
                dataSource: DataSource.MANUAL,
                symbol: assetProfile.symbol,
                userId: user.id
              },
              select: { id: true, name: true }
            });
            if (!profile) {
              continue;
            }
            const mapping = getPlan401kProxyMapping(profile.name);
            await transaction.plan401kFund.upsert({
              create: { symbolProfileId: profile.id, ...mapping },
              update: {},
              where: { symbolProfileId: profile.id }
            });
            const observations = (assetProfile.marketData ?? []).map(
              ({ date, marketPrice }) => ({
                symbolProfileId: profile.id,
                date: new Date(`${date.slice(0, 10)}T00:00:00.000Z`),
                marketPrice
              })
            );
            if (observations.length) {
              await transaction.plan401kNav.createMany({
                data: observations,
                skipDuplicates: true
              });
              await transaction.plan401kEstimate.deleteMany({
                where: {
                  symbolProfileId: profile.id,
                  date: { in: observations.map(({ date }) => date) }
                }
              });
            }
            const distributions = (
              assetProfile.plan401kDistributionDates ?? []
            ).map((date) => ({
              symbolProfileId: profile.id,
              date: new Date(`${date.slice(0, 10)}T00:00:00.000Z`)
            }));
            if (distributions.length) {
              await transaction.plan401kDistribution.createMany({
                data: distributions,
                skipDuplicates: true
              });
            }
          }
        }
      }

      const activities: Activity[] = [];

      const customAssetProfileSymbols: {
        [assetProfileIdentifier: string]: string;
      } = {};

      for (const [
        importIndex,
        activity
      ] of activitiesExtendedWithErrors.entries()) {
        const accountId = activity.accountId;
        const comment = activity.comment;
        const currency = activity.currency;
        const date = activity.date;
        const error = activity.error;
        const fee = activity.fee;
        const personalContribution = activity.personalContribution;
        const quantity = activity.quantity;
        const tagIds = activity.tagIds ?? [];
        const type = activity.type;
        const unitPrice = activity.unitPrice;

        const assetProfileIdentifier = getAssetProfileIdentifier({
          dataSource: activity.assetProfile.dataSource,
          symbol: activity.assetProfile.symbol
        });

        let assetProfile = assetProfiles[assetProfileIdentifier] ?? {
          dataSource: activity.assetProfile.dataSource,
          symbol: activity.assetProfile.symbol
        };
        const validatedAccount = accounts.find(({ id }) => {
          return id === accountId;
        });
        const validatedTags = tags.filter(({ id: tagId }) => {
          return tagIds.some((activityTagId) => {
            return activityTagId === tagId;
          });
        });

        let order:
          | OrderWithAccount
          | (Omit<
              OrderWithAccount,
              'account' | 'SymbolProfile' | 'symbolProfileId' | 'tags'
            > & {
              account?: Pick<AccountWithPlatform, 'id' | 'name' | 'platform'>;
              symbolProfileId?: string;
              tags?: { id: string; name: string }[];
            });

        if (isDryRun || (error && includeSkipped)) {
          const previewTags = getTagsWithDraftTag({
            date,
            draftTag,
            type,
            tags: validatedTags
          });

          order = {
            currency,
            date,
            fee,
            quantity,
            type,
            unitPrice,
            account: validatedAccount,
            accountId: validatedAccount?.id ?? null,
            accountUserId: null,
            comment: comment ?? null,
            personalContribution: personalContribution ?? null,
            createdAt: new Date(),
            id: randomUUID(),
            symbolProfileId: undefined,
            tags: previewTags,
            updatedAt: new Date(),
            userId: user.id
          };
        } else {
          if (error) {
            continue;
          }

          const customAssetProfileSymbol =
            NON_INVESTMENT_ACTIVITY_TYPES.includes(type) ||
            assetProfile.dataSource === DataSource.MANUAL
              ? customAssetProfileSymbols[assetProfileIdentifier]
              : undefined;

          const dataSource =
            assetProfile.dataSource ?? activity.assetProfile.dataSource;
          const name = assetProfile.name;
          const symbol =
            customAssetProfileSymbol ??
            assetProfile.symbol ??
            activity.assetProfile.symbol;

          if (!assetProfile.currency) {
            throw new ImportValidationError(
              `Asset profile ("${symbol}") has no currency`
            );
          }

          const activityData = {
            comment,
            currency,
            date,
            fee,
            personalContribution,
            quantity,
            type,
            unitPrice,
            accountId: validatedAccount?.id,
            SymbolProfile: {
              connectOrCreate: {
                create: {
                  dataSource,
                  name,
                  symbol,
                  currency: assetProfile.currency,
                  userId: dataSource === 'MANUAL' ? user.id : undefined
                },
                where: {
                  dataSource_symbol: {
                    dataSource,
                    symbol
                  }
                }
              }
            },
            tags: validatedTags.map(({ id }) => {
              return { id };
            }),
            updateAccountBalance: false,
            user: { connect: { id: user.id } },
            userId: user.id
          };
          const createdActivity = transaction
            ? await this.activitiesService.createActivity(activityData, {
                transaction,
                deferEvents: true
              })
            : await this.activitiesService.createActivity(activityData);
          if (transaction) {
            deferredEvents.push(createdActivity);
          }

          if (createdActivity.SymbolProfile.dataSource === DataSource.MANUAL) {
            customAssetProfileSymbols[assetProfileIdentifier] =
              createdActivity.SymbolProfile.symbol;

            assetProfile = {
              ...assetProfile,
              dataSource: DataSource.MANUAL,
              symbol: createdActivity.SymbolProfile.symbol
            };
          }

          order = createdActivity;
        }

        const value = new Big(quantity).mul(unitPrice).toNumber();

        const valueInBaseCurrency =
          await this.exchangeRateDataService.toCurrencyAtDate(
            value,
            currency ?? assetProfile.currency,
            userCurrency,
            date
          );

        activities.push({
          ...omit(order, ['SymbolProfile']),
          // @ts-ignore
          assetProfile,
          error,
          importIndex,
          value,
          valueInBaseCurrency
        });
      }

      return activities;
    };

    const activities =
      (isPlan401k || hasPlan401kBackup) && !isDryRun
        ? await this.prismaService.$transaction(
            (transaction) => saveActivities(transaction),
            {
              isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
              timeout: 300000
            }
          )
        : await saveActivities();
    for (const activity of deferredEvents) {
      this.activitiesService.emitActivityCreated(activity);
    }
    if ((isPlan401k || hasPlan401kBackup) && !isDryRun) {
      const importedSymbols = new Set(
        activitiesDto
          .filter(({ dataSource }) => dataSource === DataSource.MANUAL)
          .map(({ symbol }) => symbol)
      );
      try {
        await this.plan401kProxyService.invalidateCache({
          symbols: (assetProfilesWithMarketDataDto ?? [])
            .filter(({ symbol }) => importedSymbols.has(symbol))
            .map(({ symbol }) => symbol),
          userId: user.id
        });
      } catch (error) {
        this.logger.error(
          'Could not invalidate 401(k) portfolio caches',
          error
        );
        throw new ImportValidationError(
          '401(k) data was saved, but cached values could not be refreshed. Reimport to retry.'
        );
      }
    }
    if ((isPlan401k || hasPlan401kBackup) && !isDryRun) {
      void this.plan401kProxyService
        .refresh({ userId: user.id })
        .catch((error) => {
          this.logger.error('Could not refresh 401(k) proxy values', error);
        });
    }
    activities.sort((activity1, activity2) => {
      return Number(activity1.date) - Number(activity2.date);
    });

    if (!isDryRun) {
      // Gather symbol data in the background, if not dry run
      const uniqueActivities = uniqBy(
        activities.filter(({ error }) => !error),
        ({ assetProfile }) => {
          return getAssetProfileIdentifier({
            dataSource: assetProfile.dataSource,
            symbol: assetProfile.symbol
          });
        }
      );

      this.dataGatheringService.gatherSymbols({
        dataGatheringItems: uniqueActivities.map(({ assetProfile, date }) => {
          return {
            date,
            dataSource: assetProfile.dataSource,
            symbol: assetProfile.symbol
          };
        }),
        priority: DATA_GATHERING_QUEUE_PRIORITY_HIGH
      });
    }

    if (!isDryRun) {
      if (existingAwardPricesToRestore.length) {
        await this.prismaService.equityAwardBackupPrice.createMany({
          data: existingAwardPricesToRestore,
          skipDuplicates: true
        });
      }
      for (const award of awardsToImport) {
        await this.equityAwardsService.save(
          user.id,
          award,
          user.subscription,
          undefined,
          award.backupId,
          award.marketData
        );
      }
    }

    return {
      activities,
      equityAwards: { imported: awardsToImport.length, skipped: skippedAwards }
    };
  }

  private validatePlan401kBackup(profile: CreateAssetProfileWithMarketDataDto) {
    const backup = profile.plan401k;
    if (!backup || profile.dataSource !== DataSource.MANUAL) {
      throw new ImportValidationError('Invalid 401(k) backup fund');
    }
    const allowed = new Set<string>(PLAN_401K_PROXY_SYMBOLS);
    if (
      (backup.proxySymbol != null && !allowed.has(backup.proxySymbol)) ||
      (backup.priorProxySymbol != null &&
        !allowed.has(backup.priorProxySymbol)) ||
      !!backup.priorProxySymbol !== !!backup.proxyEffectiveDate ||
      (backup.priorProxySymbol && !backup.proxySymbol) ||
      !Array.isArray(backup.observations) ||
      !Array.isArray(backup.estimates) ||
      !Array.isArray(backup.distributions) ||
      !Array.isArray(profile.marketData)
    ) {
      throw new ImportValidationError('Invalid 401(k) backup metadata');
    }
    const day = (value: string) => {
      if (typeof value !== 'string') {
        throw new ImportValidationError('Invalid 401(k) backup date');
      }
      const date = new Date(value);
      if (
        !Number.isFinite(date.getTime()) ||
        date.toISOString() !== `${value.slice(0, 10)}T00:00:00.000Z`
      ) {
        throw new ImportValidationError('Invalid 401(k) backup date');
      }
      return date.toISOString();
    };
    const marketPrices = new Map<string, number>();
    for (const price of profile.marketData) {
      const date = new Date(price.date);
      if (
        !Number.isFinite(date.getTime()) ||
        !Number.isFinite(price.marketPrice) ||
        price.marketPrice <= 0 ||
        marketPrices.has(date.toISOString())
      ) {
        throw new ImportValidationError('Invalid 401(k) backup market data');
      }
      marketPrices.set(date.toISOString(), price.marketPrice);
    }
    const provenanceDates = new Set<string>();
    for (const price of [...backup.observations, ...backup.estimates]) {
      const date = day(price.date);
      if (
        !Number.isFinite(price.marketPrice) ||
        price.marketPrice <= 0 ||
        provenanceDates.has(date)
      ) {
        throw new ImportValidationError(
          'Invalid or conflicting 401(k) backup provenance'
        );
      }
      provenanceDates.add(date);
    }
    for (const estimate of backup.estimates) {
      if (
        !allowed.has(estimate.proxySymbol) ||
        !['CALIBRATED', 'DIRECT', 'RETROSPECTIVE'].includes(estimate.kind) ||
        (estimate.proxyQuoteAt &&
          !Number.isFinite(new Date(estimate.proxyQuoteAt).getTime()))
      ) {
        throw new ImportValidationError('Invalid 401(k) backup estimate');
      }
    }
    const distributionDates = new Set(backup.distributions.map(day));
    if (distributionDates.size !== backup.distributions.length) {
      throw new ImportValidationError('Duplicate 401(k) backup distributions');
    }
    if (backup.proxyEffectiveDate) {
      day(backup.proxyEffectiveDate);
    }
    if (
      backup.lastRefreshAt &&
      !Number.isFinite(new Date(backup.lastRefreshAt).getTime())
    ) {
      throw new ImportValidationError('Invalid 401(k) backup refresh date');
    }
  }

  private async restorePlan401kBackup(
    transaction: Prisma.TransactionClient,
    profile: CreateAssetProfileWithMarketDataDto,
    userId: string
  ) {
    const backup = profile.plan401k;
    if (!backup) {
      throw new ImportValidationError('Missing 401(k) backup metadata');
    }
    const ownedProfile = await transaction.symbolProfile.findFirst({
      where: { userId, dataSource: DataSource.MANUAL, symbol: profile.symbol },
      select: { id: true }
    });
    if (!ownedProfile) {
      throw new ImportValidationError(
        'The 401(k) backup fund was not imported'
      );
    }
    const symbolProfileId = ownedProfile.id;
    const existingFund = await transaction.plan401kFund.findUnique({
      where: { symbolProfileId }
    });
    const effectiveDate = backup.proxyEffectiveDate
      ? new Date(backup.proxyEffectiveDate)
      : null;
    if (
      existingFund &&
      (existingFund.proxySymbol !== (backup.proxySymbol ?? null) ||
        existingFund.priorProxySymbol !== (backup.priorProxySymbol ?? null) ||
        (existingFund.proxyEffectiveDate?.getTime() ?? null) !==
          (effectiveDate?.getTime() ?? null))
    ) {
      throw new ImportValidationError('The 401(k) backup mapping conflicts');
    }
    if (!existingFund) {
      await transaction.plan401kFund.create({
        data: {
          symbolProfileId,
          proxySymbol: backup.proxySymbol ?? null,
          priorProxySymbol: backup.priorProxySymbol ?? null,
          proxyEffectiveDate: effectiveDate,
          lastRefreshAt: backup.lastRefreshAt
            ? new Date(backup.lastRefreshAt)
            : null,
          lastError: backup.lastError ?? null
        }
      });
    }

    const [existingPrices, existingNavs, existingEstimates] = await Promise.all(
      [
        transaction.marketData.findMany({
          where: { dataSource: DataSource.MANUAL, symbol: profile.symbol }
        }),
        transaction.plan401kNav.findMany({ where: { symbolProfileId } }),
        transaction.plan401kEstimate.findMany({ where: { symbolProfileId } })
      ]
    );
    const prices = new Map(
      existingPrices.map((item) => [item.date.getTime(), item])
    );
    const navs = new Map(
      existingNavs.map((item) => [item.date.getTime(), item])
    );
    const estimates = new Map(
      existingEstimates.map((item) => [item.date.getTime(), item])
    );
    const backedUpPrices = new Map(
      (profile.marketData ?? []).map((item) => [
        new Date(item.date).getTime(),
        item
      ])
    );
    const pricesToCreate: Prisma.MarketDataCreateManyInput[] = [];
    const estimatesToCreate: Prisma.Plan401kEstimateCreateManyInput[] = [];
    const navDates = new Set(navs.keys());
    for (const nav of backup.observations) {
      const date = new Date(nav.date);
      const key = date.getTime();
      const existingNav = navs.get(key);
      const price = prices.get(key);
      const estimate = estimates.get(key);
      const backupPrice = backedUpPrices.get(key);
      const isExistingEstimate =
        price?.marketPrice !== undefined &&
        estimate?.marketPrice === price.marketPrice;
      if (
        (existingNav && existingNav.marketPrice !== nav.marketPrice) ||
        (price &&
          price.marketPrice !== nav.marketPrice &&
          price.marketPrice !== backupPrice?.marketPrice &&
          !isExistingEstimate)
      ) {
        throw new ImportValidationError(
          `The 401(k) backup NAV for "${profile.symbol}" on ${nav.date.slice(0, 10)} conflicts with an existing price`
        );
      }
      if (!price && backupPrice) {
        pricesToCreate.push({
          dataSource: DataSource.MANUAL,
          symbol: profile.symbol,
          date,
          marketPrice: backupPrice.marketPrice,
          isCarriedForward: backupPrice.isCarriedForward ?? false
        });
      } else if (isExistingEstimate && price.marketPrice !== nav.marketPrice) {
        await transaction.marketData.update({
          where: {
            dataSource_symbol_date: {
              dataSource: DataSource.MANUAL,
              symbol: profile.symbol,
              date
            }
          },
          data: {
            marketPrice: nav.marketPrice,
            state: 'CLOSE',
            isCarriedForward: false
          }
        });
      }
      navDates.add(key);
    }

    for (const estimate of backup.estimates) {
      const date = new Date(estimate.date);
      const key = date.getTime();
      if (navDates.has(key) || prices.has(key) || estimates.has(key)) {
        continue;
      }
      const backupPrice = backedUpPrices.get(key);
      if (backupPrice) {
        pricesToCreate.push({
          dataSource: DataSource.MANUAL,
          symbol: profile.symbol,
          date,
          marketPrice: backupPrice.marketPrice,
          isCarriedForward: backupPrice.isCarriedForward ?? false,
          state: estimate.proxyQuoteAt ? 'INTRADAY' : 'CLOSE'
        });
      }
      estimatesToCreate.push({
        symbolProfileId,
        date,
        marketPrice: estimate.marketPrice,
        kind: estimate.kind,
        proxySymbol: estimate.proxySymbol,
        proxyQuoteAt: estimate.proxyQuoteAt
          ? new Date(estimate.proxyQuoteAt)
          : null
      });
    }
    const provenanceDates = new Set(
      [...backup.observations, ...backup.estimates].map(({ date }) =>
        new Date(date).getTime()
      )
    );
    pricesToCreate.push(
      ...(profile.marketData ?? [])
        .filter(
          ({ date }) =>
            !prices.has(new Date(date).getTime()) &&
            !provenanceDates.has(new Date(date).getTime())
        )
        .map(({ date, marketPrice, isCarriedForward }) => ({
          dataSource: DataSource.MANUAL,
          symbol: profile.symbol,
          date: new Date(date),
          marketPrice,
          isCarriedForward: isCarriedForward ?? false
        }))
    );
    if (pricesToCreate.length) {
      await transaction.marketData.createMany({ data: pricesToCreate });
    }
    if (backup.observations.length) {
      await transaction.plan401kNav.createMany({
        data: backup.observations.map(({ date, marketPrice }) => ({
          symbolProfileId,
          date: new Date(date),
          marketPrice
        })),
        skipDuplicates: true
      });
      await transaction.plan401kEstimate.deleteMany({
        where: {
          symbolProfileId,
          date: { in: backup.observations.map(({ date }) => new Date(date)) }
        }
      });
    }
    if (estimatesToCreate.length) {
      await transaction.plan401kEstimate.createMany({
        data: estimatesToCreate
      });
    }
    if (backup.distributions.length) {
      await transaction.plan401kDistribution.createMany({
        data: backup.distributions.map((date) => ({
          symbolProfileId,
          date: new Date(date)
        })),
        skipDuplicates: true
      });
    }
  }

  private async extendActivitiesWithErrors({
    activitiesDto,
    assetProfiles,
    userCurrency,
    userId
  }: {
    activitiesDto: CreateOrderDto[];
    assetProfiles: { [identifier: string]: Partial<SymbolProfile> };
    userCurrency: string;
    userId: string;
  }): Promise<
    {
      accountId?: string;
      assetProfile: Pick<EnhancedAssetProfile, 'dataSource' | 'symbol'>;
      comment?: string | null;
      currency: string;
      date: Date;
      error?: ActivityError;
      fee: number;
      personalContribution?: number | null;
      quantity: number;
      tagIds?: string[];
      type: ActivityType;
      unitPrice: number;
    }[]
  > {
    const { activities: existingActivities } =
      await this.activitiesService.getActivities({
        userCurrency,
        userId,
        includeDrafts: true,
        withExcludedAccountsAndActivities: true
      });

    const seen = new Set(
      existingActivities.map((activity) =>
        getDuplicateKey({
          ...activity,
          currency: activity.currency ?? activity.assetProfile.currency,
          dataSource: activity.assetProfile.dataSource,
          symbol: activity.assetProfile.symbol
        })
      )
    );

    return activitiesDto.map(
      ({
        accountId,
        comment,
        currency,
        dataSource,
        date: dateString,
        fee,
        personalContribution,
        quantity,
        symbol,
        tags,
        type,
        unitPrice
      }) => {
        const date = parseISO(dateString);

        const assetProfile =
          assetProfiles[
            getAssetProfileIdentifier({ symbol, dataSource: dataSource! })
          ];
        const key = getDuplicateKey({
          accountId,
          comment,
          currency: currency ?? assetProfile?.currency,
          dataSource: dataSource!,
          date,
          fee,
          quantity,
          symbol,
          type,
          unitPrice
        });
        const isDuplicate = seen.has(key);
        seen.add(key);

        const error: ActivityError | undefined = isDuplicate
          ? { code: 'IS_DUPLICATE' }
          : undefined;

        return {
          accountId,
          comment,
          currency,
          date,
          error,
          fee,
          personalContribution,
          quantity,
          type,
          unitPrice,
          assetProfile: {
            // The data source of each activity is already set in import(). The
            // fallback only satisfies the type, since MANUAL is not the default
            // data source of investment activities.
            dataSource: dataSource ?? DataSource.MANUAL,
            symbol
          },
          tagIds: tags
        };
      }
    );
  }

  /**
   * Returns the account of the user to reuse for the given account of the
   * import, based on the name and the currency. The currency is considered
   * because the activities of the import would otherwise end up in an account
   * of a different currency. The name is only considered if it is unambiguous,
   * both in the accounts of the user and in the accounts of the import, since
   * it is not unique. Otherwise, distinct accounts would be merged into a
   * single one.
   */
  private getAccountToReuse({
    accountWithBalances,
    accountsWithBalancesDto,
    existingAccountsOfUser
  }: {
    accountWithBalances: CreateAccountWithBalancesDto;
    accountsWithBalancesDto: ImportDataDto['accounts'];
    existingAccountsOfUser: Account[];
  }): Account | undefined {
    const matchingAccountsOfUser = existingAccountsOfUser.filter(
      ({ currency, name }) => {
        return (
          currency === accountWithBalances.currency &&
          name === accountWithBalances.name
        );
      }
    );

    const matchingAccountsToImport = (accountsWithBalancesDto ?? []).filter(
      ({ currency, name }) => {
        return (
          currency === accountWithBalances.currency &&
          name === accountWithBalances.name
        );
      }
    );

    if (
      matchingAccountsOfUser.length !== 1 ||
      matchingAccountsToImport.length !== 1
    ) {
      return undefined;
    }

    return matchingAccountsOfUser[0];
  }

  private getAssetProfilesToCreate({
    activities,
    assetProfiles,
    awardIdentifiers = []
  }: {
    activities: {
      assetProfile: Pick<EnhancedAssetProfile, 'dataSource' | 'symbol'>;
      error?: ActivityError;
    }[];
    assetProfiles: AssetProfileToCreate[];
    awardIdentifiers?: AssetProfileIdentifier[];
  }) {
    const assetProfileIdentifiersToImport = new Set(
      activities
        .filter(({ error }) => {
          return !error;
        })
        .map(({ assetProfile }) => {
          return getAssetProfileIdentifier(assetProfile);
        })
    );
    for (const award of awardIdentifiers) {
      assetProfileIdentifiersToImport.add(getAssetProfileIdentifier(award));
    }

    return assetProfiles.filter(({ assetProfile }) => {
      return assetProfileIdentifiersToImport.has(
        getAssetProfileIdentifier(assetProfile)
      );
    });
  }

  private isUniqueAccount(accounts: AccountWithValue[]) {
    const uniqueAccountIds = new Set<string>();

    for (const { id } of accounts) {
      uniqueAccountIds.add(id);
    }

    return uniqueAccountIds.size === 1;
  }
}
