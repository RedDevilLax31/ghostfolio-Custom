import { getAssetProfileIdentifier } from '@ghostfolio/common/helper';
import { ActivityAssetOption } from '@ghostfolio/common/interfaces';
import { DataSource } from '@ghostfolio/prisma/enums';
import { NotificationService } from '@ghostfolio/ui/notifications';

import { TestBed } from '@angular/core/testing';
import '@angular/localize/init';
import { MatTableDataSource } from '@angular/material/table';

import { GfActivitiesTableComponent } from './activities-table.component';

jest.mock('@ionic/angular/standalone', () => ({ IonIcon: class {} }));
jest.mock('ionicons', () => ({ addIcons: jest.fn() }));

describe('GfActivitiesTableComponent', () => {
  it('does not display the personal contribution column', () => {
    TestBed.configureTestingModule({
      imports: [GfActivitiesTableComponent],
      providers: [{ provide: NotificationService, useValue: {} }]
    }).overrideComponent(GfActivitiesTableComponent, {
      set: { template: '', imports: [] }
    });

    const component = TestBed.createComponent(
      GfActivitiesTableComponent
    ).componentInstance;
    Reflect.set(component, 'showPersonalContributionColumn', true);
    expect(component['displayedColumns']()).not.toContain(
      'personalContribution'
    );
  });

  it('builds a reinvestment action route for activity rows', () => {
    TestBed.configureTestingModule({
      imports: [GfActivitiesTableComponent],
      providers: [{ provide: NotificationService, useValue: {} }]
    }).overrideComponent(GfActivitiesTableComponent, {
      set: { template: '', imports: [] }
    });

    const fixture = TestBed.createComponent(GfActivitiesTableComponent);
    fixture.componentRef.setInput(
      'dataSource',
      new MatTableDataSource([{ id: 'dividend-id' }])
    );
    expect(
      fixture.componentInstance['activityDialogRouterLinks']().get(
        'dividend-id'
      )?.reinvest
    ).toEqual(['/portfolio', 'activities', 'dividend-id', 'reinvest']);
  });

  it('emits changes to the drafts-only toggle', () => {
    TestBed.configureTestingModule({
      imports: [GfActivitiesTableComponent],
      providers: [{ provide: NotificationService, useValue: {} }]
    }).overrideComponent(GfActivitiesTableComponent, {
      set: { template: '', imports: [] }
    });

    const component = TestBed.createComponent(
      GfActivitiesTableComponent
    ).componentInstance;
    const emit = jest.spyOn(component.draftsFilterChanged, 'emit');
    component.ngOnInit();
    component.draftsFilter.setValue(true);
    component.draftsFilter.setValue(false);

    expect(emit.mock.calls).toEqual([[true], [false]]);
  });

  it('emits the selected holding identifier', () => {
    TestBed.configureTestingModule({
      imports: [GfActivitiesTableComponent],
      providers: [{ provide: NotificationService, useValue: {} }]
    }).overrideComponent(GfActivitiesTableComponent, {
      set: { template: '', imports: [] }
    });

    const component = TestBed.createComponent(
      GfActivitiesTableComponent
    ).componentInstance;
    const activityAsset: ActivityAssetOption = {
      dataSource: DataSource.YAHOO,
      name: 'Apple Inc.',
      symbol: 'AAPL'
    };
    const emit = jest.spyOn(component.holdingFilterChanged, 'emit');
    component.activityAssetOptions = [activityAsset];
    component.ngOnInit();
    component.holdingFilter.setValue(getAssetProfileIdentifier(activityAsset));

    expect(emit).toHaveBeenCalledWith({
      dataSource: DataSource.YAHOO,
      symbol: 'AAPL'
    });

    component.holdingFilter.setValue(null);
    expect(emit).toHaveBeenLastCalledWith(undefined);
  });
});
