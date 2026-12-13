import {
  DividendReinvestmentCandidate,
  DividendReinvestmentReviewResponse
} from '@ghostfolio/common/interfaces';
import { GfDialogFooterComponent } from '@ghostfolio/ui/dialog-footer';
import { GfDialogHeaderComponent } from '@ghostfolio/ui/dialog-header';
import { DataService } from '@ghostfolio/ui/services';

import { CommonModule } from '@angular/common';
import { HttpErrorResponse } from '@angular/common/http';
import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  DestroyRef,
  inject
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { MatButtonModule } from '@angular/material/button';
import { MatCheckboxModule } from '@angular/material/checkbox';
import {
  MAT_DIALOG_DATA,
  MatDialogModule,
  MatDialogRef
} from '@angular/material/dialog';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { MatRadioModule } from '@angular/material/radio';
import { map, of, switchMap } from 'rxjs';

import {
  DividendHelpDialogParams,
  DividendHelpDialogResult
} from './interfaces';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'd-flex flex-column h-100' },
  imports: [
    CommonModule,
    GfDialogFooterComponent,
    GfDialogHeaderComponent,
    MatButtonModule,
    MatCheckboxModule,
    MatDialogModule,
    MatProgressSpinnerModule,
    MatRadioModule
  ],
  selector: 'gf-dividend-help-dialog',
  templateUrl: './dividend-help-dialog.html'
})
export class GfDividendHelpDialogComponent {
  protected activities: DividendReinvestmentCandidate[] = [];
  protected readonly dialogTitle = $localize`Dividend Help`;
  protected errorMessage?: string;
  protected hasLoadedReview = false;
  protected isLoading = true;
  protected isSubmitting = false;
  protected readonly selectedBuyByDividendId = new Map<string, string>();
  protected readonly selectedDividendIds = new Set<string>();
  protected readonly data = inject<DividendHelpDialogParams>(MAT_DIALOG_DATA);

  private readonly changeDetectorRef = inject(ChangeDetectorRef);
  private readonly dataService = inject(DataService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly dialogRef =
    inject<
      MatDialogRef<GfDividendHelpDialogComponent, DividendHelpDialogResult>
    >(MatDialogRef);

  public constructor() {
    this.loadReview();
  }

  protected get eligibleCount() {
    return this.activities.filter(({ status }) => status === 'ELIGIBLE').length;
  }

  protected get selectedCount() {
    return this.selectedDividendIds.size + this.selectedBuyByDividendId.size;
  }

  protected get areAllEligibleSelected() {
    return (
      this.eligibleCount > 0 &&
      this.activities
        .filter(({ status }) => status === 'ELIGIBLE')
        .every(({ id }) => this.selectedDividendIds.has(id))
    );
  }

  protected get areSomeEligibleSelected() {
    const selectedEligibleCount = this.activities.filter(
      ({ id, status }) =>
        status === 'ELIGIBLE' && this.selectedDividendIds.has(id)
    ).length;

    return selectedEligibleCount > 0 && !this.areAllEligibleSelected;
  }

  protected onCancel() {
    this.dialogRef.close({ withRefresh: this.hasLoadedReview });
  }

  protected onRetry() {
    this.loadReview();
  }

  protected onSelectAll(checked: boolean) {
    for (const activity of this.activities) {
      if (activity.status !== 'ELIGIBLE') {
        continue;
      }

      if (checked) {
        this.selectedDividendIds.add(activity.id);
      } else {
        this.selectedDividendIds.delete(activity.id);
      }
    }

    this.changeDetectorRef.markForCheck();
  }

  protected onSelectDividend(
    activity: DividendReinvestmentCandidate,
    checked: boolean
  ) {
    if (checked) {
      this.selectedBuyByDividendId.delete(activity.id);
      this.selectedDividendIds.add(activity.id);
    } else {
      this.selectedDividendIds.delete(activity.id);
    }

    this.changeDetectorRef.markForCheck();
  }

  protected onSelectBuy(dividendId: string, buyId: string | null) {
    this.selectedDividendIds.delete(dividendId);

    if (buyId) {
      this.selectedBuyByDividendId.set(dividendId, buyId);
    } else {
      this.selectedBuyByDividendId.delete(dividendId);
    }

    this.changeDetectorRef.markForCheck();
  }

  protected onSubmit() {
    if (this.selectedCount === 0 || this.isSubmitting) {
      return;
    }

    this.isSubmitting = true;
    this.errorMessage = undefined;

    const links = [...this.selectedBuyByDividendId].map(
      ([dividendId, buyId]) => ({ buyId, dividendId })
    );
    const createDividendIds = [...this.selectedDividendIds];
    const linkRequest$ = links.length
      ? this.dataService.linkDividendReinvestments({ links })
      : undefined;

    if (linkRequest$) {
      linkRequest$
        .pipe(
          takeUntilDestroyed(this.destroyRef),
          switchMap((linkResult) => {
            if (createDividendIds.length === 0) {
              return of(linkResult);
            }

            return this.dataService
              .createDividendReinvestments({
                dividendIds: createDividendIds
              })
              .pipe(
                map((createResult) => ({
                  created: createResult.created,
                  linked: linkResult.linked + createResult.linked
                }))
              );
          })
        )
        .subscribe({
          error: (error: unknown) => this.onRequestError(error),
          next: (result) =>
            this.dialogRef.close({
              withRefresh:
                this.hasLoadedReview || result.created > 0 || result.linked > 0
            })
        });
      return;
    }

    this.dataService
      .createDividendReinvestments({ dividendIds: createDividendIds })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        error: (error: unknown) => this.onRequestError(error),
        next: (result) =>
          this.dialogRef.close({
            withRefresh:
              this.hasLoadedReview || result.created > 0 || result.linked > 0
          })
      });
  }

  private loadReview() {
    this.isLoading = true;
    this.errorMessage = undefined;

    this.dataService
      .reviewDividendReinvestments({
        activityTypes: this.data.activityTypes,
        draftsOnly: this.data.draftsOnly,
        filters: this.data.filters,
        range: this.data.range
      })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        error: (error: unknown) => {
          this.isLoading = false;
          this.errorMessage = this.getErrorMessage(error);
          this.changeDetectorRef.markForCheck();
        },
        next: ({ activities }: DividendReinvestmentReviewResponse) => {
          this.activities = activities;
          this.hasLoadedReview = true;
          this.selectedDividendIds.clear();
          for (const activity of activities) {
            if (activity.status === 'ELIGIBLE') {
              this.selectedDividendIds.add(activity.id);
            }
          }
          this.isLoading = false;
          this.changeDetectorRef.markForCheck();
        }
      });
  }

  private onRequestError(error: unknown) {
    this.isSubmitting = false;
    this.errorMessage = this.getErrorMessage(error);
    this.changeDetectorRef.markForCheck();
  }

  private getErrorMessage(error: unknown) {
    if (error instanceof HttpErrorResponse) {
      const body: unknown = error.error;
      const message =
        body && typeof body === 'object' && 'message' in body
          ? body.message
          : undefined;
      if (typeof message === 'string') {
        return message;
      }
      if (
        Array.isArray(message) &&
        message.every((item) => typeof item === 'string')
      ) {
        return message.join(' ');
      }
      return error.message;
    }

    return error instanceof Error ? error.message : String(error);
  }
}
