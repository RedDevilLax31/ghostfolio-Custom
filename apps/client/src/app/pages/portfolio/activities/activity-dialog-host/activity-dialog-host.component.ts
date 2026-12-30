import { UserService } from '@ghostfolio/client/services/user/user.service';
import { TAG_ID_DIVIDEND_REINVESTMENT } from '@ghostfolio/common/config';
import { CreateOrderDto, UpdateOrderDto } from '@ghostfolio/common/dtos';
import { Activity, User } from '@ghostfolio/common/interfaces';
import { hasPermission, permissions } from '@ghostfolio/common/permissions';
import { internalRoutes } from '@ghostfolio/common/routes/routes';
import { Scope, hasScope, scopes } from '@ghostfolio/common/scopes';
import { NotificationService } from '@ghostfolio/ui/notifications';
import { DataService, PresentationModeService } from '@ghostfolio/ui/services';

import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  OnDestroy,
  OnInit,
  inject
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { MatDialog, MatDialogRef } from '@angular/material/dialog';
import { ActivatedRoute, Router } from '@angular/router';
import { DeviceDetectorService } from 'ngx-device-detector';
import { EMPTY, Observable, of, Subject } from 'rxjs';
import {
  catchError,
  distinctUntilChanged,
  map,
  switchMap,
  takeUntil,
  tap
} from 'rxjs/operators';

import { GfCreateOrUpdateActivityDialogComponent } from '../create-or-update-activity-dialog/create-or-update-activity-dialog.component';
import { CreateOrUpdateActivityDialogParams } from '../create-or-update-activity-dialog/interfaces/interfaces';
import { ActivityDialogMode } from './types/activity-dialog-mode.type';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  selector: 'gf-activity-dialog-host',
  template: ''
})
export class GfActivityDialogHostComponent implements OnDestroy, OnInit {
  private dialogRef: MatDialogRef<GfCreateOrUpdateActivityDialogComponent>;

  private readonly dialogClosed = new Subject<void>();

  private readonly dataService = inject(DataService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly deviceDetectorService = inject(DeviceDetectorService);
  private readonly dialog = inject(MatDialog);
  private readonly notificationService = inject(NotificationService);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly presentationMode = inject(PresentationModeService);
  private readonly userService = inject(UserService);

  public ngOnInit() {
    if (!this.presentationMode.allowMonetaryEditing()) {
      this.navigateBack();
      return;
    }

    const mode = this.route.snapshot.data.mode as ActivityDialogMode;

    // The router reuses this component when only the activity id changes, so
    // the parameters are observed instead of read from the snapshot once
    this.route.paramMap
      .pipe(
        map((paramMap) => {
          return paramMap.get('activityId');
        }),
        distinctUntilChanged(),
        tap(() => {
          this.closeDialog();
        }),
        switchMap((activityId) => {
          const activity$: Observable<Activity | undefined> = activityId
            ? this.dataService.fetchActivity(activityId)
            : of(undefined);

          return this.userService.get().pipe(
            switchMap((user) => {
              return activity$.pipe(
                map((activity) => {
                  return { activity, user };
                })
              );
            }),
            catchError(() => {
              if (mode === 'reinvest') {
                this.notificationService.alert({
                  title: $localize`Could not load the dividend reinvestment.`
                });
              }
              this.navigateBack();

              return EMPTY;
            })
          );
        }),
        takeUntilDestroyed(this.destroyRef)
      )
      .subscribe(({ activity, user }) => {
        if (!this.presentationMode.allowMonetaryEditing()) {
          this.navigateBack();
          return;
        }

        if (mode === 'update') {
          if (
            !activity ||
            !hasPermission(user?.permissions, permissions.updateActivity) ||
            this.isWriteRestricted(user, scopes.activityUpdate)
          ) {
            this.navigateBack();

            return;
          }

          this.openDialog({ activity, user, isUpdate: true });

          return;
        }

        if (mode === 'clone' && !activity) {
          this.navigateBack();

          return;
        }

        // Cloning creates a new activity as well
        if (
          !hasPermission(user?.permissions, permissions.createActivity) ||
          this.isWriteRestricted(user, scopes.activityCreate)
        ) {
          this.navigateBack();

          return;
        }

        if (mode === 'reinvest') {
          if (activity?.type !== 'DIVIDEND') {
            this.navigateBack();
            return;
          }
          this.dataService
            .fetchDividendReinvestmentEstimate(activity.id)
            .pipe(
              takeUntil(this.dialogClosed),
              takeUntilDestroyed(this.destroyRef)
            )
            .subscribe({
              error: () => {
                this.notificationService.alert({
                  title: $localize`Could not load the dividend reinvestment.`
                });
                this.navigateBack();
              },
              next: (estimate) => {
                this.openDialog({
                  activity: {
                    ...activity,
                    id: null,
                    type: 'BUY',
                    fee: 0,
                    comment: null,
                    quantity: estimate.quantity,
                    unitPrice: estimate.unitPrice ?? null,
                    tags: [
                      {
                        id: TAG_ID_DIVIDEND_REINVESTMENT,
                        name: 'Dividend Reinvestment',
                        userId: null
                      }
                    ]
                  },
                  isUpdate: false,
                  reinvestment: {
                    dividendId: activity.id,
                    hasDividendReinvestment: estimate.hasDividendReinvestment,
                    priceDate: estimate.priceDate
                  },
                  user
                });
              }
            });
          return;
        }

        this.openDialog({
          user,
          activity: {
            ...activity,
            accountId: activity?.accountId,
            assetProfile: activity?.assetProfile ?? null,
            date: new Date(),
            fee: 0,
            id: null,
            type: activity?.type ?? 'BUY',
            unitPrice: null
          },
          isUpdate: false
        });
      });
  }

  public ngOnDestroy() {
    // The dialog lives in an overlay outside of this component, so it needs to
    // be closed explicitly when leaving the route (for example via the browser
    // navigation)
    this.dialogRef?.close();

    this.dialogClosed.complete();
  }

  private closeDialog() {
    // Tear down the subscription of the dialog which is about to be replaced,
    // so that its result is not mistaken for the user closing it
    this.dialogClosed.next();

    this.dialogRef?.close();
  }

  private isWriteRestricted(user: User, requiredScope: Scope) {
    return (
      !hasScope(user?.scopes, requiredScope) ||
      !!user?.settings?.isRestrictedView
    );
  }

  private navigateBack() {
    void this.router.navigate(
      internalRoutes.portfolio.subRoutes.activities.routerLink
    );
  }

  private openDialog({
    activity,
    isUpdate,
    reinvestment,
    user
  }: {
    activity: CreateOrUpdateActivityDialogParams['activity'];
    isUpdate: boolean;
    reinvestment?: CreateOrUpdateActivityDialogParams['reinvestment'];
    user: User;
  }) {
    const deviceType = this.deviceDetectorService.getDeviceInfo().deviceType;

    const dialogRef = this.dialog.open<
      GfCreateOrUpdateActivityDialogComponent,
      CreateOrUpdateActivityDialogParams
    >(GfCreateOrUpdateActivityDialogComponent, {
      autoFocus: 'first-tabbable',
      data: {
        activity,
        reinvestment,
        user,
        accounts: user?.accounts
      },
      height: deviceType === 'mobile' ? '98dvh' : '80vh',
      panelClass: deviceType === 'mobile' ? 'gf-mobile-dialog' : undefined,
      width: deviceType === 'mobile' ? '100vw' : '50rem'
    });

    this.dialogRef = dialogRef;

    dialogRef
      .afterClosed()
      .pipe(takeUntil(this.dialogClosed), takeUntilDestroyed(this.destroyRef))
      .subscribe(
        (
          result:
            CreateOrderDto | UpdateOrderDto | { reinvestmentSaved: true } | null
        ) => {
          if (!result) {
            this.navigateBack();

            return;
          }

          if ('reinvestmentSaved' in result) {
            this.userService.get(true).subscribe();
            this.navigateBack();
            return;
          }

          const request$: Observable<unknown> = isUpdate
            ? this.dataService.putActivity(result as UpdateOrderDto)
            : this.dataService.postActivity(result);

          request$.pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
            error: () => {
              this.notificationService.alert({
                title: $localize`Oops! Something went wrong.`
              });

              this.navigateBack();
            },
            next: () => {
              // Deliberately not bound to the destroy reference: navigating back
              // destroys this component and the refreshed user is what makes the
              // activities page reload its data
              this.userService.get(true).subscribe();

              this.navigateBack();
            }
          });
        }
      );
  }
}
