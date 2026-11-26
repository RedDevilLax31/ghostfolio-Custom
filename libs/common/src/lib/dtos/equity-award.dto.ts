import {
  COMMENT_MAXIMUM_LENGTH,
  SYMBOL_MAXIMUM_LENGTH
} from '@ghostfolio/common/config';
import {
  DataSource,
  EquityAwardAdjustmentType,
  EquityAwardType
} from '@ghostfolio/prisma/enums';

import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsEnum,
  IsISO8601,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  Min,
  ValidateNested
} from 'class-validator';

export class EquityAwardVestingDto {
  @IsISO8601({ strict: true })
  date: string;

  @IsNumber()
  @Min(0.00000001)
  quantity: number;
}

export class EquityAwardAdjustmentDto extends EquityAwardVestingDto {
  @IsEnum(EquityAwardAdjustmentType)
  type: EquityAwardAdjustmentType;
}

export class EquityAwardDto {
  @IsOptional()
  @IsString()
  accountId?: string | null;

  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  employer: string;

  @IsEnum(EquityAwardType)
  type: EquityAwardType;

  @IsEnum(DataSource)
  dataSource: DataSource;

  @IsString()
  @IsNotEmpty()
  @MaxLength(SYMBOL_MAXIMUM_LENGTH)
  symbol: string;

  @IsISO8601({ strict: true })
  grantDate: string;

  @IsNumber()
  @Min(0.00000001)
  quantity: number;

  @IsNumber()
  @Min(0)
  grantPrice: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  strikePrice?: number | null;

  @IsOptional()
  @IsISO8601({ strict: true })
  expirationDate?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(COMMENT_MAXIMUM_LENGTH)
  comment?: string | null;

  @IsArray()
  @ArrayMaxSize(1000)
  @ValidateNested({ each: true })
  @Type(() => EquityAwardVestingDto)
  vesting: EquityAwardVestingDto[];

  @IsArray()
  @ArrayMaxSize(1000)
  @ValidateNested({ each: true })
  @Type(() => EquityAwardAdjustmentDto)
  adjustments: EquityAwardAdjustmentDto[];
}

export class EquityAwardBackupDto extends EquityAwardDto {
  @IsUUID()
  backupId: string;

  @IsOptional()
  @IsArray()
  @ArrayUnique((price: EquityAwardBackupPriceDto) =>
    typeof price?.date === 'string' ? price.date.slice(0, 10) : price?.date
  )
  @ValidateNested({ each: true })
  @Type(() => EquityAwardBackupPriceDto)
  marketData?: EquityAwardBackupPriceDto[];
}

export class EquityAwardBackupPriceDto {
  @IsISO8601({ strict: true })
  date: string;

  @IsNumber()
  @Min(0)
  marketPrice: number;

  @IsBoolean()
  isCarriedForward: boolean;
}
