import { ImpersonationStorageService } from '@ghostfolio/client/services/impersonation-storage.service';
import { UserService } from '@ghostfolio/client/services/user/user.service';
import { NotificationService } from '@ghostfolio/ui/notifications';
import { DataService, PresentationModeService } from '@ghostfolio/ui/services';

import { DatePipe } from '@angular/common';
import { NO_ERRORS_SCHEMA } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { FormBuilder } from '@angular/forms';
import '@angular/localize/init';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { Router } from '@angular/router';
import { NEVER } from 'rxjs';

import { GfHoldingDetailDialogComponent } from './holding-detail-dialog.component';

jest.mock('@ionic/angular/standalone', () => ({ IonIcon: class {} }));
jest.mock('ionicons', () => ({ addIcons: jest.fn() }));
jest.mock('@ghostfolio/ui/portfolio-proportion-chart', () => ({
  GfPortfolioProportionChartComponent: class {}
}));
jest.mock('@ghostfolio/client/services/user/user.service', () => ({
  UserService: class {}
}));

describe('GfHoldingDetailDialogComponent 401(k) price status', () => {
  it.each([
    ['DIRECT', true, 'Warning: direct proxy estimate'],
    ['STALE', true, 'Warning: this is a stale proxy estimate'],
    ['STALE', false, 'Warning: this price is stale']
  ] as const)(
    'shows %s provenance and NAV date',
    async (kind, isEstimate, text) => {
      jest
        .spyOn(GfHoldingDetailDialogComponent.prototype, 'ngOnInit')
        .mockImplementation();
      TestBed.configureTestingModule({
        imports: [GfHoldingDetailDialogComponent],
        providers: [
          FormBuilder,
          { provide: MAT_DIALOG_DATA, useValue: { deviceType: 'desktop' } },
          { provide: MatDialogRef, useValue: {} },
          { provide: Router, useValue: { events: NEVER } },
          { provide: DataService, useValue: {} },
          { provide: NotificationService, useValue: {} },
          { provide: PresentationModeService, useValue: {} },
          { provide: ImpersonationStorageService, useValue: {} },
          { provide: UserService, useValue: {} }
        ]
      }).overrideComponent(GfHoldingDetailDialogComponent, {
        set: { imports: [DatePipe], schemas: [NO_ERRORS_SCHEMA] }
      });

      const fixture = TestBed.createComponent(GfHoldingDetailDialogComponent);
      fixture.componentInstance['plan401kPriceStatus'] = {
        kind,
        isEstimate,
        lastNavDate: '2026-04-24T00:00:00.000Z',
        priceDate: '2026-06-14T00:00:00.000Z',
        proxySymbol: 'IWV'
      };
      fixture.autoDetectChanges();
      await fixture.whenStable();

      const content = (fixture.nativeElement.textContent as string).replace(
        /\s+/g,
        ' '
      );
      expect(content).toContain(text);
      expect(content).toContain('Proxy: IWV.');
      expect(content).toContain('Last actual NAV: Apr 24, 2026.');
      expect(content).toContain('Price date: Jun 14, 2026.');
      if (isEstimate) {
        expect(content).toContain('Estimates may be inaccurate');
      }
      jest.restoreAllMocks();
    }
  );
});
