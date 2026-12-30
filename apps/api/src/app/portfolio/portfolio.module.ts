import { PerformanceLoggingModule } from '@ghostfolio/api/interceptors/performance-logging/performance-logging.module';
import { RedactValuesInResponseModule } from '@ghostfolio/api/interceptors/redact-values-in-response/redact-values-in-response.module';
import { TransformDataSourceInRequestModule } from '@ghostfolio/api/interceptors/transform-data-source-in-request/transform-data-source-in-request.module';
import { TransformDataSourceInResponseModule } from '@ghostfolio/api/interceptors/transform-data-source-in-response/transform-data-source-in-response.module';
import { ActivitiesModule } from '@ghostfolio/api/services/activities/activities.module';
import { ApiModule } from '@ghostfolio/api/services/api/api.module';
import { ConfigurationModule } from '@ghostfolio/api/services/configuration/configuration.module';
import { ImpersonationModule } from '@ghostfolio/api/services/impersonation/impersonation.module';
import { Plan401kProxyModule } from '@ghostfolio/api/services/plan-401k-proxy/plan-401k-proxy.module';
import { PortfolioModule as PortfolioServiceModule } from '@ghostfolio/api/services/portfolio/portfolio.module';

import { Module } from '@nestjs/common';

import { PortfolioController } from './portfolio.controller';

@Module({
  controllers: [PortfolioController],
  imports: [
    ActivitiesModule,
    ApiModule,
    ConfigurationModule,
    ImpersonationModule,
    PerformanceLoggingModule,
    Plan401kProxyModule,
    PortfolioServiceModule,
    RedactValuesInResponseModule,
    TransformDataSourceInRequestModule,
    TransformDataSourceInResponseModule
  ]
})
export class PortfolioModule {}
