import { HAS_PERMISSION_KEY } from '@ghostfolio/api/decorators/has-permission.decorator';
import { HasPermissionGuard } from '@ghostfolio/api/guards/has-permission.guard';
import { permissions } from '@ghostfolio/common/permissions';

import { ForbiddenException } from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';

import { EquityAwardsController } from './equity-awards.controller';

describe('EquityAwardsController', () => {
  const service = {
    list: jest.fn(),
    history: jest.fn(),
    save: jest.fn(),
    delete: jest.fn()
  };
  const controller = new EquityAwardsController(service as never);

  beforeEach(() => jest.clearAllMocks());

  it('requires write permissions for creating, editing and deleting awards', () => {
    expect(
      Reflect.getMetadata(GUARDS_METADATA, EquityAwardsController)
    ).toContain(HasPermissionGuard);
    expect(Reflect.getMetadata(HAS_PERMISSION_KEY, controller.create)).toBe(
      permissions.createActivity
    );
    expect(Reflect.getMetadata(HAS_PERMISSION_KEY, controller.update)).toBe(
      permissions.updateActivity
    );
    expect(Reflect.getMetadata(HAS_PERMISSION_KEY, controller.delete)).toBe(
      permissions.deleteActivity
    );
  });

  it('uses the authenticated owner for award requests', () => {
    const request = { headers: {}, user: { id: 'owner' } } as never;
    controller.list(request);
    controller.history(request, '2024-01-01', '2024-01-02');
    expect(service.list).toHaveBeenCalledWith('owner', undefined);
    expect(service.history).toHaveBeenCalledWith(
      'owner',
      '2024-01-01',
      '2024-01-02'
    );
  });

  it.each([
    { headers: { 'impersonation-id': 'other' } },
    { headers: {}, adminSwitchActorId: 'admin' },
    { headers: {}, impersonationOfBearerToken: {} }
  ])('refuses private awards to delegated requests', (context) => {
    const request = { ...context, user: { id: 'owner' } } as never;
    expect(() => controller.list(request)).toThrow(ForbiddenException);
    expect(() =>
      controller.history(request, '2024-01-01', '2024-01-02')
    ).toThrow(ForbiddenException);
    expect(() => controller.create(request, {} as never)).toThrow(
      ForbiddenException
    );
    expect(() => controller.update(request, 'award', {} as never)).toThrow(
      ForbiddenException
    );
    expect(() => controller.delete(request, 'award')).toThrow(
      ForbiddenException
    );
    expect(service.list).not.toHaveBeenCalled();
    expect(service.history).not.toHaveBeenCalled();
    expect(service.save).not.toHaveBeenCalled();
    expect(service.delete).not.toHaveBeenCalled();
  });
});
