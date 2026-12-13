import { Filter } from '@ghostfolio/common/interfaces';
import { DateRange } from '@ghostfolio/common/types';

export interface DividendHelpDialogParams {
  activityTypes?: string[];
  deviceType: string;
  draftsOnly: boolean;
  filters: Filter[];
  range?: DateRange;
}

export interface DividendHelpDialogResult {
  withRefresh: boolean;
}
