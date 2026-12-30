import { EnhancedAssetProfile } from '@ghostfolio/common/interfaces';
import { AccountWithPlatform } from '@ghostfolio/common/types';
import type { Order, Tag } from '@ghostfolio/prisma/browser';

export interface Activity extends Order {
  account?: AccountWithPlatform;
  assetProfile: EnhancedAssetProfile;
  error?: ActivityError;
  importIndex?: number;
  feeInAssetProfileCurrency?: number;
  feeInBaseCurrency?: number;
  hasDividendReinvestment?: boolean;
  tagIds?: string[];
  tags?: Tag[];
  unitPriceInAssetProfileCurrency?: number;
  updateAccountBalance?: boolean;
  value: number;
  valueInBaseCurrency?: number;
}

export interface ActivityError {
  code: 'IS_DUPLICATE';
  message?: string;
}
