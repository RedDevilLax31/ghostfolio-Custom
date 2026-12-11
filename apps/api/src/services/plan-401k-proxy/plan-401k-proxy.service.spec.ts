import { Plan401kProxyService } from './plan-401k-proxy.service';

describe('Plan401kProxyService', () => {
  it('updates estimates without overwriting actual NAVs and invalidates caches', async () => {
    const fund = {
      symbolProfileId: 'fund-id',
      symbolProfile: { symbol: 'GF_401K_FUND', userId: 'owner' },
      proxySymbol: 'IWV',
      priorProxySymbol: null,
      proxyEffectiveDate: null,
      observations: [
        { date: new Date('2024-01-01T00:00:00Z'), marketPrice: 10 }
      ],
      distributions: [],
      estimates: [{ date: new Date('2024-01-02T00:00:00Z'), marketPrice: 10.1 }]
    };
    const transaction = {
      plan401kFund: {
        findUniqueOrThrow: jest.fn().mockResolvedValue(fund),
        update: jest.fn()
      },
      plan401kEstimate: { deleteMany: jest.fn(), createMany: jest.fn() },
      marketData: {
        deleteMany: jest.fn(),
        findMany: jest.fn().mockResolvedValue([]),
        createMany: jest.fn()
      }
    };
    const prisma = {
      plan401kFund: {
        findMany: jest.fn().mockResolvedValue([fund]),
        update: jest.fn()
      },
      $transaction: (callback: (tx: typeof transaction) => unknown) =>
        callback(transaction)
    };
    const yahoo = {
      getPlan401kProxyHistory: jest.fn().mockResolvedValue({
        prices: [
          { date: '2024-01-01', price: 100 },
          { date: '2024-01-02', price: 110 }
        ],
        quote: {
          date: '2024-01-02',
          price: 110,
          quoteAt: new Date('2024-01-02T16:00:00Z')
        }
      })
    };
    const cache = {
      getQuoteKey: jest.fn().mockReturnValue('quote-key'),
      remove: jest.fn(),
      removePortfolioSnapshotsByUserId: jest.fn()
    };
    const service = new Plan401kProxyService(
      prisma as never,
      yahoo as never,
      cache as never
    );

    await service.refresh({ userId: 'owner' });

    expect(transaction.marketData.deleteMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          OR: [{ date: new Date('2024-01-02T00:00:00Z'), marketPrice: 10.1 }]
        })
      })
    );
    expect(transaction.marketData.createMany).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({
          date: new Date('2024-01-02T00:00:00Z'),
          marketPrice: expect.closeTo(11),
          symbol: 'GF_401K_FUND'
        })
      ]
    });
    expect(transaction.plan401kEstimate.createMany).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({
          kind: 'DIRECT',
          symbolProfileId: 'fund-id'
        })
      ]
    });
    expect(cache.remove).toHaveBeenCalledWith('quote-key');
    expect(cache.removePortfolioSnapshotsByUserId).toHaveBeenCalledWith({
      userId: 'owner'
    });
  });

  it('marks a fund stale when its proxy history is unavailable', async () => {
    const prisma = {
      plan401kFund: {
        findMany: jest.fn().mockResolvedValue([
          {
            symbolProfileId: 'fund-id',
            proxySymbol: 'IWV',
            priorProxySymbol: null
          }
        ]),
        update: jest.fn()
      }
    };
    const service = new Plan401kProxyService(
      prisma as never,
      {
        getPlan401kProxyHistory: jest
          .fn()
          .mockRejectedValue(new Error('offline'))
      } as never,
      {} as never
    );

    await service.refresh();
    expect(prisma.plan401kFund.update).toHaveBeenCalledWith({
      where: { symbolProfileId: 'fund-id' },
      data: { lastError: 'Proxy price history is unavailable' }
    });
  });

  it('updates current estimates when only the former proxy history is unavailable', async () => {
    const fund = {
      symbolProfileId: 'fund-id',
      symbolProfile: { symbol: 'GF_401K_FUND', userId: 'owner' },
      proxySymbol: 'IWB',
      priorProxySymbol: 'IVV',
      proxyEffectiveDate: new Date('2023-12-29T00:00:00Z'),
      observations: [
        { date: new Date('2024-01-01T00:00:00Z'), marketPrice: 10 }
      ],
      distributions: [],
      estimates: []
    };
    const transaction = {
      plan401kFund: {
        findUniqueOrThrow: jest.fn().mockResolvedValue(fund),
        update: jest.fn()
      },
      plan401kEstimate: { deleteMany: jest.fn(), createMany: jest.fn() },
      marketData: {
        deleteMany: jest.fn(),
        findMany: jest.fn().mockResolvedValue([]),
        createMany: jest.fn()
      }
    };
    const service = new Plan401kProxyService(
      {
        plan401kFund: { findMany: jest.fn().mockResolvedValue([fund]) },
        $transaction: (callback: (tx: typeof transaction) => unknown) =>
          callback(transaction)
      } as never,
      {
        getPlan401kProxyHistory: jest.fn((symbol: string) =>
          symbol === 'IVV'
            ? Promise.reject(new Error('former proxy offline'))
            : Promise.resolve({
                prices: [{ date: '2024-01-01', price: 100 }],
                quote: {
                  date: '2024-01-02',
                  price: 110,
                  quoteAt: new Date('2024-01-02T16:00:00Z')
                }
              })
        )
      } as never,
      {
        getQuoteKey: jest.fn(),
        remove: jest.fn(),
        removePortfolioSnapshotsByUserId: jest.fn()
      } as never
    );

    await service.refresh({ userId: 'owner' });
    expect(transaction.marketData.createMany).toHaveBeenCalledWith({
      data: [expect.objectContaining({ marketPrice: expect.closeTo(11) })]
    });
    expect(transaction.plan401kFund.update).toHaveBeenCalledWith({
      where: { symbolProfileId: 'fund-id' },
      data: { lastRefreshAt: expect.any(Date), lastError: null }
    });
  });

  it.each(['missing quote', 'missing anchor', 'older quote'])(
    'retains existing estimates on refresh with %s',
    async (problem) => {
      const previousQuote = new Date('2024-01-03T16:00:00Z');
      const fund = {
        symbolProfileId: 'fund-id',
        symbolProfile: { symbol: 'GF_401K_FUND', userId: 'owner' },
        proxySymbol: 'IWV',
        priorProxySymbol: null,
        proxyEffectiveDate: null,
        observations: [
          { date: new Date('2024-01-01T00:00:00Z'), marketPrice: 10 }
        ],
        distributions: [],
        estimates: [
          {
            date: new Date('2024-01-03T00:00:00Z'),
            marketPrice: 11,
            proxyQuoteAt: previousQuote
          }
        ]
      };
      const transaction = {
        plan401kFund: {
          findUniqueOrThrow: jest.fn().mockResolvedValue(fund),
          update: jest.fn()
        },
        plan401kEstimate: { deleteMany: jest.fn(), createMany: jest.fn() },
        marketData: {
          deleteMany: jest.fn(),
          findMany: jest.fn().mockResolvedValue([]),
          createMany: jest.fn()
        }
      };
      const prisma = {
        plan401kFund: {
          findMany: jest.fn().mockResolvedValue([fund]),
          update: jest.fn()
        },
        $transaction: (callback: (tx: typeof transaction) => unknown) =>
          callback(transaction)
      };
      const quoteDate = problem === 'older quote' ? '2024-01-02' : '2024-01-10';
      const yahoo = {
        getPlan401kProxyHistory: jest.fn().mockResolvedValue({
          prices:
            problem === 'missing anchor'
              ? [{ date: '2024-01-10', price: 110 }]
              : [{ date: '2024-01-01', price: 100 }],
          quote:
            problem === 'missing quote'
              ? undefined
              : {
                  date: quoteDate,
                  price: 110,
                  quoteAt: new Date(`${quoteDate}T16:00:00Z`)
                }
        })
      };
      const service = new Plan401kProxyService(
        prisma as never,
        yahoo as never,
        {
          getQuoteKey: jest.fn(),
          remove: jest.fn(),
          removePortfolioSnapshotsByUserId: jest.fn()
        } as never
      );

      await service.refresh({ userId: 'owner' });

      expect(transaction.marketData.deleteMany).not.toHaveBeenCalled();
      expect(transaction.plan401kEstimate.deleteMany).not.toHaveBeenCalled();
      expect(transaction.marketData.createMany).not.toHaveBeenCalled();
      expect(transaction.plan401kFund.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            lastError: 'No comparable current proxy movement is available'
          })
        })
      );
    }
  );

  it('updates only recalculable estimates and preserves unknown manual prices', async () => {
    const date = (day: number) => new Date(`2024-01-0${day}T00:00:00Z`);
    const fund = {
      symbolProfileId: 'fund-id',
      symbolProfile: { symbol: 'GF_401K_FUND', userId: 'owner' },
      proxySymbol: 'IWV',
      priorProxySymbol: null,
      proxyEffectiveDate: null,
      observations: [{ date: date(1), marketPrice: 10 }],
      distributions: [{ date: date(3) }],
      estimates: [
        { date: date(2), marketPrice: 9, proxyQuoteAt: null },
        { date: date(3), marketPrice: 9.5, proxyQuoteAt: null },
        { date: date(5), marketPrice: 12, proxyQuoteAt: null }
      ]
    };
    const transaction = {
      plan401kFund: {
        findUniqueOrThrow: jest.fn().mockResolvedValue(fund),
        update: jest.fn()
      },
      plan401kEstimate: { deleteMany: jest.fn(), createMany: jest.fn() },
      marketData: {
        deleteMany: jest.fn(),
        findMany: jest.fn().mockResolvedValue([
          { date: date(2), marketPrice: 9 },
          { date: date(3), marketPrice: 99 }
        ]),
        createMany: jest.fn()
      }
    };
    const prisma = {
      plan401kFund: { findMany: jest.fn().mockResolvedValue([fund]) },
      $transaction: (callback: (tx: typeof transaction) => unknown) =>
        callback(transaction)
    };
    const service = new Plan401kProxyService(
      prisma as never,
      {
        getPlan401kProxyHistory: jest.fn().mockResolvedValue({
          prices: [{ date: '2024-01-01', price: 100 }],
          quote: {
            date: '2024-01-04',
            price: 110,
            quoteAt: new Date('2024-01-04T16:00:00Z')
          }
        })
      } as never,
      {
        getQuoteKey: jest.fn(),
        remove: jest.fn(),
        removePortfolioSnapshotsByUserId: jest.fn()
      } as never
    );

    await service.refresh({ userId: 'owner' });

    expect(transaction.plan401kEstimate.deleteMany).toHaveBeenCalledWith({
      where: { symbolProfileId: 'fund-id', date: { in: [date(2)] } }
    });
    expect(transaction.marketData.createMany).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({ date: date(2) }),
        expect.objectContaining({
          date: date(4),
          marketPrice: expect.closeTo(11)
        })
      ]
    });
  });

  it('reports the provenance of the latest stored price', async () => {
    const now = new Date();
    const today = new Date(`${now.toISOString().slice(0, 10)}T00:00:00.000Z`);
    const yesterday = new Date(today.getTime() - 86400000);
    const prisma = {
      plan401kFund: {
        findMany: jest.fn().mockResolvedValue([
          {
            symbolProfile: { symbol: 'GF_401K_FUND' },
            proxySymbol: 'IWV',
            lastError: null,
            observations: [{ date: yesterday, marketPrice: 10 }],
            estimates: [
              {
                date: today,
                marketPrice: 11,
                kind: 'DIRECT',
                proxySymbol: 'IWV',
                proxyQuoteAt: now
              }
            ]
          }
        ])
      },
      $queryRaw: jest
        .fn()
        .mockResolvedValue([
          { symbol: 'GF_401K_FUND', date: today, marketPrice: 11 }
        ])
    };
    const service = new Plan401kProxyService(
      prisma as never,
      {} as never,
      {} as never
    );

    expect(
      (await service.getPriceStatuses('owner')).get('GF_401K_FUND')
    ).toEqual({
      kind: 'DIRECT',
      isEstimate: true,
      lastNavDate: yesterday.toISOString(),
      priceDate: today.toISOString(),
      proxyQuoteAt: now.toISOString(),
      proxySymbol: 'IWV'
    });

    prisma.plan401kFund.findMany.mockResolvedValueOnce([
      {
        symbolProfile: { symbol: 'GF_401K_FUND' },
        proxySymbol: 'IWV',
        lastError: 'Proxy price history is unavailable',
        observations: [{ date: yesterday, marketPrice: 10 }],
        estimates: []
      }
    ]);
    expect(
      (await service.getPriceStatuses('owner')).get('GF_401K_FUND')?.kind
    ).toBe('STALE');

    prisma.plan401kFund.findMany.mockResolvedValueOnce([
      {
        symbolProfile: { symbol: 'GF_401K_FUND' },
        proxySymbol: 'IWV',
        lastError: 'Proxy price history is unavailable',
        observations: [{ date: yesterday, marketPrice: 10 }],
        estimates: [
          {
            date: today,
            marketPrice: 11,
            kind: 'DIRECT',
            proxySymbol: 'IWV',
            proxyQuoteAt: now
          }
        ]
      }
    ]);
    expect(
      (await service.getPriceStatuses('owner')).get('GF_401K_FUND')
    ).toEqual(
      expect.objectContaining({
        kind: 'STALE',
        isEstimate: true,
        proxyQuoteAt: now.toISOString()
      })
    );

    prisma.plan401kFund.findMany.mockResolvedValueOnce([
      {
        symbolProfile: { symbol: 'GF_401K_FUND' },
        proxySymbol: 'IWV',
        lastError: 'Proxy price history is unavailable',
        observations: [{ date: today, marketPrice: 11 }],
        estimates: []
      }
    ]);
    expect(
      (await service.getPriceStatuses('owner')).get('GF_401K_FUND')
    ).toEqual(expect.objectContaining({ kind: 'ACTUAL', isEstimate: false }));
  });
});
