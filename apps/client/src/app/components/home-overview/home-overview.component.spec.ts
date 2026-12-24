import { LayoutService } from '@ghostfolio/client/core/layout.service';
import { ImpersonationStorageService } from '@ghostfolio/client/services/impersonation-storage.service';
import { UserService } from '@ghostfolio/client/services/user/user.service';
import { permissions } from '@ghostfolio/common/permissions';
import { scopes } from '@ghostfolio/common/scopes';
import { DataService } from '@ghostfolio/ui/services';

import { Component, Input, NO_ERRORS_SCHEMA } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import '@angular/localize/init';
import { By } from '@angular/platform-browser';
import { provideRouter, RouterModule } from '@angular/router';
import { DeviceDetectorService } from 'ngx-device-detector';
import { BehaviorSubject, EMPTY, of } from 'rxjs';

import { GfHomeOverviewComponent } from './home-overview.component';

jest.mock('@ghostfolio/client/services/user/user.service', () => ({
  UserService: class {}
}));
jest.mock('@ionic/angular/standalone', () => ({ IonIcon: class {} }));
jest.mock('ionicons', () => ({ addIcons: jest.fn() }));

@Component({ selector: 'gf-line-chart', template: '' })
class LineChartStub {
  @Input() public gainCurrency: unknown;
  @Input() public gainDataItems: unknown;
  @Input() public valueDataItems: unknown;
}

describe('GfHomeOverviewComponent', () => {
  it('passes date-aligned net gains and hides them in restricted view', () => {
    const user = {
      accounts: [],
      activitiesCount: 1,
      permissions: [],
      scopes: [],
      settings: { baseCurrency: 'USD', isRestrictedView: false }
    };
    const stateChanged = new BehaviorSubject({ user });
    TestBed.configureTestingModule({
      imports: [GfHomeOverviewComponent],
      providers: [
        provideRouter([]),
        { provide: UserService, useValue: { stateChanged } },
        {
          provide: DataService,
          useValue: {
            fetchPortfolioPerformance: () =>
              of({
                chart: [
                  {
                    date: '2024-01-01',
                    netPerformanceWithCurrencyEffect: 0,
                    valueWithCurrencyEffect: 0
                  },
                  {
                    date: '2024-01-02',
                    netPerformanceWithCurrencyEffect: -10,
                    valueWithCurrencyEffect: 100
                  },
                  { date: '2024-01-03', valueInPercentage: 0.5 }
                ],
                performance: { currentValueInBaseCurrency: 100 }
              })
          }
        },
        {
          provide: ImpersonationStorageService,
          useValue: { onChangeHasImpersonation: () => of(false) }
        },
        { provide: LayoutService, useValue: { shouldReloadContent$: EMPTY } },
        {
          provide: DeviceDetectorService,
          useValue: { deviceInfo: () => ({ deviceType: 'desktop' }) }
        }
      ]
    }).overrideComponent(GfHomeOverviewComponent, {
      set: {
        imports: [LineChartStub, RouterModule],
        schemas: [NO_ERRORS_SCHEMA]
      }
    });

    const fixture = TestBed.createComponent(GfHomeOverviewComponent);
    fixture.detectChanges();
    const chart = fixture.debugElement.query(By.directive(LineChartStub))
      .componentInstance as LineChartStub;

    expect(chart.gainCurrency).toBe('USD');
    expect(chart.gainDataItems).toEqual([
      { date: '2024-01-01', value: 0 },
      { date: '2024-01-02', value: -10 }
    ]);
    expect(chart.valueDataItems).toEqual([
      { date: '2024-01-01', value: 0 },
      { date: '2024-01-02', value: 100 }
    ]);

    stateChanged.next({
      user: { ...user, settings: { ...user.settings, isRestrictedView: true } }
    });
    fixture.detectChanges();
    expect(chart.gainDataItems).toBeUndefined();
    expect(chart.valueDataItems).toBeUndefined();
  });

  it('shows the award display for both empty and populated portfolios', () => {
    const user = {
      accounts: [],
      activitiesCount: 0,
      permissions: [permissions.createActivity],
      scopes: [scopes.activityCreate],
      settings: {}
    };
    const stateChanged = new BehaviorSubject({ user });
    TestBed.configureTestingModule({
      imports: [GfHomeOverviewComponent],
      providers: [
        provideRouter([]),
        { provide: UserService, useValue: { stateChanged } },
        {
          provide: DataService,
          useValue: { fetchPortfolioPerformance: () => of({ chart: [] }) }
        },
        {
          provide: ImpersonationStorageService,
          useValue: { onChangeHasImpersonation: () => of(false) }
        },
        { provide: LayoutService, useValue: { shouldReloadContent$: EMPTY } },
        {
          provide: DeviceDetectorService,
          useValue: { deviceInfo: () => ({ deviceType: 'desktop' }) }
        }
      ]
    }).overrideComponent(GfHomeOverviewComponent, {
      set: { imports: [RouterModule], schemas: [NO_ERRORS_SCHEMA] }
    });

    const fixture = TestBed.createComponent(GfHomeOverviewComponent);
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.introduction')).not.toBeNull();
    expect(
      fixture.nativeElement.querySelectorAll('gf-equity-awards-summary')
    ).toHaveLength(1);

    stateChanged.next({ user: { ...user, activitiesCount: 1 } });
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.introduction')).toBeNull();
    expect(
      fixture.nativeElement.querySelectorAll('gf-equity-awards-summary')
    ).toHaveLength(1);
  });
});
