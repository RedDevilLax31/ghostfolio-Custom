import { UserService } from '@ghostfolio/client/services/user/user.service';
import { DataService, PresentationModeService } from '@ghostfolio/ui/services';

import { Clipboard } from '@angular/cdk/clipboard';
import { Component, Input, NO_ERRORS_SCHEMA } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import '@angular/localize/init';
import { MatMenuModule } from '@angular/material/menu';
import { MatSnackBar } from '@angular/material/snack-bar';
import { By } from '@angular/platform-browser';
import { DeviceDetectorService } from 'ngx-device-detector';
import { BehaviorSubject, NEVER, Subject } from 'rxjs';

import { GfAnalysisPageComponent } from './analysis-page.component';

jest.mock('@ghostfolio/client/services/user/user.service', () => ({
  UserService: class {}
}));
jest.mock('@ionic/angular/standalone', () => ({ IonIcon: class {} }));
jest.mock('ionicons', () => ({ addIcons: jest.fn() }));

@Component({ selector: 'gf-benchmark-comparator', template: '' })
class BenchmarkChartStub {
  @Input() public benchmarkGainDataItems: unknown;
  @Input() public benchmarkValueDataItems: unknown;
  @Input() public isLoading: unknown;
  @Input() public performanceDataItems: unknown;
  @Input() public performanceGainDataItems: unknown;
  @Input() public performanceValueDataItems: unknown;
}

@Component({ selector: 'gf-investment-chart', template: '' })
class InvestmentChartStub {
  @Input() public additionalDataItems: unknown = [];
  @Input() public benchmarkDataItems: unknown;
  @Input() public historicalDataItems: unknown = [];
}

describe('GfAnalysisPageComponent', () => {
  it('passes empty chart data while loading and updates it when performance arrives', () => {
    const performance = new Subject<unknown>();
    const benchmarkData = new Subject<unknown>();
    const stateChanged = new BehaviorSubject({
      user: {
        permissions: [],
        scopes: [],
        settings: { benchmark: 'spy', isExperimentalFeatures: true }
      }
    });

    TestBed.configureTestingModule({
      imports: [GfAnalysisPageComponent],
      providers: [
        {
          provide: DataService,
          useValue: {
            fetchInfo: () => ({
              benchmarks: [{ id: 'spy', dataSource: 'YAHOO', symbol: 'SPY' }]
            }),
            fetchBenchmarkForUser: () => benchmarkData,
            fetchPortfolioPerformance: () => performance,
            fetchPortfolioHoldings: () => NEVER,
            fetchDividends: () => NEVER,
            fetchInvestments: () => NEVER
          }
        },
        {
          provide: UserService,
          useValue: { stateChanged, getFilters: () => [] }
        },
        { provide: Clipboard, useValue: {} },
        { provide: MatSnackBar, useValue: {} },
        { provide: PresentationModeService, useValue: {} },
        {
          provide: DeviceDetectorService,
          useValue: { deviceInfo: () => ({ deviceType: 'desktop' }) }
        }
      ]
    }).overrideComponent(GfAnalysisPageComponent, {
      set: {
        imports: [BenchmarkChartStub, InvestmentChartStub, MatMenuModule],
        schemas: [NO_ERRORS_SCHEMA]
      }
    });

    const fixture = TestBed.createComponent(GfAnalysisPageComponent);
    fixture.detectChanges();

    const benchmark = fixture.debugElement.query(
      By.directive(BenchmarkChartStub)
    ).componentInstance as BenchmarkChartStub;
    const investments = fixture.debugElement
      .queryAll(By.directive(InvestmentChartStub))
      .map(({ componentInstance }) => componentInstance as InvestmentChartStub);

    expect(benchmark.performanceDataItems).toEqual([]);
    expect(investments).toHaveLength(4);
    for (const chart of investments) {
      expect(chart.benchmarkDataItems).toEqual([]);
      expect(chart.historicalDataItems).toEqual([]);
    }

    performance.next({
      chart: [
        {
          date: '2024-01-01',
          netPerformanceInPercentageWithCurrencyEffect: 0.1,
          netPerformanceWithCurrencyEffect: 10,
          personalContributionInBaseCurrency: 80,
          totalInvestmentValueWithCurrencyEffect: 100,
          valueWithCurrencyEffect: 110
        }
      ],
      performance: { currentValueInBaseCurrency: 110 }
    });
    fixture.detectChanges();
    expect(benchmark.performanceDataItems).toEqual([
      { date: '2024-01-01', value: 0.1 }
    ]);
    expect(benchmark.performanceGainDataItems).toEqual([
      { date: '2024-01-01', value: 10 }
    ]);
    expect(benchmark.performanceValueDataItems).toEqual([
      { date: '2024-01-01', value: 110 }
    ]);
    benchmarkData.next({
      hypotheticalGain: [{ date: '2024-01-01', value: -2 }],
      hypotheticalValue: [{ date: '2024-01-01', value: 98 }],
      marketData: [{ date: '2024-01-01', value: -1 }]
    });
    fixture.detectChanges();
    expect(benchmark.benchmarkGainDataItems).toEqual([
      { date: '2024-01-01', value: -2 }
    ]);
    expect(benchmark.benchmarkValueDataItems).toEqual([
      { date: '2024-01-01', value: 98 }
    ]);
    expect(investments[1].historicalDataItems).toEqual([
      { date: '2024-01-01', value: 110 }
    ]);
    expect(investments[1].additionalDataItems).toEqual([
      { date: '2024-01-01', investment: 80 }
    ]);
    stateChanged.next({ user: { ...stateChanged.value.user } });
    performance.next({
      chart: [
        {
          date: '2024-01-01',
          netPerformanceInPercentageWithCurrencyEffect: 0,
          valueInPercentage: 0.5
        }
      ],
      performance: { currentValueInBaseCurrency: 110 }
    });
    fixture.detectChanges();
    expect(benchmark.isLoading).toBe(true);
    expect(benchmark.performanceValueDataItems).toEqual([]);
    expect(investments[1].additionalDataItems).toEqual([]);

    stateChanged.next({
      user: {
        ...stateChanged.value.user,
        settings: { ...stateChanged.value.user.settings, benchmark: '' }
      }
    });
    performance.next({
      chart: [
        { date: '2024-01-01', netPerformanceInPercentageWithCurrencyEffect: 0 }
      ],
      performance: { currentValueInBaseCurrency: 110 }
    });
    benchmarkData.next({
      hypotheticalGain: [{ date: '2024-01-01', value: 999 }],
      hypotheticalValue: [{ date: '2024-01-01', value: 999 }],
      marketData: [{ date: '2024-01-01', value: 1 }]
    });
    fixture.detectChanges();
    expect(benchmark.isLoading).toBe(false);
    expect(benchmark.benchmarkGainDataItems).toBeUndefined();
    expect(benchmark.benchmarkValueDataItems).toBeUndefined();
  });
});
