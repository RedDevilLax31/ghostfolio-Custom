import { getTooltipOptions } from '@ghostfolio/common/chart-helper';
import { ColorScheme, GroupBy } from '@ghostfolio/common/types';

import type { TooltipOptions } from 'chart.js';

import './chart.registry';

export function getTimeSeriesTooltipOptions<T extends 'bar' | 'line'>({
  colorScheme,
  currency,
  groupBy,
  hideMonetaryValues,
  hideValues,
  locale,
  monetaryCurrency,
  monetarySeries,
  unit
}: {
  colorScheme?: ColorScheme;
  currency?: string;
  groupBy?: GroupBy;
  hideMonetaryValues?: () => boolean;
  hideValues?: () => boolean;
  locale?: string;
  monetaryCurrency?: string;
  monetarySeries?: {
    datasetIndex: number;
    label: string;
    showPositiveSign?: boolean;
    unavailableLabel?: string;
    values: (number | null | undefined)[];
  }[];
  unit?: string;
}): Partial<TooltipOptions<T>> {
  const options = getTooltipOptions<T>({
    colorScheme,
    currency,
    groupBy,
    hideValues,
    locale,
    unit
  });
  const originalLabel = options.callbacks?.label;

  if (options.callbacks && originalLabel) {
    options.callbacks.label = function (context) {
      const label = originalLabel.call(this, context);
      const amounts = (monetarySeries ?? []).flatMap((series) => {
        const amount = series.values[context.dataIndex];
        if (
          series.datasetIndex !== context.datasetIndex ||
          amount === undefined
        ) {
          return [];
        }

        const formatted =
          amount === null
            ? series.unavailableLabel
            : hideMonetaryValues?.()
              ? '*****'
              : `${amount.toLocaleString(locale, {
                  maximumFractionDigits: 2,
                  minimumFractionDigits: 2,
                  signDisplay:
                    series.showPositiveSign === false ? 'auto' : 'exceptZero',
                  useGrouping: true
                })}${monetaryCurrency ? ` ${monetaryCurrency}` : ''}`;

        return [`${series.label}: ${formatted}`];
      });

      if (amounts.length === 0) {
        return label;
      }

      return [
        ...amounts,
        ...(Array.isArray(label) ? label : label ? [label] : [])
      ];
    };
  }

  return {
    ...options,
    mode: 'index',
    position: 'top',
    xAlign: 'center',
    yAlign: 'bottom'
  };
}
