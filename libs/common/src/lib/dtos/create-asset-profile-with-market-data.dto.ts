import { MarketData } from '@ghostfolio/common/interfaces';
import { DataSource } from '@ghostfolio/prisma/enums';

import { Type } from 'class-transformer';
import {
  ArrayUnique,
  IsArray,
  IsDateString,
  IsIn,
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
  Min,
  ValidateNested
} from 'class-validator';

import { CreateAssetProfileDto } from './create-asset-profile.dto';

export class Plan401kBackupPriceDto {
  @IsDateString()
  date: string;

  @IsNumber()
  @Min(0.00000001)
  marketPrice: number;
}

export class Plan401kBackupEstimateDto extends Plan401kBackupPriceDto {
  @IsIn(['CALIBRATED', 'DIRECT', 'RETROSPECTIVE'])
  kind: 'CALIBRATED' | 'DIRECT' | 'RETROSPECTIVE';

  @IsString()
  proxySymbol: string;

  @IsDateString()
  @IsOptional()
  proxyQuoteAt?: string | null;
}

export class Plan401kBackupDto {
  @IsString()
  @IsOptional()
  proxySymbol?: string | null;

  @IsString()
  @IsOptional()
  priorProxySymbol?: string | null;

  @IsDateString()
  @IsOptional()
  proxyEffectiveDate?: string | null;

  @IsDateString()
  @IsOptional()
  lastRefreshAt?: string | null;

  @IsString()
  @IsOptional()
  lastError?: string | null;

  @IsArray()
  @ArrayUnique((price: Plan401kBackupPriceDto) =>
    typeof price?.date === 'string' ? price.date.slice(0, 10) : price?.date
  )
  @ValidateNested({ each: true })
  @Type(() => Plan401kBackupPriceDto)
  observations: Plan401kBackupPriceDto[];

  @IsArray()
  @ArrayUnique((price: Plan401kBackupEstimateDto) =>
    typeof price?.date === 'string' ? price.date.slice(0, 10) : price?.date
  )
  @ValidateNested({ each: true })
  @Type(() => Plan401kBackupEstimateDto)
  estimates: Plan401kBackupEstimateDto[];

  @IsArray()
  @IsDateString({}, { each: true })
  @ArrayUnique((date: string) =>
    typeof date === 'string' ? date.slice(0, 10) : date
  )
  distributions: string[];
}

export class CreateAssetProfileWithMarketDataDto extends CreateAssetProfileDto {
  @IsIn([DataSource.MANUAL], {
    message: `dataSource must be '${DataSource.MANUAL}'`
  })
  override dataSource: DataSource;

  @IsArray()
  @IsOptional()
  marketData?: MarketData[];

  @IsArray()
  @IsDateString({}, { each: true })
  @IsOptional()
  plan401kDistributionDates?: string[];

  @IsOptional()
  @IsObject()
  @ValidateNested()
  @Type(() => Plan401kBackupDto)
  plan401k?: Plan401kBackupDto;
}
