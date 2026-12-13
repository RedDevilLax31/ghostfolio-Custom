import { IsBoolean } from 'class-validator';

import { CreateOrderDto } from './create-order.dto';

export class CreateDividendReinvestmentActivityDto extends CreateOrderDto {
  @IsBoolean()
  allowUnlinked: boolean;
}
