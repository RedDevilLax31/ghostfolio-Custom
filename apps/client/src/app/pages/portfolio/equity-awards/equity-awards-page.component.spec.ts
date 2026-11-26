import { EquityAwardsService } from '@ghostfolio/client/services/equity-awards.service';
import { ImpersonationStorageService } from '@ghostfolio/client/services/impersonation-storage.service';
import { TokenStorageService } from '@ghostfolio/client/services/token-storage.service';
import { UserService } from '@ghostfolio/client/services/user/user.service';
import { DataSource, EquityAwardType } from '@ghostfolio/prisma/enums';
import { DataService, PresentationModeService } from '@ghostfolio/ui/services';

import { formatDate } from '@angular/common';
import { TestBed } from '@angular/core/testing';
import '@angular/localize/init';
import { of } from 'rxjs';

import { EquityAwardsPageComponent } from './equity-awards-page.component';

jest.mock('@ghostfolio/client/services/user/user.service', () => ({
  UserService: class {}
}));
jest.mock('@ionic/angular/standalone', () => ({ IonIcon: class {} }));
jest.mock('ionicons', () => ({ addIcons: jest.fn() }));

describe('EquityAwardsPageComponent', () => {
  const save = jest.fn().mockReturnValue(of({}));
  const day = (offset: number) =>
    new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);

  beforeEach(() => {
    save.mockClear();
    TestBed.configureTestingModule({
      imports: [EquityAwardsPageComponent],
      providers: [
        {
          provide: EquityAwardsService,
          useValue: { list: () => of([]), save }
        },
        { provide: UserService, useValue: { get: () => of({ accounts: [] }) } },
        {
          provide: ImpersonationStorageService,
          useValue: { onChangeHasImpersonation: () => of(null) }
        },
        {
          provide: TokenStorageService,
          useValue: { getSwitchedUserId: () => null }
        },
        {
          provide: PresentationModeService,
          useValue: {
            isEnabled: () => false,
            allowMonetaryEditing: () => true
          }
        },
        { provide: DataService, useValue: {} }
      ]
    });
  });

  it('shows the earliest scheduled date from today onward, or an empty state', () => {
    const fixture = TestBed.createComponent(EquityAwardsPageComponent);
    fixture.detectChanges();
    fixture.componentInstance['awards'].set([
      {
        id: 'award',
        accountId: null,
        employer: 'Employer',
        type: EquityAwardType.RSU,
        grantDate: day(-10),
        quantity: 3,
        grantPrice: 1,
        strikePrice: null,
        expirationDate: null,
        comment: null,
        vesting: [
          { date: day(5), quantity: 1 },
          { date: day(-1), quantity: 1 },
          { date: day(0), quantity: 1 }
        ],
        adjustments: [],
        symbolProfile: {
          dataSource: DataSource.MANUAL,
          symbol: 'TEST',
          name: 'Test',
          currency: 'USD'
        },
        remaining: 3,
        expired: false,
        marketPrice: null,
        priceDate: null,
        priceSource: 'UNAVAILABLE',
        value: null
      }
    ]);
    fixture.detectChanges();

    expect(fixture.nativeElement.textContent).toContain(
      `Next scheduled vesting: ${formatDate(day(0), 'mediumDate', 'en-US', 'UTC')}`
    );
    const award = fixture.componentInstance['awards']()[0];
    fixture.componentInstance['awards'].set([
      {
        ...award,
        vesting: [
          { date: day(5), quantity: 1 },
          { date: day(2), quantity: 1 },
          { date: day(-1), quantity: 1 }
        ]
      }
    ]);
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain(
      `Next scheduled vesting: ${formatDate(day(2), 'mediumDate', 'en-US', 'UTC')}`
    );
    fixture.componentInstance['awards'].set([
      { ...award, vesting: [{ date: day(-1), quantity: 1 }] }
    ]);
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain(
      'No upcoming scheduled vesting dates.'
    );
  });

  it('shows field-specific errors and accepts corrected option details and rows', () => {
    const fixture = TestBed.createComponent(EquityAwardsPageComponent);
    fixture.detectChanges();
    const component = fixture.componentInstance;
    component['edit']();
    component['form'].controls.type.setValue(EquityAwardType.OPTION);
    component['form'].controls.employer.setValue('   ');
    component['form'].controls.grantPrice.setValue(-1);
    component['addVesting']();
    component['addAdjustment']();
    fixture.detectChanges();

    component['submit']();
    fixture.detectChanges();
    const text = fixture.nativeElement.textContent as string;
    expect(text).toContain('Enter an employer');
    expect(text).toContain('Select a stock from the search results.');
    expect(text).toContain('Enter a grant date.');
    expect(text).toContain('Enter a quantity of at least 0.00000001.');
    expect(text).toContain('Enter a nonnegative grant price.');
    expect(text).toContain('Enter a nonnegative strike price.');
    expect(text).toContain('Enter an expiration date.');
    expect(text).toContain('Enter a vesting date.');
    expect(text).toContain('Enter an adjustment date.');
    expect(save).not.toHaveBeenCalled();

    component['form'].patchValue({
      employer: 'Employer',
      symbol: {
        dataSource: DataSource.MANUAL,
        symbol: 'TEST',
        currency: 'USD',
        dataProviderInfo: { isPremium: false }
      },
      grantDate: day(-1),
      quantity: 3,
      grantPrice: 0,
      strikePrice: 0,
      expirationDate: day(10)
    });
    component['vesting'].at(0).patchValue({ date: day(0), quantity: 1 });
    component['adjustments'].at(0).patchValue({ date: day(0), quantity: 1 });
    component['submit']();
    fixture.detectChanges();
    expect(save).toHaveBeenCalledTimes(1);
    expect(save.mock.calls[0][0]).toMatchObject({
      strikePrice: 0,
      vesting: [{ date: day(0), quantity: 1 }],
      adjustments: [{ date: day(0), quantity: 1 }]
    });
  });

  it('requires a selected stock but ignores option-only fields for an RSU', () => {
    const fixture = TestBed.createComponent(EquityAwardsPageComponent);
    fixture.detectChanges();
    const component = fixture.componentInstance;
    component['edit']();
    component['form'].patchValue({
      employer: 'Employer',
      symbol: {
        dataSource: null,
        symbol: 'TEST',
        currency: 'USD',
        dataProviderInfo: { isPremium: false }
      },
      grantDate: day(-1),
      quantity: 1,
      type: EquityAwardType.OPTION,
      strikePrice: -1
    });
    component['form'].controls.type.setValue(EquityAwardType.RSU);
    fixture.detectChanges();
    component['submit']();
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain(
      'Select a stock from the search results.'
    );
    expect(save).not.toHaveBeenCalled();

    const symbol = component['form'].controls.symbol.value;
    if (!symbol) {
      throw new Error('Expected symbol');
    }
    symbol.dataSource = DataSource.MANUAL;
    component['submit']();
    expect(save).toHaveBeenCalledWith(
      expect.objectContaining({ type: EquityAwardType.RSU, strikePrice: null }),
      undefined
    );
  });
});
