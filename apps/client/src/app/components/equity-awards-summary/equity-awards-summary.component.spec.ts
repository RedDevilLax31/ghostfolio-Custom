import { EquityAwardsService } from '@ghostfolio/client/services/equity-awards.service';
import { ImpersonationStorageService } from '@ghostfolio/client/services/impersonation-storage.service';
import { TokenStorageService } from '@ghostfolio/client/services/token-storage.service';
import { UserService } from '@ghostfolio/client/services/user/user.service';

import { TestBed } from '@angular/core/testing';
import '@angular/localize/init';
import { BehaviorSubject, of } from 'rxjs';

import { EquityAwardsSummaryComponent } from './equity-awards-summary.component';

jest.mock('@ghostfolio/client/services/user/user.service', () => ({
  UserService: class {}
}));
jest.mock('@ionic/angular/standalone', () => ({ IonIcon: class {} }));
jest.mock('ionicons', () => ({ addIcons: jest.fn() }));

describe('EquityAwardsSummaryComponent', () => {
  const key = 'equity-awards-visible:award-summary-test-user';
  const impersonation = new BehaviorSubject<string | null>(null);
  const list = jest.fn().mockReturnValue(of([]));
  const switchedUser = jest.fn().mockReturnValue(null);

  beforeEach(() => {
    localStorage.removeItem(key);
    impersonation.next(null);
    list.mockClear();
    switchedUser.mockReturnValue(null);
    TestBed.configureTestingModule({
      imports: [EquityAwardsSummaryComponent],
      providers: [
        { provide: EquityAwardsService, useValue: { list } },
        {
          provide: ImpersonationStorageService,
          useValue: {
            onChangeHasImpersonation: () => impersonation.asObservable()
          }
        },
        {
          provide: TokenStorageService,
          useValue: { getSwitchedUserId: switchedUser }
        },
        {
          provide: UserService,
          useValue: { get: () => of({ id: 'award-summary-test-user' }) }
        }
      ]
    }).overrideComponent(EquityAwardsSummaryComponent, {
      set: { imports: [], template: '' }
    });
  });

  afterEach(() => localStorage.removeItem(key));

  it('defaults off and remembers the owner preference across visits', () => {
    const first = TestBed.createComponent(EquityAwardsSummaryComponent);
    expect(first.componentInstance['visible']()).toBe(false);
    expect(list).not.toHaveBeenCalled();
    first.componentInstance['change'](true);
    expect(list).toHaveBeenCalledTimes(1);
    first.destroy();

    const second = TestBed.createComponent(EquityAwardsSummaryComponent);
    expect(second.componentInstance['visible']()).toBe(true);
    expect(list).toHaveBeenCalledTimes(2);
  });

  it('does not load awards for impersonation or an admin switch', () => {
    localStorage.setItem(key, 'true');
    switchedUser.mockReturnValue('switched-user');
    const fixture = TestBed.createComponent(EquityAwardsSummaryComponent);
    expect(fixture.componentInstance['impersonating']()).toBe(true);
    expect(list).not.toHaveBeenCalled();
    switchedUser.mockReturnValue(null);
    impersonation.next('shared-user');
    expect(fixture.componentInstance['impersonating']()).toBe(true);
    expect(list).not.toHaveBeenCalled();
  });
});
