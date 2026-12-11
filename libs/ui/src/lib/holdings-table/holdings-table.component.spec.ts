import { CUSTOM_ELEMENTS_SCHEMA } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import '@angular/localize/init';
import { MatButtonModule } from '@angular/material/button';
import { MatPaginatorModule } from '@angular/material/paginator';
import { MatSortModule } from '@angular/material/sort';
import { MatTableModule } from '@angular/material/table';
import { provideNoopAnimations } from '@angular/platform-browser/animations';

import { holdings } from '../mocks/holdings';
import { GfHoldingsTableComponent } from './holdings-table.component';

jest.mock('@ionic/angular/standalone', () => ({ IonIcon: class {} }));
jest.mock('ionicons', () => ({ addIcons: jest.fn() }));

describe('GfHoldingsTableComponent 401(k) price status', () => {
  it.each([
    ['DIRECT', true, 'Warning: proxy estimate'],
    ['STALE', true, 'Warning: stale proxy estimate'],
    ['STALE', false, 'Warning: stale price'],
    ['ACTUAL', false, 'Actual NAV']
  ] as const)('shows %s status', async (kind, isEstimate, label) => {
    TestBed.configureTestingModule({
      imports: [GfHoldingsTableComponent],
      providers: [provideNoopAnimations()]
    }).overrideComponent(GfHoldingsTableComponent, {
      set: {
        imports: [
          MatButtonModule,
          MatPaginatorModule,
          MatSortModule,
          MatTableModule
        ],
        schemas: [CUSTOM_ELEMENTS_SCHEMA]
      }
    });

    const fixture = TestBed.createComponent(GfHoldingsTableComponent);
    fixture.componentRef.setInput('holdings', [
      {
        ...holdings[0],
        plan401kPriceStatus: { kind, isEstimate, proxySymbol: 'IWV' }
      }
    ]);
    fixture.autoDetectChanges();
    await fixture.whenStable();

    const text = fixture.nativeElement.textContent as string;
    expect(text).toContain(label);
    expect(text).toContain('(IWV)');
  });
});
