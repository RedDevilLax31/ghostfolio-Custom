import { scopes } from '@ghostfolio/common/scopes';

import { GetPerformanceDto } from './get-performance.dto';
import { PortfolioController } from './portfolio.controller';

describe('portfolio personal contribution visibility', () => {
  const createController = ({
    basic = false,
    restricted = false,
    subscriptions = false,
    zen = false
  } = {}) => {
    const controller: PortfolioController = Object.create(
      PortfolioController.prototype
    );
    const getPerformance = jest.fn().mockResolvedValue({
      chart: [
        {
          date: '2020-01-01',
          personalContributionInBaseCurrency: 123,
          totalInvestment: 200,
          value: 300
        }
      ],
      personalContributionUnavailable: true,
      performance: { totalInvestment: 200, currentValueInBaseCurrency: 300 }
    });
    Reflect.set(controller, 'apiService', {
      buildFiltersFromQueryParams: () => []
    });
    Reflect.set(controller, 'configurationService', {
      get: () => subscriptions
    });
    Reflect.set(controller, 'portfolioService', { getPerformance });
    Reflect.set(controller, 'request', {
      user: {
        settings: {
          settings: {
            isRestrictedView: restricted,
            viewMode: zen ? 'ZEN' : 'DEFAULT'
          }
        },
        subscription: { type: basic ? 'Basic' : 'Premium' }
      }
    });
    return { controller, getPerformance };
  };

  it('only requests the series when value access is permitted', async () => {
    const { controller, getPerformance } = createController();
    const result = await controller.getPerformanceV2(
      {
        isActive: false,
        scopes: [scopes.portfolioRead, scopes.portfolioReadValues],
        userId: 'u',
        userSettings: {}
      },
      { ...new GetPerformanceDto(), includePersonalContributions: true }
    );
    expect(getPerformance).toHaveBeenCalledWith(
      expect.objectContaining({ includePersonalContributions: true })
    );
    expect(result.chart?.[0].personalContributionInBaseCurrency).toBe(123);
  });

  it.each([
    ['missing value scope', {}, [scopes.portfolioRead]],
    ['restricted view', { restricted: true }, [scopes.portfolioReadValues]],
    ['Zen view', { zen: true }, [scopes.portfolioReadValues]],
    [
      'basic subscription',
      { basic: true, subscriptions: true },
      [scopes.portfolioReadValues]
    ]
  ])(
    'does not expose contributions with %s',
    async (_label, options, userScopes) => {
      const { controller, getPerformance } = createController(options);
      const result = await controller.getPerformanceV2(
        { isActive: false, scopes: userScopes, userId: 'u', userSettings: {} },
        { ...new GetPerformanceDto(), includePersonalContributions: true }
      );
      expect(getPerformance).toHaveBeenCalledWith(
        expect.objectContaining({ includePersonalContributions: false })
      );
      expect(result.chart?.[0].personalContributionInBaseCurrency).toBeFalsy();
      expect(result.personalContributionUnavailable).toBeUndefined();
    }
  );
});
