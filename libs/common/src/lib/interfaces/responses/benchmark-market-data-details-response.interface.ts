import {
  LineChartItem,
  NullableLineChartItem
} from '@ghostfolio/common/interfaces';

export interface BenchmarkMarketDataDetailsResponse {
  hypotheticalGain?: NullableLineChartItem[];
  hypotheticalValue?: NullableLineChartItem[];
  marketData: LineChartItem[];
}
