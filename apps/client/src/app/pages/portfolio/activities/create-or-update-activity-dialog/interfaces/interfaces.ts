import { Activity, User } from '@ghostfolio/common/interfaces';
import { AccountWithPlatform } from '@ghostfolio/common/types';

export interface CreateOrUpdateActivityDialogParams {
  accounts: AccountWithPlatform[];
  activity: Partial<Omit<Activity, 'assetProfile' | 'id' | 'unitPrice'>> & {
    assetProfile: Activity['assetProfile'] | null;
    id: string | null;
    unitPrice: number | null;
  };
  reinvestment?: {
    dividendId: string;
    hasDividendReinvestment: boolean;
    priceDate?: string;
  };
  user: User;
}
