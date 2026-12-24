import { getTimeSeriesTooltipOptions } from './chart.options';

describe('getTimeSeriesTooltipOptions', () => {
  it('updates monetary tooltip visibility without hiding percentage series', () => {
    let hidden = false;
    const monetary = getTimeSeriesTooltipOptions<'line'>({
      colorScheme: 'LIGHT',
      currency: 'USD',
      hideValues: () => hidden,
      locale: 'en-US'
    });
    const percentage = getTimeSeriesTooltipOptions<'line'>({
      colorScheme: 'LIGHT',
      locale: 'en-US',
      unit: '%'
    });
    const context = {
      dataset: { label: 'Portfolio' },
      parsed: { x: 0, y: 1234.5 }
    };
    const monetaryLabel = monetary.callbacks?.label as (
      context: unknown
    ) => string;
    const percentageLabel = percentage.callbacks?.label as (
      context: unknown
    ) => string;

    expect(monetaryLabel(context)).toBe('Portfolio: 1,234.50 USD');
    hidden = true;
    expect(monetaryLabel(context)).toBe('Portfolio: *****');
    expect(percentageLabel(context)).toBe('Portfolio: 1,234.50 %');
  });

  it('places totals above signed gains and masks both monetary amounts', () => {
    let hidden = false;
    const options = getTimeSeriesTooltipOptions<'line'>({
      colorScheme: 'LIGHT',
      hideMonetaryValues: () => hidden,
      locale: 'en-US',
      monetaryCurrency: 'USD',
      monetarySeries: [
        {
          datasetIndex: 0,
          label: 'Total value',
          showPositiveSign: false,
          values: [10000, 0, undefined, 123]
        },
        {
          datasetIndex: 0,
          label: 'Net change',
          values: [1234.5, -12, 0, undefined]
        }
      ],
      unit: '%'
    });
    const label = options.callbacks?.label as (context: unknown) => string[];
    const context = {
      dataIndex: 0,
      datasetIndex: 0,
      dataset: { label: 'Portfolio' },
      parsed: { x: 0, y: 12.5 }
    };

    expect(label(context)).toEqual([
      'Total value: 10,000.00 USD',
      'Net change: +1,234.50 USD',
      'Portfolio: 12.50 %'
    ]);
    expect(label({ ...context, dataIndex: 1 })).toEqual([
      'Total value: 0.00 USD',
      'Net change: -12.00 USD',
      'Portfolio: 12.50 %'
    ]);
    expect(label({ ...context, dataIndex: 2 })[0]).toBe('Net change: 0.00 USD');
    expect(label({ ...context, dataIndex: 3 })).toEqual([
      'Total value: 123.00 USD',
      'Portfolio: 12.50 %'
    ]);
    hidden = true;
    expect(label(context)).toEqual([
      'Total value: *****',
      'Net change: *****',
      'Portfolio: 12.50 %'
    ]);
  });

  it('labels unavailable benchmark amounts without replacing percentages', () => {
    const options = getTimeSeriesTooltipOptions<'line'>({
      colorScheme: 'LIGHT',
      locale: 'en-US',
      monetarySeries: [
        {
          datasetIndex: 1,
          label: 'Hypothetical value',
          showPositiveSign: false,
          unavailableLabel: 'Unavailable',
          values: [null]
        },
        {
          datasetIndex: 1,
          label: 'Hypothetical change',
          unavailableLabel: 'Unavailable',
          values: [null]
        }
      ],
      unit: '%'
    });
    const label = options.callbacks?.label as (context: unknown) => string[];

    expect(
      label({
        dataIndex: 0,
        datasetIndex: 1,
        dataset: { label: 'Benchmark' },
        parsed: { x: 0, y: -3 }
      })
    ).toEqual([
      'Hypothetical value: Unavailable',
      'Hypothetical change: Unavailable',
      'Benchmark: -3.00 %'
    ]);
  });

  it('formats totals in the selected locale without changing other datasets', () => {
    const options = getTimeSeriesTooltipOptions<'line'>({
      colorScheme: 'LIGHT',
      locale: 'de-DE',
      monetaryCurrency: 'EUR',
      monetarySeries: [
        {
          datasetIndex: 0,
          label: 'Total',
          showPositiveSign: false,
          values: [1234.5]
        }
      ],
      unit: '%'
    });
    const label = options.callbacks?.label as (context: unknown) => string[];
    const context = {
      dataIndex: 0,
      datasetIndex: 0,
      dataset: { label: 'Portfolio' },
      parsed: { x: 0, y: 1.5 }
    };

    expect(label(context)).toEqual([
      'Total: 1.234,50 EUR',
      'Portfolio: 1,50 %'
    ]);
    expect(label({ ...context, datasetIndex: 1 })).toBe('Portfolio: 1,50 %');
  });
});
