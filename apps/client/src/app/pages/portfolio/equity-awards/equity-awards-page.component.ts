import {
  EquityAward,
  EquityAwardsService
} from '@ghostfolio/client/services/equity-awards.service';
import { ImpersonationStorageService } from '@ghostfolio/client/services/impersonation-storage.service';
import { TokenStorageService } from '@ghostfolio/client/services/token-storage.service';
import { UserService } from '@ghostfolio/client/services/user/user.service';
import { EquityAwardDto } from '@ghostfolio/common/dtos';
import { LookupItem, User } from '@ghostfolio/common/interfaces';
import {
  EquityAwardAdjustmentType,
  EquityAwardType
} from '@ghostfolio/prisma/enums';
import { GfAccountSelectorComponent } from '@ghostfolio/ui/account-selector';
import { PresentationModeService } from '@ghostfolio/ui/services';
import { GfSymbolAutocompleteComponent } from '@ghostfolio/ui/symbol-autocomplete';
import { GfValueComponent } from '@ghostfolio/ui/value';

import { DatePipe } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  inject,
  signal
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import {
  AbstractControl,
  FormBuilder,
  FormControl,
  FormGroup,
  ReactiveFormsModule,
  Validators
} from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatCardModule } from '@angular/material/card';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatSelectModule } from '@angular/material/select';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    DatePipe,
    GfAccountSelectorComponent,
    GfSymbolAutocompleteComponent,
    GfValueComponent,
    MatButtonModule,
    MatCardModule,
    MatFormFieldModule,
    MatInputModule,
    MatSelectModule,
    ReactiveFormsModule
  ],
  selector: 'gf-equity-awards-page',
  templateUrl: './equity-awards-page.html'
})
export class EquityAwardsPageComponent {
  protected readonly awards = signal<EquityAward[]>([]);
  protected readonly user = signal<User | undefined>(undefined);
  protected readonly error = signal('');
  protected readonly editing = signal(false);
  protected readonly loading = signal(false);
  protected readonly labelAccount = $localize`Account`;
  protected readonly hasImpersonation = signal(false);
  protected readonly presentationMode = inject(PresentationModeService);

  private readonly awardsService = inject(EquityAwardsService);
  private readonly userService = inject(UserService);
  private readonly impersonation = inject(ImpersonationStorageService);
  private readonly tokenStorage = inject(TokenStorageService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly fb = inject(FormBuilder);
  private editingId?: string;

  protected readonly form = this.fb.group({
    accountId: [null as string | null],
    employer: this.fb.nonNullable.control('', [
      Validators.required,
      Validators.pattern(/\S/),
      Validators.maxLength(200)
    ]),
    type: this.fb.nonNullable.control<EquityAwardType>(
      EquityAwardType.RSU,
      Validators.required
    ),
    symbol: [
      null as LookupItem | null,
      [
        Validators.required,
        (control: AbstractControl) =>
          control.value?.dataSource && control.value?.symbol
            ? null
            : { invalidSymbol: true }
      ]
    ],
    grantDate: this.fb.nonNullable.control('', Validators.required),
    quantity: this.fb.nonNullable.control(0, [
      Validators.required,
      Validators.min(0.00000001)
    ]),
    grantPrice: this.fb.nonNullable.control(0, [
      Validators.required,
      Validators.min(0)
    ]),
    strikePrice: [null as number | null],
    expirationDate: [''],
    comment: [''],
    vesting: this.fb.array<
      FormGroup<{ date: FormControl<string>; quantity: FormControl<number> }>
    >([]),
    adjustments: this.fb.array<
      FormGroup<{
        date: FormControl<string>;
        quantity: FormControl<number>;
        type: FormControl<EquityAwardAdjustmentType>;
      }>
    >([])
  });

  public constructor() {
    this.form.controls.type.valueChanges
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((type) => {
        const isOption = type === EquityAwardType.OPTION;
        this.form.controls.strikePrice.setValidators(
          isOption ? [Validators.required, Validators.min(0)] : []
        );
        this.form.controls.expirationDate.setValidators(
          isOption ? Validators.required : null
        );
        this.form.controls.strikePrice.updateValueAndValidity();
        this.form.controls.expirationDate.updateValueAndValidity();
      });
    this.userService
      .get()
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((user) => {
        this.user.set(user);
      });
    this.impersonation
      .onChangeHasImpersonation()
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((active) => {
        this.hasImpersonation.set(
          !!active || !!this.tokenStorage.getSwitchedUserId()
        );
        if (!this.hasImpersonation()) {
          this.refresh();
        } else {
          this.awards.set([]);
        }
      });
  }

  protected get vesting() {
    return this.form.controls.vesting;
  }

  protected get adjustments() {
    return this.form.controls.adjustments;
  }

  protected addVesting(date = '', quantity = 0) {
    this.vesting.push(
      this.fb.nonNullable.group({
        date: [date, Validators.required],
        quantity: [quantity, [Validators.required, Validators.min(0.00000001)]]
      })
    );
  }

  protected addAdjustment(
    date = '',
    quantity = 0,
    type: EquityAwardAdjustmentType = EquityAwardAdjustmentType.FORFEITED
  ) {
    this.adjustments.push(
      this.fb.nonNullable.group({
        date: [date, Validators.required],
        quantity: [quantity, [Validators.required, Validators.min(0.00000001)]],
        type: [type, Validators.required]
      })
    );
  }

  protected edit(award?: EquityAward) {
    if (!this.presentationMode.allowMonetaryEditing()) {
      return;
    }
    this.error.set('');
    this.editingId = award?.id;
    this.vesting.clear();
    this.adjustments.clear();
    this.form.reset({
      accountId: award?.accountId ?? null,
      employer: award?.employer ?? '',
      type: award?.type ?? EquityAwardType.RSU,
      symbol: award
        ? {
            ...award.symbolProfile,
            name: award.symbolProfile.name,
            dataProviderInfo: { isPremium: false }
          }
        : null,
      grantDate: award?.grantDate.slice(0, 10) ?? '',
      quantity: award?.quantity ?? 0,
      grantPrice: award?.grantPrice ?? 0,
      strikePrice: award?.strikePrice ?? null,
      expirationDate: award?.expirationDate?.slice(0, 10) ?? '',
      comment: award?.comment ?? ''
    });
    award?.vesting.forEach((v) =>
      this.addVesting(v.date.slice(0, 10), v.quantity)
    );
    award?.adjustments.forEach((a) =>
      this.addAdjustment(a.date.slice(0, 10), a.quantity, a.type)
    );
    this.editing.set(true);
  }

  protected submit() {
    if (!this.presentationMode.allowMonetaryEditing()) {
      return;
    }
    this.error.set('');
    this.form.controls.symbol.updateValueAndValidity();
    if (this.form.invalid) {
      this.form.markAllAsTouched();
      return;
    }
    const form = this.form.getRawValue();
    if (!form.symbol?.dataSource || !form.symbol.symbol) {
      this.error.set($localize`Select a stock from the search results.`);
      return;
    }
    const data: EquityAwardDto = {
      accountId: form.accountId,
      employer: form.employer,
      type: form.type,
      dataSource: form.symbol.dataSource,
      symbol: form.symbol.symbol,
      grantDate: form.grantDate,
      quantity: form.quantity,
      grantPrice: form.grantPrice,
      strikePrice:
        form.type === EquityAwardType.OPTION ? form.strikePrice : null,
      expirationDate:
        form.type === EquityAwardType.OPTION ? form.expirationDate : null,
      comment: form.comment,
      vesting: form.vesting,
      adjustments: form.adjustments
    };
    this.loading.set(true);
    this.awardsService
      .save(data, this.editingId)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          this.editing.set(false);
          this.refresh();
        },
        error: (error) => {
          this.loading.set(false);
          this.error.set(
            error.error?.message?.toString() ??
              $localize`Could not save the award.`
          );
        }
      });
  }

  protected remove(id: string) {
    if (!window.confirm($localize`Delete this equity award?`)) {
      return;
    }
    this.awardsService
      .delete(id)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => this.refresh(),
        error: () => this.error.set($localize`Could not delete the award.`)
      });
  }

  protected unscheduled(award: EquityAward) {
    return (
      award.quantity -
      award.vesting.reduce((sum, item) => sum + item.quantity, 0)
    );
  }

  protected nextVestingDate(award: EquityAward) {
    const today = new Date().toISOString().slice(0, 10);
    return award.vesting.reduce<string | undefined>((next, { date }) => {
      const day = date.slice(0, 10);
      return day >= today && (!next || day < next) ? day : next;
    }, undefined);
  }

  private refresh() {
    this.loading.set(true);
    this.awardsService
      .list()
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (awards) => {
          this.awards.set(awards);
          this.loading.set(false);
        },
        error: () => {
          this.error.set($localize`Could not load equity awards.`);
          this.loading.set(false);
        }
      });
  }
}
