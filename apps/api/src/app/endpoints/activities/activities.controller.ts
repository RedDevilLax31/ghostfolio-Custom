import { HasPermission } from '@ghostfolio/api/decorators/has-permission.decorator';
import { Impersonation } from '@ghostfolio/api/decorators/impersonation.decorator';
import { RequiresScope } from '@ghostfolio/api/decorators/requires-scope.decorator';
import { isActivityInFuture } from '@ghostfolio/api/helper/activity.helper';
import { isDataGatheringSupported } from '@ghostfolio/api/helper/data-source.helper';
import { RedactValuesInResponseInterceptor } from '@ghostfolio/api/interceptors/redact-values-in-response/redact-values-in-response.interceptor';
import { TransformDataSourceInRequestInterceptor } from '@ghostfolio/api/interceptors/transform-data-source-in-request/transform-data-source-in-request.interceptor';
import { TransformDataSourceInResponseInterceptor } from '@ghostfolio/api/interceptors/transform-data-source-in-response/transform-data-source-in-response.interceptor';
import { ActivitiesService } from '@ghostfolio/api/services/activities/activities.service';
import { ApiService } from '@ghostfolio/api/services/api/api.service';
import { DataProviderService } from '@ghostfolio/api/services/data-provider/data-provider.service';
import { DataGatheringService } from '@ghostfolio/api/services/queues/data-gathering/data-gathering.service';
import { SymbolProfileService } from '@ghostfolio/api/services/symbol-profile/symbol-profile.service';
import { getIntervalFromDateRange } from '@ghostfolio/common/calculation-helper';
import {
  DATA_GATHERING_QUEUE_PRIORITY_HIGH,
  NON_INVESTMENT_ACTIVITY_TYPES
} from '@ghostfolio/common/config';
import {
  CreateDividendReinvestmentsDto,
  CreateDividendReinvestmentActivityDto,
  CreateOrderDto,
  CreateStockSplitDto,
  LinkDividendReinvestmentsDto,
  UpdateOrderDto
} from '@ghostfolio/common/dtos';
import { SubscriptionType } from '@ghostfolio/common/enums';
import { getAssetProfileIdentifier } from '@ghostfolio/common/helper';
import {
  ActivityAssetOption,
  ActivitiesResponse,
  ActivityResponse,
  CreateActivityResponse,
  DeleteOrUpdateActivityResponse
} from '@ghostfolio/common/interfaces';
import { permissions } from '@ghostfolio/common/permissions';
import { scopes } from '@ghostfolio/common/scopes';
import type { ImpersonationContext } from '@ghostfolio/common/types';

import {
  Body,
  Controller,
  Delete,
  Get,
  HttpException,
  Param,
  Post,
  Put,
  Query,
  UseInterceptors
} from '@nestjs/common';
import { Order } from '@prisma/client';
import { parseISO } from 'date-fns';
import { StatusCodes, getReasonPhrase } from 'http-status-codes';
import { omit, pick } from 'lodash-es';

import { ActivitiesFilterDto } from './activities-filter.dto';
import { GetActivitiesDto } from './get-activities.dto';

@Controller('activities')
export class ActivitiesController {
  public constructor(
    private readonly activitiesService: ActivitiesService,
    private readonly apiService: ApiService,
    private readonly dataProviderService: DataProviderService,
    private readonly dataGatheringService: DataGatheringService,
    private readonly symbolProfileService: SymbolProfileService
  ) {}

  @Get('assets')
  @RequiresScope(scopes.activityRead)
  @UseInterceptors(TransformDataSourceInResponseInterceptor)
  public getActivityAssetOptions(
    @Impersonation() { userId }: ImpersonationContext
  ): Promise<ActivityAssetOption[]> {
    return this.activitiesService.getActivityAssetOptions({ userId });
  }

  @Delete()
  @HasPermission(permissions.deleteActivity)
  @RequiresScope(scopes.activityDelete)
  @UseInterceptors(TransformDataSourceInRequestInterceptor)
  public async deleteActivities(
    @Impersonation() { userId }: ImpersonationContext,
    @Query()
    {
      accounts,
      activityTypes,
      assetClasses,
      dataSource,
      draftsOnly,
      range,
      symbol,
      tags
    }: ActivitiesFilterDto
  ): Promise<number> {
    let endDate: Date | undefined;
    let startDate: Date | undefined;

    if (range) {
      ({ endDate, startDate } = getIntervalFromDateRange({
        dateRange: range
      }));
    }

    const filters = this.apiService.buildFiltersFromQueryParams({
      filterByAccounts: accounts,
      filterByAssetClasses: assetClasses,
      filterByDataSource: dataSource,
      filterBySymbol: symbol,
      filterByTags: tags
    });

    return this.activitiesService.deleteActivities({
      draftsOnly,
      endDate,
      filters,
      startDate,
      userId,
      types: activityTypes
    });
  }

  @Delete(':id')
  @HasPermission(permissions.deleteActivity)
  @RequiresScope(scopes.activityDelete)
  @UseInterceptors(RedactValuesInResponseInterceptor)
  public async deleteActivity(
    @Impersonation() { userId }: ImpersonationContext,
    @Param('id') id: string
  ): Promise<DeleteOrUpdateActivityResponse> {
    const activity = await this.activitiesService.order({
      id,
      userId
    });

    if (!activity) {
      throw new HttpException(
        getReasonPhrase(StatusCodes.NOT_FOUND),
        StatusCodes.NOT_FOUND
      );
    }

    const deletedActivity = await this.activitiesService.deleteActivity({
      id
    });

    return this.getDeleteOrUpdateActivityResponse(deletedActivity);
  }

  @Get()
  @RequiresScope(scopes.activityRead)
  @UseInterceptors(RedactValuesInResponseInterceptor)
  @UseInterceptors(TransformDataSourceInRequestInterceptor)
  @UseInterceptors(TransformDataSourceInResponseInterceptor)
  public async getAllActivities(
    @Impersonation() { userId, userSettings }: ImpersonationContext,
    @Query()
    {
      accounts,
      activityTypes,
      assetClasses,
      dataSource,
      draftsOnly,
      includeGrossAcquisitionContributions,
      range,
      skip,
      sortColumn,
      sortDirection,
      symbol,
      tags,
      take
    }: GetActivitiesDto
  ): Promise<ActivitiesResponse> {
    let endDate: Date | undefined;
    let startDate: Date | undefined;

    if (range) {
      ({ endDate, startDate } = getIntervalFromDateRange({
        dateRange: range
      }));
    }

    const filters = this.apiService.buildFiltersFromQueryParams({
      filterByAccounts: accounts,
      filterByAssetClasses: assetClasses,
      filterByDataSource: dataSource,
      filterBySymbol: symbol,
      filterByTags: tags
    });

    const { activities, count } = await this.activitiesService.getActivities({
      draftsOnly,
      endDate,
      filters,
      skip,
      sortColumn,
      sortDirection,
      startDate,
      take,
      userId,
      includeDrafts: true,
      types: activityTypes,
      userCurrency: userSettings.baseCurrency,
      withExcludedAccountsAndActivities: true
    });

    if (!includeGrossAcquisitionContributions) {
      return { activities, count };
    }

    const grossAcquisitionContributions =
      await this.activitiesService.getGrossAcquisitionContributions({
        draftsOnly,
        endDate,
        filters,
        startDate,
        types: activityTypes,
        userCurrency: userSettings.baseCurrency,
        userId
      });

    return { activities, count, grossAcquisitionContributions };
  }

  @Post('dividend-reinvestments/review')
  @HasPermission(permissions.updateActivity)
  @RequiresScope(scopes.activityUpdate)
  @UseInterceptors(TransformDataSourceInRequestInterceptor)
  public async reviewDividendReinvestments(
    @Impersonation() { userId }: ImpersonationContext,
    @Query()
    {
      accounts,
      activityTypes,
      assetClasses,
      dataSource,
      draftsOnly,
      range,
      symbol,
      tags
    }: ActivitiesFilterDto
  ) {
    let endDate: Date | undefined;
    let startDate: Date | undefined;

    if (range) {
      ({ endDate, startDate } = getIntervalFromDateRange({
        dateRange: range
      }));
    }

    const filters = this.apiService.buildFiltersFromQueryParams({
      filterByAccounts: accounts,
      filterByAssetClasses: assetClasses,
      filterByDataSource: dataSource,
      filterBySymbol: symbol,
      filterByTags: tags
    });

    return this.activitiesService.reviewDividendReinvestments({
      activityTypes,
      draftsOnly,
      endDate,
      filters,
      startDate,
      userId
    });
  }

  @Post('dividend-reinvestments/create')
  @HasPermission(permissions.createActivity)
  @RequiresScope(scopes.activityCreate)
  public async createDividendReinvestments(
    @Body() { dividendIds }: CreateDividendReinvestmentsDto,
    @Impersonation() { userId }: ImpersonationContext
  ) {
    return this.activitiesService.createDividendReinvestments({
      dividendIds,
      userId
    });
  }

  @Post('dividend-reinvestments/link')
  @HasPermission(permissions.updateActivity)
  @RequiresScope(scopes.activityUpdate)
  public async linkDividendReinvestments(
    @Body() { links }: LinkDividendReinvestmentsDto,
    @Impersonation() { userId }: ImpersonationContext
  ) {
    return this.activitiesService.linkDividendReinvestments({
      links,
      userId
    });
  }

  @Get(':id/dividend-reinvestment-estimate')
  @HasPermission(permissions.createActivity)
  @RequiresScope(scopes.activityRead)
  @UseInterceptors(RedactValuesInResponseInterceptor)
  public getDividendReinvestmentEstimate(
    @Impersonation() { userId }: ImpersonationContext,
    @Param('id') dividendId: string
  ) {
    return this.activitiesService.getDividendReinvestmentEstimate({
      dividendId,
      userId
    });
  }

  @Post(':id/dividend-reinvestment')
  @HasPermission(permissions.createActivity)
  @RequiresScope(scopes.activityCreate)
  @UseInterceptors(RedactValuesInResponseInterceptor)
  @UseInterceptors(TransformDataSourceInRequestInterceptor)
  @UseInterceptors(TransformDataSourceInResponseInterceptor)
  public async createDividendReinvestmentActivity(
    @Body() { allowUnlinked, ...data }: CreateDividendReinvestmentActivityDto,
    @Impersonation() context: ImpersonationContext,
    @Param('id') dividendId: string
  ): Promise<CreateActivityResponse> {
    return this.createActivity(data, context, { allowUnlinked, dividendId });
  }

  @Get(':id')
  @RequiresScope(scopes.activityRead)
  @UseInterceptors(RedactValuesInResponseInterceptor)
  @UseInterceptors(TransformDataSourceInResponseInterceptor)
  public async getActivityById(
    @Impersonation() { userId, userSettings }: ImpersonationContext,
    @Param('id') id: string
  ): Promise<ActivityResponse> {
    const { activities } = await this.activitiesService.getActivities({
      userId,
      includeDrafts: true,
      userCurrency: userSettings.baseCurrency,
      withExcludedAccountsAndActivities: true
    });

    const activity = activities.find((activity) => {
      return activity.id === id;
    });

    if (!activity) {
      throw new HttpException(
        getReasonPhrase(StatusCodes.NOT_FOUND),
        StatusCodes.NOT_FOUND
      );
    }

    return activity;
  }

  @HasPermission(permissions.updateActivity)
  @Post('split')
  @RequiresScope(scopes.activityUpdate)
  @UseInterceptors(TransformDataSourceInRequestInterceptor)
  public async applyStockSplit(
    @Body() data: CreateStockSplitDto,
    @Impersonation() { userId }: ImpersonationContext
  ): Promise<{ count: number }> {
    return this.activitiesService.applyStockSplit({
      userId,
      dataSource: data.dataSource,
      date: parseISO(data.date),
      denominator: data.denominator,
      numerator: data.numerator,
      symbol: data.symbol
    });
  }

  @HasPermission(permissions.createActivity)
  @Post()
  @RequiresScope(scopes.activityCreate)
  @UseInterceptors(RedactValuesInResponseInterceptor)
  @UseInterceptors(TransformDataSourceInRequestInterceptor)
  @UseInterceptors(TransformDataSourceInResponseInterceptor)
  public async createActivity(
    @Body() data: CreateOrderDto,
    @Impersonation()
    {
      authenticatedUserSubscription,
      userId,
      userSubscription
    }: ImpersonationContext,
    reinvestment?: { allowUnlinked: boolean; dividendId: string }
  ): Promise<CreateActivityResponse> {
    const assetProfiles = await this.validateActivity({
      authenticatedUserSubscription,
      userId,
      userSubscription,
      activityDto: data
    });

    const customCurrency = data.customCurrency;
    const dataSource = data.dataSource;

    const currency =
      assetProfiles[
        getAssetProfileIdentifier({ dataSource, symbol: data.symbol })
      ]?.currency ?? data.currency;

    if (customCurrency) {
      data.currency = customCurrency;

      delete data.customCurrency;
    }

    delete data.dataSource;

    const activityData: Parameters<ActivitiesService['createActivity']>[0] = {
      ...data,
      userId,
      date: parseISO(data.date),
      SymbolProfile: {
        connectOrCreate: {
          create: {
            currency,
            dataSource,
            symbol: data.symbol
          },
          where: {
            dataSource_symbol: {
              dataSource,
              symbol: data.symbol
            }
          }
        }
      },
      tags: data.tags?.map((id) => {
        return { id };
      }),
      user: { connect: { id: userId } }
    };
    const activity = reinvestment
      ? await this.activitiesService.createDividendReinvestmentActivity({
          ...reinvestment,
          data: activityData
        })
      : await this.activitiesService.createActivity(activityData);

    if (
      isDataGatheringSupported(activity.SymbolProfile) &&
      !isActivityInFuture({ date: activity.date })
    ) {
      // Gather symbol data in the background, if the asset profile supports
      // data gathering and the date is not in the future
      this.dataGatheringService.gatherSymbols({
        dataGatheringItems: [
          {
            dataSource: activity.SymbolProfile.dataSource,
            date: activity.date,
            symbol: activity.SymbolProfile.symbol
          }
        ],
        priority: DATA_GATHERING_QUEUE_PRIORITY_HIGH
      });
    }

    const [assetProfile] = await this.symbolProfileService.getSymbolProfiles([
      {
        dataSource: activity.SymbolProfile.dataSource,
        symbol: activity.SymbolProfile.symbol
      }
    ]);

    return { ...omit(activity, ['SymbolProfile']), assetProfile };
  }

  @HasPermission(permissions.updateActivity)
  @Put(':id')
  @RequiresScope(scopes.activityUpdate)
  @UseInterceptors(RedactValuesInResponseInterceptor)
  @UseInterceptors(TransformDataSourceInRequestInterceptor)
  public async updateActivity(
    @Body() data: UpdateOrderDto,
    @Impersonation()
    {
      authenticatedUserSubscription,
      userId,
      userSubscription
    }: ImpersonationContext,
    @Param('id') id: string
  ): Promise<DeleteOrUpdateActivityResponse> {
    const originalActivity = await this.activitiesService.order({
      id,
      userId
    });

    if (!originalActivity) {
      throw new HttpException(
        getReasonPhrase(StatusCodes.NOT_FOUND),
        StatusCodes.NOT_FOUND
      );
    }

    const isAssetProfileConnected =
      !NON_INVESTMENT_ACTIVITY_TYPES.includes(data.type) &&
      !(data.dataSource === 'MANUAL' && data.type === 'BUY');

    if (isAssetProfileConnected) {
      const [originalAssetProfile] =
        await this.symbolProfileService.getSymbolProfilesByIds([
          originalActivity.symbolProfileId
        ]);

      if (
        originalAssetProfile.dataSource !== data.dataSource ||
        originalAssetProfile.symbol !== data.symbol
      ) {
        await this.validateActivity({
          authenticatedUserSubscription,
          userId,
          userSubscription,
          activityDto: data
        });
      }
    }

    const date = parseISO(data.date);

    const accountId = data.accountId;
    const customCurrency = data.customCurrency;
    const dataSource = data.dataSource;

    delete data.accountId;

    if (customCurrency) {
      data.currency = customCurrency;

      delete data.customCurrency;
    }

    delete data.dataSource;

    const activity = await this.activitiesService.updateActivity({
      userId,
      data: {
        ...data,
        date,
        account: accountId
          ? {
              connect: {
                id_userId: { userId, id: accountId }
              }
            }
          : { disconnect: true },
        SymbolProfile: {
          connect: {
            dataSource_symbol: {
              dataSource,
              symbol: data.symbol
            }
          },
          update: {
            assetClass: data.assetClass,
            assetSubClass: data.assetSubClass,
            name: data.symbol
          }
        },
        tags: data.tags?.map((id) => {
          return { id };
        }),
        user: { connect: { id: userId } }
      },
      originalDate: originalActivity.date,
      where: {
        id
      }
    });

    return this.getDeleteOrUpdateActivityResponse(activity);
  }

  private getDeleteOrUpdateActivityResponse(
    activity: Order
  ): DeleteOrUpdateActivityResponse {
    return pick(activity, [
      'accountId',
      'accountUserId',
      'comment',
      'createdAt',
      'currency',
      'date',
      'fee',
      'id',
      'personalContribution',
      'quantity',
      'symbolProfileId',
      'type',
      'unitPrice',
      'updatedAt',
      'userId'
    ]);
  }

  private async validateActivity({
    activityDto: { currency, dataSource, symbol, type },
    authenticatedUserSubscription,
    userId,
    userSubscription
  }: Pick<
    ImpersonationContext,
    'authenticatedUserSubscription' | 'userId' | 'userSubscription'
  > & {
    activityDto: Pick<
      CreateOrderDto,
      'currency' | 'dataSource' | 'symbol' | 'type'
    >;
  }) {
    // Evaluate the more restrictive subscription of the authenticated user
    // and the owner of the activity
    const subscription =
      userSubscription?.type === SubscriptionType.Basic
        ? userSubscription
        : authenticatedUserSubscription;

    try {
      return await this.dataProviderService.validateActivities({
        subscription,
        userId,
        activitiesDto: [{ currency, dataSource, symbol, type }],
        maxActivitiesToImport: 1
      });
    } catch (error) {
      throw new HttpException(
        {
          error: getReasonPhrase(StatusCodes.BAD_REQUEST),
          message: [error.message]
        },
        StatusCodes.BAD_REQUEST
      );
    }
  }
}
