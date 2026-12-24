import { PresentationModeService } from '@ghostfolio/ui/services';

import { NO_ERRORS_SCHEMA, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import '@angular/localize/init';

import { GfBenchmarkComparatorComponent } from './benchmark-comparator.component';

jest.mock('@ionic/angular/standalone', () => ({ IonIcon: class {} }));
jest.mock('ionicons', () => ({ addIcons: jest.fn() }));

describe('GfBenchmarkComparatorComponent tooltip', () => {
  it('aligns portfolio and benchmark totals by date and masks both monetary rows', () => {
    const originalMatchMedia = Object.getOwnPropertyDescriptor(
      window,
      'matchMedia'
    );
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: () => new EventTarget()
    });
    const isEnabled = signal(false);

    try {
      TestBed.configureTestingModule({
        imports: [GfBenchmarkComparatorComponent],
        providers: [
          { provide: PresentationModeService, useValue: { isEnabled } }
        ]
      }).overrideComponent(GfBenchmarkComparatorComponent, {
        set: { imports: [], schemas: [NO_ERRORS_SCHEMA] }
      });

      const fixture = TestBed.createComponent(GfBenchmarkComparatorComponent);
      fixture.componentRef.setInput('colorScheme', 'LIGHT');
      fixture.componentRef.setInput('locale', 'en-US');
      fixture.componentRef.setInput('user', {
        settings: { baseCurrency: 'USD' }
      });
      fixture.componentRef.setInput('performanceDataItems', [
        { date: '2024-01-02', value: 0.1 },
        { date: '2024-01-01', value: 0 }
      ]);
      fixture.componentRef.setInput('performanceValueDataItems', [
        { date: '2024-01-01', value: 100 },
        { date: '2024-01-02', value: 200 }
      ]);
      fixture.componentRef.setInput('performanceGainDataItems', [
        { date: '2024-01-01', value: 0 },
        { date: '2024-01-02', value: 20 }
      ]);
      fixture.componentRef.setInput('benchmarkValueDataItems', [
        { date: '2024-01-01', value: 150 },
        { date: '2024-01-02', value: null }
      ]);
      fixture.componentRef.setInput('benchmarkGainDataItems', [
        { date: '2024-01-01', value: -5 },
        { date: '2024-01-02', value: null }
      ]);

      const options =
        fixture.componentInstance['getTooltipPluginConfiguration']();
      const label = options.callbacks?.label as (context: unknown) => string[];
      const portfolio = {
        dataIndex: 0,
        datasetIndex: 0,
        dataset: { label: 'Portfolio' },
        parsed: { x: 0, y: 10 }
      };
      const benchmark = {
        dataIndex: 1,
        datasetIndex: 1,
        dataset: { label: 'Benchmark' },
        parsed: { x: 0, y: -3 }
      };

      expect(label(portfolio)).toEqual([
        'Total value: 200.00 USD',
        'Net change: +20.00 USD',
        'Portfolio: 10.00 %'
      ]);
      expect(label(benchmark)).toEqual([
        'Hypothetical value (price only): 150.00 USD',
        'Hypothetical change (price only): -5.00 USD',
        'Benchmark: -3.00 %'
      ]);
      expect(label({ ...benchmark, dataIndex: 0 })).toEqual([
        'Hypothetical value (price only): Unavailable',
        'Hypothetical change (price only): Unavailable',
        'Benchmark: -3.00 %'
      ]);

      isEnabled.set(true);
      expect(label(portfolio)).toEqual([
        'Total value: *****',
        'Net change: *****',
        'Portfolio: 10.00 %'
      ]);
    } finally {
      if (originalMatchMedia) {
        Object.defineProperty(window, 'matchMedia', originalMatchMedia);
      } else {
        Reflect.deleteProperty(window, 'matchMedia');
      }
    }
  });
});
