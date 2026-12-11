import { DataProviderModule } from '@ghostfolio/api/services/data-provider/data-provider.module';
import { PrismaModule } from '@ghostfolio/api/services/prisma/prisma.module';
import { RedisCacheModule } from '@ghostfolio/api/services/redis-cache/redis-cache.module';

import { Module } from '@nestjs/common';

import { Plan401kProxyService } from './plan-401k-proxy.service';

@Module({
  imports: [DataProviderModule, PrismaModule, RedisCacheModule],
  providers: [Plan401kProxyService],
  exports: [Plan401kProxyService]
})
export class Plan401kProxyModule {}
