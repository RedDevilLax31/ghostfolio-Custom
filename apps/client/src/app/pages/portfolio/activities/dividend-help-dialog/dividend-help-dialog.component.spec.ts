import { DividendReinvestmentReviewResponse } from '@ghostfolio/common/interfaces';
import { DataService } from '@ghostfolio/ui/services';

import { TestBed } from '@angular/core/testing';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { of } from 'rxjs';

import { GfDividendHelpDialogComponent } from './dividend-help-dialog.component';

jest.mock('@ionic/angular/standalone', () => ({ IonIcon: class {} }));
jest.mock('ionicons', () => ({ addIcons: jest.fn() }));

describe('GfDividendHelpDialogComponent', () => {
  const review: DividendReinvestmentReviewResponse = {
    activities: [
      {
        accountName: 'Brokerage',
        currency: 'USD',
        dataSource: 'YAHOO',
        date: '2024-01-02T00:00:00.000Z',
        id: 'eligible-dividend',
        matchingBuys: [],
        name: 'Apple Inc.',
        payout: 100,
        priceDate: '2024-01-01T00:00:00.000Z',
        priceEstimate: 50,
        quantityEstimate: 2,
        status: 'ELIGIBLE',
        symbol: 'AAPL'
      },
      {
        accountName: 'Brokerage',
        currency: 'USD',
        dataSource: 'YAHOO',
        date: '2024-01-03T00:00:00.000Z',
        id: 'ambiguous-dividend',
        matchingBuys: [
          {
            accountName: 'Brokerage',
            currency: 'USD',
            date: '2024-01-03T00:00:00.000Z',
            fee: 0,
            id: 'candidate-buy',
            quantity: 2,
            unitPrice: 50
          }
        ],
        name: 'Apple Inc.',
        payout: 100,
        status: 'AMBIGUOUS',
        symbol: 'AAPL'
      },
      {
        accountName: 'Brokerage',
        currency: 'USD',
        dataSource: 'YAHOO',
        date: '2024-01-04T00:00:00.000Z',
        id: 'linked-dividend',
        matchingBuys: [],
        name: 'Apple Inc.',
        payout: 100,
        status: 'LINKED',
        symbol: 'AAPL'
      }
    ]
  };
  const reviewDividendReinvestments = jest.fn();

  beforeEach(() => {
    jest.clearAllMocks();
    reviewDividendReinvestments.mockReturnValue(of(review));
    TestBed.configureTestingModule({
      imports: [GfDividendHelpDialogComponent],
      providers: [
        {
          provide: MAT_DIALOG_DATA,
          useValue: {
            deviceType: 'desktop',
            draftsOnly: false,
            filters: []
          }
        },
        {
          provide: MatDialogRef,
          useValue: { close: jest.fn() }
        },
        {
          provide: DataService,
          useValue: {
            createDividendReinvestments: jest.fn(),
            linkDividendReinvestments: jest.fn(),
            reviewDividendReinvestments
          }
        }
      ]
    }).overrideComponent(GfDividendHelpDialogComponent, {
      set: { template: '' }
    });
  });

  it('selects only eligible dividends by default and supports manual ambiguous choices', () => {
    const component = TestBed.createComponent(
      GfDividendHelpDialogComponent
    ).componentInstance;

    expect([...component['selectedDividendIds']]).toEqual([
      'eligible-dividend'
    ]);
    expect(component['areAllEligibleSelected']).toBe(true);

    component['onSelectBuy']('ambiguous-dividend', 'candidate-buy');
    expect(component['selectedBuyByDividendId'].get('ambiguous-dividend')).toBe(
      'candidate-buy'
    );
    expect(component['selectedCount']).toBe(2);

    component['onSelectAll'](false);
    expect([...component['selectedDividendIds']]).toEqual([]);
    expect(component['selectedCount']).toBe(1);
  });
});
