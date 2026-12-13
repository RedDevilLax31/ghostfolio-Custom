import { DataSource } from '@ghostfolio/prisma/enums';
import { DataService } from '@ghostfolio/ui/services';

import { HttpErrorResponse } from '@angular/common/http';
import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  DestroyRef,
  inject
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import {
  FormControl,
  FormGroup,
  ReactiveFormsModule,
  Validators
} from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import {
  MAT_DIALOG_DATA,
  MatDialogModule,
  MatDialogRef
} from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { format } from 'date-fns';

export interface StockSplitDialogParams {
  dataSource: DataSource;
  symbol: string;
}

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    MatButtonModule,
    MatDialogModule,
    MatFormFieldModule,
    MatInputModule,
    ReactiveFormsModule
  ],
  selector: 'gf-stock-split-dialog',
  templateUrl: './stock-split-dialog.html'
})
export class GfStockSplitDialogComponent {
  protected readonly data = inject<StockSplitDialogParams>(MAT_DIALOG_DATA);
  protected errorMessage: string | undefined;
  protected readonly form = new FormGroup({
    date: new FormControl(format(new Date(), 'yyyy-MM-dd'), {
      nonNullable: true,
      validators: [Validators.required]
    }),
    denominator: new FormControl(1, {
      nonNullable: true,
      validators: [Validators.required, Validators.min(1)]
    }),
    numerator: new FormControl(2, {
      nonNullable: true,
      validators: [Validators.required, Validators.min(1)]
    })
  });
  protected isSaving = false;

  private readonly changeDetectorRef = inject(ChangeDetectorRef);
  private readonly dataService = inject(DataService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly dialogRef = inject(
    MatDialogRef<GfStockSplitDialogComponent, number>
  );

  protected save() {
    const { date, denominator, numerator } = this.form.getRawValue();

    if (
      this.form.invalid ||
      this.isSaving ||
      !Number.isInteger(numerator) ||
      !Number.isInteger(denominator) ||
      numerator === denominator
    ) {
      this.errorMessage = $localize`Enter two different positive whole numbers.`;
      return;
    }

    this.isSaving = true;
    this.errorMessage = undefined;
    this.dialogRef.disableClose = true;

    this.dataService
      .postStockSplit({
        date: new Date(`${date}T00:00:00.000Z`).toISOString(),
        dataSource: this.data.dataSource,
        denominator,
        numerator,
        symbol: this.data.symbol
      })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        error: (error: HttpErrorResponse) => {
          this.isSaving = false;
          this.dialogRef.disableClose = false;
          this.errorMessage =
            error.error?.message?.toString() ??
            $localize`Something went wrong.`;
          this.changeDetectorRef.markForCheck();
        },
        next: ({ count }) => {
          this.dialogRef.close(count);
        }
      });
  }
}
