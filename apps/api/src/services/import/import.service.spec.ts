import { EquityAwardsService } from '@ghostfolio/api/app/endpoints/equity-awards/equity-awards.service';
import { AccountService } from '@ghostfolio/api/services/account/account.service';
import { ActivitiesService } from '@ghostfolio/api/services/activities/activities.service';
import { ApiService } from '@ghostfolio/api/services/api/api.service';
import { ConfigurationService } from '@ghostfolio/api/services/configuration/configuration.service';
import { DataProviderService } from '@ghostfolio/api/services/data-provider/data-provider.service';
import { ExchangeRateDataService } from '@ghostfolio/api/services/exchange-rate-data/exchange-rate-data.service';
import { MarketDataService } from '@ghostfolio/api/services/market-data/market-data.service';
import { PlatformService } from '@ghostfolio/api/services/platform/platform.service';
import { PortfolioService } from '@ghostfolio/api/services/portfolio/portfolio.service';
import { PrismaService } from '@ghostfolio/api/services/prisma/prisma.service';
import { DataGatheringService } from '@ghostfolio/api/services/queues/data-gathering/data-gathering.service';
import { SymbolProfileService } from '@ghostfolio/api/services/symbol-profile/symbol-profile.service';
import { TagService } from '@ghostfolio/api/services/tag/tag.service';
import {
  NON_INVESTMENT_ACTIVITY_TYPES,
  TAG_ID_DIVIDEND_REINVESTMENT
} from '@ghostfolio/common/config';
import {
  CreateAssetProfileWithMarketDataDto,
  CreateOrderDto,
  CreateTagDto
} from '@ghostfolio/common/dtos';
import { SubscriptionType } from '@ghostfolio/common/enums';
import { getAssetProfileIdentifier } from '@ghostfolio/common/helper';
import {
  Activity,
  AssetProfileIdentifier
} from '@ghostfolio/common/interfaces';
import { UserWithSettings } from '@ghostfolio/common/types';

import { DataSource, EquityAwardType, SymbolProfile } from '@prisma/client';
import { isUUID } from 'class-validator';
import { parseISO } from 'date-fns';

import { ImportService } from './import.service';

const CUSTOM_ASSET_PROFILE_SYMBOL = '1ad7d4a2-6b2d-4e0f-9b1f-2c0f8d3e5a7b';

describe('ImportService', () => {
  let addSymbolProfile: jest.Mock;
  let createActivity: jest.Mock;
  let gatherSymbols: jest.Mock;
  let getActivities: jest.Mock;
  let getAccounts: jest.Mock;
  let getCustomSymbolProfilesByNames: jest.Mock;
  let importService: ImportService;
  let toCurrencyAtDate: jest.Mock;
  let updateManyMarketData: jest.Mock;
  let getMarketDataItems: jest.Mock;
  let getTagsForUser: jest.Mock;
  let findAwards: jest.Mock;
  let restoreAwardPrices: jest.Mock;
  let saveAward: jest.Mock;
  let validateAward: jest.Mock;

  beforeEach(() => {
    const configuration = {
      DATA_SOURCES_GHOSTFOLIO_DATA_PROVIDER: [],
      ENABLE_FEATURE_SUBSCRIPTION: false,
      MAX_ACTIVITIES_TO_IMPORT: Number.MAX_SAFE_INTEGER
    };

    addSymbolProfile = jest.fn();
    createActivity = jest.fn();
    gatherSymbols = jest.fn();
    toCurrencyAtDate = jest.fn().mockResolvedValue(0);
    getActivities = jest.fn().mockResolvedValue({ activities: [], count: 0 });
    getAccounts = jest.fn().mockResolvedValue([]);
    getCustomSymbolProfilesByNames = jest.fn().mockResolvedValue([]);
    updateManyMarketData = jest.fn();
    getMarketDataItems = jest.fn().mockResolvedValue([]);
    getTagsForUser = jest.fn().mockResolvedValue([]);
    findAwards = jest.fn().mockResolvedValue([]);
    restoreAwardPrices = jest.fn();
    saveAward = jest.fn().mockResolvedValue({});
    validateAward = jest.fn();

    const validateActivities = jest.fn(
      ({ activitiesDto }: { activitiesDto: CreateOrderDto[] }) => {
        const assetProfiles: {
          [assetProfileIdentifier: string]: Partial<SymbolProfile>;
        } = {};

        for (const { currency, dataSource, symbol } of activitiesDto) {
          if (!dataSource) {
            throw new Error(`Expected dataSource for ${symbol}`);
          }

          assetProfiles[getAssetProfileIdentifier({ dataSource, symbol })] ??= {
            currency,
            dataSource,
            symbol,
            name: symbol
          };
        }

        return assetProfiles;
      }
    );

    importService = new ImportService(
      {
        accounts: getAccounts
      } as unknown as AccountService,
      {
        createActivity,
        emitActivityCreated: jest.fn(),
        getActivities
      } as unknown as ActivitiesService,
      {} as ApiService,
      {
        get: (key: keyof typeof configuration) => {
          return configuration[key];
        }
      } as unknown as ConfigurationService,
      { gatherSymbols } as unknown as DataGatheringService,
      {
        validateActivities,
        getDataSourceForImport: jest.fn().mockReturnValue(DataSource.MANUAL)
      } as unknown as DataProviderService,
      {
        toCurrencyAtDate
      } as unknown as ExchangeRateDataService,
      {
        updateMany: updateManyMarketData,
        marketDataItems: getMarketDataItems
      } as unknown as MarketDataService,
      { getPlatforms: jest.fn().mockResolvedValue([]) } as never,
      {} as PortfolioService,
      {
        add: addSymbolProfile,
        getCustomSymbolProfilesByNames,
        getSymbolProfiles: jest.fn().mockResolvedValue([])
      } as unknown as SymbolProfileService,
      { getTagsForUser } as unknown as TagService,
      {
        save: saveAward,
        validate: validateAward,
        validateProviderAccess: jest.fn()
      } as unknown as EquityAwardsService,
      {
        equityAward: { findMany: findAwards },
        equityAwardBackupPrice: { createMany: restoreAwardPrices },
        plan401kNav: { findMany: jest.fn().mockResolvedValue([]) },
        plan401kEstimate: { findMany: jest.fn().mockResolvedValue([]) },
        $transaction: (run: (transaction: unknown) => unknown) =>
          run({
            symbolProfile: {
              count: jest.fn().mockResolvedValue(0),
              findFirst: jest.fn().mockResolvedValue({
                id: 'profile-id',
                name: '401(k) Test Plan: Fund'
              })
            },
            order: { findMany: jest.fn().mockResolvedValue([]) },
            marketData: { findMany: jest.fn().mockResolvedValue([]) },
            plan401kFund: { upsert: jest.fn() },
            plan401kNav: {
              findMany: jest.fn().mockResolvedValue([]),
              createMany: jest.fn()
            },
            plan401kEstimate: {
              findMany: jest.fn().mockResolvedValue([]),
              deleteMany: jest.fn()
            }
          })
      } as unknown as PrismaService,
      {
        invalidateCache: jest.fn().mockResolvedValue(undefined),
        refresh: jest.fn().mockResolvedValue(undefined)
      } as never
    );
  });

  describe('getDividends', () => {
    it('returns no dividends if another request fails while the dividends are loading', async () => {
      const service = new ImportService(
        {} as AccountService,
        {
          getActivities: jest.fn().mockRejectedValue(new Error())
        } as unknown as ActivitiesService,
        {
          buildFiltersFromQueryParams: jest.fn().mockReturnValue([])
        } as unknown as ApiService,
        {} as ConfigurationService,
        {} as DataGatheringService,
        {
          getDividends: jest.fn(() => {
            return new Promise((resolve) => {
              setTimeout(() => {
                resolve({});
              }, 10);
            });
          }),
          isPremiumRequired: jest.fn().mockReturnValue(false)
        } as unknown as DataProviderService,
        {} as ExchangeRateDataService,
        {} as MarketDataService,
        {} as PlatformService,
        {
          getAccountsWithAggregations: jest
            .fn()
            .mockResolvedValue({ accounts: [] }),
          getHolding: jest.fn().mockResolvedValue({
            dateOfFirstActivity: '2024-01-01',
            historicalData: []
          })
        } as unknown as PortfolioService,
        {
          getSymbolProfiles: jest.fn().mockResolvedValue([])
        } as unknown as SymbolProfileService,
        {} as TagService,
        {} as EquityAwardsService,
        {} as PrismaService,
        {} as never
      );

      await expect(
        service.getDividends({
          dataSource: DataSource.YAHOO,
          subscription: undefined,
          symbol: 'AAPL',
          userCurrency: 'USD',
          userId: 'user-id'
        })
      ).resolves.toEqual([]);
    });

    it('returns no dividends without a request to the data provider if Premium is required', async () => {
      const getDividends = jest.fn();
      const getHolding = jest.fn();
      const isPremiumRequired = jest.fn().mockReturnValue(true);
      const subscription = {
        type: SubscriptionType.Basic
      } as UserWithSettings['subscription'];

      const service = new ImportService(
        {} as AccountService,
        {} as ActivitiesService,
        {} as ApiService,
        {} as ConfigurationService,
        {} as DataGatheringService,
        { getDividends, isPremiumRequired } as unknown as DataProviderService,
        {} as ExchangeRateDataService,
        {} as MarketDataService,
        {} as PlatformService,
        { getHolding } as unknown as PortfolioService,
        {} as SymbolProfileService,
        {} as TagService,
        {} as EquityAwardsService,
        {} as PrismaService,
        {} as never
      );

      await expect(
        service.getDividends({
          subscription,
          dataSource: DataSource.FINANCIAL_MODELING_PREP,
          symbol: 'AAPL',
          userCurrency: 'USD',
          userId: 'user-id'
        })
      ).resolves.toEqual([]);

      expect(isPremiumRequired).toHaveBeenCalledWith({
        subscription,
        dataSource: DataSource.FINANCIAL_MODELING_PREP
      });
      expect(getDividends).not.toHaveBeenCalled();
      expect(getHolding).not.toHaveBeenCalled();
    });
  });

  describe('import', () => {
    it('preserves a readable symbol for a new 401(k) fund', async () => {
      const symbol = 'GF_401K_FUND_5b8ce02d-d913-4a2d-a012-a1b7ed468e24';
      getAccounts.mockResolvedValue([{ id: 'account-a', name: 'A' }]);
      mockCreatedAssetProfiles([{ dataSource: DataSource.MANUAL, symbol }]);

      await importActivities({
        activitiesDto: [
          {
            ...createActivityDto({
              dataSource: DataSource.MANUAL,
              date: '2024-01-01',
              symbol,
              type: 'BUY'
            }),
            accountId: 'account-a',
            comment: '401(k) source: Roth 401(k)',
            updateAccountBalance: false
          }
        ],
        assetProfilesWithMarketDataDto: [
          {
            currency: 'USD',
            dataSource: DataSource.MANUAL,
            name: '401(k) Test Plan: Fund',
            symbol
          }
        ],
        isPlan401k: true
      });

      expect(addSymbolProfile).toHaveBeenCalledWith(
        expect.objectContaining({ symbol }),
        expect.anything()
      );
    });

    it('previews and restores awards once, including their dated entries', async () => {
      const award = {
        backupId: '4a42a6c4-3c3b-4aba-8bbb-96a483dce66c',
        employer: 'Example',
        type: EquityAwardType.RSU,
        dataSource: DataSource.YAHOO,
        symbol: 'AAPL',
        grantDate: '2024-01-01',
        quantity: 10,
        grantPrice: 1,
        vesting: [{ date: '2025-01-01', quantity: 5 }],
        adjustments: [],
        marketData: [
          { date: '2024-01-01', marketPrice: 12, isCarriedForward: false }
        ]
      };
      const options = {
        accountsWithBalancesDto: [],
        activitiesDto: [],
        assetProfilesWithMarketDataDto: [],
        equityAwardsDto: [award],
        platformsDto: [],
        tagsDto: [],
        user: {
          id: 'user-id',
          permissions: [],
          settings: { settings: { baseCurrency: 'USD' } }
        } as unknown as UserWithSettings
      };

      expect(
        (await importService.importBackup({ ...options, isDryRun: true }))
          .equityAwards
      ).toEqual({ imported: 1, skipped: 0 });
      expect(saveAward).not.toHaveBeenCalled();

      expect((await importService.importBackup(options)).equityAwards).toEqual({
        imported: 1,
        skipped: 0
      });
      expect(saveAward).toHaveBeenCalledWith(
        'user-id',
        award,
        undefined,
        undefined,
        award.backupId,
        award.marketData
      );

      findAwards.mockResolvedValue([
        {
          id: 'existing-award',
          backupId: award.backupId,
          symbolProfile: { dataSource: award.dataSource, symbol: award.symbol }
        }
      ]);
      expect((await importService.importBackup(options)).equityAwards).toEqual({
        imported: 0,
        skipped: 1
      });
      expect(saveAward).toHaveBeenCalledTimes(1);
      expect(restoreAwardPrices).toHaveBeenCalledWith({
        data: [
          {
            awardId: 'existing-award',
            date: new Date('2024-01-01'),
            marketPrice: 12,
            isCarriedForward: false
          }
        ],
        skipDuplicates: true
      });
      findAwards.mockResolvedValue([
        {
          id: 'existing-award',
          backupId: award.backupId,
          symbolProfile: { dataSource: award.dataSource, symbol: 'DIFFERENT' }
        }
      ]);
      await expect(
        importService.importBackup({ ...options, isDryRun: true })
      ).rejects.toThrow('existing award uses a different asset');
    });

    it('remaps a restored award to the reused account and custom asset', async () => {
      getAccounts.mockImplementation(({ where }) =>
        Promise.resolve(
          typeof where.userId === 'string'
            ? [
                {
                  id: 'existing-account',
                  userId: 'user-id',
                  name: 'Broker',
                  currency: 'USD'
                }
              ]
            : []
        )
      );
      getCustomSymbolProfilesByNames.mockResolvedValue([
        { name: 'Private stock', symbol: CUSTOM_ASSET_PROFILE_SYMBOL }
      ]);
      const oldSymbol = 'fc2aa2a1-0c71-449f-93e6-a58c096bd3c5';
      const award = {
        backupId: '4a42a6c4-3c3b-4aba-8bbb-96a483dce66c',
        accountId: 'old-account',
        employer: 'Example',
        type: EquityAwardType.RSU,
        dataSource: DataSource.MANUAL,
        symbol: oldSymbol,
        grantDate: '2024-01-01',
        quantity: 10,
        grantPrice: 1,
        vesting: [],
        adjustments: []
      };

      await importService.importBackup({
        accountsWithBalancesDto: [
          {
            id: 'old-account',
            name: 'Broker',
            currency: 'USD',
            platformId: null
          }
        ],
        activitiesDto: [],
        assetProfilesWithMarketDataDto: [
          {
            currency: 'USD',
            dataSource: DataSource.MANUAL,
            marketData: [],
            name: 'Private stock',
            symbol: oldSymbol
          }
        ],
        equityAwardsDto: [award],
        platformsDto: [],
        tagsDto: [],
        user: {
          id: 'user-id',
          permissions: [],
          settings: { settings: { baseCurrency: 'USD' } }
        } as unknown as UserWithSettings
      });

      expect(saveAward).toHaveBeenCalledWith(
        'user-id',
        expect.objectContaining({
          accountId: 'existing-account',
          symbol: CUSTOM_ASSET_PROFILE_SYMBOL
        }),
        undefined,
        undefined,
        award.backupId,
        undefined
      );
    });

    it('matches an existing draft after resolving its custom asset symbol', async () => {
      getCustomSymbolProfilesByNames.mockResolvedValue([
        {
          name: 'Unresolved asset',
          symbol: CUSTOM_ASSET_PROFILE_SYMBOL
        }
      ]);
      getActivities.mockResolvedValue({
        activities: [
          {
            accountId: null,
            currency: 'USD',
            date: new Date('2024-01-01T00:00:00Z'),
            fee: 0,
            quantity: 1,
            type: 'BUY',
            unitPrice: 100,
            assetProfile: {
              currency: 'USD',
              dataSource: DataSource.MANUAL,
              symbol: CUSTOM_ASSET_PROFILE_SYMBOL
            }
          }
        ]
      });

      const activities = await importActivities({
        activitiesDto: [
          createActivityDto({
            dataSource: DataSource.MANUAL,
            date: '2024-01-01T00:00:00Z',
            symbol: 'fc2aa2a1-0c71-449f-93e6-a58c096bd3c5',
            type: 'BUY'
          })
        ],
        assetProfilesWithMarketDataDto: [
          {
            currency: 'USD',
            dataSource: DataSource.MANUAL,
            marketData: [],
            name: 'Unresolved asset',
            symbol: 'fc2aa2a1-0c71-449f-93e6-a58c096bd3c5'
          }
        ],
        isDryRun: true
      });

      expect(activities[0].error).toEqual({ code: 'IS_DUPLICATE' });
    });

    it('matches existing activities by account and fields, ignoring comments', async () => {
      getAccounts.mockResolvedValue([
        { id: 'account-a', name: 'A' },
        { id: 'account-b', name: 'B' }
      ]);
      getActivities.mockResolvedValue({
        activities: [
          {
            accountId: 'account-a',
            comment: 'original',
            currency: null,
            date: new Date('2024-01-01T00:00:00.500Z'),
            fee: 0,
            quantity: 1,
            type: 'BUY',
            unitPrice: 100,
            assetProfile: {
              currency: 'USD',
              dataSource: DataSource.YAHOO,
              symbol: 'AAPL'
            }
          }
        ]
      });
      const base = {
        ...createActivityDto({
          dataSource: DataSource.YAHOO,
          date: '2024-01-01T00:00:00.000Z',
          symbol: 'AAPL',
          type: 'BUY'
        }),
        accountId: 'account-a',
        comment: 'changed'
      };

      const activities = await importActivities({
        activitiesDto: [
          base,
          { ...base, accountId: 'account-b' },
          { ...base, fee: 1 },
          { ...base, quantity: 2 },
          { ...base, unitPrice: 101 },
          { ...base, currency: 'EUR' },
          { ...base, date: '2024-01-01T00:00:01.000Z' },
          { ...base, symbol: 'MSFT' },
          { ...base, dataSource: DataSource.ALPHA_VANTAGE },
          { ...base, type: 'SELL' }
        ],
        isDryRun: true
      });

      expect(
        activities.find(({ importIndex }) => importIndex === 0)?.error
      ).toEqual({ code: 'IS_DUPLICATE' });
      expect(activities.filter(({ error }) => error)).toHaveLength(1);
      expect(getActivities).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: 'user-id',
          includeDrafts: true,
          withExcludedAccountsAndActivities: true
        })
      );
    });

    it('distinguishes identical 401(k) employee and company match activities on reimport', async () => {
      getAccounts.mockResolvedValue([{ id: 'account-a', name: 'A' }]);
      const base = {
        ...createActivityDto({
          dataSource: DataSource.YAHOO,
          date: '2024-01-01T00:00:00.000Z',
          symbol: 'AAPL',
          type: 'BUY'
        }),
        accountId: 'account-a'
      };
      const employeeComment =
        '401(k) source: Pre-tax Contributions; activity: Pre-tax Contributions; posting date: 2024-01-01';
      const matchComment =
        '401(k) source: Post-2003 Company Match (Restricted); activity: Post-2003 Company Match (Restricted); posting date: 2024-01-01';
      getActivities.mockResolvedValue({
        activities: [
          {
            ...base,
            comment: employeeComment,
            date: new Date(base.date),
            assetProfile: {
              currency: 'USD',
              dataSource: DataSource.YAHOO,
              symbol: 'AAPL'
            }
          }
        ]
      });

      const activities = await importActivities({
        activitiesDto: [
          { ...base, comment: employeeComment },
          { ...base, comment: matchComment }
        ],
        isDryRun: true
      });
      expect(
        activities.find(({ importIndex }) => importIndex === 0)?.error
      ).toEqual({
        code: 'IS_DUPLICATE'
      });
      expect(
        activities.find(({ importIndex }) => importIndex === 1)?.error
      ).toBeUndefined();
    });

    it('rejects conflicting existing 401(k) NAVs without changing market data', async () => {
      getCustomSymbolProfilesByNames.mockResolvedValue([
        { name: 'Plan fund', symbol: CUSTOM_ASSET_PROFILE_SYMBOL }
      ]);
      getMarketDataItems.mockResolvedValue([
        { date: new Date('2024-01-01T00:00:00Z'), marketPrice: 11 }
      ]);
      const symbol = 'fc2aa2a1-0c71-449f-93e6-a58c096bd3c5';
      await expect(
        importActivities({
          activitiesDto: [
            {
              ...createActivityDto({
                dataSource: DataSource.MANUAL,
                date: '2024-01-01T00:00:00Z',
                symbol,
                type: 'BUY'
              }),
              comment: '401(k) source: Roth 401(k)'
            }
          ],
          assetProfilesWithMarketDataDto: [
            {
              currency: 'USD',
              dataSource: DataSource.MANUAL,
              marketData: [{ date: '2024-01-01', marketPrice: 10 }],
              name: 'Plan fund',
              symbol
            }
          ],
          isDryRun: true
        })
      ).rejects.toThrow('conflicts with an existing price');
      expect(updateManyMarketData).not.toHaveBeenCalled();
    });

    it('does not update existing fund prices when an account fails validation', async () => {
      getCustomSymbolProfilesByNames.mockResolvedValue([
        { name: 'Plan fund', symbol: CUSTOM_ASSET_PROFILE_SYMBOL }
      ]);
      const symbol = 'fc2aa2a1-0c71-449f-93e6-a58c096bd3c5';
      await expect(
        importActivities({
          activitiesDto: [
            {
              ...createActivityDto({
                dataSource: DataSource.MANUAL,
                date: '2024-01-01T00:00:00Z',
                symbol,
                type: 'BUY'
              }),
              accountId: 'not-owned',
              comment: '401(k) source: Roth 401(k)'
            }
          ],
          assetProfilesWithMarketDataDto: [
            {
              currency: 'USD',
              dataSource: DataSource.MANUAL,
              marketData: [{ date: '2024-01-01', marketPrice: 10 }],
              name: 'Plan fund',
              symbol
            }
          ]
        })
      ).rejects.toThrow('accountId');
      expect(updateManyMarketData).not.toHaveBeenCalled();
    });

    it('preserves explicit zero in preview and submission and ignores it for duplicate matching', async () => {
      const base = {
        ...createActivityDto({
          dataSource: DataSource.YAHOO,
          date: '2024-01-02T00:00:00.000Z',
          symbol: 'AAPL',
          type: 'BUY'
        }),
        personalContribution: 0
      };
      createActivity.mockImplementation(async (data) => ({
        ...data,
        id: 'created',
        SymbolProfile: data.SymbolProfile.connectOrCreate.create
      }));

      const preview = await importActivities({
        activitiesDto: [base],
        isDryRun: true
      });
      expect(preview[0].personalContribution).toBe(0);

      const imported = await importActivities({
        activitiesDto: [base, { ...base, personalContribution: 25 }],
        includeSkipped: true
      });
      expect(createActivity).toHaveBeenCalledTimes(1);
      expect(createActivity).toHaveBeenCalledWith(
        expect.objectContaining({ personalContribution: 0 })
      );
      expect(imported.find(({ error }) => error)?.error).toEqual({
        code: 'IS_DUPLICATE'
      });
    });

    it('keeps the first same-file activity and reports later duplicates on submission', async () => {
      const base = createActivityDto({
        dataSource: DataSource.YAHOO,
        date: '2024-01-02T00:00:00.000Z',
        symbol: 'AAPL',
        type: 'BUY'
      });
      createActivity.mockImplementation(async (data) => ({
        ...data,
        id: 'created',
        SymbolProfile: data.SymbolProfile.connectOrCreate.create
      }));

      const activities = await importActivities({
        activitiesDto: [
          base,
          { ...base, comment: 'different comment' },
          { ...base, date: '2024-01-01T00:00:00.000Z' }
        ],
        includeSkipped: true
      });

      expect(createActivity).toHaveBeenCalledTimes(2);
      expect(activities.map(({ importIndex }) => importIndex)).toEqual([
        2, 0, 1
      ]);
      expect(
        activities.find(({ importIndex }) => importIndex === 1)?.error
      ).toEqual({ code: 'IS_DUPLICATE' });
      expect(gatherSymbols.mock.calls[0][0].dataGatheringItems).toHaveLength(1);
    });

    it('persists the Dividend Reinvestment tag on an imported buy', async () => {
      const tag = {
        id: TAG_ID_DIVIDEND_REINVESTMENT,
        isUsed: true,
        name: 'Dividend Reinvestment',
        userId: null
      };
      getTagsForUser.mockResolvedValue([tag]);
      createActivity.mockImplementation(async (data) => ({
        ...data,
        id: 'created',
        SymbolProfile: {
          currency: 'USD',
          dataSource: DataSource.YAHOO,
          symbol: 'VBR'
        }
      }));

      await importActivities({
        activitiesDto: [
          {
            ...createActivityDto({
              dataSource: DataSource.YAHOO,
              date: '2026-03-31T00:00:00.000Z',
              symbol: 'VBR',
              type: 'BUY'
            }),
            tags: [TAG_ID_DIVIDEND_REINVESTMENT]
          }
        ],
        tagsDto: [{ id: tag.id, name: tag.name }]
      });

      expect(createActivity).toHaveBeenCalledWith(
        expect.objectContaining({
          tags: [{ id: TAG_ID_DIVIDEND_REINVESTMENT }]
        })
      );
    });

    it('keeps the asset profile of an investment activity after a non-investment activity', async () => {
      mockCreatedAssetProfiles([
        { dataSource: DataSource.MANUAL, symbol: CUSTOM_ASSET_PROFILE_SYMBOL },
        { dataSource: DataSource.YAHOO, symbol: 'AAPL' }
      ]);

      const activities = await importActivities({
        activitiesDto: [
          createActivityDto({
            dataSource: DataSource.YAHOO,
            date: '2024-01-01T00:00:00.000Z',
            symbol: 'AAPL',
            type: 'FEE'
          }),
          createActivityDto({
            dataSource: DataSource.YAHOO,
            date: '2024-01-02T00:00:00.000Z',
            symbol: 'AAPL',
            type: 'BUY'
          })
        ]
      });

      expect(
        createActivity.mock.calls[1][0].SymbolProfile.connectOrCreate.create
      ).toMatchObject({ dataSource: DataSource.YAHOO, symbol: 'AAPL' });

      expect(getAssetProfileIdentifiers(activities)).toEqual([
        { dataSource: DataSource.MANUAL, symbol: CUSTOM_ASSET_PROFILE_SYMBOL },
        { dataSource: DataSource.YAHOO, symbol: 'AAPL' }
      ]);

      expect(gatherSymbols.mock.calls[0][0].dataGatheringItems).toEqual([
        {
          dataSource: DataSource.MANUAL,
          date: parseISO('2024-01-01T00:00:00.000Z'),
          symbol: CUSTOM_ASSET_PROFILE_SYMBOL
        },
        {
          dataSource: DataSource.YAHOO,
          date: parseISO('2024-01-02T00:00:00.000Z'),
          symbol: 'AAPL'
        }
      ]);
    });

    it('shows the custom asset profile of a non-investment activity after an investment activity', async () => {
      mockCreatedAssetProfiles([
        { dataSource: DataSource.YAHOO, symbol: 'AAPL' },
        { dataSource: DataSource.MANUAL, symbol: CUSTOM_ASSET_PROFILE_SYMBOL }
      ]);

      const activities = await importActivities({
        activitiesDto: [
          createActivityDto({
            dataSource: DataSource.YAHOO,
            date: '2024-01-01T00:00:00.000Z',
            symbol: 'AAPL',
            type: 'BUY'
          }),
          createActivityDto({
            dataSource: DataSource.YAHOO,
            date: '2024-01-02T00:00:00.000Z',
            symbol: 'AAPL',
            type: 'FEE'
          })
        ]
      });

      expect(
        createActivity.mock.calls[1][0].SymbolProfile.connectOrCreate.create
      ).toMatchObject({ dataSource: DataSource.YAHOO, symbol: 'AAPL' });

      expect(getAssetProfileIdentifiers(activities)).toEqual([
        { dataSource: DataSource.YAHOO, symbol: 'AAPL' },
        { dataSource: DataSource.MANUAL, symbol: CUSTOM_ASSET_PROFILE_SYMBOL }
      ]);
    });

    it.each(NON_INVESTMENT_ACTIVITY_TYPES)(
      'refers the next %s activities of a data provider to the custom asset profile which createActivity() has created',
      async (type) => {
        mockCreatedAssetProfiles([
          {
            dataSource: DataSource.MANUAL,
            symbol: CUSTOM_ASSET_PROFILE_SYMBOL
          },
          { dataSource: DataSource.MANUAL, symbol: CUSTOM_ASSET_PROFILE_SYMBOL }
        ]);

        await importActivities({
          activitiesDto: [
            createActivityDto({
              type,
              dataSource: DataSource.YAHOO,
              date: '2024-01-01T00:00:00.000Z',
              symbol: 'AAPL'
            }),
            createActivityDto({
              type,
              dataSource: DataSource.YAHOO,
              date: '2024-01-02T00:00:00.000Z',
              symbol: 'AAPL'
            })
          ]
        });

        expect(
          createActivity.mock.calls[1][0].SymbolProfile.connectOrCreate.create
        ).toMatchObject({ symbol: CUSTOM_ASSET_PROFILE_SYMBOL });
      }
    );

    it('refers the next activities without a data source to the custom asset profile which createActivity() has created', async () => {
      mockCreatedAssetProfiles([
        { dataSource: DataSource.MANUAL, symbol: CUSTOM_ASSET_PROFILE_SYMBOL },
        { dataSource: DataSource.MANUAL, symbol: CUSTOM_ASSET_PROFILE_SYMBOL }
      ]);

      await importActivities({
        activitiesDto: [
          createActivityDto({
            date: '2024-01-01T00:00:00.000Z',
            symbol: 'Broker fee',
            type: 'FEE'
          }),
          createActivityDto({
            date: '2024-01-02T00:00:00.000Z',
            symbol: 'Broker fee',
            type: 'FEE'
          })
        ]
      });

      expect(
        createActivity.mock.calls[1][0].SymbolProfile.connectOrCreate.create
      ).toMatchObject({
        dataSource: DataSource.MANUAL,
        symbol: CUSTOM_ASSET_PROFILE_SYMBOL
      });
    });

    it('refers the next investment activities without a data source to the custom asset profile which createActivity() has created', async () => {
      mockCreatedAssetProfiles([
        { dataSource: DataSource.MANUAL, symbol: CUSTOM_ASSET_PROFILE_SYMBOL },
        { dataSource: DataSource.MANUAL, symbol: CUSTOM_ASSET_PROFILE_SYMBOL },
        { dataSource: DataSource.MANUAL, symbol: CUSTOM_ASSET_PROFILE_SYMBOL }
      ]);

      await importActivities({
        activitiesDto: [
          createActivityDto({
            date: '2024-01-01T00:00:00.000Z',
            symbol: 'Gold',
            type: 'BUY'
          }),
          createActivityDto({
            date: '2024-01-02T00:00:00.000Z',
            symbol: 'Gold',
            type: 'BUY'
          }),
          createActivityDto({
            date: '2024-01-03T00:00:00.000Z',
            symbol: 'Gold',
            type: 'SELL'
          })
        ]
      });

      expect(
        createActivity.mock.calls.slice(1).map(([activity]) => {
          return activity.SymbolProfile.connectOrCreate.create;
        })
      ).toMatchObject([
        { dataSource: DataSource.MANUAL, symbol: CUSTOM_ASSET_PROFILE_SYMBOL },
        { dataSource: DataSource.MANUAL, symbol: CUSTOM_ASSET_PROFILE_SYMBOL }
      ]);

      expect(gatherSymbols.mock.calls[0][0].dataGatheringItems).toEqual([
        {
          dataSource: DataSource.MANUAL,
          date: parseISO('2024-01-01T00:00:00.000Z'),
          symbol: CUSTOM_ASSET_PROFILE_SYMBOL
        }
      ]);
    });

    it('creates a custom asset profile with a UUID instead of a symbol with the prefix', async () => {
      mockCreatedAssetProfiles([
        { dataSource: DataSource.MANUAL, symbol: CUSTOM_ASSET_PROFILE_SYMBOL }
      ]);

      await importActivities({
        activitiesDto: [
          createActivityDto({
            dataSource: DataSource.MANUAL,
            date: '2024-01-01T00:00:00.000Z',
            symbol: 'GF_COPX',
            type: 'BUY'
          })
        ],
        assetProfilesWithMarketDataDto: [
          {
            currency: 'USD',
            dataSource: DataSource.MANUAL,
            marketData: [],
            name: 'Global X Copper Miners ETF',
            symbol: 'GF_COPX'
          }
        ]
      });

      const { symbol } = addSymbolProfile.mock.calls[0][0];

      expect(isUUID(symbol)).toBe(true);

      expect(
        createActivity.mock.calls[0][0].SymbolProfile.connectOrCreate.create
      ).toMatchObject({ symbol, dataSource: DataSource.MANUAL });
    });

    it('keeps the symbol with the prefix as the name of a custom asset profile without a name', async () => {
      mockCreatedAssetProfiles([
        { dataSource: DataSource.MANUAL, symbol: CUSTOM_ASSET_PROFILE_SYMBOL }
      ]);

      await importActivities({
        activitiesDto: [
          createActivityDto({
            dataSource: DataSource.MANUAL,
            date: '2024-01-01T00:00:00.000Z',
            symbol: 'GF_COPX',
            type: 'BUY'
          })
        ],
        assetProfilesWithMarketDataDto: [
          {
            currency: 'USD',
            dataSource: DataSource.MANUAL,
            marketData: [],
            symbol: 'GF_COPX'
          }
        ]
      });

      expect(addSymbolProfile.mock.calls[0][0].name).toBe('GF_COPX');
    });

    it('merges the market data of asset profiles with the same symbol with the prefix', async () => {
      mockCreatedAssetProfiles([
        { dataSource: DataSource.MANUAL, symbol: CUSTOM_ASSET_PROFILE_SYMBOL }
      ]);

      await importActivities({
        activitiesDto: [
          createActivityDto({
            dataSource: DataSource.MANUAL,
            date: '2024-01-01T00:00:00.000Z',
            symbol: 'GF_COPX',
            type: 'BUY'
          })
        ],
        assetProfilesWithMarketDataDto: [
          {
            currency: 'USD',
            dataSource: DataSource.MANUAL,
            marketData: [{ date: '2024-01-01', marketPrice: 100 }],
            name: 'Global X Copper Miners ETF',
            symbol: 'GF_COPX'
          },
          {
            currency: 'USD',
            dataSource: DataSource.MANUAL,
            marketData: [{ date: '2024-01-02', marketPrice: 101 }],
            name: 'Global X Copper Miners ETF',
            symbol: 'GF_COPX'
          }
        ]
      });

      const { symbol } = addSymbolProfile.mock.calls[0][0];

      expect(addSymbolProfile).toHaveBeenCalledTimes(1);

      expect(updateManyMarketData.mock.calls[0][0].data).toMatchObject([
        { symbol, date: '2024-01-01', marketPrice: 100 },
        { symbol, date: '2024-01-02', marketPrice: 101 }
      ]);

      expect(
        createActivity.mock.calls[0][0].SymbolProfile.connectOrCreate.create
      ).toMatchObject({ symbol, dataSource: DataSource.MANUAL });
    });

    it('refers the next activities with a symbol with the prefix to the custom asset profile which createActivity() has created', async () => {
      mockCreatedAssetProfiles([
        { dataSource: DataSource.MANUAL, symbol: CUSTOM_ASSET_PROFILE_SYMBOL },
        { dataSource: DataSource.MANUAL, symbol: CUSTOM_ASSET_PROFILE_SYMBOL }
      ]);

      await importActivities({
        activitiesDto: [
          createActivityDto({
            dataSource: DataSource.MANUAL,
            date: '2024-01-01T00:00:00.000Z',
            symbol: 'GF_COPX',
            type: 'BUY'
          }),
          createActivityDto({
            dataSource: DataSource.MANUAL,
            date: '2024-01-02T00:00:00.000Z',
            symbol: 'GF_COPX',
            type: 'BUY'
          })
        ]
      });

      expect(
        createActivity.mock.calls.map(([activity]) => {
          return activity.SymbolProfile.connectOrCreate.create;
        })
      ).toMatchObject([
        { dataSource: DataSource.MANUAL, symbol: 'GF_COPX' },
        { dataSource: DataSource.MANUAL, symbol: CUSTOM_ASSET_PROFILE_SYMBOL }
      ]);
    });

    it('keeps the asset profiles of the activities in a dry run', async () => {
      const activities = await importActivities({
        activitiesDto: [
          createActivityDto({
            dataSource: DataSource.YAHOO,
            date: '2024-01-01T00:00:00.000Z',
            symbol: 'AAPL',
            type: 'FEE'
          }),
          createActivityDto({
            dataSource: DataSource.YAHOO,
            date: '2024-01-02T00:00:00.000Z',
            symbol: 'AAPL',
            type: 'BUY'
          })
        ],
        isDryRun: true
      });

      expect(createActivity).not.toHaveBeenCalled();
      expect(gatherSymbols).not.toHaveBeenCalled();

      expect(getAssetProfileIdentifiers(activities)).toEqual([
        { dataSource: DataSource.YAHOO, symbol: 'AAPL' },
        { dataSource: DataSource.YAHOO, symbol: 'AAPL' }
      ]);
    });

    it('keeps valueInBaseCurrency undefined when exchange rate conversion fails', async () => {
      toCurrencyAtDate.mockResolvedValueOnce(undefined);

      const activities = await importActivities({
        activitiesDto: [
          createActivityDto({
            dataSource: DataSource.YAHOO,
            date: '2025-06-08',
            symbol: 'NVDA',
            type: 'BUY'
          })
        ],
        isDryRun: true
      });

      expect(activities).toHaveLength(1);
      expect(activities[0].valueInBaseCurrency).toBeUndefined();
    });
  });

  function importActivities({
    activitiesDto,
    assetProfilesWithMarketDataDto = [],
    includeSkipped,
    isDryRun,
    isPlan401k,
    tagsDto = []
  }: {
    activitiesDto: CreateOrderDto[];
    assetProfilesWithMarketDataDto?: CreateAssetProfileWithMarketDataDto[];
    includeSkipped?: boolean;
    isDryRun?: boolean;
    isPlan401k?: boolean;
    tagsDto?: CreateTagDto[];
  }) {
    return importService.import({
      activitiesDto,
      assetProfilesWithMarketDataDto,
      includeSkipped,
      isDryRun,
      isPlan401k,
      accountsWithBalancesDto: [],
      platformsDto: [],
      tagsDto,
      user: {
        id: 'user-id',
        permissions: [],
        settings: { settings: { baseCurrency: 'USD' } }
      } as unknown as UserWithSettings
    });
  }

  function mockCreatedAssetProfiles(assetProfiles: AssetProfileIdentifier[]) {
    for (const assetProfile of assetProfiles) {
      createActivity.mockImplementationOnce(
        ({
          date,
          type
        }: Parameters<ActivitiesService['createActivity']>[0]) => {
          return { date, type, SymbolProfile: assetProfile };
        }
      );
    }
  }
});

function createActivityDto({
  dataSource,
  date,
  symbol,
  type
}: Pick<CreateOrderDto, 'dataSource' | 'date' | 'symbol' | 'type'>) {
  return {
    dataSource,
    date,
    symbol,
    type,
    currency: 'USD',
    fee: 0,
    quantity: 1,
    unitPrice: 100
  } as CreateOrderDto;
}

function getAssetProfileIdentifiers(activities: Activity[]) {
  return activities.map(({ assetProfile: { dataSource, symbol } }) => {
    return { dataSource, symbol };
  });
}
