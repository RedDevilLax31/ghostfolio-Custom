import {
  EquityAward,
  EquityAwardsService
} from '@ghostfolio/client/services/equity-awards.service';
import { ImpersonationStorageService } from '@ghostfolio/client/services/impersonation-storage.service';
import { TokenStorageService } from '@ghostfolio/client/services/token-storage.service';
import { UserService } from '@ghostfolio/client/services/user/user.service';
import { EquityAwardHistory } from '@ghostfolio/common/interfaces';
import { GfValueComponent } from '@ghostfolio/ui/value';

import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  inject,
  Input,
  signal
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { MatButtonModule } from '@angular/material/button';
import { MatCardModule } from '@angular/material/card';
import { MatSlideToggleModule } from '@angular/material/slide-toggle';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    GfValueComponent,
    MatButtonModule,
    MatCardModule,
    MatSlideToggleModule
  ],
  selector: 'gf-equity-awards-summary',
  templateUrl: './equity-awards-summary.html'
})
export class EquityAwardsSummaryComponent {
  @Input() showHistory = false;
  protected readonly awards = signal<EquityAward[]>([]);
  protected readonly history = signal<EquityAwardHistory[]>([]);
  protected readonly historyLoading = signal(false);
  protected readonly historyError = signal(false);
  protected readonly historyTo = new Date().toISOString().slice(0, 10);
  protected readonly historyFrom = new Date(Date.now() - 90 * 86400000)
    .toISOString()
    .slice(0, 10);
  protected readonly visible = signal(false);
  protected readonly impersonating = signal(true);
  protected readonly error = signal(false);
  protected readonly loading = signal(false);
  private readonly awardsService = inject(EquityAwardsService);
  private readonly impersonation = inject(ImpersonationStorageService);
  private readonly tokenStorage = inject(TokenStorageService);
  private readonly userService = inject(UserService);
  private readonly destroyRef = inject(DestroyRef);
  private userId?: string;

  public constructor() {
    this.userService
      .get()
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((user) => {
        this.userId = user.id;
        this.visible.set(localStorage.getItem(this.key()) === 'true');
        this.load();
      });
    this.impersonation
      .onChangeHasImpersonation()
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((id) => {
        this.impersonating.set(!!id || !!this.tokenStorage.getSwitchedUserId());
        if (this.impersonating()) {
          this.awards.set([]);
        } else {
          this.load();
        }
      });
  }

  public ngOnInit() {
    this.loadHistory(this.historyFrom, this.historyTo);
  }

  protected change(visible: boolean) {
    this.visible.set(visible);
    if (this.userId) {
      localStorage.setItem(this.key(), String(visible));
    }
    this.load();
  }

  protected loadHistory(from: string, to: string) {
    if (
      !this.showHistory ||
      !this.userId ||
      this.impersonating() ||
      !this.visible()
    ) {
      return;
    }
    this.historyLoading.set(true);
    this.historyError.set(false);
    this.awardsService
      .history(from, to)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (history) => {
          this.history.set(history);
          this.historyLoading.set(false);
        },
        error: () => {
          this.history.set([]);
          this.historyLoading.set(false);
          this.historyError.set(true);
        }
      });
  }

  private key() {
    return `equity-awards-visible:${this.userId}`;
  }

  private load() {
    if (!this.userId || this.impersonating() || !this.visible()) {
      return;
    }
    this.loading.set(true);
    this.error.set(false);
    this.loadHistory(this.historyFrom, this.historyTo);
    this.awardsService
      .list()
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (awards) => {
          this.awards.set(awards);
          this.loading.set(false);
        },
        error: () => {
          this.loading.set(false);
          this.error.set(true);
        }
      });
  }
}
