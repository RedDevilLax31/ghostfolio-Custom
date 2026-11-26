import { LayoutService } from '@ghostfolio/client/core/layout.service';
import { ImpersonationStorageService } from '@ghostfolio/client/services/impersonation-storage.service';
import { UserService } from '@ghostfolio/client/services/user/user.service';
import { permissions } from '@ghostfolio/common/permissions';
import { scopes } from '@ghostfolio/common/scopes';
import { DataService } from '@ghostfolio/ui/services';

import { NO_ERRORS_SCHEMA } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import '@angular/localize/init';
import { provideRouter, RouterModule } from '@angular/router';
import { DeviceDetectorService } from 'ngx-device-detector';
import { BehaviorSubject, EMPTY, of } from 'rxjs';

import { GfHomeOverviewComponent } from './home-overview.component';

jest.mock('@ghostfolio/client/services/user/user.service', () => ({
  UserService: class {}
}));
jest.mock('@ionic/angular/standalone', () => ({ IonIcon: class {} }));
jest.mock('ionicons', () => ({ addIcons: jest.fn() }));

describe('GfHomeOverviewComponent', () => {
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
