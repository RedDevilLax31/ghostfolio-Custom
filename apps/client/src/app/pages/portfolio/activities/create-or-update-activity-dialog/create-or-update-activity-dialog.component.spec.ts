import { ImpersonationStorageService } from '@ghostfolio/client/services/impersonation-storage.service';
import { UserService } from '@ghostfolio/client/services/user/user.service';
import { TAG_ID_DIVIDEND_REINVESTMENT } from '@ghostfolio/common/config';
import { DataService } from '@ghostfolio/ui/services';

import { HttpErrorResponse } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { FormBuilder } from '@angular/forms';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import 'reflect-metadata';
import { of, throwError } from 'rxjs';

import { GfCreateOrUpdateActivityDialogComponent } from './create-or-update-activity-dialog.component';

jest.mock('@ionic/angular/standalone', () => ({ IonIcon: class {} }));
jest.mock('ionicons', () => ({ addIcons: jest.fn() }));
jest.mock('@ghostfolio/client/services/user/user.service', () => ({
  UserService: class {}
}));

describe('reinvestment buy form', () => {
  it.each([0, null])(
    'preserves a %s personal contribution when editing an activity',
    async (personalContribution) => {
      const close = jest.fn();
      TestBed.configureTestingModule({
        imports: [GfCreateOrUpdateActivityDialogComponent],
        providers: [
          {
            provide: MAT_DIALOG_DATA,
            useValue: { activity: { id: 'buy-id' } }
          },
          { provide: MatDialogRef, useValue: { close } },
          { provide: DataService, useValue: {} },
          { provide: UserService, useValue: {} },
          { provide: ImpersonationStorageService, useValue: {} }
        ]
      }).overrideComponent(GfCreateOrUpdateActivityDialogComponent, {
        set: { imports: [], template: '' }
      });

      const component = TestBed.createComponent(
        GfCreateOrUpdateActivityDialogComponent
      ).componentInstance;
      component['mode'] = 'update';
      component['activityForm'] = TestBed.inject(FormBuilder).group({
        accountId: ['account-id'],
        assetClass: [null],
        assetSubClass: [null],
        comment: [null],
        currency: ['USD'],
        currencyOfUnitPrice: ['USD'],
        dataSource: ['YAHOO'],
        date: ['2024-01-02T00:00:00.000Z'],
        fee: [0],
        name: ['Apple'],
        personalContribution: [personalContribution],
        quantity: [2],
        searchSymbol: [{ symbol: 'AAPL' }],
        tags: [[]],
        type: ['BUY'],
        unitPrice: [50]
      });

      await component['onSubmit']();
      expect(close).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'buy-id', personalContribution })
      );
    }
  );

  it('keeps the dividend account and displays the reinvestment tag as read-only', () => {
    TestBed.configureTestingModule({
      imports: [GfCreateOrUpdateActivityDialogComponent],
      providers: [
        {
          provide: MAT_DIALOG_DATA,
          useValue: {
            accounts: [{ id: 'only-account', currency: 'USD' }],
            activity: {
              accountId: null,
              assetProfile: {
                currency: 'USD',
                dataSource: 'YAHOO',
                name: 'Apple',
                symbol: 'AAPL'
              },
              date: new Date('2024-01-02T00:00:00.000Z'),
              fee: 0,
              id: null,
              personalContribution: 0,
              quantity: 2,
              tags: [
                {
                  id: TAG_ID_DIVIDEND_REINVESTMENT,
                  name: 'Dividend Reinvestment',
                  userId: null
                }
              ],
              type: 'BUY',
              unitPrice: 50
            },
            reinvestment: {
              dividendId: 'dividend-id',
              hasDividendReinvestment: false
            },
            user: {
              permissions: [],
              settings: { baseCurrency: 'USD' },
              tags: []
            }
          }
        },
        { provide: MatDialogRef, useValue: { close: jest.fn() } },
        {
          provide: DataService,
          useValue: {
            fetchInfo: () => ({ currencies: ['USD'] }),
            fetchPortfolioHoldings: () => of({ holdings: [] }),
            fetchSymbolItem: () => of({ marketPrice: 50 })
          }
        },
        { provide: UserService, useValue: {} },
        {
          provide: ImpersonationStorageService,
          useValue: { getId: () => null }
        }
      ]
    }).overrideComponent(GfCreateOrUpdateActivityDialogComponent, {
      set: { imports: [], template: '' }
    });

    const component = TestBed.createComponent(
      GfCreateOrUpdateActivityDialogComponent
    ).componentInstance;
    component.ngOnInit();
    expect(component['activityForm'].get('accountId')?.value).toBeNull();
    expect(component['activityForm'].get('type')?.disabled).toBe(true);
    expect(component['activityForm'].get('personalContribution')?.value).toBe(
      0
    );
    expect(component['activityForm'].get('tags')?.value).toEqual([]);
    expect(component['reinvestmentTags']).toEqual([
      expect.objectContaining({ id: TAG_ID_DIVIDEND_REINVESTMENT })
    ]);
    component['activityForm'].get('personalContribution')?.setValue(-1);
    component['activityForm'].get('type')?.setValue('SELL');
    expect(
      component['activityForm'].get('personalContribution')?.value
    ).toBeNull();
    expect(component['activityForm'].get('personalContribution')?.valid).toBe(
      true
    );
  });

  it('requires confirmation after a competing link and keeps the entered values', async () => {
    const postDividendReinvestment = jest
      .fn()
      .mockReturnValueOnce(
        throwError(
          () =>
            new HttpErrorResponse({
              error: {
                code: 'REINVESTMENT_ALREADY_LINKED',
                message: 'A linked reinvestment buy already exists'
              },
              status: 409
            })
        )
      )
      .mockReturnValueOnce(of({}));
    const close = jest.fn();
    TestBed.configureTestingModule({
      imports: [GfCreateOrUpdateActivityDialogComponent],
      providers: [
        {
          provide: MAT_DIALOG_DATA,
          useValue: {
            reinvestment: {
              dividendId: 'dividend-id',
              hasDividendReinvestment: false
            }
          }
        },
        { provide: MatDialogRef, useValue: { close } },
        { provide: DataService, useValue: { postDividendReinvestment } },
        { provide: UserService, useValue: {} },
        { provide: ImpersonationStorageService, useValue: {} }
      ]
    }).overrideComponent(GfCreateOrUpdateActivityDialogComponent, {
      set: { imports: [], template: '' }
    });
    const component = TestBed.createComponent(
      GfCreateOrUpdateActivityDialogComponent
    ).componentInstance;
    component['mode'] = 'create';
    component['activityForm'] = TestBed.inject(FormBuilder).group({
      accountId: ['account-id'],
      allowUnlinked: [false],
      assetClass: [null],
      assetSubClass: [null],
      comment: [null],
      currency: ['USD'],
      currencyOfUnitPrice: ['USD'],
      dataSource: ['YAHOO'],
      date: ['2024-01-02T00:00:00.000Z'],
      fee: [0],
      name: ['Apple'],
      personalContribution: [0],
      quantity: [2],
      searchSymbol: [{ symbol: 'AAPL' }],
      tags: [[{ id: TAG_ID_DIVIDEND_REINVESTMENT }]],
      type: ['BUY'],
      unitPrice: [50],
      updateAccountBalance: [false]
    });

    const firstSubmit = component['onSubmit']();
    const duplicateSubmit = component['onSubmit']();
    await Promise.all([firstSubmit, duplicateSubmit]);
    expect(postDividendReinvestment).toHaveBeenCalledTimes(1);
    expect(component['reinvestmentAlreadyLinked']).toBe(true);
    expect(component['activityForm'].get('quantity')?.value).toBe(2);
    expect(close).not.toHaveBeenCalled();

    await component['onSubmit']();
    expect(postDividendReinvestment).toHaveBeenCalledTimes(1);
    component['activityForm'].get('allowUnlinked')?.setValue(true);
    await component['onSubmit']();
    expect(postDividendReinvestment).toHaveBeenLastCalledWith(
      'dividend-id',
      expect.objectContaining({
        personalContribution: 0,
        quantity: 2,
        type: 'BUY',
        unitPrice: 50
      }),
      true
    );
    expect(close).toHaveBeenCalledWith({ reinvestmentSaved: true });
  });
});
