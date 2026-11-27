import { TransformDataSourceInRequestModule } from '@ghostfolio/api/interceptors/transform-data-source-in-request/transform-data-source-in-request.module';
import { TransformDataSourceInResponseModule } from '@ghostfolio/api/interceptors/transform-data-source-in-response/transform-data-source-in-response.module';
import { DataProviderModule } from '@ghostfolio/api/services/data-provider/data-provider.module';
import { MarketDataModule } from '@ghostfolio/api/services/market-data/market-data.module';
import { PrismaModule } from '@ghostfolio/api/services/prisma/prisma.module';
import { DataGatheringQueueModule } from '@ghostfolio/api/services/queues/data-gathering/data-gathering.module';

import { Module } from '@nestjs/common';

import { EquityAwardsController } from './equity-awards.controller';
import { EquityAwardsService } from './equity-awards.service';

@Module({
  imports: [
    DataProviderModule,
    MarketDataModule,
    PrismaModule,
    DataGatheringQueueModule,
    TransformDataSourceInRequestModule,
    TransformDataSourceInResponseModule
  ],
  controllers: [EquityAwardsController],
  providers: [EquityAwardsService],
  exports: [EquityAwardsService]
})
export class EquityAwardsModule {}
