import { WHERE_ACTIVITY_NOT_DRAFT } from '@ghostfolio/api/helper/activity.helper';
import { parseRequiredDate } from '@ghostfolio/api/helper/date.test-utils';
import { AccountBalanceService } from '@ghostfolio/api/services/account-balance/account-balance.service';
import { AccountService } from '@ghostfolio/api/services/account/account.service';
import { AssetProfileSplitService } from '@ghostfolio/api/services/asset-profile-split/asset-profile-split.service';
import { BenchmarkService } from '@ghostfolio/api/services/benchmark/benchmark.service';
import { DataProviderService } from '@ghostfolio/api/services/data-provider/data-provider.service';
import { ExchangeRateDataService } from '@ghostfolio/api/services/exchange-rate-data/exchange-rate-data.service';
import { MarketDataService } from '@ghostfolio/api/services/market-data/market-data.service';
import {
  activityDummyData,
  assetProfileDummyData
} from '@ghostfolio/api/services/portfolio/calculator/portfolio-calculator-test-utils';
import { PrismaService } from '@ghostfolio/api/services/prisma/prisma.service';
import { PropertyService } from '@ghostfolio/api/services/property/property.service';
import { DataGatheringService } from '@ghostfolio/api/services/queues/data-gathering/data-gathering.service';
import { SymbolProfileService } from '@ghostfolio/api/services/symbol-profile/symbol-profile.service';
import { TagService } from '@ghostfolio/api/services/tag/tag.service';
import { getIntervalFromDateRange } from '@ghostfolio/common/calculation-helper';
import {
  GATHER_ASSET_PROFILE_COOLDOWN_IN_MS,
  GATHER_ASSET_PROFILE_PROCESS_JOB_NAME,
  INVESTMENT_ACTIVITY_TYPES,
  NON_INVESTMENT_ACTIVITY_TYPES,
  TAG_ID_DRAFT,
  TAG_ID_DIVIDEND_REINVESTMENT
} from '@ghostfolio/common/config';
import { CreateOrderDto } from '@ghostfolio/common/dtos/create-order.dto';
import { UpdateOrderDto } from '@ghostfolio/common/dtos/update-order.dto';
import { parseDate } from '@ghostfolio/common/helper';
import { Activity, Filter } from '@ghostfolio/common/interfaces';
import { DateRange } from '@ghostfolio/common/types';

import { BadRequestException } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import {
  AssetClass,
  AssetProfileSplit,
  AssetSubClass,
  DataSource,
  Prisma,
  Type as ActivityType
} from '@prisma/client';
import { Big } from 'big.js';
import { isUUID, validateSync } from 'class-validator';
import { endOfDay } from 'date-fns';

import { ActivitiesService as ActivitiesServiceClass } from './activities.service';

// Lets tests pass null for unused dependencies
const ActivitiesService = ActivitiesServiceClass as unknown as new (
  ...args: unknown[]
) => ActivitiesServiceClass;
type ActivitiesService = ActivitiesServiceClass;

describe('ActivitiesService', () => {
  let activitiesService: ActivitiesService;
  let getSplitsByUserId: jest.Mock;
  let accountService: { getCashDetails: jest.Mock };

  beforeEach(() => {
    getSplitsByUserId = jest.fn().mockResolvedValue([]);
    accountService = { getCashDetails: jest.fn() };

    activitiesService = createActivitiesService({
      accountService: accountService as unknown as AccountService,
      assetProfileSplitService: {
        getSplitsByUserId
      } as unknown as AssetProfileSplitService
    });
  });

  describe('personal contribution validation', () => {
    it.each([CreateOrderDto, UpdateOrderDto])(
      'accepts zero and null, and rejects invalid amounts or non-BUY types in %p',
      (Dto) => {
        const errorsFor = (value: number | null | undefined, type: string) =>
          validateSync(
            Object.assign(new Dto(), { personalContribution: value, type })
          ).filter(({ property }) => property === 'personalContribution');

        expect(errorsFor(undefined, 'BUY')).toHaveLength(0);
        expect(errorsFor(null, 'BUY')).toHaveLength(0);
        expect(errorsFor(0, 'BUY')).toHaveLength(0);
        expect(errorsFor(12.5, 'BUY')).toHaveLength(0);
        expect(errorsFor(-1, 'BUY')).not.toHaveLength(0);
        expect(errorsFor(Infinity, 'BUY')).not.toHaveLength(0);
        expect(errorsFor(0, 'SELL')).not.toHaveLength(0);
      }
    );
  });

  describe('getBenchmarkTrades', () => {
    it('applies portfolio filters, excludes drafts and limits the UTC date range', async () => {
      const findMany = jest.fn().mockResolvedValue([]);
      const service = new ActivitiesService(
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        { order: { findMany } } as unknown as PrismaService,
        null,
        null
      );
      const after = new Date('2024-01-02T00:00:00.000Z');
      const before = new Date('2024-01-04T00:00:00.000Z');

      await service.getBenchmarkTrades({
        after,
        before,
        filters: [{ id: 'account-id', type: 'ACCOUNT' }],
        userId: 'user-id'
      });

      expect(findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            AND: [
              expect.objectContaining({
                userId: 'user-id',
                accountId: { in: ['account-id'] },
                type: { in: ['BUY', 'SELL'] },
                AND: expect.arrayContaining([WHERE_ACTIVITY_NOT_DRAFT])
              }),
              { date: { gte: after, lt: before } }
            ]
          }
        })
      );
    });
  });

  describe('getGrossAcquisitionContributions', () => {
    const date = new Date('2024-01-02T00:00:00.000Z');
    let findMany: jest.Mock;
    let toCurrencyAtDate: jest.Mock;
    let service: ActivitiesService;

    beforeEach(() => {
      findMany = jest.fn().mockResolvedValue([
        {
          currency: null,
          date,
          personalContribution: null,
          quantity: 2,
          unitPrice: 100,
          SymbolProfile: { currency: 'USD' }
        },
        {
          currency: 'EUR',
          date,
          personalContribution: 25,
          quantity: 10,
          unitPrice: 100,
          SymbolProfile: { currency: 'USD' }
        },
        {
          currency: 'EUR',
          date,
          personalContribution: 0,
          quantity: 10,
          unitPrice: 100,
          SymbolProfile: { currency: 'USD' }
        }
      ]);
      toCurrencyAtDate = jest
        .fn()
        .mockImplementation(async (_amount, currency) =>
          currency === 'EUR' ? 2 : 1
        );
      service = new ActivitiesService(
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        { toCurrencyAtDate } as unknown as ExchangeRateDataService,
        null,
        { order: { findMany } } as unknown as PrismaService,
        null,
        null
      );
    });

    it('sums overrides and defaults with date-specific rates and excludes drafts', async () => {
      const filters: Filter[] = [{ id: 'account-id', type: 'ACCOUNT' }];
      await expect(
        service.getGrossAcquisitionContributions({
          filters,
          types: ['BUY'],
          userCurrency: 'USD',
          userId: 'user-id'
        })
      ).resolves.toBe(250);
      expect(findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            AND: [
              expect.objectContaining({
                userId: 'user-id',
                accountId: { in: ['account-id'] },
                type: { in: ['BUY'] }
              }),
              WHERE_ACTIVITY_NOT_DRAFT,
              { type: 'BUY' }
            ]
          }
        })
      );
      expect(toCurrencyAtDate).toHaveBeenCalledTimes(2);
      expect(toCurrencyAtDate).toHaveBeenCalledWith(1, 'EUR', 'USD', date, {
        requireHistoricalRate: true
      });
    });

    it('reports an unavailable total instead of an incomplete conversion', async () => {
      toCurrencyAtDate.mockResolvedValue(undefined);
      await expect(
        service.getGrossAcquisitionContributions({
          userCurrency: 'USD',
          userId: 'user-id'
        })
      ).resolves.toBeNull();
    });

    it('returns zero without querying when BUY is excluded by type', async () => {
      await expect(
        service.getGrossAcquisitionContributions({
          types: ['SELL'],
          userCurrency: 'USD',
          userId: 'user-id'
        })
      ).resolves.toBe(0);
      expect(findMany).not.toHaveBeenCalled();
    });
  });

  describe('getActivityAssetOptions', () => {
    it('returns distinct profiles used by the user activities', async () => {
      const options = [
        {
          dataSource: DataSource.YAHOO,
          name: 'Apple Inc.',
          symbol: 'AAPL'
        }
      ];
      const findMany = jest.fn().mockResolvedValue(options);
      const service = new ActivitiesService(
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        { symbolProfile: { findMany } } as unknown as PrismaService,
        null,
        null
      );

      await expect(
        service.getActivityAssetOptions({ userId: 'user-id' })
      ).resolves.toEqual(options);
      expect(findMany).toHaveBeenCalledWith({
        orderBy: [{ name: 'asc' }, { symbol: 'asc' }],
        select: {
          dataSource: true,
          name: true,
          symbol: true
        },
        where: {
          activities: {
            some: { userId: 'user-id' }
          }
        }
      });
    });
  });

  describe('createActivity', () => {
    it('creates a custom asset profile with a UUID if no asset profile exists for a symbol with the prefix', async () => {
      const assetProfile = await getCreatedAssetProfile({ symbol: 'GF_COPX' });

      expect(isUUID(assetProfile.symbol)).toBe(true);
      expect(assetProfile.name).toBe('GF_COPX');
    });

    it('connects to the existing asset profile of a symbol with the prefix', async () => {
      const assetProfile = await getCreatedAssetProfile({
        existingAssetProfile: { id: 'asset-profile-id' },
        symbol: 'GF_COPX'
      });

      expect(assetProfile.symbol).toBe('GF_COPX');
    });

    it('creates a custom asset profile with the requested UUID if no asset profile exists', async () => {
      const symbol = '1ad7d4a2-6b2d-4e0f-9b1f-2c0f8d3e5a7b';

      const assetProfile = await getCreatedAssetProfile({ symbol });

      expect(assetProfile.symbol).toBe(symbol);
    });

    it('retains the completed asset profile job for the duration of the cooldown', async () => {
      const addJobToQueue = jest.fn();

      const service = createActivitiesService({
        dataGatheringService: {
          addJobToQueue
        } as unknown as DataGatheringService,
        eventEmitter: { emit: jest.fn() } as unknown as EventEmitter2,
        prismaService: {
          order: {
            create: jest.fn().mockResolvedValue({
              SymbolProfile: {
                currency: 'USD',
                dataSource: DataSource.YAHOO,
                symbol: 'VT'
              },
              userId: 'user-id'
            })
          },
          symbolProfile: { findUnique: jest.fn().mockResolvedValue(null) }
        } as unknown as PrismaService,
        tagService: { validateTagIds: jest.fn() } as unknown as TagService
      });

      await service.createActivity({
        currency: 'USD',
        date: parseRequiredDate('2026-10-01'),
        fee: 0,
        quantity: 1,
        SymbolProfile: {
          connectOrCreate: {
            create: {
              currency: 'USD',
              dataSource: DataSource.YAHOO,
              symbol: 'VT'
            },
            where: {
              dataSource_symbol: {
                dataSource: DataSource.YAHOO,
                symbol: 'VT'
              }
            }
          }
        },
        type: 'BUY',
        unitPrice: 100,
        user: { connect: { id: 'user-id' } },
        userId: 'user-id'
      });

      expect(addJobToQueue).toHaveBeenCalledWith(
        expect.objectContaining({
          name: GATHER_ASSET_PROFILE_PROCESS_JOB_NAME,
          opts: expect.objectContaining({
            removeOnComplete: {
              age: GATHER_ASSET_PROFILE_COOLDOWN_IN_MS / 1000
            }
          })
        })
      );
    });

    it('does not store the currency if it is the currency of the existing asset profile', async () => {
      const data = await getCreatedActivityData({
        assetProfile: { currency: 'USD' },
        currency: 'USD'
      });

      expect(data).not.toHaveProperty('currency');
    });

    it('stores the currency if it is not the currency of the existing asset profile', async () => {
      const data = await getCreatedActivityData({
        assetProfile: { currency: 'USD' },
        currency: 'EUR'
      });

      expect(data.currency).toBe('EUR');
    });

    it('does not store the currency if it is the currency of a new custom asset profile', async () => {
      const data = await getCreatedActivityData({
        currency: 'USD',
        dataSource: DataSource.MANUAL
      });

      expect(data).not.toHaveProperty('currency');
    });

    it('does not store the currency if it is the currency of the existing custom asset profile (clone)', async () => {
      const data = await getCreatedActivityData({
        assetProfile: { currency: 'EUR', id: 'asset-profile-id' },
        currency: 'EUR',
        dataSource: DataSource.MANUAL,
        symbol: 'GF_COPX'
      });

      expect(data).not.toHaveProperty('currency');
    });

    it('does not store the currency if it is the currency of a new asset profile of a data provider', async () => {
      const data = await getCreatedActivityData({ currency: 'USD' });

      expect(data).not.toHaveProperty('currency');
    });

    it('stores the currency if it is not the currency of a new asset profile of a data provider', async () => {
      const data = await getCreatedActivityData({ currency: 'EUR' });

      expect(data.currency).toBe('EUR');
    });

    it('compares the currency with the asset profile which the activity connects to', async () => {
      const data = await getCreatedActivityData({
        currency: 'USD',
        findUnique: jest.fn(({ where }: Prisma.SymbolProfileFindUniqueArgs) => {
          return where.dataSource_symbol?.dataSource === DataSource.MANUAL
            ? null
            : { currency: 'EUR' };
        }),
        type: ActivityType.FEE
      });

      expect(data).not.toHaveProperty('currency');
    });

    it('rejects creating an activity before saving it when updateAccountBalance fails due to a missing exchange rate', async () => {
      const createOrder = jest.fn();
      const realAccountService = new AccountService(
        {} as AccountBalanceService,
        {} as EventEmitter2,
        {} as ExchangeRateDataService,
        {} as PrismaService,
        {} as TagService
      );

      jest
        .spyOn(realAccountService, 'calculateAccountBalanceUpdate')
        .mockRejectedValue(
          new BadRequestException('No exchange rate has been found for USDIDR')
        );

      const service = createActivitiesService({
        accountService: realAccountService,
        dataGatheringService: {
          addJobToQueue: jest.fn()
        } as unknown as DataGatheringService,
        prismaService: {
          order: { create: createOrder },
          symbolProfile: {
            findUnique: jest.fn().mockResolvedValue({ currency: 'USD' })
          }
        } as unknown as PrismaService,
        tagService: { validateTagIds: jest.fn() } as unknown as TagService
      });

      await expect(
        service.createActivity({
          accountId: 'account-idr',
          date: parseRequiredDate('2025-06-10'),
          fee: 5,
          quantity: 2,
          SymbolProfile: {
            connectOrCreate: {
              create: {
                currency: 'USD',
                dataSource: DataSource.YAHOO,
                symbol: 'NVDA'
              },
              where: {
                dataSource_symbol: {
                  dataSource: DataSource.YAHOO,
                  symbol: 'NVDA'
                }
              }
            }
          },
          type: 'BUY',
          unitPrice: 120,
          updateAccountBalance: true,
          user: { connect: { id: 'user-1' } },
          userId: 'user-1'
        })
      ).rejects.toThrow(BadRequestException);

      expect(createOrder).not.toHaveBeenCalled();
    });

    async function getCreatedActivityData({
      assetProfile,
      currency,
      dataSource = DataSource.YAHOO,
      findUnique = jest.fn().mockResolvedValue(assetProfile ?? null),
      symbol = 'VT',
      type = ActivityType.BUY
    }: {
      assetProfile?: { currency: string; id?: string };
      currency: string;
      dataSource?: DataSource;
      findUnique?: jest.Mock;
      symbol?: string;
      type?: ActivityType;
    }) {
      const create = jest.fn(({ data }: Prisma.OrderCreateArgs) => {
        return {
          ...data,
          SymbolProfile: data.SymbolProfile?.connectOrCreate?.create
        };
      });

      const service = createActivitiesService({
        dataGatheringService: {
          addJobToQueue: jest.fn()
        } as unknown as DataGatheringService,
        eventEmitter: { emit: jest.fn() } as unknown as EventEmitter2,
        prismaService: {
          order: { create },
          symbolProfile: { findUnique }
        } as unknown as PrismaService,
        tagService: { validateTagIds: jest.fn() } as unknown as TagService
      });

      await service.createActivity({
        currency,
        type,
        date: parseRequiredDate('2026-10-01'),
        fee: 0,
        quantity: 1,
        SymbolProfile: {
          connectOrCreate: {
            create: { dataSource, symbol, currency: 'USD' },
            where: { dataSource_symbol: { dataSource, symbol } }
          }
        },
        unitPrice: 100,
        user: { connect: { id: 'user-id' } },
        userId: 'user-id'
      });

      return create.mock.calls[0][0].data;
    }

    async function getCreatedAssetProfile({
      existingAssetProfile,
      symbol
    }: {
      existingAssetProfile?: { id: string };
      symbol: string;
    }) {
      const create = jest.fn(({ data }: Prisma.OrderCreateArgs) => {
        return {
          ...data,
          SymbolProfile: data.SymbolProfile?.connectOrCreate?.create
        };
      });

      const service = createActivitiesService({
        eventEmitter: { emit: jest.fn() } as unknown as EventEmitter2,
        prismaService: {
          order: { create },
          symbolProfile: {
            findUnique: jest
              .fn()
              .mockResolvedValue(existingAssetProfile ?? null)
          }
        } as unknown as PrismaService,
        tagService: { validateTagIds: jest.fn() } as unknown as TagService
      });

      await service.createActivity({
        currency: 'USD',
        date: parseRequiredDate('2024-01-01'),
        fee: 0,
        quantity: 1,
        SymbolProfile: {
          connectOrCreate: {
            create: { symbol, currency: 'USD', dataSource: DataSource.MANUAL },
            where: {
              dataSource_symbol: { symbol, dataSource: DataSource.MANUAL }
            }
          }
        },
        type: 'BUY',
        unitPrice: 100,
        user: { connect: { id: 'user-id' } },
        userId: 'user-id'
      });

      const connectOrCreate =
        create.mock.calls[0][0].data.SymbolProfile?.connectOrCreate;

      if (!connectOrCreate) {
        throw new Error('Expected SymbolProfile.connectOrCreate');
      }

      const { create: assetProfile, where } = connectOrCreate;

      expect(where.dataSource_symbol).toEqual({
        dataSource: DataSource.MANUAL,
        symbol: assetProfile.symbol
      });

      return assetProfile;
    }
  });

  describe('getActivities', () => {
    afterEach(() => {
      jest.useRealTimers();
    });

    it('applies the draft constraint alongside other filters before pagination and counting', async () => {
      const findMany = jest
        .fn<Promise<[]>, [Prisma.OrderFindManyArgs]>()
        .mockResolvedValue([]);
      const count = jest.fn().mockResolvedValue(13);
      const service = new ActivitiesService(
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        { order: { findMany, count } } as unknown as PrismaService,
        {
          getSymbolProfiles: jest.fn().mockResolvedValue([])
        } as unknown as SymbolProfileService,
        null
      );

      const result = await service.getActivities({
        draftsOnly: true,
        filters: [
          { id: 'account-id', type: 'ACCOUNT' },
          { id: 'other-tag', type: 'TAG' }
        ],
        includeDrafts: true,
        skip: 10,
        take: 10,
        types: [ActivityType.BUY],
        userCurrency: 'USD',
        userId: 'user-id',
        withExcludedAccountsAndActivities: true
      });

      const { where } = findMany.mock.calls[0][0];
      expect(where).toMatchObject({
        userId: 'user-id',
        accountId: { in: ['account-id'] },
        type: { in: [ActivityType.BUY] }
      });
      expect(where?.AND).toEqual(
        expect.arrayContaining([
          { tags: { some: { id: TAG_ID_DRAFT } } },
          {
            OR: [
              { tags: { some: { OR: [{ id: 'other-tag' }] } } },
              { account: { tags: { some: { OR: [{ tagId: 'other-tag' }] } } } }
            ]
          }
        ])
      );
      expect(findMany).toHaveBeenCalledWith(
        expect.objectContaining({ skip: 10, take: 10, where })
      );
      expect(count).toHaveBeenCalledWith({ where });
      expect(result.count).toBe(13);
    });

    it('does not constrain activities to drafts when the toggle is off', async () => {
      const findMany = jest
        .fn<Promise<[]>, [Prisma.OrderFindManyArgs]>()
        .mockResolvedValue([]);
      const service = new ActivitiesService(
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        {
          order: { findMany, count: jest.fn().mockResolvedValue(0) }
        } as unknown as PrismaService,
        {
          getSymbolProfiles: jest.fn().mockResolvedValue([])
        } as unknown as SymbolProfileService,
        null
      );

      await service.getActivities({
        draftsOnly: false,
        includeDrafts: true,
        userCurrency: 'USD',
        userId: 'user-id'
      });

      expect(findMany.mock.calls[0][0].where?.AND).not.toContainEqual({
        tags: { some: { id: TAG_ID_DRAFT } }
      });
    });

    it('returns the activities with the asset profile but without the relation to the symbol profile', async () => {
      const assetProfile = {
        ...assetProfileDummyData,
        currency: 'USD',
        dataSource: DataSource.YAHOO,
        name: 'Apple Inc.',
        symbol: 'AAPL'
      };

      const findMany = jest.fn().mockResolvedValue([
        {
          ...activityDummyData,
          account: null,
          currency: 'USD',
          date: parseDate('2021-01-01'),
          fee: 1,
          id: 'activity-id',
          quantity: 10,
          SymbolProfile: {
            currency: 'USD',
            dataSource: DataSource.YAHOO,
            symbol: 'AAPL'
          },
          tags: [],
          type: 'BUY',
          unitPrice: 100
        }
      ]);

      const service = createActivitiesService({
        exchangeRateDataService: {
          toCurrencyAtDate: jest.fn().mockResolvedValue(0)
        } as unknown as ExchangeRateDataService,
        prismaService: {
          order: {
            findMany,
            count: jest.fn().mockResolvedValue(1)
          }
        } as unknown as PrismaService,
        symbolProfileService: {
          getSymbolProfiles: jest
            .fn()
            .mockResolvedValue([
              { ...assetProfile, dataSource: DataSource.MANUAL },
              assetProfile
            ])
        } as unknown as SymbolProfileService
      });

      const { activities } = await service.getActivities({
        userCurrency: 'USD',
        userId: 'user-id'
      });

      expect(findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          include: expect.objectContaining({
            SymbolProfile: {
              select: { currency: true, dataSource: true, symbol: true }
            }
          })
        })
      );
      expect(activities).toHaveLength(1);
      expect(activities[0]).not.toHaveProperty('SymbolProfile');
      expect(activities[0].assetProfile).toBe(assetProfile);
    });

    it('marks only dividends with an explicit reinvestment link', async () => {
      const profile = {
        currency: 'USD',
        dataSource: DataSource.YAHOO,
        symbol: 'AAPL'
      };
      const orders = ['linked', 'unlinked', 'buy'].map((id) => ({
        ...activityDummyData,
        account: null,
        currency: 'USD',
        date: parseDate('2021-01-01'),
        fee: 0,
        id,
        quantity: 1,
        SymbolProfile: profile,
        tags: [],
        type: id === 'buy' ? 'BUY' : 'DIVIDEND',
        unitPrice: 1
      }));
      const findLinks = jest
        .fn()
        .mockResolvedValue([{ dividendActivityId: 'linked' }]);
      const service = new ActivitiesService(
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        {
          toCurrencyAtDate: jest.fn().mockResolvedValue(0)
        } as unknown as ExchangeRateDataService,
        null,
        {
          dividendReinvestmentLink: { findMany: findLinks },
          order: {
            findMany: jest.fn().mockResolvedValue(orders),
            count: jest.fn().mockResolvedValue(3)
          }
        } as unknown as PrismaService,
        {
          getSymbolProfiles: jest.fn().mockResolvedValue([profile])
        } as unknown as SymbolProfileService,
        null
      );

      const { activities } = await service.getActivities({
        userCurrency: 'USD',
        userId: 'user-id'
      });

      expect(findLinks).toHaveBeenCalledWith({
        select: { dividendActivityId: true },
        where: { dividendActivityId: { in: ['linked', 'unlinked'] } }
      });
      expect(
        activities.map(({ hasDividendReinvestment }) => hasDividendReinvestment)
      ).toEqual([true, false, false]);
    });

    it('keeps converted fields undefined when exchange rate conversion fails', async () => {
      const assetProfile = createActivity({
        currency: 'USD',
        symbol: 'NVDA'
      }).assetProfile;
      const exchangeRateDataService = new ExchangeRateDataService(
        {} as DataProviderService,
        {} as MarketDataService,
        {} as PrismaService,
        {} as PropertyService
      );
      const symbolProfileService = new SymbolProfileService(
        {} as PrismaService
      );

      jest
        .spyOn(exchangeRateDataService, 'toCurrencyAtDate')
        .mockResolvedValue(undefined);
      jest
        .spyOn(symbolProfileService, 'getSymbolProfiles')
        .mockResolvedValue([assetProfile]);

      const service = createActivitiesService({
        exchangeRateDataService,
        symbolProfileService,
        prismaService: {
          order: {
            count: jest.fn().mockResolvedValue(1),
            findMany: jest.fn().mockResolvedValue([
              {
                currency: 'EUR',
                date: parseRequiredDate('2025-06-08'),
                fee: 5,
                id: 'order-1',
                quantity: 2,
                SymbolProfile: {
                  currency: 'USD',
                  dataSource: DataSource.YAHOO,
                  symbol: 'NVDA'
                },
                tags: [],
                type: 'BUY',
                unitPrice: 120
              }
            ])
          }
        } as unknown as PrismaService
      });

      const { activities } = await service.getActivities({
        userCurrency: 'IDR',
        userId: 'user-id'
      });

      expect(activities[0].feeInAssetProfileCurrency).toBeUndefined();
      expect(activities[0].feeInBaseCurrency).toBeUndefined();
      expect(activities[0].unitPriceInAssetProfileCurrency).toBeUndefined();
      expect(activities[0].valueInBaseCurrency).toBeUndefined();
    });

    it('excludes the activities of the start date of a date range', async () => {
      jest
        .useFakeTimers()
        .setSystemTime(parseRequiredDate('2024-06-15').getTime());

      expect(await getDateConditions('ytd')).toEqual(
        expect.arrayContaining([
          { date: { gt: endOfDay(parseRequiredDate('2023-12-31')) } },
          { date: { lte: endOfDay(parseRequiredDate('2024-06-15')) } }
        ])
      );
    });

    it('keeps the start date of the date range max', async () => {
      expect(await getDateConditions('max')).toEqual(
        expect.arrayContaining([{ date: { gt: new Date(0) } }])
      );
    });

    async function getDateConditions(dateRange: DateRange) {
      const findMany = jest.fn().mockResolvedValue([]);

      const service = createActivitiesService({
        prismaService: {
          order: {
            findMany,
            count: jest.fn().mockResolvedValue(0)
          }
        } as unknown as PrismaService,
        symbolProfileService: {
          getSymbolProfiles: jest.fn().mockResolvedValue([])
        } as unknown as SymbolProfileService
      });

      const { endDate, startDate } = getIntervalFromDateRange({ dateRange });

      await service.getActivities({
        endDate,
        startDate,
        userCurrency: 'USD',
        userId: 'user-id'
      });

      return findMany.mock.calls[0][0].where.AND;
    }
  });

  describe('applyStockSplit', () => {
    it('adjusts BUY and SELL activities before the split date and adds a note', async () => {
      const findMany = jest.fn().mockResolvedValue([
        { comment: null, id: 'a', quantity: 10, unitPrice: 100 },
        { comment: 'first', id: 'b', quantity: 5, unitPrice: 80 }
      ]);
      const update = jest.fn((args) => args);
      const $transaction = jest.fn().mockResolvedValue([]);
      const emit = jest.fn();
      const service = new ActivitiesService(
        null,
        null,
        null,
        null,
        null,
        null,
        { emit } as unknown as EventEmitter2,
        null,
        null,
        {
          $transaction,
          order: { findMany, update }
        } as unknown as PrismaService,
        null,
        null
      );

      const result = await service.applyStockSplit({
        dataSource: 'YAHOO',
        date: new Date('2026-06-01T00:00:00.000Z'),
        denominator: 1,
        numerator: 4,
        symbol: 'AAPL',
        userId: 'user-id'
      });

      expect(findMany.mock.calls[0][0].where).toMatchObject({
        SymbolProfile: { dataSource: 'YAHOO', symbol: 'AAPL' },
        type: { in: ['BUY', 'SELL'] },
        userId: 'user-id'
      });
      expect(update).toHaveBeenCalledTimes(2);
      expect(update.mock.calls[0][0]).toEqual({
        data: {
          comment: '4-for-1 stock split on 2026-06-01 (qty x4, price /4)',
          quantity: 40,
          unitPrice: 25
        },
        where: { id: 'a' }
      });
      expect(update.mock.calls[1][0].data.comment).toBe(
        'first\n4-for-1 stock split on 2026-06-01 (qty x4, price /4)'
      );
      expect(emit).toHaveBeenCalled();
      expect(result).toEqual({ count: 2 });
    });

    it('does nothing when no activity precedes the split date', async () => {
      const $transaction = jest.fn();
      const service = new ActivitiesService(
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        {
          $transaction,
          order: { findMany: jest.fn().mockResolvedValue([]) }
        } as unknown as PrismaService,
        null,
        null
      );

      await expect(
        service.applyStockSplit({
          dataSource: 'YAHOO',
          date: new Date('2026-06-01'),
          denominator: 1,
          numerator: 2,
          symbol: 'AAPL',
          userId: 'user-id'
        })
      ).resolves.toEqual({ count: 0 });
      expect($transaction).not.toHaveBeenCalled();
    });
  });

  describe('reviewDividendReinvestments', () => {
    const dividend = {
      account: { name: 'Brokerage' },
      accountId: 'account-id',
      currency: null,
      date: new Date('2024-01-02T02:00:00.000Z'),
      fee: 0,
      id: 'dividend-id',
      quantity: 1,
      SymbolProfile: {
        currency: 'USD',
        dataSource: DataSource.YAHOO,
        name: 'Apple Inc.',
        symbol: 'AAPL'
      },
      symbolProfileId: 'asset-profile-id',
      unitPrice: 100,
      userId: 'user-id'
    };

    const buy = ({
      id = 'buy-id',
      date = new Date('2024-01-02T23:59:00.000Z'),
      quantity = 2,
      unitPrice = 49.9,
      fee = 0.2
    } = {}) => ({
      account: { name: 'Brokerage' },
      accountId: 'account-id',
      currency: null,
      date,
      fee,
      id,
      quantity,
      SymbolProfile: {
        currency: 'USD',
        dataSource: DataSource.YAHOO,
        symbol: 'AAPL'
      },
      symbolProfileId: 'asset-profile-id',
      type: 'BUY' as const,
      unitPrice,
      userId: 'user-id'
    });

    it('links and tags the unique buy by UTC date and payout, independent of filters', async () => {
      const matchedBuy = buy();
      const linkCreate = jest.fn();
      const update = jest.fn();
      const linkFindMany = jest
        .fn()
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([
          {
            buyActivityId: matchedBuy.id,
            buyActivity: matchedBuy,
            dividendActivityId: dividend.id
          }
        ]);
      const orderFindMany = jest
        .fn()
        .mockResolvedValueOnce([dividend])
        .mockResolvedValueOnce([matchedBuy]);
      const prisma = {
        $transaction: jest.fn((callback) =>
          callback({
            dividendReinvestmentLink: { create: linkCreate },
            order: { update }
          })
        ),
        dividendReinvestmentLink: { findMany: linkFindMany },
        marketData: {
          findFirst: jest.fn().mockResolvedValue(null),
          findMany: jest.fn().mockResolvedValue([])
        },
        order: { findMany: orderFindMany }
      };
      const emit = jest.fn();
      const service = new ActivitiesService(
        null,
        null,
        null,
        null,
        null,
        null,
        { emit } as unknown as EventEmitter2,
        null,
        null,
        prisma as unknown as PrismaService,
        null,
        null
      );

      const result = await service.reviewDividendReinvestments({
        filters: [{ id: 'some-other-account', type: 'ACCOUNT' }],
        userId: 'user-id'
      });

      expect(result.activities[0]).toMatchObject({
        id: dividend.id,
        matchingBuys: [{ id: matchedBuy.id }],
        payout: 100,
        status: 'LINKED'
      });
      expect(orderFindMany.mock.calls[1][0].where).toMatchObject({
        type: 'BUY',
        userId: 'user-id'
      });
      expect(linkCreate).toHaveBeenCalledWith({
        data: {
          buyActivityId: matchedBuy.id,
          dividendActivityId: dividend.id
        }
      });
      expect(update).toHaveBeenCalledWith({
        data: {
          tags: { connect: { id: TAG_ID_DIVIDEND_REINVESTMENT } }
        },
        where: { id: matchedBuy.id }
      });
      expect(emit).toHaveBeenCalled();
    });

    it('leaves multiple matching buys untagged for manual review', async () => {
      const buys = [buy(), buy({ id: 'other-buy-id', unitPrice: 49.905 })];
      const linkCreate = jest.fn();
      const update = jest.fn();
      const prisma = {
        $transaction: jest.fn(),
        dividendReinvestmentLink: {
          findMany: jest.fn().mockResolvedValue([])
        },
        marketData: {
          findFirst: jest.fn().mockResolvedValue(null),
          findMany: jest.fn().mockResolvedValue([])
        },
        order: {
          findMany: jest
            .fn()
            .mockResolvedValueOnce([dividend])
            .mockResolvedValueOnce(buys)
        }
      };
      const service = new ActivitiesService(
        null,
        null,
        null,
        null,
        null,
        null,
        { emit: jest.fn() } as unknown as EventEmitter2,
        null,
        null,
        prisma as unknown as PrismaService,
        null,
        null
      );

      const result = await service.reviewDividendReinvestments({
        userId: 'user-id'
      });

      expect(result.activities[0]).toMatchObject({
        matchingBuys: expect.arrayContaining([
          expect.objectContaining({ id: 'buy-id' }),
          expect.objectContaining({ id: 'other-buy-id' })
        ]),
        status: 'AMBIGUOUS'
      });
      expect(linkCreate).not.toHaveBeenCalled();
      expect(update).not.toHaveBeenCalled();
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('uses the latest available price on the dividend date for an estimate', async () => {
      const marketDataFindMany = jest.fn().mockResolvedValue([
        {
          dataSource: DataSource.YAHOO,
          date: new Date('2024-01-02T00:00:00.000Z'),
          marketPrice: 20,
          symbol: 'AAPL'
        }
      ]);
      const prisma = {
        $transaction: jest.fn(),
        dividendReinvestmentLink: {
          findMany: jest.fn().mockResolvedValue([])
        },
        marketData: { findMany: marketDataFindMany },
        order: {
          findMany: jest
            .fn()
            .mockResolvedValueOnce([dividend])
            .mockResolvedValueOnce([])
        }
      };
      const service = new ActivitiesService(
        null,
        null,
        null,
        null,
        null,
        null,
        { emit: jest.fn() } as unknown as EventEmitter2,
        null,
        null,
        prisma as unknown as PrismaService,
        null,
        null
      );

      const result = await service.reviewDividendReinvestments({
        userId: 'user-id'
      });

      expect(result.activities[0]).toMatchObject({
        payout: 100,
        priceDate: '2024-01-02T00:00:00.000Z',
        priceEstimate: 20,
        quantityEstimate: 5,
        status: 'ELIGIBLE'
      });
      expect(marketDataFindMany.mock.calls[0][0].where.OR[0]).toMatchObject({
        date: {
          gte: new Date('2023-12-26T00:00:00.000Z'),
          lte: new Date('2024-01-02T23:59:59.999Z')
        },
        symbol: 'AAPL'
      });
    });
  });

  describe('createDividendReinvestmentActivity', () => {
    const dividend = {
      accountId: 'account-id',
      currency: null,
      date: new Date('2024-01-02T00:00:00.000Z'),
      dividendReinvestmentDividend: null,
      id: 'dividend-id',
      quantity: 1,
      SymbolProfile: {
        currency: 'USD',
        dataSource: DataSource.YAHOO,
        symbol: 'AAPL'
      },
      symbolProfileId: 'asset-id',
      unitPrice: 100
    };
    const buy = {
      ...dividend,
      fee: 0,
      id: 'buy-id',
      quantity: 2,
      unitPrice: 50,
      userId: 'user-id'
    };

    function setup(linked = false) {
      const createLink = jest.fn();
      const findFirst = jest.fn().mockResolvedValue({
        ...dividend,
        dividendReinvestmentDividend: linked
          ? { buyActivityId: 'existing' }
          : null
      });
      const transaction = {
        dividendReinvestmentLink: { create: createLink },
        order: { findFirst }
      };
      const service = new ActivitiesService(
        null,
        null,
        null,
        null,
        null,
        null,
        { emit: jest.fn() } as unknown as EventEmitter2,
        null,
        null,
        {
          $transaction: (callback) => callback(transaction)
        } as unknown as PrismaService,
        null,
        null
      );
      const create = jest
        .spyOn(service, 'createActivity')
        .mockResolvedValue(
          buy as unknown as Awaited<
            ReturnType<ActivitiesService['createActivity']>
          >
        );
      const emit = jest
        .spyOn(service, 'emitActivityCreated')
        .mockImplementation();
      const data = {
        accountId: 'account-id',
        currency: 'USD',
        date: new Date('2024-01-02T00:00:00.000Z'),
        fee: 0,
        quantity: 2,
        SymbolProfile: {
          connectOrCreate: {
            where: {
              dataSource_symbol: {
                dataSource: DataSource.YAHOO,
                symbol: 'AAPL'
              }
            }
          }
        },
        type: ActivityType.BUY,
        unitPrice: 50,
        userId: 'user-id'
      } as Parameters<ActivitiesService['createActivity']>[0];
      return { create, createLink, data, emit, findFirst, service };
    }

    it('tags and links a matching buy in the transaction', async () => {
      const { create, createLink, data, emit, findFirst, service } = setup();
      await service.createDividendReinvestmentActivity({
        allowUnlinked: false,
        data,
        dividendId: 'dividend-id'
      });

      expect(findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            id: 'dividend-id',
            type: ActivityType.DIVIDEND,
            userId: 'user-id'
          }
        })
      );
      expect(create).toHaveBeenCalledWith(
        expect.objectContaining({
          tags: [{ id: TAG_ID_DIVIDEND_REINVESTMENT }]
        }),
        expect.objectContaining({
          deferEvents: true,
          transaction: expect.anything()
        })
      );
      expect(createLink).toHaveBeenCalledWith({
        data: { buyActivityId: 'buy-id', dividendActivityId: 'dividend-id' }
      });
      expect(emit).toHaveBeenCalledTimes(1);
    });

    it('requires explicit confirmation before creating an additional unlinked buy', async () => {
      const { create, createLink, data, service } = setup(true);
      await expect(
        service.createDividendReinvestmentActivity({
          allowUnlinked: false,
          data,
          dividendId: 'dividend-id'
        })
      ).rejects.toMatchObject({
        response: { code: 'REINVESTMENT_ALREADY_LINKED' }
      });
      expect(create).not.toHaveBeenCalled();

      await service.createDividendReinvestmentActivity({
        allowUnlinked: true,
        data,
        dividendId: 'dividend-id'
      });
      expect(create).toHaveBeenCalledTimes(1);
      expect(createLink).not.toHaveBeenCalled();
    });

    it('rejects a buy whose total does not match the dividend', async () => {
      const { create, createLink, data, emit, service } = setup();
      create.mockResolvedValue({
        ...buy,
        unitPrice: 49
      } as unknown as Awaited<ReturnType<ActivitiesService['createActivity']>>);
      await expect(
        service.createDividendReinvestmentActivity({
          allowUnlinked: false,
          data,
          dividendId: 'dividend-id'
        })
      ).rejects.toThrow('The buy must match the dividend');
      expect(createLink).not.toHaveBeenCalled();
      expect(emit).not.toHaveBeenCalled();
    });

    it('reports a competing link instead of emitting a created activity', async () => {
      const { createLink, data, emit, service } = setup();
      createLink.mockRejectedValue(
        new Prisma.PrismaClientKnownRequestError('Duplicate link', {
          clientVersion: 'test',
          code: 'P2002'
        })
      );
      await expect(
        service.createDividendReinvestmentActivity({
          allowUnlinked: false,
          data,
          dividendId: 'dividend-id'
        })
      ).rejects.toMatchObject({
        response: { code: 'REINVESTMENT_ALREADY_LINKED' }
      });
      expect(emit).not.toHaveBeenCalled();
    });

    it('rejects a changed asset before creating a buy', async () => {
      const { create, data, service } = setup();
      data.SymbolProfile.connectOrCreate.where.dataSource_symbol!.symbol =
        'MSFT';
      await expect(
        service.createDividendReinvestmentActivity({
          allowUnlinked: false,
          data,
          dividendId: 'dividend-id'
        })
      ).rejects.toThrow('The buy must match the dividend');
      expect(create).not.toHaveBeenCalled();
    });
  });

  describe('getDividendReinvestmentEstimate', () => {
    it('uses the dividend owner and returns the historical price estimate without linking', async () => {
      const findFirst = jest.fn().mockResolvedValue({
        currency: null,
        date: new Date('2024-01-02T00:00:00.000Z'),
        dividendReinvestmentDividend: { buyActivityId: 'buy-id' },
        quantity: 2,
        SymbolProfile: {
          currency: 'USD',
          dataSource: DataSource.YAHOO,
          symbol: 'AAPL'
        },
        unitPrice: 50
      });
      const marketData = jest.fn().mockResolvedValue({
        date: new Date('2024-01-01T00:00:00.000Z'),
        marketPrice: 40
      });
      const service = new ActivitiesService(
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        {
          marketData: { findFirst: marketData },
          order: { findFirst }
        } as unknown as PrismaService,
        null,
        null
      );
      await expect(
        service.getDividendReinvestmentEstimate({
          dividendId: 'dividend-id',
          userId: 'user-id'
        })
      ).resolves.toEqual({
        hasDividendReinvestment: true,
        priceDate: '2024-01-01T00:00:00.000Z',
        quantity: 2.5,
        unitPrice: 40
      });
      expect(findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            id: 'dividend-id',
            type: ActivityType.DIVIDEND,
            userId: 'user-id'
          }
        })
      );
    });
  });

  describe('createDividendReinvestments', () => {
    it('creates zero-value drafts with persistent links and makes retries idempotent', async () => {
      const dividend = {
        account: { name: 'Brokerage' },
        accountId: 'account-id',
        currency: null,
        date: new Date('2024-01-02T02:00:00.000Z'),
        id: 'dividend-id',
        quantity: 1,
        SymbolProfile: {
          currency: 'USD',
          dataSource: DataSource.YAHOO,
          name: 'Apple Inc.',
          symbol: 'AAPL'
        },
        symbolProfileId: 'asset-profile-id',
        unitPrice: 100,
        userId: 'user-id'
      };
      const createLink = jest.fn();
      const createActivity = jest.fn().mockResolvedValue({
        id: 'draft-buy-id',
        SymbolProfile: {
          currency: 'USD',
          dataSource: DataSource.YAHOO,
          symbol: 'AAPL'
        },
        userId: 'user-id'
      });
      const linkFindUnique = jest
        .fn()
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({
          buyActivityId: 'draft-buy-id',
          dividendActivityId: dividend.id
        });
      const prisma = {
        $transaction: jest.fn((callback) =>
          callback({
            dividendReinvestmentLink: { create: createLink }
          })
        ),
        dividendReinvestmentLink: { findUnique: linkFindUnique },
        marketData: { findFirst: jest.fn().mockResolvedValue(null) },
        order: {
          findMany: jest
            .fn()
            .mockImplementation(({ where }) =>
              where.type === 'DIVIDEND' ? [dividend] : []
            )
        }
      };
      const emit = jest.fn();
      const service = new ActivitiesService(
        null,
        null,
        null,
        null,
        null,
        null,
        { emit } as unknown as EventEmitter2,
        null,
        null,
        prisma as unknown as PrismaService,
        null,
        null
      );
      jest
        .spyOn(service, 'createActivity')
        .mockImplementation(createActivity as never);

      await expect(
        service.createDividendReinvestments({
          dividendIds: [dividend.id],
          userId: 'user-id'
        })
      ).resolves.toEqual({ created: 1, linked: 0 });
      await expect(
        service.createDividendReinvestments({
          dividendIds: [dividend.id],
          userId: 'user-id'
        })
      ).resolves.toEqual({ created: 0, linked: 0 });

      expect(createActivity).toHaveBeenCalledTimes(1);
      expect(createActivity.mock.calls[0][0]).toMatchObject({
        comment: expect.stringContaining(
          'Please correct quantity and price manually'
        ),
        quantity: 0,
        tags: [{ id: TAG_ID_DRAFT }, { id: TAG_ID_DIVIDEND_REINVESTMENT }],
        type: 'BUY',
        unitPrice: 0,
        updateAccountBalance: false
      });
      expect(createLink).toHaveBeenCalledWith({
        data: {
          buyActivityId: 'draft-buy-id',
          dividendActivityId: dividend.id
        }
      });
      expect(emit).toHaveBeenCalled();
    });
  });

  describe('deleteActivities', () => {
    it('deletes only matching drafts when draftsOnly is enabled', async () => {
      const findMany = jest.fn().mockResolvedValue([]);
      const deleteMany = jest
        .fn<Promise<{ count: number }>, [Prisma.OrderDeleteManyArgs]>()
        .mockResolvedValue({ count: 2 });
      const service = new ActivitiesService(
        null,
        null,
        null,
        {
          getBenchmarkAssetProfiles: jest.fn().mockResolvedValue([])
        } as unknown as BenchmarkService,
        null,
        null,
        { emit: jest.fn() } as unknown as EventEmitter2,
        null,
        null,
        { order: { findMany, deleteMany } } as unknown as PrismaService,
        {
          getSymbolProfilesByIds: jest.fn().mockResolvedValue([])
        } as unknown as SymbolProfileService,
        null
      );

      const count = await service.deleteActivities({
        draftsOnly: true,
        filters: [{ id: 'other-tag', type: 'TAG' }],
        userId: 'user-id'
      });

      const { where } = deleteMany.mock.calls[0][0];
      expect(where?.AND).toEqual(
        expect.arrayContaining([
          { tags: { some: { id: TAG_ID_DRAFT } } },
          {
            OR: [
              { tags: { some: { OR: [{ id: 'other-tag' }] } } },
              { account: { tags: { some: { OR: [{ tagId: 'other-tag' }] } } } }
            ]
          }
        ])
      );
      expect(findMany).toHaveBeenCalledWith(expect.objectContaining({ where }));
      expect(count).toBe(2);
    });
  });

  describe('getActivitiesForPortfolioCalculator', () => {
    it('leaves an activity unchanged when no splits exist', async () => {
      const activity = createActivity({ symbol: 'AAPL' });

      const result = await getAdjustedActivity(activity, []);

      expect(result).toEqual(activity);
      expect(result).toBe(activity);
    });

    it.each([
      { denominator: 1, expectedPrice: 50, expectedQuantity: 20, numerator: 2 },
      {
        denominator: 10,
        expectedPrice: 1000,
        expectedQuantity: 1,
        numerator: 1
      }
    ])(
      'applies a $numerator:$denominator split to quantity and price',
      async ({ denominator, expectedPrice, expectedQuantity, numerator }) => {
        const result = await getAdjustedActivity(
          createActivity({ symbol: 'AAPL' }),
          [createSplit('2021-01-01', numerator, denominator)]
        );

        expect(result.quantity).toBe(expectedQuantity);
        expect(result.unitPrice).toBe(expectedPrice);
        expect(result.unitPriceInAssetProfileCurrency).toBe(expectedPrice);
      }
    );

    it('adjusts only activities before the split calendar date', async () => {
      const split = createSplit('2021-01-01', 2, 1);
      const activityBeforeSplit = createActivity({
        date: '2020-12-31T23:00:00.000Z',
        symbol: 'AAPL'
      });
      const activityOnSplitDate = createActivity({
        date: '2021-01-01T23:00:00.000Z',
        symbol: 'AAPL'
      });
      const activityAfterSplit = createActivity({
        date: '2021-01-02T00:00:00.000Z',
        symbol: 'AAPL'
      });

      expect(
        (await getAdjustedActivity(activityBeforeSplit, [split])).quantity
      ).toBe(20);
      expect(
        (await getAdjustedActivity(activityOnSplitDate, [split])).quantity
      ).toBe(10);
      expect(
        (await getAdjustedActivity(activityAfterSplit, [split])).quantity
      ).toBe(10);
    });

    it('applies multiple splits cumulatively with exact ratio arithmetic', async () => {
      const result = await getAdjustedActivity(
        createActivity({ symbol: 'AAPL' }),
        [createSplit('2021-01-01', 2, 1), createSplit('2022-01-01', 1, 3)]
      );

      expect(new Big(result.quantity).toFixed(15)).toBe(
        new Big(20).div(3).toFixed(15)
      );
      expect(result.unitPrice).toBe(150);
    });

    it('preserves fees and total activity value', async () => {
      const activity = createActivity({ symbol: 'AAPL' });
      activity.feeInAssetProfileCurrency = 12;
      activity.feeInBaseCurrency = 15;

      const result = await getAdjustedActivity(activity, [
        createSplit('2021-01-01', 2, 1)
      ]);

      expect(result).toMatchObject({
        feeInAssetProfileCurrency: 12,
        feeInBaseCurrency: 15,
        value: 1000,
        valueInBaseCurrency: 1000
      });
      expect(result.quantity * result.unitPrice).toBe(1000);
    });

    it('does not apply splits from another symbol or data source', async () => {
      const activity = createActivity({ symbol: 'AAPL' });
      const split = createSplit('2021-01-01', 2, 1);

      jest.spyOn(activitiesService, 'getActivities').mockResolvedValue({
        activities: [activity],
        count: 1
      });
      getSplitsByUserId.mockResolvedValue([
        { ...split, symbolProfileId: 'YAHOO-MSFT-profile' },
        { ...split, symbolProfileId: 'MANUAL-AAPL-profile' }
      ]);

      const result =
        await activitiesService.getActivitiesForPortfolioCalculator({
          userCurrency: 'USD',
          userId: 'user-id'
        });

      expect(result.activities[0].quantity).toBe(10);
      expect(result.activities[0].unitPrice).toBe(100);
    });

    it.each(INVESTMENT_ACTIVITY_TYPES)(
      'adjusts %s activities',
      async (type) => {
        const activity = createActivity({ symbol: 'AAPL' });
        activity.type = type;

        const result = await getAdjustedActivity(activity, [
          createSplit('2021-01-01', 2, 1)
        ]);

        expect(result.quantity).toBe(20);
        expect(result.unitPrice).toBe(50);
        expect(result.quantity * result.unitPrice).toBe(1000);
      }
    );

    it.each(NON_INVESTMENT_ACTIVITY_TYPES)(
      'leaves %s activities unchanged',
      async (type) => {
        const activity = createActivity({ symbol: 'AAPL' });
        activity.type = type;

        const result = await getAdjustedActivity(activity, [
          createSplit('2021-01-01', 2, 1)
        ]);

        expect(result).toBe(activity);
        expect(result.quantity).toBe(10);
        expect(result.unitPrice).toBe(100);
      }
    );

    it('loads and applies splits to standard activities while preserving filters', async () => {
      const activity = createActivity({ symbol: 'AAPL' });
      const filters = [{ id: 'AAPL', type: 'SYMBOL' }] as Filter[];
      const split = createSplit();

      jest.spyOn(activitiesService, 'getActivities').mockResolvedValue({
        activities: [activity],
        count: 1
      });
      getSplitsByUserId.mockResolvedValue([split]);

      const result =
        await activitiesService.getActivitiesForPortfolioCalculator({
          filters,
          userCurrency: 'USD',
          userId: 'user-id'
        });

      expect(activitiesService.getActivities).toHaveBeenCalledWith({
        filters,
        userCurrency: 'USD',
        userId: 'user-id',
        withExcludedAccountsAndActivities: false
      });
      expect(getSplitsByUserId).toHaveBeenCalledWith({ userId: 'user-id' });
      expect(result.activities[0]).toMatchObject({
        quantity: 20,
        unitPrice: 50,
        unitPriceInAssetProfileCurrency: 50
      });
    });

    it('includes excluded accounts and activities when requested', async () => {
      jest.spyOn(activitiesService, 'getActivities').mockResolvedValue({
        activities: [],
        count: 0
      });

      await activitiesService.getActivitiesForPortfolioCalculator({
        userCurrency: 'USD',
        userId: 'user-id',
        withExcludedAccountsAndActivities: true
      });

      expect(activitiesService.getActivities).toHaveBeenCalledWith({
        filters: undefined,
        userCurrency: 'USD',
        userId: 'user-id',
        withExcludedAccountsAndActivities: true
      });
    });

    it('does not adjust synthetic cash activities', async () => {
      const activity = createActivity({ symbol: 'AAPL' });
      const cashActivity = createActivity({
        assetSubClass: 'CASH',
        currency: 'USD',
        dataSource: DataSource.YAHOO,
        quantity: 100,
        symbol: 'USD',
        unitPrice: 1
      });
      const split = createSplit();

      jest.spyOn(activitiesService, 'getActivities').mockResolvedValue({
        activities: [activity],
        count: 1
      });
      jest.spyOn(activitiesService, 'getCashActivities').mockResolvedValue({
        activities: [cashActivity],
        count: 1
      });
      accountService.getCashDetails.mockResolvedValue({ accounts: [] });
      getSplitsByUserId.mockResolvedValue([split]);

      const result =
        await activitiesService.getActivitiesForPortfolioCalculator({
          userCurrency: 'USD',
          userId: 'user-id',
          withCash: true
        });

      expect(getSplitsByUserId).toHaveBeenCalledWith({ userId: 'user-id' });
      expect(result.activities).toEqual([
        expect.objectContaining({
          assetProfile: expect.objectContaining({ symbol: 'AAPL' }),
          quantity: 20
        }),
        cashActivity
      ]);
    });

    it('preserves undefined valueInBaseCurrency on synthetic cash activities when exchange rate is missing', async () => {
      const getAccountBalances = jest.fn().mockResolvedValue({
        balances: [
          {
            account: {
              currency: 'USD',
              id: 'account-usd',
              name: 'USD Cash',
              platformId: null,
              userId: 'user-id'
            },
            accountId: 'account-usd',
            comment: null,
            date: parseRequiredDate('2025-06-08'),
            id: 'balance-1',
            value: 100,
            valueInBaseCurrency: undefined
          }
        ]
      });

      const service = createActivitiesService({
        accountBalanceService: {
          getAccountBalances
        } as unknown as AccountBalanceService,
        dataProviderService: {
          getDataSourceForExchangeRates: jest
            .fn()
            .mockReturnValue(DataSource.YAHOO)
        } as unknown as DataProviderService
      });

      const result = await service.getCashActivities({
        cashDetails: {
          accounts: [
            {
              balance: 100,
              comment: null,
              createdAt: parseRequiredDate('2025-01-01'),
              currency: 'USD',
              id: 'account-usd',
              name: 'USD Cash',
              accountType: null,
              platformId: null,
              updatedAt: parseRequiredDate('2025-01-01'),
              userId: 'user-id'
            }
          ],
          balanceInBaseCurrency: 0
        },
        userCurrency: 'IDR',
        userId: 'user-id'
      });

      expect(result.activities).toEqual([
        expect.objectContaining({
          currency: 'USD',
          quantity: 100,
          type: ActivityType.BUY,
          value: 100,
          valueInBaseCurrency: undefined
        })
      ]);
    });

    async function getAdjustedActivity(
      activity: Activity,
      splits: AssetProfileSplit[]
    ) {
      jest.spyOn(activitiesService, 'getActivities').mockResolvedValue({
        activities: [activity],
        count: 1
      });
      getSplitsByUserId.mockResolvedValue(
        splits.map((split) => {
          return { ...split, symbolProfileId: activity.assetProfile.id };
        })
      );

      const result =
        await activitiesService.getActivitiesForPortfolioCalculator({
          userCurrency: 'USD',
          userId: 'user-id'
        });

      return result.activities[0];
    }
  });

  describe('getLatestActivity', () => {
    it('filters by type and unit price and excludes draft activities', async () => {
      const findFirst = jest.fn().mockResolvedValue(null);

      const service = createActivitiesService({
        prismaService: { order: { findFirst } } as unknown as PrismaService
      });

      await service.getLatestActivity({
        dataSource: DataSource.YAHOO,
        symbol: 'AAPL',
        types: [ActivityType.BUY, ActivityType.SELL]
      });

      expect(findFirst).toHaveBeenCalledWith({
        orderBy: [{ date: 'desc' }, { createdAt: 'desc' }],
        where: {
          ...WHERE_ACTIVITY_NOT_DRAFT,
          SymbolProfile: { dataSource: DataSource.YAHOO, symbol: 'AAPL' },
          type: { in: [ActivityType.BUY, ActivityType.SELL] },
          unitPrice: { gt: 0 }
        }
      });
    });
  });

  describe('updateActivity', () => {
    it('preserves an omitted contribution, clears it explicitly or on a type change', async () => {
      expect(
        await getUpdatedActivityData({ userId: 'user-id' })
      ).not.toHaveProperty('personalContribution');
      expect(
        await getUpdatedActivityData({
          contribution: null,
          userId: 'user-id'
        })
      ).toHaveProperty('personalContribution', null);
      expect(
        await getUpdatedActivityData({
          contribution: 0,
          userId: 'user-id'
        })
      ).toHaveProperty('personalContribution', 0);
      expect(
        await getUpdatedActivityData({
          type: ActivityType.SELL,
          userId: 'user-id'
        })
      ).toHaveProperty('personalContribution', null);
    });

    it('updates the custom asset profile of the user', async () => {
      const data = await getUpdatedActivityData({ userId: 'user-id' });

      expect(data.SymbolProfile).toEqual({
        update: {
          data: {
            assetClass: AssetClass.COMMODITY,
            assetSubClass: AssetSubClass.PRECIOUS_METAL
          },
          where: { userId: 'user-id' }
        }
      });
    });

    it.each([
      { owner: 'the admin', userId: null },
      { owner: 'another user', userId: 'other-user-id' }
    ])('does not update the asset profile of $owner', async ({ userId }) => {
      const data = await getUpdatedActivityData({ userId });

      expect(data).not.toHaveProperty('SymbolProfile');
    });

    it('does not update the asset profile of a data provider', async () => {
      const data = await getUpdatedActivityData({
        dataSource: DataSource.YAHOO,
        symbol: 'AAPL',
        type: ActivityType.FEE,
        userId: null
      });

      expect(data).not.toHaveProperty('SymbolProfile');
    });

    it.each([
      { currency: 'USD', dataSource: DataSource.MANUAL, symbol: 'GF_GOLD' },
      { currency: 'EUR', dataSource: DataSource.YAHOO, symbol: 'AAPL' }
    ])(
      'removes the currency if it is the currency of the asset profile ($dataSource)',
      async ({ currency, dataSource, symbol }) => {
        const data = await getUpdatedActivityData({
          currency,
          dataSource,
          symbol,
          userId: 'user-id'
        });

        expect(data.currency).toBeNull();
      }
    );

    it.each([
      { currency: 'EUR', dataSource: DataSource.MANUAL, symbol: 'GF_GOLD' },
      { currency: 'USD', dataSource: DataSource.YAHOO, symbol: 'AAPL' }
    ])(
      'keeps the currency if it is not the currency of the asset profile ($dataSource)',
      async ({ currency, dataSource, symbol }) => {
        const data = await getUpdatedActivityData({
          currency,
          dataSource,
          symbol,
          userId: 'user-id'
        });

        expect(data.currency).toBe(currency);
      }
    );

    async function getUpdatedActivityData({
      contribution,
      currency,
      dataSource = DataSource.MANUAL,
      symbol = 'GF_GOLD',
      type = ActivityType.BUY,
      userId
    }: {
      contribution?: number | null;
      currency?: string;
      dataSource?: DataSource;
      symbol?: string;
      type?: ActivityType;
      userId: string | null;
    }) {
      const update = jest.fn().mockResolvedValue({ userId: 'user-id' });

      const service = createActivitiesService({
        dataGatheringService: {
          gatherSymbols: jest.fn()
        } as unknown as DataGatheringService,
        eventEmitter: { emit: jest.fn() } as unknown as EventEmitter2,
        prismaService: {
          order: {
            update,
            findUnique: jest.fn().mockResolvedValue({
              SymbolProfile: { userId, currency: 'USD' }
            })
          },
          symbolProfile: {
            findUnique: jest.fn(
              ({ where }: Prisma.SymbolProfileFindUniqueArgs) => {
                return where.dataSource_symbol?.dataSource ===
                  DataSource.YAHOO && where.dataSource_symbol?.symbol === 'AAPL'
                  ? { currency: 'EUR' }
                  : null;
              }
            )
          }
        } as unknown as PrismaService,
        tagService: { validateTagIds: jest.fn() } as unknown as TagService
      });

      await service.updateActivity({
        data: {
          ...(contribution !== undefined
            ? { personalContribution: contribution }
            : {}),
          currency,
          type,
          assetClass: AssetClass.COMMODITY,
          assetSubClass: AssetSubClass.PRECIOUS_METAL,
          date: parseRequiredDate('2024-01-01'),
          SymbolProfile: {
            connect: {
              dataSource_symbol: {
                dataSource,
                symbol
              }
            },
            update: {
              assetClass: AssetClass.COMMODITY,
              assetSubClass: AssetSubClass.PRECIOUS_METAL,
              name: symbol
            }
          }
        },
        originalDate: parseRequiredDate('2024-01-01'),
        userId: 'user-id',
        where: { id: 'activity-id' }
      });

      return (update.mock.calls[0] as [Prisma.OrderUpdateArgs])[0].data;
    }
  });
});

function createActivitiesService({
  accountBalanceService = {} as AccountBalanceService,
  accountService = {} as AccountService,
  assetProfileSplitService = {} as AssetProfileSplitService,
  benchmarkService = {} as BenchmarkService,
  dataGatheringService = {} as DataGatheringService,
  dataProviderService = {} as DataProviderService,
  eventEmitter = {} as EventEmitter2,
  exchangeRateDataService = {} as ExchangeRateDataService,
  marketDataService = {} as MarketDataService,
  prismaService = {} as PrismaService,
  symbolProfileService = {} as SymbolProfileService,
  tagService = {} as TagService
}: {
  accountBalanceService?: AccountBalanceService;
  accountService?: AccountService;
  assetProfileSplitService?: AssetProfileSplitService;
  benchmarkService?: BenchmarkService;
  dataGatheringService?: DataGatheringService;
  dataProviderService?: DataProviderService;
  eventEmitter?: EventEmitter2;
  exchangeRateDataService?: ExchangeRateDataService;
  marketDataService?: MarketDataService;
  prismaService?: PrismaService;
  symbolProfileService?: SymbolProfileService;
  tagService?: TagService;
} = {}) {
  return new ActivitiesService(
    accountBalanceService,
    accountService,
    assetProfileSplitService,
    benchmarkService,
    dataGatheringService,
    dataProviderService,
    eventEmitter,
    exchangeRateDataService,
    marketDataService,
    prismaService,
    symbolProfileService,
    tagService
  );
}

function createActivity({
  assetSubClass = assetProfileDummyData.assetSubClass,
  currency,
  dataSource = DataSource.YAHOO,
  date = '2020-01-01',
  quantity = 10,
  symbol,
  unitPrice = 100
}: {
  assetSubClass?: AssetSubClass;
  currency?: string;
  dataSource?: DataSource;
  date?: string;
  quantity?: number;
  symbol: string;
  unitPrice?: number;
}): Activity {
  return {
    ...activityDummyData,
    quantity,
    unitPrice,
    assetProfile: {
      ...assetProfileDummyData,
      assetSubClass,
      currency,
      dataSource,
      symbol,
      id: `${dataSource}-${symbol}-profile`
    },
    date: parseRequiredDate(date),
    fee: 0,
    feeInAssetProfileCurrency: 0,
    feeInBaseCurrency: 0,
    type: 'BUY',
    unitPriceInAssetProfileCurrency: unitPrice,
    value: quantity * unitPrice,
    valueInBaseCurrency: quantity * unitPrice
  };
}

function createSplit(
  dateString = '2021-01-01',
  numerator = 2,
  denominator = 1
): AssetProfileSplit {
  const date = parseRequiredDate(dateString);

  return {
    date,
    denominator,
    numerator,
    createdAt: date,
    id: `${dateString}-${numerator}-${denominator}`,
    symbolProfileId: 'YAHOO-AAPL-profile',
    updatedAt: date
  };
}
