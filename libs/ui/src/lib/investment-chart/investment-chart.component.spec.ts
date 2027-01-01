import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import '@angular/localize/init';
import { Chart, Legend } from 'chart.js';

import { PresentationModeService } from '../services/presentation-mode.service';
import { GfInvestmentChartComponent } from './investment-chart.component';

jest.mock('chart.js', () => {
  const actual = jest.requireActual('chart.js');
  const chart = jest.fn().mockImplementation((_canvas, configuration) => ({
    data: configuration.data,
    options: configuration.options,
    plugins: configuration.plugins,
    update: jest.fn(),
    destroy: jest.fn()
  }));
  chart.register = jest.fn();
  return { ...actual, Chart: chart };
});

describe('GfInvestmentChartComponent personal contributions', () => {
  it('adds a labeled stepped series and removes it in percentage mode', () => {
    const originalMatchMedia = Object.getOwnPropertyDescriptor(
      window,
      'matchMedia'
    );
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: () => new EventTarget()
    });

    try {
      TestBed.configureTestingModule({
        imports: [GfInvestmentChartComponent],
        providers: [
          {
            provide: PresentationModeService,
            useValue: { isEnabled: signal(false) }
          }
        ]
      });

      const fixture = TestBed.createComponent(GfInvestmentChartComponent);
      fixture.componentRef.setInput(
        'additionalDataLabel',
        'Personal Contribution'
      );
      fixture.componentRef.setInput('additionalDataItems', [
        { date: '2020-01-01', investment: 25 }
      ]);
      fixture.componentRef.setInput('historicalDataItems', [
        { date: '2020-01-01', value: 100 }
      ]);
      fixture.detectChanges();

      const instance = jest.mocked(Chart).mock.results.at(-1)?.value;
      expect(instance.plugins).toContain(Legend);
      expect(instance.data.datasets).toHaveLength(3);
      expect(instance.data.datasets[2]).toMatchObject({
        label: 'Personal Contribution',
        stepped: true,
        type: 'line',
        data: [{ y: 25 }]
      });
      expect(instance.options.plugins.legend.display).toBe(true);

      fixture.componentRef.setInput('isInPercentage', true);
      fixture.detectChanges();
      expect(instance.data.datasets).toHaveLength(2);
      expect(instance.options.plugins.legend.display).toBe(false);
      fixture.destroy();
    } finally {
      if (originalMatchMedia) {
        Object.defineProperty(window, 'matchMedia', originalMatchMedia);
      } else {
        Reflect.deleteProperty(window, 'matchMedia');
      }
    }
  });
});
