import { Prisma } from '@prisma/client';
import { Transform, Type } from 'class-transformer';
import { IsBoolean, IsIn, IsInt, IsOptional, Min } from 'class-validator';

import { ActivitiesFilterDto } from './activities-filter.dto';

export class GetActivitiesDto extends ActivitiesFilterDto {
  @IsBoolean()
  @IsOptional()
  @Transform(({ value }) => {
    if (value === 'true') return true;
    if (value === 'false') return false;
    return value;
  })
  includeGrossAcquisitionContributions?: boolean;

  @IsInt()
  @IsOptional()
  @Min(0)
  @Type(() => Number)
  skip?: number;

  @IsIn(Object.values(Prisma.OrderScalarFieldEnum))
  @IsOptional()
  sortColumn?: keyof typeof Prisma.OrderScalarFieldEnum;

  @IsIn(['asc', 'desc'] as Prisma.SortOrder[])
  @IsOptional()
  sortDirection?: Prisma.SortOrder;

  @IsInt()
  @IsOptional()
  @Min(0)
  @Type(() => Number)
  take?: number;
}
