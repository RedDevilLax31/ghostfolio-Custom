import { Type } from 'class-transformer';
import { ArrayMinSize, IsArray, IsUUID, ValidateNested } from 'class-validator';

class DividendReinvestmentLinkDto {
  @IsUUID('4')
  buyId: string;

  @IsUUID('4')
  dividendId: string;
}

export class LinkDividendReinvestmentsDto {
  @ArrayMinSize(1)
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => DividendReinvestmentLinkDto)
  links: DividendReinvestmentLinkDto[];
}
