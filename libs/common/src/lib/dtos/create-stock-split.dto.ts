import { IsAfter1970Constraint } from '@ghostfolio/common/validator-constraints/is-after-1970';
import { IsSplitRatioConstraint } from '@ghostfolio/common/validator-constraints/is-split-ratio';
import { DataSource } from '@ghostfolio/prisma/enums';

import { IsEnum, IsInt, IsISO8601, IsString, Validate } from 'class-validator';

export class CreateStockSplitDto {
  @IsEnum(DataSource)
  dataSource: DataSource;

  /**
   * The date the split becomes effective. Activities before this date are
   * adjusted.
   */
  @IsISO8601()
  @Validate(IsAfter1970Constraint)
  date: string;

  /**
   * The number of shares held before the split, for example 1 for a 4:1 split
   */
  @IsInt()
  denominator: number;

  /**
   * The number of shares held after the split, for example 4 for a 4:1 split
   */
  @IsInt()
  @Validate(IsSplitRatioConstraint)
  numerator: number;

  @IsString()
  symbol: string;
}
