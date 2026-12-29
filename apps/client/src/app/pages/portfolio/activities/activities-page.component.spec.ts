import { IcsService } from '@ghostfolio/client/services/ics/ics.service';
import { ImpersonationStorageService } from '@ghostfolio/client/services/impersonation-storage.service';
import { UserService } from '@ghostfolio/client/services/user/user.service';
import { User } from '@ghostfolio/common/interfaces';
import { scopes } from '@ghostfolio/common/scopes';
import { DataSource } from '@ghostfolio/prisma/enums';
import { DataService, PresentationModeService } from '@ghostfolio/ui/services';

import { NO_ERRORS_SCHEMA } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { MatDialog } from '@angular/material/dialog';
import { Router } from '@angular/router';
import { DeviceDetectorService } from 'ngx-device-detector';
import { NEVER, of, Subject } from 'rxjs';

import { GfActivitiesPageComponent } from './activities-page.component';

jest.mock('uuid', () => ({ v4: () => '1ad7d4a2-6b2d-4e0f-9b1f-2c0f8d3e5a7b' }));
jest.mock('@ionic/angular/standalone', () => ({ IonIcon: class {} }));
jest.mock('ionicons', () => ({ addIcons: jest.fn() }));
jest.mock('@ghostfolio/client/services/user/user.service', () => ({
  UserService: class {}
}));

describe('GfActivitiesPageComponent activity filtering', () => {
  const fetchActivities = jest.fn();
  const fetchExport = jest.fn();
  const deleteActivities = jest.fn();
  const openDialog = jest.fn();
  let component: GfActivitiesPageComponent;

  beforeEach(() => {
    jest.clearAllMocks();
    fetchActivities.mockReturnValue(of({ activities: [], count: 0 }));
    fetchExport.mockReturnValue(NEVER);
    deleteActivities.mockReturnValue(of(0));
    TestBed.configureTestingModule({
      imports: [GfActivitiesPageComponent],
      providers: [
        {
          provide: DataService,
          useValue: { deleteActivities, fetchActivities, fetchExport }
        },
        {
          provide: UserService,
          useValue: {
            get: () => of({}),
            getFilters: () => [
              { id: 'account-id', type: 'ACCOUNT' as const },
              { id: 'GLOBAL', type: 'DATA_SOURCE' as const },
              { id: 'GLOBAL', type: 'SYMBOL' as const }
            ]
          }
        },
        { provide: IcsService, useValue: {} },
        { provide: ImpersonationStorageService, useValue: {} },
        { provide: DeviceDetectorService, useValue: {} },
        { provide: MatDialog, useValue: { open: openDialog } },
        { provide: Router, useValue: { navigate: jest.fn() } }
      ]
    }).overrideComponent(GfActivitiesPageComponent, {
      set: { template: '', imports: [] }
    });

    component = TestBed.createComponent(
      GfActivitiesPageComponent
    ).componentInstance;
  });

  it('resets the page and applies the draft filter to list, export and delete', () => {
    component['pageIndex'] = 3;
    component['onTypesFilterChanged'](['BUY']);
    component['pageIndex'] = 3;
    component['onDraftsFilterChanged'](true);
    component['onExport']();
    component['onDeleteActivities']();

    expect(component['pageIndex']).toBe(0);
    for (const mock of [fetchActivities, fetchExport, deleteActivities]) {
      expect(mock).toHaveBeenLastCalledWith(
        expect.objectContaining({ activityTypes: ['BUY'], draftsOnly: true })
      );
    }

    component['onDraftsFilterChanged'](false);
    expect(fetchActivities).toHaveBeenLastCalledWith(
      expect.objectContaining({ draftsOnly: false, skip: 0 })
    );
  });

  it('does not request the gross contribution total when changing pages', () => {
    fetchActivities.mockReturnValue(of({ activities: [], count: 100 }));
    component['onChangePage']({ pageIndex: 2, pageSize: 10, length: 100 });

    expect(fetchActivities).toHaveBeenLastCalledWith(
      expect.objectContaining({
        skip: 2 * component['pageSize']
      })
    );
    expect(fetchActivities.mock.calls[0][0]).not.toHaveProperty(
      'includeGrossAcquisitionContributions'
    );
  });

  it('applies the selected holding to the list, export, and bulk delete', () => {
    component['pageIndex'] = 2;
    component['onHoldingFilterChanged']({
      dataSource: DataSource.YAHOO,
      symbol: 'AAPL'
    });
    component['onExport']();
    component['onDeleteActivities']();

    const filters = [
      { id: 'account-id', type: 'ACCOUNT' },
      { id: DataSource.YAHOO, type: 'DATA_SOURCE' },
      { id: 'AAPL', type: 'SYMBOL' }
    ];
    expect(component['pageIndex']).toBe(0);
    expect(fetchActivities).toHaveBeenLastCalledWith(
      expect.objectContaining({ filters, skip: 0 })
    );
    expect(fetchExport).toHaveBeenCalledWith(
      expect.objectContaining({ filters })
    );
    expect(deleteActivities).toHaveBeenCalledWith(
      expect.objectContaining({ filters })
    );

    component['onHoldingFilterChanged']();
    expect(fetchActivities).toHaveBeenLastCalledWith(
      expect.objectContaining({
        filters: [
          { id: 'account-id', type: 'ACCOUNT' },
          { id: 'GLOBAL', type: 'DATA_SOURCE' },
          { id: 'GLOBAL', type: 'SYMBOL' }
        ]
      })
    );
  });

  it('ignores a stale response after changing the filter', () => {
    const oldRequest = new Subject<{ activities: []; count: number }>();
    fetchActivities.mockReturnValueOnce(oldRequest);
    component['onDraftsFilterChanged'](true);
    component['onDraftsFilterChanged'](false);
    oldRequest.next({ activities: [], count: 42 });

    expect(component['totalItems']).toBe(0);
  });

  it('blocks imports and requires confirmation for exports in presentation mode', () => {
    const alert = jest
      .spyOn(window, 'alert')
      .mockImplementation(() => undefined);
    const confirm = jest.spyOn(window, 'confirm').mockReturnValue(false);
    const mode = TestBed.inject(PresentationModeService);
    mode.setEnabled(true);

    component['onImport']();
    component['onImportDividends']();
    component['onExport']();
    component['onExportDrafts']();
    expect(alert).toHaveBeenCalledTimes(2);
    expect(openDialog).not.toHaveBeenCalled();
    expect(fetchExport).not.toHaveBeenCalled();

    confirm.mockReturnValue(true);
    component['onExport']();
    expect(fetchExport).toHaveBeenCalledTimes(1);

    mode.setEnabled(false);
    alert.mockRestore();
    confirm.mockRestore();
  });

  it('warns before a pending export if presentation mode was enabled meanwhile', () => {
    const response = new Subject<{ meta: { date: string } }>();
    fetchExport.mockReturnValue(response);
    const confirm = jest.spyOn(window, 'confirm').mockReturnValue(false);
    const mode = TestBed.inject(PresentationModeService);

    component['onExport']();
    mode.setEnabled(true);
    response.next({ meta: { date: '2026-01-01' } });
    expect(confirm).toHaveBeenCalledTimes(1);

    mode.setEnabled(false);
    confirm.mockRestore();
  });
});

describe('GfActivitiesPageComponent display', () => {
  it('does not show contribution summaries or enable the contribution column', async () => {
    const onInit = jest
      .spyOn(GfActivitiesPageComponent.prototype, 'ngOnInit')
      .mockImplementation(() => undefined);

    try {
      TestBed.configureTestingModule({
        imports: [GfActivitiesPageComponent],
        providers: [
          { provide: DataService, useValue: {} },
          { provide: UserService, useValue: {} },
          { provide: IcsService, useValue: {} },
          { provide: ImpersonationStorageService, useValue: {} },
          { provide: DeviceDetectorService, useValue: {} },
          { provide: MatDialog, useValue: {} },
          { provide: Router, useValue: {} }
        ]
      }).overrideComponent(GfActivitiesPageComponent, {
        set: { imports: [], schemas: [NO_ERRORS_SCHEMA] }
      });

      const fixture = TestBed.createComponent(GfActivitiesPageComponent);
      fixture.componentInstance['user'] = {
        scopes: [scopes.portfolioReadValues],
        settings: { isRestrictedView: false }
      } as User;
      fixture.autoDetectChanges();
      await fixture.whenStable();

      const page: HTMLElement = fixture.nativeElement;
      const table = page.querySelector('gf-activities-table');
      expect(page.textContent).not.toContain('Gross acquisition contributions');
      expect(table).not.toBeNull();
      expect(table!['showPersonalContributionColumn']).toBeUndefined();
    } finally {
      onInit.mockRestore();
    }
  });
});
