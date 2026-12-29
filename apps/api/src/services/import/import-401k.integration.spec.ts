import { ExportService as ExportServiceClass } from '@ghostfolio/api/app/endpoints/export/export.service';
import { ActivitiesService as ActivitiesServiceClass } from '@ghostfolio/api/services/activities/activities.service';
import { ConfigurationService } from '@ghostfolio/api/services/configuration/configuration.service';
import { DataProviderService } from '@ghostfolio/api/services/data-provider/data-provider.service';
import { ExchangeRateDataService } from '@ghostfolio/api/services/exchange-rate-data/exchange-rate-data.service';
import { MarketDataService } from '@ghostfolio/api/services/market-data/market-data.service';
import { Plan401kProxyService } from '@ghostfolio/api/services/plan-401k-proxy/plan-401k-proxy.service';
import { PrismaService } from '@ghostfolio/api/services/prisma/prisma.service';
import { DataGatheringService } from '@ghostfolio/api/services/queues/data-gathering/data-gathering.service';
import { SymbolProfileService } from '@ghostfolio/api/services/symbol-profile/symbol-profile.service';
import { TagService } from '@ghostfolio/api/services/tag/tag.service';
import { getAssetProfileIdentifier } from '@ghostfolio/common/helper';
import { permissions } from '@ghostfolio/common/permissions';
import { UserWithSettings } from '@ghostfolio/common/types';

import { ConfigService } from '@nestjs/config';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { DataSource } from '@prisma/client';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { randomUUID } from 'node:crypto';

import { ImportDataDto } from './import-data.dto';
import { ImportService as ImportServiceClass } from './import.service';

// Lets tests pass null for unused dependencies
type Loose<T> = new (...args: unknown[]) => T;
const ActivitiesService =
  ActivitiesServiceClass as unknown as Loose<ActivitiesServiceClass>;
const ExportService =
  ExportServiceClass as unknown as Loose<ExportServiceClass>;
const ImportService =
  ImportServiceClass as unknown as Loose<ImportServiceClass>;

const databaseUrl = process.env.TEST_401K_DATABASE_URL;
const describeDatabase = databaseUrl ? describe : describe.skip;

describeDatabase('401(k) import with PostgreSQL', () => {
  let prisma: PrismaService;
  let service: ImportServiceClass;
  let activitiesService: ActivitiesServiceClass;
  let userId: string;
  let traditional: string;
  let roth: string;
  let events: EventEmitter2;
  let refreshProxy: jest.Mock;

  beforeAll(async () => {
    const url = new URL(databaseUrl!);
    if (url.hostname !== '127.0.0.1' || url.pathname !== '/ghostfolio_test') {
      throw new Error(
        'TEST_401K_DATABASE_URL must point to a disposable local ghostfolio_test database'
      );
    }
    prisma = new PrismaService(
      new ConfigService({ DATABASE_URL: databaseUrl })
    );
    await prisma.$connect();
  });

  beforeEach(async () => {
    userId = randomUUID();
    traditional = randomUUID();
    roth = randomUUID();
    await prisma.user.create({ data: { id: userId } });
    await prisma.account.createMany({
      data: [
        { id: traditional, userId, name: 'Traditional', currency: 'USD' },
        { id: roth, userId, name: 'Roth', currency: 'USD' }
      ]
    });

    const tags = new TagService(prisma);
    refreshProxy = jest.fn().mockResolvedValue(undefined);
    const profiles = new SymbolProfileService(prisma);
    const marketData = new MarketDataService(prisma);
    const gathering = {
      gatherSymbols: jest.fn().mockResolvedValue([])
    } as unknown as DataGatheringService;
    events = new EventEmitter2();
    activitiesService = new ActivitiesService(
      null,
      null,
      null,
      null,
      gathering,
      null,
      events,
      null,
      marketData,
      prisma,
      profiles,
      tags
    );
    jest
      .spyOn(activitiesService, 'getActivities')
      .mockImplementation(async ({ userId: activityUserId }) => {
        const orders = await prisma.order.findMany({
          where: { userId: activityUserId },
          include: { SymbolProfile: true }
        });
        return {
          activities: orders.map(({ SymbolProfile, ...order }) => ({
            ...order,
            assetProfile: SymbolProfile
          }))
        } as never;
      });
    const provider = {
      validateActivities: jest.fn(
        async ({ activitiesDto, assetProfilesWithMarketDataDto }) =>
          Object.fromEntries(
            activitiesDto.map(({ dataSource, symbol, currency }) => [
              getAssetProfileIdentifier({ dataSource, symbol }),
              {
                dataSource,
                symbol,
                currency,
                name: assetProfilesWithMarketDataDto.find(
                  (profile) => profile.symbol === symbol
                )?.name
              }
            ])
          )
      )
    } as unknown as DataProviderService;
    service = new ImportService(
      {
        accounts: ({ where }) =>
          prisma.account.findMany({ where, include: { platform: true } })
      } as never,
      activitiesService,
      null,
      {
        get: (key: string) =>
          ({
            DATA_SOURCES_GHOSTFOLIO_DATA_PROVIDER: [],
            ENABLE_FEATURE_SUBSCRIPTION: false,
            MAX_ACTIVITIES_TO_IMPORT: Number.MAX_SAFE_INTEGER
          })[key]
      } as unknown as ConfigurationService,
      gathering,
      provider,
      {
        toCurrencyAtDate: jest.fn().mockResolvedValue(0)
      } as unknown as ExchangeRateDataService,
      marketData,
      null,
      null,
      profiles,
      tags,
      null,
      prisma,
      {
        invalidateCache: jest.fn().mockResolvedValue(undefined),
        refresh: refreshProxy
      } as never
    );
  });

  afterAll(async () => {
    await prisma?.$disconnect();
  });

  function options() {
    const symbol: string = randomUUID();
    const employeeTag = randomUUID();
    const base = {
      currency: 'USD',
      dataSource: DataSource.MANUAL,
      symbol,
      fee: 0,
      quantity: 1,
      unitPrice: 10,
      type: 'BUY' as const
    };
    return {
      accountsWithBalancesDto: [],
      platformsDto: [],
      isPlan401k: true,
      activitiesDto: [
        {
          ...base,
          accountId: traditional,
          date: '2024-01-01',
          comment:
            '401(k) source: Pre-tax Contributions; activity: Pre-tax Contributions; posting date: 2024-01-01',
          tags: [employeeTag]
        },
        {
          ...base,
          accountId: roth,
          date: '2024-01-02',
          comment:
            '401(k) source: Roth 401(k); activity: Roth 401(k); posting date: 2024-01-02',
          tags: []
        }
      ],
      assetProfilesWithMarketDataDto: [
        {
          dataSource: DataSource.MANUAL,
          symbol,
          currency: 'USD',
          name: '401(k) Test Plan: Fund',
          marketData: [
            { date: '2024-01-01', marketPrice: 10 },
            { date: '2024-01-02', marketPrice: 10 }
          ]
        }
      ],
      tagsDto: [{ id: employeeTag, name: '401(k) Employee Contribution' }],
      user: {
        id: userId,
        permissions: [permissions.createOwnTag],
        settings: { settings: { baseCurrency: 'USD' } }
      } as unknown as UserWithSettings
    };
  }

  it('rolls back tags, profiles, prices and activities if an activity fails', async () => {
    const input = options();
    const create = activitiesService.createActivity.bind(activitiesService);
    let calls = 0;
    jest
      .spyOn(activitiesService, 'createActivity')
      .mockImplementation((...args) => {
        if (++calls === 2) {
          throw new Error('injected failure');
        }
        return create(...args);
      });
    const emit = jest.spyOn(events, 'emit');

    await expect(service.import(input)).rejects.toThrow('injected failure');
    expect(await prisma.order.count({ where: { userId } })).toBe(0);
    expect(await prisma.tag.count({ where: { userId } })).toBe(0);
    expect(await prisma.symbolProfile.count({ where: { userId } })).toBe(0);
    expect(
      await prisma.marketData.count({
        where: { symbol: input.assetProfilesWithMarketDataDto[0].symbol }
      })
    ).toBe(0);
    expect(emit).not.toHaveBeenCalled();
  });

  it('commits separate accounts, source tags and NAVs and recognizes a reimport', async () => {
    const input = options();
    await service.import(structuredClone(input));
    const orders = await prisma.order.findMany({
      where: { userId },
      include: { tags: true, SymbolProfile: true },
      orderBy: { date: 'asc' }
    });

    expect(orders.map((order) => order.accountId)).toEqual([traditional, roth]);
    expect(orders.map((order) => order.tags.map(({ name }) => name))).toEqual([
      ['401(k) Employee Contribution'],
      []
    ]);
    expect(
      await prisma.marketData.count({
        where: { symbol: orders[0].SymbolProfile.symbol }
      })
    ).toBe(2);
    const reimport = await service.import({
      ...structuredClone(input),
      isDryRun: true
    });
    expect(reimport.every(({ error }) => error?.code === 'IS_DUPLICATE')).toBe(
      true
    );
  });

  it('preserves a readable 401(k) symbol and reuses it on reimport', async () => {
    const input = options();
    const symbol = `GF_401K_FUND_${randomUUID()}`;
    input.assetProfilesWithMarketDataDto[0].symbol = symbol;
    for (const activity of input.activitiesDto) {
      activity.symbol = symbol;
    }

    await service.import(structuredClone(input));
    const profile = await prisma.symbolProfile.findFirstOrThrow({
      where: { userId, name: input.assetProfilesWithMarketDataDto[0].name }
    });

    expect(profile.symbol).toBe(symbol);

    const reimport = structuredClone(input);
    const newSymbol = `GF_401K_FUND_${randomUUID()}`;
    reimport.assetProfilesWithMarketDataDto[0].symbol = newSymbol;
    for (const activity of reimport.activitiesDto) {
      activity.symbol = newSymbol;
    }
    const preview = await service.import({ ...reimport, isDryRun: true });
    expect(preview.every(({ error }) => error?.code === 'IS_DUPLICATE')).toBe(
      true
    );
    expect(await prisma.symbolProfile.count({ where: { userId } })).toBe(1);
  });

  it('updates estimates across distributions and reanchors after importing a new NAV', async () => {
    const input = options();
    input.assetProfilesWithMarketDataDto[0].name =
      '401(k) Salaried Savings Plan: Russell 3000 Index';
    await service.import(structuredClone(input));
    const profile = await prisma.symbolProfile.findFirstOrThrow({
      where: { userId, name: input.assetProfilesWithMarketDataDto[0].name }
    });
    await prisma.plan401kDistribution.create({
      data: {
        symbolProfileId: profile.id,
        date: new Date('2024-01-03T00:00:00Z')
      }
    });
    const proxy = new Plan401kProxyService(
      prisma,
      {
        getPlan401kProxyHistory: jest.fn().mockResolvedValue({
          prices: [
            { date: '2024-01-01', price: 100 },
            { date: '2024-01-02', price: 100 },
            { date: '2024-01-03', price: 110 },
            { date: '2024-01-04', price: 120 }
          ],
          quote: {
            date: '2024-01-05',
            price: 125,
            quoteAt: new Date('2024-01-05T16:00:00Z')
          }
        })
      } as never,
      {
        getQuoteKey: jest.fn(),
        remove: jest.fn(),
        removePortfolioSnapshotsByUserId: jest.fn()
      } as never
    );
    await proxy.refresh({ userId });
    const estimates = () =>
      prisma.plan401kEstimate.findMany({
        where: { symbolProfileId: profile.id },
        orderBy: { date: 'asc' }
      });
    expect((await estimates()).map(({ marketPrice }) => marketPrice)).toEqual([
      expect.closeTo(11),
      expect.closeTo(12),
      expect.closeTo(12.5)
    ]);

    const navOnly = structuredClone(input);
    navOnly.assetProfilesWithMarketDataDto[0].marketData.push({
      date: '2024-01-04',
      marketPrice: 20
    });
    navOnly.tagsDto = [];
    await service.import({
      ...navOnly,
      isPlan401kNavOnly: true,
      includeSkipped: true
    });
    await proxy.refresh({ userId });
    const updated = await estimates();
    expect(updated.map(({ date }) => date.toISOString().slice(0, 10))).toEqual([
      '2024-01-03',
      '2024-01-05'
    ]);
    expect(updated[0].marketPrice).toBeCloseTo(11 * Math.sqrt(20 / 12));
    expect(updated[1].marketPrice).toBeCloseTo((20 * 125) / 120);
    expect(
      await prisma.marketData.findUnique({
        where: {
          dataSource_symbol_date: {
            dataSource: 'MANUAL',
            symbol: profile.symbol,
            date: new Date('2024-01-04T00:00:00Z')
          }
        }
      })
    ).toMatchObject({ marketPrice: 20 });
  });

  it('updates NAVs from duplicate-only reimports and rejects changed activities', async () => {
    const input = options();
    await service.import(structuredClone(input));
    const profile = await prisma.symbolProfile.findFirstOrThrow({
      where: { userId, name: input.assetProfilesWithMarketDataDto[0].name }
    });
    const date = new Date('2024-01-03T00:00:00.000Z');
    await prisma.marketData.create({
      data: {
        dataSource: 'MANUAL',
        symbol: profile.symbol,
        date,
        marketPrice: 12
      }
    });
    await prisma.plan401kEstimate.create({
      data: {
        symbolProfileId: profile.id,
        date,
        marketPrice: 12,
        kind: 'DIRECT',
        proxySymbol: 'IWV'
      }
    });
    const reimport = structuredClone(input);
    reimport.assetProfilesWithMarketDataDto[0].marketData.push({
      date: '2024-01-03',
      marketPrice: 11
    });
    reimport.tagsDto = [];
    const navOnly = {
      ...reimport,
      isPlan401kNavOnly: true,
      includeSkipped: true
    };
    const result = await service.import(structuredClone(navOnly));
    expect(result.every(({ error }) => error?.code === 'IS_DUPLICATE')).toBe(
      true
    );
    expect(await prisma.order.count({ where: { userId } })).toBe(2);
    expect(
      await prisma.plan401kNav.findUnique({
        where: { symbolProfileId_date: { symbolProfileId: profile.id, date } }
      })
    ).toMatchObject({ marketPrice: 11 });
    expect(
      await prisma.marketData.findUnique({
        where: {
          dataSource_symbol_date: {
            dataSource: 'MANUAL',
            symbol: profile.symbol,
            date
          }
        }
      })
    ).toMatchObject({ marketPrice: 11 });
    expect(
      await prisma.plan401kEstimate.count({
        where: { symbolProfileId: profile.id }
      })
    ).toBe(0);
    await service.import(structuredClone(navOnly));
    const changed = structuredClone(navOnly);
    changed.activitiesDto[0].quantity = 99;
    await expect(service.import(changed)).rejects.toThrow(
      'Previously imported activities changed'
    );
    expect(await prisma.order.count({ where: { userId } })).toBe(2);
    const unrelated = structuredClone(navOnly);
    unrelated.assetProfilesWithMarketDataDto.push({
      ...unrelated.assetProfilesWithMarketDataDto[0],
      symbol: randomUUID(),
      name: 'Unselected fund'
    });
    await expect(service.import(unrelated)).rejects.toThrow(
      'Invalid 401(k) fund selection'
    );
  });

  it('exports and restores NAV, mapping, estimate and distribution provenance', async () => {
    const input = options();
    await service.import(structuredClone(input));
    const profile = await prisma.symbolProfile.findFirstOrThrow({
      where: { userId, name: input.assetProfilesWithMarketDataDto[0].name }
    });
    const date = new Date('2024-01-03T00:00:00.000Z');
    const quoteAt = new Date('2024-01-03T16:00:00.000Z');
    await prisma.plan401kFund.update({
      where: { symbolProfileId: profile.id },
      data: { proxySymbol: 'IWV', lastRefreshAt: quoteAt }
    });
    await prisma.marketData.create({
      data: {
        dataSource: 'MANUAL',
        symbol: profile.symbol,
        date,
        marketPrice: 11,
        state: 'INTRADAY'
      }
    });
    await prisma.plan401kEstimate.create({
      data: {
        symbolProfileId: profile.id,
        date,
        marketPrice: 11,
        kind: 'DIRECT',
        proxySymbol: 'IWV',
        proxyQuoteAt: quoteAt
      }
    });
    await prisma.plan401kDistribution.create({
      data: {
        symbolProfileId: profile.id,
        date: new Date('2024-01-02T00:00:00Z')
      }
    });
    const orders = await prisma.order.findMany({
      where: { userId },
      include: { SymbolProfile: true, tags: true }
    });
    const exportService = new ExportService(
      { accounts: jest.fn().mockResolvedValue([]) } as never,
      {
        getActivities: jest.fn().mockResolvedValue({
          activities: orders.map(({ SymbolProfile, ...order }) => ({
            ...order,
            assetProfile: SymbolProfile
          }))
        })
      } as never,
      new MarketDataService(prisma),
      { getTagsForUser: jest.fn().mockResolvedValue([]) } as never,
      prisma
    );
    const backup = await exportService.export({
      userId,
      userSettings: { baseCurrency: 'USD' }
    });
    const request = plainToInstance(ImportDataDto, {
      activities: [],
      assetProfiles: backup.assetProfiles,
      isPlan401kNavOnly: true
    });
    expect(await validate(request, { whitelist: true })).toEqual([]);
    expect(request.assetProfiles![0].plan401k).toMatchObject({
      proxySymbol: 'IWV',
      estimates: [expect.objectContaining({ marketPrice: 11 })]
    });
    expect(backup.assetProfiles[0].plan401k).toMatchObject({
      proxySymbol: 'IWV',
      observations: expect.arrayContaining([
        expect.objectContaining({ marketPrice: 10 })
      ]),
      estimates: [expect.objectContaining({ marketPrice: 11, kind: 'DIRECT' })],
      distributions: ['2024-01-02T00:00:00.000Z']
    });

    const destinationUser = randomUUID();
    const destinationAccount = randomUUID();
    await prisma.user.create({ data: { id: destinationUser } });
    await prisma.account.create({
      data: {
        id: destinationAccount,
        userId: destinationUser,
        name: 'Restored',
        currency: 'USD'
      }
    });
    const restore = {
      ...options(),
      isPlan401k: false,
      activitiesDto: backup.activities.map((activity) => ({
        ...activity,
        currency: activity.currency!,
        accountId: destinationAccount,
        tags: []
      })),
      assetProfilesWithMarketDataDto: backup.assetProfiles.map(
        ({ currency, dataSource, marketData, name, plan401k, symbol }) => ({
          currency,
          dataSource,
          marketData,
          name: name!,
          plan401k,
          symbol
        })
      ),
      tagsDto: [],
      user: {
        id: destinationUser,
        permissions: [permissions.createOwnTag],
        settings: { settings: { baseCurrency: 'USD' } }
      } as unknown as UserWithSettings
    };
    await service.import(structuredClone(restore));
    expect(refreshProxy).toHaveBeenCalledWith({ userId: destinationUser });
    const restoredProfile = await prisma.symbolProfile.findFirstOrThrow({
      where: { userId: destinationUser, name: profile.name }
    });
    expect(restoredProfile.symbol).not.toBe(profile.symbol);
    const restored = await prisma.plan401kFund.findUniqueOrThrow({
      where: { symbolProfileId: restoredProfile.id },
      include: { observations: true, estimates: true, distributions: true }
    });
    expect(restored).toMatchObject({
      proxySymbol: 'IWV',
      observations: expect.arrayContaining([
        expect.objectContaining({ marketPrice: 10 })
      ]),
      estimates: [
        expect.objectContaining({
          date,
          marketPrice: 11,
          kind: 'DIRECT',
          proxyQuoteAt: quoteAt
        })
      ],
      distributions: [
        expect.objectContaining({ date: new Date('2024-01-02T00:00:00Z') })
      ]
    });
    const duplicateRestore = {
      ...restore,
      isPlan401kNavOnly: true,
      includeSkipped: true
    };
    await service.import(structuredClone(duplicateRestore));
    expect(
      await prisma.plan401kEstimate.count({
        where: { symbolProfileId: restoredProfile.id }
      })
    ).toBe(1);
    const conflicting = structuredClone(duplicateRestore);
    const observation =
      conflicting.assetProfilesWithMarketDataDto[0].plan401k!.observations[0];
    observation.marketPrice = 99;
    const matchingPrice =
      conflicting.assetProfilesWithMarketDataDto[0].marketData.find(
        (item) => item.date === observation.date
      );
    matchingPrice!.marketPrice = 99;
    await expect(service.import(conflicting)).rejects.toThrow(
      'conflicts with an existing price'
    );
    expect(
      await prisma.plan401kNav.count({
        where: { symbolProfileId: restoredProfile.id }
      })
    ).toBe(2);

    const otherUser = randomUUID();
    const otherAccount = randomUUID();
    const otherSymbol = randomUUID();
    await prisma.user.create({ data: { id: otherUser } });
    await prisma.account.create({
      data: {
        id: otherAccount,
        userId: otherUser,
        name: 'Existing',
        currency: 'USD'
      }
    });
    const otherProfile = await prisma.symbolProfile.create({
      data: {
        userId: otherUser,
        symbol: otherSymbol,
        name: profile.name,
        currency: 'USD',
        dataSource: 'MANUAL'
      }
    });
    await prisma.marketData.create({
      data: {
        dataSource: 'MANUAL',
        symbol: otherSymbol,
        date,
        marketPrice: 123
      }
    });
    await service.import({
      ...structuredClone(restore),
      activitiesDto: restore.activitiesDto.map((activity) => ({
        ...activity,
        accountId: otherAccount
      })),
      user: {
        ...restore.user,
        id: otherUser
      }
    });
    expect(
      await prisma.marketData.findUnique({
        where: {
          dataSource_symbol_date: {
            dataSource: 'MANUAL',
            symbol: otherSymbol,
            date
          }
        }
      })
    ).toMatchObject({ marketPrice: 123 });
    expect(
      await prisma.plan401kEstimate.count({
        where: { symbolProfileId: otherProfile.id }
      })
    ).toBe(0);

    const mismatchUser = randomUUID();
    const mismatchAccount = randomUUID();
    await prisma.user.create({ data: { id: mismatchUser } });
    await prisma.account.create({
      data: {
        id: mismatchAccount,
        userId: mismatchUser,
        name: 'Manual edits',
        currency: 'USD'
      }
    });
    const mismatchBackup = structuredClone(restore);
    mismatchBackup.assetProfilesWithMarketDataDto[0].marketData.find((item) =>
      item.date.startsWith('2024-01-01')
    )!.marketPrice = 99;
    mismatchBackup.assetProfilesWithMarketDataDto[0].marketData.find((item) =>
      item.date.startsWith('2024-01-03')
    )!.marketPrice = 42;
    await service.import({
      ...mismatchBackup,
      activitiesDto: mismatchBackup.activitiesDto.map((activity) => ({
        ...activity,
        accountId: mismatchAccount
      })),
      user: { ...restore.user, id: mismatchUser }
    });
    const mismatchProfile = await prisma.symbolProfile.findFirstOrThrow({
      where: { userId: mismatchUser, name: profile.name },
      include: {
        plan401kFund: { include: { observations: true, estimates: true } }
      }
    });
    expect(mismatchProfile.plan401kFund!.observations).toEqual(
      expect.arrayContaining([expect.objectContaining({ marketPrice: 10 })])
    );
    expect(mismatchProfile.plan401kFund!.estimates).toEqual([
      expect.objectContaining({ marketPrice: 11 })
    ]);
    expect(
      await prisma.marketData.findMany({
        where: {
          symbol: mismatchProfile.symbol,
          date: { in: [date, new Date('2024-01-01T00:00:00Z')] }
        },
        orderBy: { date: 'asc' }
      })
    ).toEqual([
      expect.objectContaining({ marketPrice: 99 }),
      expect.objectContaining({ marketPrice: 42 })
    ]);
  });

  it('does not commit duplicate activities during concurrent imports', async () => {
    const input = options();
    const getActivities = jest
      .mocked(activitiesService.getActivities)
      .getMockImplementation();
    if (!getActivities) {
      throw new Error('Expected the activity lookup mock');
    }
    let previews = 0;
    let release: () => void;
    const bothPreviewsReady = new Promise<void>((resolve) => {
      release = resolve;
    });
    jest
      .spyOn(activitiesService, 'getActivities')
      .mockImplementation(async (...args) => {
        const result = await getActivities(...args);
        if (++previews === 2) {
          release();
        }
        await bothPreviewsReady;
        return result;
      });

    const results = await Promise.allSettled([
      service.import(structuredClone(input)),
      service.import(structuredClone(input))
    ]);

    expect(results.filter(({ status }) => status === 'fulfilled')).toHaveLength(
      1
    );
    expect(results.filter(({ status }) => status === 'rejected')).toHaveLength(
      1
    );
    expect(await prisma.order.count({ where: { userId } })).toBe(2);
    expect(await prisma.tag.count({ where: { userId } })).toBe(1);
    expect(await prisma.symbolProfile.count({ where: { userId } })).toBe(1);
  });

  it('does not leave new NAVs on an existing fund when an activity fails', async () => {
    const input = options();
    const symbol = randomUUID();
    await prisma.symbolProfile.create({
      data: {
        symbol,
        userId,
        name: input.assetProfilesWithMarketDataDto[0].name,
        currency: 'USD',
        dataSource: DataSource.MANUAL
      }
    });
    await prisma.marketData.create({
      data: {
        dataSource: DataSource.MANUAL,
        symbol,
        date: new Date('2023-12-31T00:00:00Z'),
        marketPrice: 9
      }
    });
    jest
      .spyOn(activitiesService, 'createActivity')
      .mockRejectedValue(new Error('injected failure'));

    await expect(service.import(input)).rejects.toThrow('injected failure');
    expect(await prisma.marketData.findMany({ where: { symbol } })).toEqual([
      expect.objectContaining({ marketPrice: 9 })
    ]);
    expect(await prisma.tag.count({ where: { userId } })).toBe(0);
    expect(await prisma.order.count({ where: { userId } })).toBe(0);
  });

  (process.env.TEST_401K_LARGE_IMPORT === 'true' ? it : it.skip)(
    'imports 5,945 distinct activities in one transaction',
    async () => {
      const input = options();
      input.activitiesDto = Array.from({ length: 5945 }, (_, index) => ({
        ...input.activitiesDto[0],
        quantity: index + 1
      }));
      input.assetProfilesWithMarketDataDto[0].marketData = [
        { date: '2024-01-01', marketPrice: 10 }
      ];

      const imported = await service.import(input);
      expect(imported).toHaveLength(5945);
      expect(await prisma.order.count({ where: { userId } })).toBe(5945);
    },
    300000
  );
});
