import { ApiService } from '@ghostfolio/api/services/api/api.service';
import { BenchmarkService } from '@ghostfolio/api/services/benchmark/benchmark.service';
import { scopes } from '@ghostfolio/common/scopes';
import type {
  ImpersonationContext,
  RequestWithUser
} from '@ghostfolio/common/types';

import { DataSource } from '@prisma/client';

import { BenchmarksController } from './benchmarks.controller';
import { BenchmarksService } from './benchmarks.service';

describe('BenchmarksController', () => {
  it.each([
    {
      scopes: [scopes.portfolioReadValues],
      restricted: false,
      zen: false,
      allowed: true
    },
    { scopes: [], restricted: false, zen: false, allowed: false },
    {
      scopes: [scopes.portfolioReadValues],
      restricted: true,
      zen: false,
      allowed: false
    },
    {
      scopes: [scopes.portfolioReadValues],
      restricted: false,
      zen: true,
      allowed: false
    }
  ])(
    'limits benchmark monetary data according to scopes and view settings',
    async ({ scopes: userScopes, restricted, zen, allowed }) => {
      const getMarketDataForUser = jest
        .fn()
        .mockResolvedValue({ marketData: [] });
      const controller = new BenchmarksController(
        { buildFiltersFromQueryParams: () => [] } as unknown as ApiService,
        {} as BenchmarkService,
        { getMarketDataForUser } as unknown as BenchmarksService,
        {
          user: {
            settings: {
              settings: {
                isRestrictedView: restricted,
                viewMode: zen ? 'ZEN' : 'DEFAULT'
              }
            }
          }
        } as unknown as RequestWithUser
      );

      await controller.getBenchmarkMarketDataForUser(
        {
          scopes: userScopes,
          userId: 'user-id',
          userSettings: { baseCurrency: 'USD' }
        } as ImpersonationContext,
        DataSource.YAHOO,
        '2024-01-01',
        'SPY',
        { range: 'max' }
      );

      expect(getMarketDataForUser).toHaveBeenCalledWith(
        expect.objectContaining({ includeValues: allowed })
      );
    }
  );
});
