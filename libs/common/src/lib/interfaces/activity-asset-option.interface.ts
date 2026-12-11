import { DataSource } from '@ghostfolio/prisma/enums';

export interface ActivityAssetOption {
  dataSource: DataSource;
  name: string | null;
  symbol: string;
}
