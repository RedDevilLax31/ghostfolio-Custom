import { EquityAwardDto } from '@ghostfolio/common/dtos';
import { SubscriptionType } from '@ghostfolio/common/enums';

import { BadRequestException } from '@nestjs/common';
import {
  DataSource,
  EquityAwardAdjustmentType,
  EquityAwardType
} from '@prisma/client';

import { EquityAwardsService } from './equity-awards.service';

describe('EquityAwardsService', () => {
  const grant: EquityAwardDto = {
    employer: 'Example',
    type: EquityAwardType.RSU,
    dataSource: DataSource.YAHOO,
    symbol: 'ABC',
    grantDate: '2020-01-01',
    quantity: 100,
    grantPrice: 10,
    vesting: [{ date: '2021-01-01', quantity: 50 }],
    adjustments: []
  };
  let prisma: {
    equityAward: { findMany: jest.Mock };
    equityAwardBackupPrice: { findFirst: jest.Mock };
    marketData: { findMany: jest.Mock };
    symbolProfile: { findFirst: jest.Mock; findUnique: jest.Mock };
  };
  let quotes: jest.Mock;
  let latest: jest.Mock;
  let historicalRange: jest.Mock;
  let isPremiumRequired: jest.Mock;
  let service: EquityAwardsService;

  beforeEach(() => {
    prisma = {
      equityAward: { findMany: jest.fn().mockResolvedValue([]) },
      equityAwardBackupPrice: { findFirst: jest.fn().mockResolvedValue(null) },
      marketData: { findMany: jest.fn().mockResolvedValue([]) },
      symbolProfile: { findFirst: jest.fn(), findUnique: jest.fn() }
    };
    quotes = jest.fn().mockResolvedValue({});
    latest = jest.fn().mockResolvedValue(null);
    historicalRange = jest.fn().mockResolvedValue([]);
    isPremiumRequired = jest.fn().mockReturnValue(false);
    service = new EquityAwardsService(
      prisma as never,
      {
        getQuotes: quotes,
        getDataSources: jest.fn().mockResolvedValue(Object.values(DataSource)),
        isPremiumRequired
      } as never,
      { getLatest: latest, getRange: historicalRange } as never,
      {} as never
    );
  });

  it('accepts a partial vesting schedule but rejects overallocated quantities', () => {
    expect(() => service.validate(grant)).not.toThrow();
    expect(() =>
      service.validate({
        ...grant,
        vesting: [{ date: '2021-01-01', quantity: 101 }]
      })
    ).toThrow(BadRequestException);
    expect(() =>
      service.validate({
        ...grant,
        adjustments: [
          {
            date: '2021-01-01',
            quantity: 60,
            type: EquityAwardAdjustmentType.DELIVERED
          },
          {
            date: '2022-01-01',
            quantity: 41,
            type: EquityAwardAdjustmentType.FORFEITED
          }
        ]
      })
    ).toThrow(BadRequestException);
  });

  it('requires option details and rejects the wrong adjustment type', () => {
    expect(() =>
      service.validate({ ...grant, type: EquityAwardType.OPTION })
    ).toThrow(BadRequestException);
    expect(() =>
      service.validate({
        ...grant,
        adjustments: [
          {
            date: '2021-01-01',
            quantity: 1,
            type: EquityAwardAdjustmentType.EXERCISED
          }
        ]
      })
    ).toThrow(BadRequestException);
  });

  it('rejects option exercise after expiration', () => {
    expect(() =>
      service.validate({
        ...grant,
        type: EquityAwardType.OPTION,
        strikePrice: 1,
        expirationDate: '2022-01-01',
        adjustments: [
          {
            date: '2022-01-02',
            quantity: 1,
            type: EquityAwardAdjustmentType.EXERCISED
          }
        ]
      })
    ).toThrow(BadRequestException);
  });

  it("rejects nonexistent or another user's manual asset profile", async () => {
    const manualGrant = { ...grant, dataSource: DataSource.MANUAL };
    prisma.symbolProfile.findUnique.mockResolvedValueOnce(null);
    await expect(service.save('owner', manualGrant, undefined)).rejects.toThrow(
      BadRequestException
    );
    prisma.symbolProfile.findUnique.mockResolvedValueOnce({
      dataSource: DataSource.MANUAL,
      userId: 'other'
    });
    await expect(service.save('owner', manualGrant, undefined)).rejects.toThrow(
      BadRequestException
    );
  });

  it('blocks new premium symbols but allows an existing owned symbol without fetching quotes', async () => {
    const subscription = { type: SubscriptionType.Basic } as never;
    isPremiumRequired.mockReturnValue(true);
    prisma.symbolProfile.findFirst.mockResolvedValueOnce(null);
    await expect(
      service.validateProviderAccess('owner', grant, subscription)
    ).rejects.toThrow(BadRequestException);
    prisma.symbolProfile.findFirst.mockResolvedValueOnce({ id: 'profile' });
    await expect(
      service.validateProviderAccess('owner', grant, subscription)
    ).resolves.toBe(true);
    expect(prisma.symbolProfile.findFirst).toHaveBeenLastCalledWith({
      where: {
        dataSource: grant.dataSource,
        symbol: grant.symbol,
        OR: [
          { activities: { some: { userId: 'owner' } } },
          { equityAwards: { some: { userId: 'owner' } } }
        ]
      }
    });
    prisma.equityAward.findMany.mockResolvedValue([
      {
        ...grant,
        id: 'award',
        grantDate: new Date(grant.grantDate),
        symbolProfile: { dataSource: grant.dataSource, symbol: grant.symbol },
        adjustments: []
      }
    ]);
    await service.list('owner', subscription);
    expect(quotes).not.toHaveBeenCalled();
    expect(isPremiumRequired).toHaveBeenCalledWith({
      dataSource: DataSource.YAHOO,
      subscription
    });
  });

  it('uses private restored prices when shared history is absent', async () => {
    prisma.equityAward.findMany.mockResolvedValue([
      {
        ...grant,
        id: 'award',
        grantDate: new Date('2024-01-01'),
        symbolProfile: {
          dataSource: DataSource.YAHOO,
          symbol: 'ABC',
          currency: 'USD'
        },
        adjustments: [],
        backupPrices: [
          {
            date: new Date('2024-01-01'),
            marketPrice: 2,
            isCarriedForward: false
          },
          {
            date: new Date('2024-01-02'),
            marketPrice: 3,
            isCarriedForward: false
          }
        ]
      }
    ]);
    prisma.equityAwardBackupPrice.findFirst.mockResolvedValue({
      date: new Date('2024-01-02'),
      marketPrice: 3
    });
    const [current] = await service.list('owner', undefined);
    expect(current).toMatchObject({ marketPrice: 3, value: 300 });
    const [history] = await service.history(
      'owner',
      '2024-01-02',
      '2024-01-02'
    );
    expect(history.points).toEqual([
      { date: '2024-01-02', value: 300, change: 100, changePercent: 0.5 }
    ]);
    expect(prisma.equityAwardBackupPrice.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ awardId: 'award' })
      })
    );
    historicalRange.mockResolvedValue([
      {
        dataSource: DataSource.YAHOO,
        symbol: 'ABC',
        date: new Date('2024-01-02'),
        marketPrice: 4
      }
    ]);
    const [withSharedPrice] = await service.history(
      'owner',
      '2024-01-02',
      '2024-01-02'
    );
    expect(withSharedPrice.points[0].value).toBe(400);
  });

  it('values remaining awards using a dated historical fallback without treating zero as missing', async () => {
    prisma.equityAward.findMany.mockResolvedValue([
      {
        ...grant,
        grantDate: new Date(grant.grantDate),
        symbolProfile: {
          dataSource: DataSource.YAHOO,
          symbol: 'ABC',
          currency: 'USD'
        },
        adjustments: [
          { date: new Date('2021-01-01'), quantity: 20 },
          { date: new Date('2999-01-01'), quantity: 10 }
        ]
      }
    ]);
    latest.mockResolvedValue({ marketPrice: 0, date: new Date('2024-01-01') });

    const [award] = await service.list('owner', undefined);
    expect(prisma.equityAward.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { userId: 'owner' } })
    );
    expect(award).toEqual(
      expect.objectContaining({
        remaining: 80,
        marketPrice: 0,
        priceSource: 'HISTORICAL',
        value: 0
      })
    );
  });

  it('does not treat a manual provider fallback as a current quote', async () => {
    prisma.equityAward.findMany.mockResolvedValue([
      {
        ...grant,
        grantDate: new Date(grant.grantDate),
        symbolProfile: {
          dataSource: DataSource.MANUAL,
          symbol: 'ABC',
          currency: 'USD'
        },
        adjustments: []
      }
    ]);
    const [award] = await service.list('owner', undefined);
    expect(quotes).not.toHaveBeenCalled();
    expect(award).toMatchObject({
      marketPrice: null,
      value: null,
      priceSource: 'UNAVAILABLE'
    });
  });

  it('returns zero exercisable value for an expired option', async () => {
    prisma.equityAward.findMany.mockResolvedValue([
      {
        ...grant,
        type: EquityAwardType.OPTION,
        grantDate: new Date(grant.grantDate),
        expirationDate: new Date('2021-01-01'),
        strikePrice: 5,
        symbolProfile: {
          dataSource: DataSource.YAHOO,
          symbol: 'ABC',
          currency: 'USD'
        },
        adjustments: []
      }
    ]);
    const [award] = await service.list('owner', undefined);
    expect(award.expired).toBe(true);
    expect(award.value).toBe(0);
  });

  it('does not value an award before its grant date', async () => {
    prisma.equityAward.findMany.mockResolvedValue([
      {
        ...grant,
        grantDate: new Date('2999-01-01'),
        symbolProfile: {
          dataSource: DataSource.YAHOO,
          symbol: 'ABC',
          currency: 'USD'
        },
        adjustments: []
      }
    ]);
    const [award] = await service.list('owner', undefined);
    expect(award).toMatchObject({ remaining: 0, value: 0 });
  });

  it('uses dated adjustments and real prices for historical value and change', async () => {
    prisma.equityAward.findMany.mockResolvedValue([
      {
        ...grant,
        id: 'award',
        backupPrices: [],
        grantDate: new Date('2024-01-01'),
        symbolProfile: {
          dataSource: DataSource.YAHOO,
          symbol: 'ABC',
          currency: 'USD'
        },
        adjustments: [{ date: new Date('2024-01-02'), quantity: 40 }]
      }
    ]);
    prisma.marketData.findMany.mockResolvedValue([
      {
        dataSource: DataSource.YAHOO,
        symbol: 'ABC',
        date: new Date('2024-01-01'),
        marketPrice: 2
      }
    ]);
    historicalRange.mockResolvedValue([
      {
        dataSource: DataSource.YAHOO,
        symbol: 'ABC',
        date: new Date('2024-01-02'),
        marketPrice: 3
      },
      {
        dataSource: DataSource.YAHOO,
        symbol: 'ABC',
        date: new Date('2024-01-04'),
        marketPrice: 0
      }
    ]);

    const [award] = await service.history('owner', '2024-01-02', '2024-01-04');
    expect(award.points).toEqual([
      { date: '2024-01-02', value: 180, change: 60, changePercent: 0.5 },
      { date: '2024-01-03', value: null, change: null, changePercent: null },
      { date: '2024-01-04', value: 0, change: -120, changePercent: -1 }
    ]);
  });

  it('does not fabricate a baseline or a percentage for a zero baseline', async () => {
    prisma.equityAward.findMany.mockResolvedValue([
      {
        ...grant,
        id: 'award',
        backupPrices: [],
        grantDate: new Date('2024-01-01'),
        symbolProfile: {
          dataSource: DataSource.YAHOO,
          symbol: 'ABC',
          currency: 'USD'
        },
        adjustments: []
      }
    ]);
    historicalRange.mockResolvedValue([
      {
        dataSource: DataSource.YAHOO,
        symbol: 'ABC',
        date: new Date('2024-01-02'),
        marketPrice: 3
      }
    ]);
    prisma.marketData.findMany.mockResolvedValue([
      {
        dataSource: DataSource.YAHOO,
        symbol: 'ABC',
        date: new Date('2024-01-01'),
        marketPrice: 0
      }
    ]);
    const [zeroBaseline] = await service.history(
      'owner',
      '2024-01-02',
      '2024-01-02'
    );
    expect(zeroBaseline.points[0]).toMatchObject({
      value: 300,
      change: 300,
      changePercent: null
    });

    prisma.marketData.findMany.mockResolvedValue([]);
    const [missingBaseline] = await service.history(
      'owner',
      '2024-01-02',
      '2024-01-02'
    );
    expect(missingBaseline.points[0]).toMatchObject({
      value: 300,
      change: null,
      changePercent: null
    });
    await expect(
      service.history('owner', '2024-02-30', '2024-03-01')
    ).rejects.toThrow(BadRequestException);
  });

  it('uses option intrinsic value and sets it to zero after expiration', async () => {
    prisma.equityAward.findMany.mockResolvedValue([
      {
        ...grant,
        id: 'option',
        backupPrices: [],
        type: EquityAwardType.OPTION,
        strikePrice: 5,
        expirationDate: new Date('2024-01-03'),
        grantDate: new Date('2024-01-01'),
        symbolProfile: {
          dataSource: DataSource.YAHOO,
          symbol: 'ABC',
          currency: 'USD'
        },
        adjustments: [{ date: new Date('2024-01-02'), quantity: 20 }]
      }
    ]);
    prisma.marketData.findMany.mockResolvedValue([
      {
        dataSource: DataSource.YAHOO,
        symbol: 'ABC',
        date: new Date('2024-01-01'),
        marketPrice: 4
      }
    ]);
    historicalRange.mockResolvedValue([
      {
        dataSource: DataSource.YAHOO,
        symbol: 'ABC',
        date: new Date('2024-01-03'),
        marketPrice: 8
      }
    ]);

    const [option] = await service.history('owner', '2024-01-03', '2024-01-04');
    expect(option.points).toEqual([
      { date: '2024-01-03', value: 240, change: 240, changePercent: null },
      { date: '2024-01-04', value: 0, change: 0, changePercent: null }
    ]);
  });
});
