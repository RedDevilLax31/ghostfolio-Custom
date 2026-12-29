import { Market, MarketAdvanced } from '@ghostfolio/common/types';
import type { Tag } from '@ghostfolio/prisma/browser';

import { EnhancedAssetProfile } from './enhanced-asset-profile.interface';
import { Plan401kPriceStatus } from './plan-401k-price-status.interface';

export interface PortfolioPosition {
  activitiesCount: number;
  allocationInPercentage: number;
  assetProfile: Pick<
    EnhancedAssetProfile,
    | 'countries'
    | 'currency'
    | 'dataSource'
    | 'holdings'
    | 'isin'
    | 'name'
    | 'sectors'
    | 'symbol'
    | 'url'
  > &
    Partial<Pick<EnhancedAssetProfile, 'assetClass' | 'assetSubClass'>> & {
      assetClassLabel?: string;
      assetSubClassLabel?: string;
    };
  dateOfFirstActivity?: Date;
  dividend: number;
  grossPerformance: number;
  grossPerformancePercent: number;
  grossPerformancePercentWithCurrencyEffect: number;
  grossPerformanceWithCurrencyEffect: number;
  investment: number;
  marketChange?: number;
  marketChangePercent?: number;
  marketPrice: number;
  plan401kPriceStatus?: Plan401kPriceStatus;
  markets?: { [key in Market]: number };
  marketsAdvanced?: { [key in MarketAdvanced]: number };
  netPerformance: number;
  netPerformancePercent: number;
  netPerformancePercentWithCurrencyEffect: number;
  netPerformanceWithCurrencyEffect: number;
  quantity: number;
  tags?: Tag[];
  type?: string;
  valueInBaseCurrency?: number;
  valueInPercentage?: number;
}
