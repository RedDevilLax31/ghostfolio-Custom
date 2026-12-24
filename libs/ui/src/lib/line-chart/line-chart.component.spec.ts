import { NO_ERRORS_SCHEMA, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import '@angular/localize/init';

import { PresentationModeService } from '../services/presentation-mode.service';
import { GfLineChartComponent } from './line-chart.component';

describe('GfLineChartComponent tooltip', () => {
  it('aligns totals and gains by date and preserves missing and zero values', () => {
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
        imports: [GfLineChartComponent],
        providers: [
          { provide: PresentationModeService, useValue: { isEnabled } }
        ]
      }).overrideComponent(GfLineChartComponent, {
        set: { imports: [], schemas: [NO_ERRORS_SCHEMA] }
      });

      const fixture = TestBed.createComponent(GfLineChartComponent);
      fixture.componentRef.setInput('colorScheme', 'LIGHT');
      fixture.componentRef.setInput('locale', 'en-US');
      fixture.componentRef.setInput('unit', '%');
      fixture.componentRef.setInput('gainCurrency', 'USD');
      fixture.componentRef.setInput('historicalDataItems', [
        { date: '2024-01-02', value: 10 },
        { date: '2024-01-01', value: 0 }
      ]);
      fixture.componentRef.setInput('valueDataItems', [
        { date: '2024-01-01', value: 0 },
        { date: '2024-01-02', value: 200 }
      ]);
      fixture.componentRef.setInput('gainDataItems', [
        { date: '2024-01-02', value: 20 }
      ]);

      const options =
        fixture.componentInstance['getTooltipPluginConfiguration']();
      const label = options.callbacks?.label as (context: unknown) => string[];
      const context = {
        dataIndex: 0,
        datasetIndex: 1,
        dataset: { label: 'Performance' },
        parsed: { x: 0, y: 10 }
      };

      expect(label(context)).toEqual([
        'Total value: 200.00 USD',
        'Net change: +20.00 USD',
        'Performance: 10.00 %'
      ]);
      expect(label({ ...context, dataIndex: 1 })).toEqual([
        'Total value: 0.00 USD',
        'Performance: 10.00 %'
      ]);
      isEnabled.set(true);
      expect(label(context)).toEqual([
        'Total value: *****',
        'Net change: *****',
        'Performance: 10.00 %'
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
