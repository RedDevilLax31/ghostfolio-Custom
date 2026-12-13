import { UserService } from '@ghostfolio/client/services/user/user.service';
import { TAG_ID_DIVIDEND_REINVESTMENT } from '@ghostfolio/common/config';
import { permissions } from '@ghostfolio/common/permissions';
import { scopes } from '@ghostfolio/common/scopes';
import { NotificationService } from '@ghostfolio/ui/notifications';
import { DataService, PresentationModeService } from '@ghostfolio/ui/services';

import { TestBed } from '@angular/core/testing';
import { MatDialog } from '@angular/material/dialog';
import { ActivatedRoute, Router, convertToParamMap } from '@angular/router';
import { DeviceDetectorService } from 'ngx-device-detector';
import 'reflect-metadata';
import { NEVER, of } from 'rxjs';

import { GfActivityDialogHostComponent } from './activity-dialog-host.component';

jest.mock('@ionic/angular/standalone', () => ({ IonIcon: class {} }));
jest.mock('ionicons', () => ({ addIcons: jest.fn() }));
jest.mock('@ghostfolio/client/services/user/user.service', () => ({
  UserService: class {}
}));

describe('reinvestment dialog host', () => {
  it.each([
    [{ hasDividendReinvestment: false, quantity: 2, unitPrice: 50 }, 2, 50],
    [{ hasDividendReinvestment: true }, undefined, null]
  ])(
    'prefills a buy from the dividend and estimate',
    (estimate, quantity, unitPrice) => {
      const date = new Date('2024-01-02T00:00:00.000Z');
      const dividend = {
        accountId: null,
        assetProfile: { currency: 'USD', dataSource: 'YAHOO', symbol: 'AAPL' },
        date,
        id: 'dividend-id',
        type: 'DIVIDEND'
      };
      const user = {
        accounts: [],
        permissions: [permissions.createActivity],
        scopes: [scopes.activityCreate],
        settings: { isRestrictedView: false }
      };
      const open = jest
        .fn()
        .mockReturnValue({ afterClosed: () => NEVER, close: jest.fn() });
      TestBed.configureTestingModule({
        imports: [GfActivityDialogHostComponent],
        providers: [
          {
            provide: ActivatedRoute,
            useValue: {
              paramMap: of(convertToParamMap({ activityId: 'dividend-id' })),
              snapshot: { data: { mode: 'reinvest' } }
            }
          },
          {
            provide: DataService,
            useValue: {
              fetchActivity: () => of(dividend),
              fetchDividendReinvestmentEstimate: () => of(estimate)
            }
          },
          { provide: UserService, useValue: { get: () => of(user) } },
          {
            provide: PresentationModeService,
            useValue: { allowMonetaryEditing: () => true }
          },
          {
            provide: DeviceDetectorService,
            useValue: { getDeviceInfo: () => ({ deviceType: 'desktop' }) }
          },
          { provide: MatDialog, useValue: { open } },
          { provide: NotificationService, useValue: { alert: jest.fn() } },
          { provide: Router, useValue: { navigate: jest.fn() } }
        ]
      });

      TestBed.createComponent(
        GfActivityDialogHostComponent
      ).componentInstance.ngOnInit();
      expect(open).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          data: expect.objectContaining({
            activity: expect.objectContaining({
              accountId: null,
              date,
              fee: 0,
              id: null,
              quantity,
              tags: [
                expect.objectContaining({ id: TAG_ID_DIVIDEND_REINVESTMENT })
              ],
              type: 'BUY',
              unitPrice
            }),
            reinvestment: expect.objectContaining({
              dividendId: 'dividend-id',
              hasDividendReinvestment: estimate.hasDividendReinvestment
            })
          })
        })
      );
    }
  );
});
