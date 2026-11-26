import { Activity } from '@ghostfolio/common/interfaces';

export interface ImportResponse {
  activities: Activity[];
  equityAwards?: { imported: number; skipped: number };
  skippedActivities?: Activity[];
}
