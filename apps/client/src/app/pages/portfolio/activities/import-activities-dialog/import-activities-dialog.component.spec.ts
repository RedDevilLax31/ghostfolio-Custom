import { ImportActivitiesService } from '@ghostfolio/client/services/import-activities.service';
import { UserService } from '@ghostfolio/client/services/user/user.service';
import {
  TAG_ID_DIVIDEND_REINVESTMENT,
  TAG_ID_DRAFT
} from '@ghostfolio/common/config';
import { Activity } from '@ghostfolio/common/interfaces';
import { DataService } from '@ghostfolio/ui/services';

import { CommonModule } from '@angular/common';
import { NO_ERRORS_SCHEMA } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ReactiveFormsModule } from '@angular/forms';
import '@angular/localize/init';
import { MatButtonModule } from '@angular/material/button';
import { MatCheckboxModule } from '@angular/material/checkbox';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatSelectModule } from '@angular/material/select';
import { MatSnackBar } from '@angular/material/snack-bar';
import { MatStepper, MatStepperModule } from '@angular/material/stepper';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { of } from 'rxjs';

import { GfImportActivitiesDialogComponent } from './import-activities-dialog.component';

jest.mock('uuid', () => ({
  v4: () => '1ad7d4a2-6b2d-4e0f-9b1f-2c0f8d3e5a7b'
}));
jest.mock('@ionic/angular/standalone', () => ({ IonIcon: class {} }));
jest.mock('ionicons', () => ({ addIcons: jest.fn() }));
jest.mock('@ghostfolio/client/services/user/user.service', () => ({
  UserService: class {}
}));

describe('GfImportActivitiesDialogComponent', () => {
  let component: GfImportActivitiesDialogComponent;
  const importSelectedActivities = jest.fn();
  const importJson = jest.fn();
  const importXlsx = jest.fn();
  const importFidelityCsv = jest.fn();
  const getSkippedRowsCsv = jest.fn((rows: Record<string, unknown>[]) =>
    JSON.stringify(rows)
  );
  const close = jest.fn();

  beforeEach(() => {
    jest.clearAllMocks();
    TestBed.configureTestingModule({
      imports: [GfImportActivitiesDialogComponent],
      providers: [
        {
          provide: MAT_DIALOG_DATA,
          useValue: {
            deviceType: 'desktop',
            user: {
              accounts: [
                { id: 'fidelity', platform: { name: 'Fidelity' } },
                { id: 'vanguard', platform: { name: 'Vanguard' } }
              ],
              permissions: [],
              settings: {},
              tags: []
            }
          }
        },
        { provide: MatDialogRef, useValue: { close } },
        {
          provide: MatSnackBar,
          useValue: { open: jest.fn(), dismiss: jest.fn() }
        },
        {
          provide: ImportActivitiesService,
          useValue: {
            getSkippedRowsCsv,
            importFidelityCsv,
            importJson,
            importSelectedActivities,
            importXlsx
          }
        },
        { provide: DataService, useValue: {} },
        { provide: UserService, useValue: {} }
      ]
    }).overrideComponent(GfImportActivitiesDialogComponent, {
      set: { template: '', imports: [] }
    });

    component = TestBed.createComponent(
      GfImportActivitiesDialogComponent
    ).componentInstance;
  });

  it('previews and submits an award-only JSON backup', async () => {
    const awards = [
      {
        backupId: 'award',
        marketData: [
          { date: '2024-01-01', marketPrice: 12, isCarriedForward: false }
        ]
      }
    ];
    importJson.mockResolvedValueOnce({
      activities: [],
      equityAwards: { imported: 1, skipped: 0 }
    });
    importSelectedActivities.mockResolvedValueOnce({
      activities: [],
      equityAwards: { imported: 1, skipped: 0 }
    });
    const file = new File(
      [
        JSON.stringify({
          activities: [],
          equityAwards: awards
        })
      ],
      'backup.json',
      { type: 'application/json' }
    );
    let finish: () => void;
    const finished = new Promise<void>((resolve) => {
      finish = resolve;
    });

    await component['handleFile']({
      file,
      stepper: { next: () => finish() } as unknown as MatStepper
    });
    await finished;

    expect(importJson).toHaveBeenCalledWith(
      expect.objectContaining({ equityAwards: awards, isDryRun: true })
    );
    expect(component['equityAwardsPreview']).toEqual({
      imported: 1,
      skipped: 0
    });

    await component['onImportActivities']();
    expect(importSelectedActivities).toHaveBeenCalledWith(
      expect.objectContaining({ equityAwards: awards, activities: [] })
    );
    expect(close).toHaveBeenCalledWith({ withRefresh: true });
  });

  it('exports duplicate preview rows and excludes them from selection', () => {
    const activities = [
      { id: 'existing', importIndex: 1, error: { code: 'IS_DUPLICATE' } },
      { id: 'new', importIndex: 0 }
    ] as Activity[];

    component['setImportPreview']({
      activities,
      sourceRows: [{ symbol: 'new' }, { symbol: 'existing' }],
      relatedSourceRows: { 1: [{ symbol: 'paired' }] }
    });
    component['updateSelection'](activities);

    expect(component['duplicateRows']).toBe(1);
    expect(component['selectedActivities']).toEqual([activities[1]]);
    expect(getSkippedRowsCsv).toHaveBeenCalledWith([
      { symbol: 'existing', 'Import issue': 'Duplicate record' },
      { symbol: 'paired', 'Import issue': 'Duplicate record' }
    ]);
  });

  it('keeps the dialog open and maps a submission-time duplicate to its source row', async () => {
    const activities = [
      { id: 'first', importIndex: 0 },
      { id: 'second', importIndex: 1 }
    ] as Activity[];
    component['setImportPreview']({
      activities,
      sourceRows: [{ symbol: 'first' }, { symbol: 'second' }]
    });
    component['updateSelection'](activities);
    importSelectedActivities.mockResolvedValue({
      activities: [{ id: 'created', importIndex: 0 }],
      skippedActivities: [{ importIndex: 1, error: { code: 'IS_DUPLICATE' } }]
    });

    await component['onImportActivities']();

    expect(component['importedCount']).toBe(1);
    expect(component['duplicateRows']).toBe(1);
    expect(component['selectedActivities']).toEqual([]);
    expect(component['activities']).toEqual([]);
    component['updateSelection'](activities);
    expect(component['selectedActivities']).toEqual([]);
    expect(getSkippedRowsCsv).toHaveBeenCalledWith([
      { symbol: 'second', 'Import issue': 'Duplicate record' }
    ]);
    expect(close).not.toHaveBeenCalled();
    component['onCancel']();
    expect(close).toHaveBeenCalledWith({ withRefresh: true });
  });

  it('keeps the duplicate export available after importing nonduplicates', async () => {
    const activities = [
      { id: 'duplicate', importIndex: 0, error: { code: 'IS_DUPLICATE' } },
      { id: 'new', importIndex: 1 }
    ] as Activity[];
    component['setImportPreview']({
      activities,
      sourceRows: [{ symbol: 'duplicate' }, { symbol: 'new' }]
    });
    component['updateSelection'](activities);
    importSelectedActivities.mockResolvedValue({
      activities: [{ id: 'created', importIndex: 0 }],
      skippedActivities: []
    });

    await component['onImportActivities']();

    expect(component['importedCount']).toBe(1);
    expect(component['duplicateRows']).toBe(1);
    expect(component['selectedActivities']).toEqual([]);
    expect(close).not.toHaveBeenCalled();
  });

  it('updates NAVs for duplicate-only 401(k) files without importing activities', async () => {
    component['isPlan401kImport'] = true;
    component['assetProfiles'] = [
      {
        currency: 'USD',
        dataSource: 'MANUAL',
        name: '401(k) Plan: Fund',
        symbol: 'GF_401K_NEW',
        marketData: [{ date: '2024-01-03', marketPrice: 11 }]
      }
    ];
    const duplicate = {
      id: 'duplicate',
      importIndex: 0,
      assetProfile: { dataSource: 'MANUAL', symbol: 'GF_401K_EXISTING' },
      error: { code: 'IS_DUPLICATE' }
    } as Activity;
    component['setImportPreview']({
      activities: [duplicate],
      sourceRows: [{ PLAN: 'Plan', FUND: 'Fund' }]
    });
    importSelectedActivities.mockResolvedValue({
      activities: [],
      skippedActivities: [{ importIndex: 0, error: { code: 'IS_DUPLICATE' } }]
    });

    await component['onImportActivities'](true);

    expect(importSelectedActivities).toHaveBeenCalledWith(
      expect.objectContaining({
        isPlan401k: true,
        isPlan401kNavOnly: true,
        activities: [
          expect.objectContaining({
            assetProfile: expect.objectContaining({ symbol: 'GF_401K_NEW' })
          })
        ],
        assetProfiles: [expect.objectContaining({ symbol: 'GF_401K_NEW' })],
        tags: []
      })
    );
    expect(component['duplicate401kActivities']).toEqual([]);
    component['onCancel']();
    expect(close).toHaveBeenCalledWith({ withRefresh: true });
  });

  it('restores backup provenance for duplicate activities without other backup data', async () => {
    const profile = {
      currency: 'USD',
      dataSource: 'MANUAL' as const,
      name: '401(k) Plan: Fund',
      symbol: 'GF_401K_BACKUP',
      marketData: [],
      plan401k: { observations: [], estimates: [], distributions: [] }
    };
    component['assetProfiles'] = [profile];
    component['accounts'] = [{ id: 'unrelated' }] as never;
    const duplicate = {
      id: 'duplicate',
      importIndex: 0,
      assetProfile: { dataSource: 'MANUAL', symbol: 'GF_401K_EXISTING' },
      error: { code: 'IS_DUPLICATE' }
    } as Activity;
    component['setImportPreview']({
      activities: [duplicate],
      sourceRows: [{ symbol: profile.symbol, dataSource: 'MANUAL' }]
    });
    importSelectedActivities.mockResolvedValue({
      activities: [],
      skippedActivities: []
    });

    await component['onImportActivities'](true);

    expect(importSelectedActivities).toHaveBeenCalledWith(
      expect.objectContaining({
        isPlan401k: false,
        isPlan401kNavOnly: true,
        accounts: [],
        platforms: [],
        equityAwards: [],
        assetProfiles: [profile],
        activities: [
          expect.objectContaining({
            assetProfile: expect.objectContaining({ symbol: profile.symbol })
          })
        ]
      })
    );
  });

  it('displays a spreadsheet validation error and clears a previous preview', async () => {
    const previousActivities = [
      { id: 'previous', importIndex: 0 }
    ] as Activity[];
    component['setImportPreview']({
      activities: previousActivities,
      sourceRows: [{ symbol: 'previous' }]
    });
    component['updateSelection'](previousActivities);
    importXlsx.mockRejectedValueOnce(
      new Error('The imported activity could not be matched to its source row')
    );
    const logError = jest.spyOn(console, 'error').mockImplementation();
    const next = jest.fn();

    try {
      await component['handleFile']({
        file: { name: 'transactions.xlsx' } as File,
        stepper: { next } as unknown as MatStepper
      });

      expect(component['errorMessages']).toEqual([
        'The imported activity could not be matched to its source row'
      ]);
      expect(component['activities']).toEqual([]);
      expect(component['selectedActivities']).toEqual([]);
      expect(component['dataSource'].data).toEqual([]);
      expect(next).toHaveBeenCalled();
    } finally {
      logError.mockRestore();
    }
  });

  it.each([false, true])(
    'routes Fidelity CSVs locally with AI enabled: %s',
    async (aiEnabled) => {
      component['accountForm'].controls.accountId.setValue('fidelity');
      component['isGhostfolioAiEnabled'] = aiEnabled;
      const ai = jest.fn();
      component['handleFileWithGhostfolioAi'] = ai;
      const activity = {
        id: 'rsu',
        importIndex: 0,
        tags: [{ id: 'rsu-tag', name: 'Vested RSUs' }]
      } as Activity;
      importFidelityCsv.mockResolvedValueOnce({
        activities: [activity],
        assetProfiles: [],
        sourceRows: [{ Action: 'YOU BOUGHT RSU123' }],
        skippedRows: 1,
        skippedRowsData: [
          { Action: 'REINVESTMENT', 'Import issue': 'Unsupported' }
        ],
        tags: [{ id: 'rsu-tag', name: 'Vested RSUs' }]
      });

      await component['handleFile']({
        file: {
          name: 'fidelity.csv',
          text: async () => 'fidelity csv'
        } as File,
        stepper: { next: jest.fn() } as unknown as MatStepper
      });

      expect(importFidelityCsv).toHaveBeenCalledWith(
        expect.objectContaining({
          fileContent: 'fidelity csv',
          selectedAccountId: 'fidelity',
          isDryRun: true
        })
      );
      expect(ai).not.toHaveBeenCalled();
      expect(component['selectedActivities']).toEqual([activity]);
      expect(component['skippedRows']).toBe(1);
      importSelectedActivities.mockResolvedValueOnce({
        activities: [activity],
        skippedActivities: []
      });
      await component['onImportActivities']();
      expect(importSelectedActivities).toHaveBeenCalledWith(
        expect.objectContaining({
          tags: [{ id: 'rsu-tag', name: 'Vested RSUs' }]
        })
      );
    }
  );

  it('keeps the existing AI route for other accounts', async () => {
    component['accountForm'].controls.accountId.setValue('vanguard');
    component['isGhostfolioAiEnabled'] = true;
    const ai = jest.fn();
    component['handleFileWithGhostfolioAi'] = ai;

    await component['handleFile']({
      file: { name: 'other.csv' } as File,
      stepper: { next: jest.fn() } as unknown as MatStepper
    });

    expect(ai).toHaveBeenCalled();
    expect(importFidelityCsv).not.toHaveBeenCalled();
  });

  it('detects a 401(k) CSV before Fidelity and preserves destination accounts on submission', async () => {
    component['accountForm'].controls.accountId.setValue('fidelity');
    component['rothAccountControl'].setValue('vanguard');
    const header =
      'VALUATION DATE,POSTING DATE,ACTIVITY TYPE,PLAN,ACCOUNT,FUND,AMOUNT,FUND NAV/PRICE,FUND UNITS\n';
    const content =
      header +
      '01-01-2024,01-03-2024,Pre-tax Contributions,Plan,Pre-tax Contributions,Fund,20,10,2\n' +
      '01-02-2024,01-02-2024,Roth 401(k),Plan,Roth 401(k),Fund,10,10,1\n';
    const next = jest.fn();
    importJson.mockImplementationOnce(async ({ activities, tags }) => ({
      activities: activities.map((activity, index) => ({
        ...activity,
        id: `preview-${index}`,
        date: new Date(activity.date),
        assetProfile: {
          symbol: activity.symbol,
          dataSource: activity.dataSource,
          currency: activity.currency
        },
        importIndex: index,
        tags: tags.filter((tag) => activity.tags.includes(tag.id))
      }))
    }));

    await component['onFileSelected']({
      file: { name: 'plan.csv', text: async () => content } as File,
      stepper: { next } as unknown as MatStepper
    });
    expect(importFidelityCsv).not.toHaveBeenCalled();
    expect(importJson).not.toHaveBeenCalled();
    await component['onPreview401k']({ next } as unknown as MatStepper);

    expect(importJson.mock.calls[0][0].isPlan401k).toBe(true);
    expect(
      importJson.mock.calls[0][0].activities.map(({ accountId }) => accountId)
    ).toEqual(['fidelity', 'vanguard']);
    component['updateSelection']([component['selectedActivities'][0]]);
    importSelectedActivities.mockResolvedValueOnce({
      activities: component['selectedActivities'],
      skippedActivities: []
    });
    await component['onImportActivities']();
    const submission = importSelectedActivities.mock.calls[0][0];
    expect(submission.selectedAccountId).toBeUndefined();
    expect(
      submission.activities.map(({ accountId }) => accountId).sort()
    ).toEqual(['vanguard']);
    expect(submission.assetProfiles[0].marketData).toHaveLength(2);
    expect(submission.isPlan401k).toBe(true);
  });

  it.each(['Dividends', 'J&J Stock Dividend Payout'])(
    'prevents a partial %s reinvestment and retains skipped rows after import',
    async (type) => {
      component['accountForm'].controls.accountId.setValue('fidelity');
      component['rothAccountControl'].setValue('vanguard');
      component['pendingPlan401kFile'] = {
        name: 'plan.csv',
        content:
          'VALUATION DATE,POSTING DATE,ACTIVITY TYPE,PLAN,ACCOUNT,FUND,AMOUNT,FUND NAV/PRICE,FUND UNITS\n' +
          `01-01-2024,01-01-2024, ${type} ,Plan,Roth 401(k),Fund,10,10,1\n` +
          '01-01-2024,01-01-2024,,Plan,Roth 401(k),Fund,10,10,1\n'
      };
      importJson.mockImplementationOnce(async ({ activities }) => ({
        activities: activities.map((activity, index) => ({
          ...activity,
          id: `preview-${index}`,
          date: new Date(activity.date),
          assetProfile: {
            symbol: activity.symbol,
            dataSource: activity.dataSource,
            currency: activity.currency
          },
          importIndex: index,
          tags: []
        }))
      }));
      await component['onPreview401k']({
        next: jest.fn()
      } as unknown as MatStepper);
      const activities = [...component['selectedActivities']];
      component['updateSelection']([activities[0]]);
      await component['onImportActivities']();
      expect(importSelectedActivities).not.toHaveBeenCalled();

      component['updateSelection'](activities);
      importSelectedActivities.mockResolvedValueOnce({
        activities,
        skippedActivities: []
      });
      await component['onImportActivities']();
      expect(component['importedCount']).toBe(2);
      expect(component['skippedRowsFileContent']).toBeDefined();
      expect(close).not.toHaveBeenCalled();
    }
  );

  it('shows and selects new spreadsheet activities while excluding duplicates', async () => {
    const newActivity = { id: 'new', importIndex: 0 } as Activity;
    const duplicate = {
      id: 'duplicate',
      importIndex: 1,
      error: { code: 'IS_DUPLICATE' }
    } as Activity;
    importXlsx.mockResolvedValueOnce({
      activities: [newActivity, duplicate],
      assetProfiles: [],
      sourceRows: [{ symbol: 'new' }, { symbol: 'duplicate' }],
      skippedRows: 0,
      skippedRowsData: []
    });
    const next = jest.fn();

    await component['handleFile']({
      file: { name: 'transactions.xlsx' } as File,
      stepper: { next } as unknown as MatStepper
    });

    expect(component['dataSource'].data).toEqual([duplicate, newActivity]);
    expect(component['selectedActivities']).toEqual([newActivity]);
    expect(component['duplicateRows']).toBe(1);
    expect(next).toHaveBeenCalled();
  });

  it('does not create an RSU tag when no RSU draft is selected', async () => {
    component['accountForm'].controls.accountId.setValue('fidelity');
    const activity = { id: 'buy', importIndex: 0 } as Activity;
    importFidelityCsv.mockResolvedValueOnce({
      activities: [activity],
      assetProfiles: [],
      sourceRows: [{ Action: 'YOU BOUGHT' }],
      skippedRows: 0,
      skippedRowsData: [],
      tags: [{ id: 'rsu-tag', name: 'Vested RSUs' }]
    });
    await component['handleFile']({
      file: { name: 'fidelity.csv', text: async () => '' } as File,
      stepper: { next: jest.fn() } as unknown as MatStepper
    });
    importSelectedActivities.mockResolvedValueOnce({
      activities: [activity],
      skippedActivities: []
    });

    await component['onImportActivities']();

    expect(importSelectedActivities).toHaveBeenCalledWith(
      expect.objectContaining({ tags: [] })
    );
  });

  it('submits the Dividend Reinvestment tag from a Vanguard workbook preview', async () => {
    component['accountForm'].controls.accountId.setValue('vanguard');
    const activity = {
      id: 'buy',
      importIndex: 0,
      tags: [
        { id: TAG_ID_DIVIDEND_REINVESTMENT, name: 'Dividend Reinvestment' }
      ]
    } as Activity;
    importXlsx.mockResolvedValueOnce({
      activities: [activity],
      assetProfiles: [],
      relatedSourceRows: {},
      skippedRows: 0,
      skippedRowsData: [],
      sourceRows: [{}]
    });
    importSelectedActivities.mockResolvedValueOnce({
      activities: [activity],
      skippedActivities: []
    });

    await component['handleFile']({
      file: { name: 'transactions.xlsx' } as File,
      stepper: { next: jest.fn() } as unknown as MatStepper
    });
    component['updateSelection']([activity]);
    await component['onImportActivities']();

    expect(importSelectedActivities).toHaveBeenCalledWith(
      expect.objectContaining({
        activities: [activity],
        tags: [
          { id: TAG_ID_DRAFT, name: 'DRAFT' },
          {
            id: TAG_ID_DIVIDEND_REINVESTMENT,
            name: 'Dividend Reinvestment'
          }
        ]
      })
    );
  });

  it('retains server validation messages and their activity details', () => {
    const activity = { symbol: 'AAPL' };

    component['handleImportError']({
      activities: [activity],
      error: { error: { message: ['activities.0.symbol is invalid'] } }
    });

    expect(component['errorMessages']).toEqual([
      'activities.0.symbol is invalid'
    ]);
    expect(component['details']).toEqual([activity]);
  });
});

describe('GfImportActivitiesDialogComponent account layout', () => {
  it.each([false, true])(
    'places account selectors after the import content (401(k): %s)',
    async (is401k) => {
      TestBed.configureTestingModule({
        imports: [GfImportActivitiesDialogComponent],
        providers: [
          provideNoopAnimations(),
          {
            provide: MAT_DIALOG_DATA,
            useValue: {
              deviceType: 'desktop',
              user: { accounts: [], permissions: [], settings: {}, tags: [] }
            }
          },
          {
            provide: MatDialogRef,
            useValue: { afterClosed: () => of(undefined) }
          },
          { provide: MatSnackBar, useValue: {} },
          { provide: ImportActivitiesService, useValue: {} },
          { provide: DataService, useValue: {} },
          { provide: UserService, useValue: {} }
        ]
      }).overrideComponent(GfImportActivitiesDialogComponent, {
        set: {
          imports: [
            CommonModule,
            MatButtonModule,
            MatCheckboxModule,
            MatFormFieldModule,
            MatSelectModule,
            MatStepperModule,
            ReactiveFormsModule
          ],
          schemas: [NO_ERRORS_SCHEMA]
        }
      });

      const fixture = TestBed.createComponent(
        GfImportActivitiesDialogComponent
      );
      if (is401k) {
        fixture.componentInstance['pendingPlan401kFile'] = {
          content: '',
          name: 'plan.csv'
        };
      }
      fixture.autoDetectChanges();
      await fixture.whenStable();

      const form: HTMLFormElement = fixture.nativeElement.querySelector('form');
      const children = [...form.children];
      const fileDrop = form.querySelector('gf-file-drop-area')!;
      const fields = [...form.querySelectorAll('mat-form-field')];
      expect(children.indexOf(fileDrop)).toBeLessThan(
        children.indexOf(fields[0])
      );
      expect(fields.map((field) => field.textContent?.trim())).toEqual(
        is401k
          ? ['Traditional 401(k) account', 'Roth 401(k) account']
          : ['Account']
      );
      if (is401k) {
        expect(children.indexOf(fields[1])).toBe(
          children.indexOf(fields[0]) + 1
        );
        expect(children.at(-1)?.textContent).toContain('Preview 401(k) import');
      } else {
        expect(children.at(-1)).toBe(fields[0]);
      }
    }
  );
});
