import { ArrayMinSize, ArrayUnique, IsArray, IsUUID } from 'class-validator';

export class CreateDividendReinvestmentsDto {
  @ArrayUnique()
  @ArrayMinSize(1)
  @IsArray()
  @IsUUID('4', { each: true })
  dividendIds: string[];
}
