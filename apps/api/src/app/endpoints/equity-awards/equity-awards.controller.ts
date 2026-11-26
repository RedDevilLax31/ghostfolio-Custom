import { HasPermission } from '@ghostfolio/api/decorators/has-permission.decorator';
import { HasPermissionGuard } from '@ghostfolio/api/guards/has-permission.guard';
import { TransformDataSourceInRequestInterceptor } from '@ghostfolio/api/interceptors/transform-data-source-in-request/transform-data-source-in-request.interceptor';
import { TransformDataSourceInResponseInterceptor } from '@ghostfolio/api/interceptors/transform-data-source-in-response/transform-data-source-in-response.interceptor';
import { EquityAwardDto } from '@ghostfolio/common/dtos';
import { permissions } from '@ghostfolio/common/permissions';
import type { RequestWithUser } from '@ghostfolio/common/types';

import {
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Param,
  Post,
  Put,
  Query,
  Req,
  UseGuards,
  UseInterceptors
} from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';

import { EquityAwardsService } from './equity-awards.service';

@Controller('equity-awards')
@UseGuards(AuthGuard('jwt'), HasPermissionGuard)
@UseInterceptors(
  TransformDataSourceInRequestInterceptor,
  TransformDataSourceInResponseInterceptor
)
export class EquityAwardsController {
  public constructor(private readonly awards: EquityAwardsService) {}

  @Get()
  public list(@Req() request: RequestWithUser) {
    return this.awards.list(this.ownerId(request), request.user.subscription);
  }

  @Get('history')
  public history(
    @Req() request: RequestWithUser,
    @Query('from') from: string,
    @Query('to') to: string
  ) {
    return this.awards.history(this.ownerId(request), from, to);
  }

  @Post()
  @HasPermission(permissions.createActivity)
  public create(@Req() request: RequestWithUser, @Body() data: EquityAwardDto) {
    return this.awards.save(
      this.ownerId(request),
      data,
      request.user.subscription
    );
  }

  @Put(':id')
  @HasPermission(permissions.updateActivity)
  public update(
    @Req() request: RequestWithUser,
    @Param('id') id: string,
    @Body() data: EquityAwardDto
  ) {
    return this.awards.save(
      this.ownerId(request),
      data,
      request.user.subscription,
      id
    );
  }

  @Delete(':id')
  @HasPermission(permissions.deleteActivity)
  public delete(@Req() request: RequestWithUser, @Param('id') id: string) {
    return this.awards.delete(this.ownerId(request), id);
  }

  private ownerId(request: RequestWithUser) {
    if (
      request.headers['impersonation-id'] ||
      request.adminSwitchActorId ||
      request.impersonationOfBearerToken
    ) {
      throw new ForbiddenException();
    }
    return request.user.id;
  }
}
