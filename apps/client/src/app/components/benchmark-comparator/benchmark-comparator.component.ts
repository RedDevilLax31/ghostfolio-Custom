import {
  getChartBorderColor,
  getChartElementsOptions,
  getTimeAxisOptions,
  getValueAxisOptions,
  getVerticalHoverLinePlugin,
  getZeroLineAnnotation
} from '@ghostfolio/common/chart-helper';
import { primaryColorRgb, secondaryColorRgb } from '@ghostfolio/common/config';
import { getLocale, parseDate } from '@ghostfolio/common/helper';
import {
  LineChartItem,
  NullableLineChartItem,
  User
} from '@ghostfolio/common/interfaces';
import { hasPermission, permissions } from '@ghostfolio/common/permissions';
import { internalRoutes } from '@ghostfolio/common/routes/routes';
import { ColorScheme } from '@ghostfolio/common/types';
import type { SymbolProfile } from '@ghostfolio/prisma/browser';
import {
  getTimeSeriesTooltipOptions,
  onPrefersColorSchemeChange,
  registerChartConfiguration
} from '@ghostfolio/ui/chart';
import { GfPremiumIndicatorComponent } from '@ghostfolio/ui/premium-indicator';
import { PresentationModeService } from '@ghostfolio/ui/services';

import {
  AfterViewInit,
  ChangeDetectionStrategy,
  Component,
  effect,
  type ElementRef,
  inject,
  input,
  OnChanges,
  OnDestroy,
  output,
  SimpleChanges,
  untracked,
  viewChild
} from '@angular/core';
import { FormsModule, ReactiveFormsModule } from '@angular/forms';
import { MatOptionSelectionChange } from '@angular/material/core';
import { MatSelectModule } from '@angular/material/select';
import { Router } from '@angular/router';
import { IonIcon } from '@ionic/angular/standalone';
import {
  Chart,
  ChartData,
  LinearScale,
  LineController,
  LineElement,
  PointElement,
  TimeScale,
  Tooltip,
  type TooltipOptions
} from 'chart.js';
import 'chartjs-adapter-date-fns';
import { addIcons } from 'ionicons';
import { arrowForwardOutline } from 'ionicons/icons';
import { NgxSkeletonLoaderModule } from 'ngx-skeleton-loader';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    FormsModule,
    GfPremiumIndicatorComponent,
    IonIcon,
    MatSelectModule,
    NgxSkeletonLoaderModule,
    ReactiveFormsModule
  ],
  selector: 'gf-benchmark-comparator',
  styleUrls: ['./benchmark-comparator.component.scss'],
  templateUrl: './benchmark-comparator.component.html'
})
export class GfBenchmarkComparatorComponent
  implements AfterViewInit, OnChanges, OnDestroy
{
  public readonly benchmark = input<Partial<SymbolProfile>>();
  public readonly benchmarkDataItems = input<LineChartItem[]>([]);
  public readonly benchmarkGainDataItems = input<NullableLineChartItem[]>();
  public readonly benchmarkValueDataItems = input<NullableLineChartItem[]>();
  public readonly benchmarks = input<Partial<SymbolProfile>[]>();
  public readonly colorScheme = input<ColorScheme>();
  public readonly isLoading = input<boolean>();

  public readonly locale = input(getLocale(), {
    transform: (value?: string) => {
      return value ?? getLocale();
    }
  });

  public readonly performanceDataItems = input.required<LineChartItem[]>();
  public readonly performanceGainDataItems = input<LineChartItem[]>([]);
  public readonly performanceValueDataItems = input<LineChartItem[]>([]);
  public readonly user = input<User>();

  public readonly benchmarkChanged = output<string>();

  protected chart?: Chart<'line'>;
  protected hasPermissionToAccessAdminControl: boolean;
  private hasViewInitialized = false;
  private readonly presentationMode = inject(PresentationModeService);

  private readonly chartCanvas =
    viewChild.required<ElementRef<HTMLCanvasElement>>('chartCanvas');
  private readonly router = inject(Router);

  public constructor() {
    effect(() => {
      this.presentationMode.isEnabled();
      untracked(() => this.chart?.update('none'));
    });

    Chart.register(
      LinearScale,
      LineController,
      LineElement,
      PointElement,
      TimeScale,
      Tooltip
    );

    registerChartConfiguration();

    onPrefersColorSchemeChange(() => {
      if (this.chart && !this.colorScheme()) {
        this.chart.destroy();
        this.chart = undefined;

        this.initialize();
      }
    });

    addIcons({ arrowForwardOutline });
  }

  public ngOnChanges(changes: SimpleChanges) {
    if (changes.colorScheme && this.chart) {
      this.chart.destroy();
      this.chart = undefined;
    }

    this.hasPermissionToAccessAdminControl = hasPermission(
      this.user()?.permissions,
      permissions.accessAdminControl
    );

    if (this.hasViewInitialized && this.performanceDataItems()) {
      this.initialize();
    }
  }

  public ngAfterViewInit() {
    this.hasViewInitialized = true;
    this.initialize();
  }

  public ngOnDestroy() {
    this.chart?.destroy();
  }

  protected onChangeBenchmark(symbolProfileId?: string) {
    if (symbolProfileId === undefined) {
      return;
    }

    this.benchmarkChanged.emit(symbolProfileId);
  }

  protected onManageBenchmarks({ isUserInput }: MatOptionSelectionChange) {
    if (isUserInput) {
      void this.router.navigate(
        internalRoutes.adminControl.subRoutes.marketData.routerLink
      );
    }
  }

  private initialize() {
    const benchmarkDataValues: Record<string, number> = {};

    for (const { date, value } of this.benchmarkDataItems()) {
      benchmarkDataValues[date] = value;
    }

    const data: ChartData<'line'> = {
      datasets: [
        {
          backgroundColor: `rgb(${primaryColorRgb.r}, ${primaryColorRgb.g}, ${primaryColorRgb.b})`,
          borderColor: `rgb(${primaryColorRgb.r}, ${primaryColorRgb.g}, ${primaryColorRgb.b})`,
          borderWidth: 2,
          data: this.performanceDataItems().map(({ date, value }) => {
            return {
              x: parseDate(date)?.getTime() ?? null,
              y: value * 100
            };
          }),
          label: $localize`Portfolio`
        },
        {
          backgroundColor: `rgb(${secondaryColorRgb.r}, ${secondaryColorRgb.g}, ${secondaryColorRgb.b})`,
          borderColor: `rgb(${secondaryColorRgb.r}, ${secondaryColorRgb.g}, ${secondaryColorRgb.b})`,
          borderWidth: 2,
          data: this.performanceDataItems().map(({ date }) => {
            return {
              x: parseDate(date)?.getTime() ?? null,
              y: benchmarkDataValues[date]
            };
          }),
          label: `${this.benchmark()?.name ?? $localize`Benchmark`} (${$localize`price return`})`
        }
      ]
    };

    if (this.chartCanvas) {
      if (this.chart) {
        this.chart.data = data;
        this.chart.options.plugins ??= {};
        this.chart.options.plugins.tooltip =
          this.getTooltipPluginConfiguration();

        this.chart.update();
      } else {
        this.chart = new Chart<'line'>(this.chartCanvas().nativeElement, {
          data,
          options: {
            animation: false,
            elements: getChartElementsOptions(this.colorScheme()),
            interaction: { intersect: false, mode: 'index' },
            maintainAspectRatio: true,
            plugins: {
              annotation: {
                annotations: {
                  yAxis: getZeroLineAnnotation(this.colorScheme())
                }
              },
              legend: {
                display: false
              },
              tooltip: this.getTooltipPluginConfiguration(),
              verticalHoverLine: {
                color: getChartBorderColor(this.colorScheme())
              }
            },
            responsive: true,
            scales: {
              x: getTimeAxisOptions({
                colorScheme: this.colorScheme(),
                locale: this.locale()
              }),
              y: getValueAxisOptions({
                colorScheme: this.colorScheme(),
                tickCallback: (tickValue) => {
                  return `${new Intl.NumberFormat(this.locale(), {
                    maximumFractionDigits: 2,
                    minimumFractionDigits: 2,
                    useGrouping: true
                  }).format(Number(tickValue))} %`;
                }
              })
            }
          },
          plugins: [
            getVerticalHoverLinePlugin(this.chartCanvas(), this.colorScheme())
          ],
          type: 'line'
        });
      }
    }
  }

  private getTooltipPluginConfiguration(): Partial<TooltipOptions<'line'>> {
    const portfolioGains = new Map(
      this.performanceGainDataItems().map(({ date, value }) => [date, value])
    );
    const portfolioValues = new Map(
      this.performanceValueDataItems().map(({ date, value }) => [date, value])
    );
    const benchmarkGains = this.benchmarkGainDataItems();
    const benchmarkGainsByDate = new Map(
      benchmarkGains?.map(({ date, value }) => [date, value])
    );
    const benchmarkValues = this.benchmarkValueDataItems();
    const benchmarkValuesByDate = new Map(
      benchmarkValues?.map(({ date, value }) => [date, value])
    );
    const dates = this.performanceDataItems().map(({ date }) => date);

    return getTimeSeriesTooltipOptions<'line'>({
      colorScheme: this.colorScheme(),
      hideMonetaryValues: () => this.presentationMode.isEnabled(),
      locale: this.locale(),
      monetaryCurrency: this.user()?.settings?.baseCurrency,
      monetarySeries: [
        {
          datasetIndex: 0,
          label: $localize`Total value`,
          showPositiveSign: false,
          values: dates.map((date) => portfolioValues.get(date))
        },
        {
          datasetIndex: 0,
          label: $localize`Net change`,
          values: dates.map((date) => portfolioGains.get(date))
        },
        ...(benchmarkValues
          ? [
              {
                datasetIndex: 1,
                label: $localize`Hypothetical value (price only)`,
                showPositiveSign: false,
                unavailableLabel: $localize`Unavailable`,
                values: dates.map(
                  (date) => benchmarkValuesByDate.get(date) ?? null
                )
              }
            ]
          : []),
        ...(benchmarkGains
          ? [
              {
                datasetIndex: 1,
                label: $localize`Hypothetical change (price only)`,
                unavailableLabel: $localize`Unavailable`,
                values: dates.map(
                  (date) => benchmarkGainsByDate.get(date) ?? null
                )
              }
            ]
          : [])
      ],
      unit: '%'
    });
  }
}
