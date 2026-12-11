import { ConfigurationModule } from '@ghostfolio/api/services/configuration/configuration.module';
import { ConfigurationService } from '@ghostfolio/api/services/configuration/configuration.service';
import { Plan401kProxyModule } from '@ghostfolio/api/services/plan-401k-proxy/plan-401k-proxy.module';
import { Plan401kProxyService } from '@ghostfolio/api/services/plan-401k-proxy/plan-401k-proxy.service';
import { PropertyModule } from '@ghostfolio/api/services/property/property.module';
import { PropertyService } from '@ghostfolio/api/services/property/property.service';
import { DataGatheringQueueModule } from '@ghostfolio/api/services/queues/data-gathering/data-gathering.module';
import { DataGatheringService } from '@ghostfolio/api/services/queues/data-gathering/data-gathering.service';
import { StatisticsGatheringQueueModule } from '@ghostfolio/api/services/queues/statistics-gathering/statistics-gathering.module';
import { StatisticsGatheringService } from '@ghostfolio/api/services/queues/statistics-gathering/statistics-gathering.service';
import { TwitterBotModule } from '@ghostfolio/api/services/twitter-bot/twitter-bot.module';
import { TwitterBotService } from '@ghostfolio/api/services/twitter-bot/twitter-bot.service';
import { UserModule } from '@ghostfolio/api/services/user/user.module';
import { UserService } from '@ghostfolio/api/services/user/user.service';

import { Logger, Module } from '@nestjs/common';

import { CronService } from './cron.service';

@Module({
  imports: [
    ConfigurationModule,
    DataGatheringQueueModule,
    Plan401kProxyModule,
    PropertyModule,
    StatisticsGatheringQueueModule,
    TwitterBotModule,
    UserModule
  ],
  providers: [
    {
      inject: [
        ConfigurationService,
        DataGatheringService,
        PropertyService,
        StatisticsGatheringService,
        TwitterBotService,
        UserService,
        Plan401kProxyService
      ],
      provide: CronService,
      useFactory: (
        configurationService: ConfigurationService,
        dataGatheringService: DataGatheringService,
        propertyService: PropertyService,
        statisticsGatheringService: StatisticsGatheringService,
        twitterBotService: TwitterBotService,
        userService: UserService,
        plan401kProxyService: Plan401kProxyService
      ) => {
        if (!configurationService.get('ENABLE_FEATURE_CRON')) {
          Logger.log('Scheduled cron jobs are disabled', 'CronService');

          return null;
        }

        return new CronService(
          configurationService,
          dataGatheringService,
          propertyService,
          statisticsGatheringService,
          twitterBotService,
          userService,
          plan401kProxyService
        );
      }
    }
  ]
})
export class CronModule {}
