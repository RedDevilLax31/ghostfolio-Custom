import { AccountService } from '@ghostfolio/api/services/account/account.service';
import { ActivitiesService } from '@ghostfolio/api/services/activities/activities.service';
import { TagService } from '@ghostfolio/api/services/tag/tag.service';

import { ExportService } from './export.service';

describe('ExportService', () => {
  it('exports public award history and preserves private restored prices', async () => {
    const award = {
      backupId: '4a42a6c4-3c3b-4aba-8bbb-96a483dce66c',
      employer: 'Example',
      type: 'RSU',
      grantDate: new Date('2024-01-01'),
      quantity: 10,
      grantPrice: 1,
      symbolProfile: {
        id: 'public-profile',
        userId: null,
        dataSource: 'YAHOO',
        symbol: 'ABC',
        currency: 'USD'
      },
      vesting: [],
      adjustments: [],
      backupPrices: [
        {
          date: new Date('2024-01-01'),
          marketPrice: 1,
          isCarriedForward: false
        }
      ]
    };
    const service = new ExportService(
      { accounts: jest.fn().mockResolvedValue([]) } as never,
      {
        getActivities: jest.fn().mockResolvedValue({ activities: [] })
      } as never,
      {
        marketDataItems: jest.fn().mockResolvedValue([
          {
            date: new Date('2024-01-02'),
            marketPrice: 2,
            isCarriedForward: false
          }
        ])
      } as never,
      { getTagsForUser: jest.fn().mockResolvedValue([]) } as never,
      {
        equityAward: { findMany: jest.fn().mockResolvedValue([award]) }
      } as never
    );
    const result = await service.export({
      includeEquityAwards: true,
      userId: 'user-id',
      userSettings: { baseCurrency: 'USD' }
    });
    expect(result.equityAwards![0].marketData).toEqual([
      {
        date: '2024-01-01T00:00:00.000Z',
        marketPrice: 1,
        isCarriedForward: false
      },
      {
        date: '2024-01-02T00:00:00.000Z',
        marketPrice: 2,
        isCarriedForward: false
      }
    ]);
    expect(result.assetProfiles).toEqual([]);
  });

  it('exports award-only backups with their custom asset price history', async () => {
    const award = {
      backupId: '4a42a6c4-3c3b-4aba-8bbb-96a483dce66c',
      accountId: null,
      employer: 'Example',
      type: 'RSU',
      grantDate: new Date('2024-01-01'),
      quantity: 10,
      grantPrice: 1,
      strikePrice: null,
      expirationDate: null,
      comment: null,
      symbolProfile: {
        id: 'profile',
        userId: 'user-id',
        dataSource: 'MANUAL',
        symbol: 'custom-symbol',
        currency: 'USD'
      },
      backupPrices: [],
      vesting: [{ date: new Date('2025-01-01'), quantity: 5 }],
      adjustments: [
        { date: new Date('2025-01-02'), quantity: 2, type: 'DELIVERED' }
      ]
    };
    const findMany = jest.fn().mockResolvedValue([award]);
    const service = new ExportService(
      { accounts: jest.fn().mockResolvedValue([]) } as never,
      {
        getActivities: jest.fn().mockResolvedValue({ activities: [] })
      } as never,
      {
        marketDataItems: jest.fn().mockResolvedValue([
          {
            date: new Date('2024-01-01'),
            marketPrice: 1,
            isCarriedForward: true
          }
        ])
      } as never,
      { getTagsForUser: jest.fn().mockResolvedValue([]) } as never,
      {
        equityAward: { findMany },
        plan401kFund: { findMany: jest.fn().mockResolvedValue([]) }
      } as never
    );
    const options = {
      includeEquityAwards: true,
      userId: 'user-id',
      userSettings: { baseCurrency: 'USD' }
    };
    const result = await service.export(options);
    expect(result.equityAwards).toMatchObject([
      {
        backupId: award.backupId,
        vesting: [{ date: '2025-01-01T00:00:00.000Z', quantity: 5 }],
        adjustments: [
          { date: '2025-01-02T00:00:00.000Z', quantity: 2, type: 'DELIVERED' }
        ]
      }
    ]);
    expect(result.assetProfiles[0].marketData).toEqual([
      {
        date: '2024-01-01T00:00:00.000Z',
        marketPrice: 1,
        isCarriedForward: true
      }
    ]);
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { userId: 'user-id' } })
    );
    findMany.mockClear();
    const filtered = await service.export({ ...options, draftsOnly: true });
    expect(filtered.equityAwards).toBeUndefined();
    expect(findMany).not.toHaveBeenCalled();
  });

  it('exports only matching activity accounts when draftsOnly is enabled', async () => {
    const getActivities = jest.fn().mockResolvedValue({
      activities: [
        {
          accountId: 'draft-account',
          assetProfile: { currency: 'USD', dataSource: 'YAHOO', symbol: 'ABC' },
          date: new Date('2026-01-01'),
          id: 'draft-activity',
          personalContribution: 0,
          tags: []
        }
      ]
    });
    const service = new ExportService(
      {
        accounts: jest.fn().mockResolvedValue([
          { id: 'draft-account', balances: [], tags: [] },
          { id: 'other-account', balances: [], tags: [] }
        ])
      } as unknown as AccountService,
      { getActivities } as unknown as ActivitiesService,
      null!,
      {
        getTagsForUser: jest.fn().mockResolvedValue([])
      } as unknown as TagService,
      null!
    );

    const result = await service.export({
      draftsOnly: true,
      userId: 'user-id',
      userSettings: { baseCurrency: 'USD' }
    });

    expect(getActivities).toHaveBeenCalledWith(
      expect.objectContaining({ draftsOnly: true, userId: 'user-id' })
    );
    expect(result.activities.map(({ id }) => id)).toEqual(['draft-activity']);
    expect(result.activities[0].personalContribution).toBe(0);
    expect(result.accounts.map(({ id }) => id)).toEqual(['draft-account']);
  });
});
