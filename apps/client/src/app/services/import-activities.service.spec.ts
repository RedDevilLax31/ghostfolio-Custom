import {
  TAG_ID_DRAFT,
  TAG_ID_DIVIDEND_REINVESTMENT
} from '@ghostfolio/common/config';
import { Activity } from '@ghostfolio/common/interfaces';

import { provideHttpClient } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import * as XLSX from 'xlsx';

import { ImportActivitiesService } from './import-activities.service';

jest.mock('uuid', () => ({ v4: () => '1ad7d4a2-6b2d-4e0f-9b1f-2c0f8d3e5a7b' }));

describe('ImportActivitiesService', () => {
  let service: ImportActivitiesService;
  const fidelityHeader =
    'Run Date,Action,Symbol,Description,Type,Price ($),Quantity,Commission ($),Fees ($),Accrued Interest ($),Amount ($),Cash Balance ($),Settlement Date\n';
  const fidelityRows =
    '04/17/2026,DIVIDEND RECEIVED EXAMPLE (VOO) (Cash),VOO,Example,Cash,,0.0,,,,7.22,7.78,\n' +
    '03/16/2026,REINVESTMENT CASH (315994103) (Cash),315994103,CASH,Cash,1.0,0.12,,,,-0.12,0.56,\n' +
    '03/16/2026,INTEREST EARNED CASH (315994103) (Cash),315994103,CASH,Cash,,0.0,,,,0.12,0.56,\n' +
    '03/07/2026,YOU BOUGHT EXAMPLE (VOO) (Cash),VOO,Example,Cash,630.4,3.0,0.10,0.20,,-1891.2,0.44,03/08/2026\n' +
    '03/07/2026,YOU BOUGHT EXAMPLE (VOO) (Cash),VOO,Example,Cash,630.4,0.854,,,,-538.36,1891.64,03/08/2026\n' +
    '03/06/2026,YOU SOLD EXAMPLE (JNJ) (Cash),JNJ,Example,Cash,243.0,-10.0,,,,2430.0,2430.0,03/07/2026\n' +
    '03/02/2026,YOU BOUGHT RSU#### EXAMPLE (JNJ) (Cash),JNJ,Example,Cash,,10.0,,,,0.0,0.0,03/06/2026\n' +
    'The data and information in this spreadsheet is provided for your use,,,,,,,,,,,,\n' +
    '"More legal text, with a comma",,,,,,,,,,,,\n' +
    'Date downloaded 04/25/2026,,,,,,,,,,,,\n';

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [ImportActivitiesService, provideHttpClient()]
    });
    service = TestBed.inject(ImportActivitiesService);
  });

  it('preserves zero and blank contributions when submitting selected backup activities', async () => {
    const importJson = jest.spyOn(service, 'importJson').mockResolvedValue({
      activities: []
    });
    const base = {
      assetProfile: { currency: 'USD', dataSource: 'YAHOO', symbol: 'AAPL' },
      currency: 'USD',
      date: new Date('2024-01-02T00:00:00Z'),
      fee: 0,
      quantity: 2,
      type: 'BUY',
      unitPrice: 100
    };

    await service.importSelectedActivities({
      activities: [
        { ...base, personalContribution: 0 },
        { ...base, personalContribution: null }
      ] as Activity[]
    });

    expect(importJson.mock.calls[0][0].activities).toEqual([
      expect.objectContaining({ personalContribution: 0 }),
      expect.objectContaining({ personalContribution: null })
    ]);
  });

  it('maps Fidelity transactions and tags vested RSUs without importing the cash sweep or footer', async () => {
    const importJson = jest
      .spyOn(service, 'importJson')
      .mockImplementation(async ({ activities }) => ({
        activities: activities.map((_, index) => ({
          id: `${index}`,
          importIndex: index
        })) as Activity[]
      }));

    const result = await service.importFidelityCsv({
      fileContent: fidelityHeader + fidelityRows,
      isDryRun: true,
      selectedAccountId: 'account',
      userAccounts: [],
      userTags: [{ id: 'existing-rsu-tag', name: 'Vested RSUs' }]
    });

    const activities = importJson.mock.calls[0][0].activities;
    expect(activities).toHaveLength(6);
    expect(activities.map(({ type }) => type)).toEqual([
      'DIVIDEND',
      'INTEREST',
      'BUY',
      'BUY',
      'SELL',
      'BUY'
    ]);
    expect(activities[0]).toMatchObject({
      symbol: 'VOO',
      currency: 'USD',
      quantity: 1,
      unitPrice: 7.22
    });
    expect(activities[1]).toMatchObject({
      type: 'INTEREST',
      currency: 'USD',
      quantity: 1,
      unitPrice: 0.12,
      dataSource: 'MANUAL'
    });
    expect(activities[2]).toMatchObject({
      accountId: 'account',
      quantity: 3,
      unitPrice: 630.4,
      fee: expect.closeTo(0.3),
      tags: [],
      updateAccountBalance: false
    });
    expect(activities[3]).toMatchObject({ quantity: 0.854, tags: [] });
    expect(activities[4]).toMatchObject({
      symbol: 'JNJ',
      quantity: 10,
      unitPrice: 243,
      type: 'SELL'
    });
    expect(activities[5]).toMatchObject({
      symbol: 'JNJ',
      quantity: 10,
      unitPrice: 0,
      tags: [TAG_ID_DRAFT, 'existing-rsu-tag']
    });
    expect(activities[5].date).toContain('2026-03-02');
    expect(result.tags).toEqual([]);
    expect(result.sourceRows[5]).toMatchObject({
      Action: 'YOU BOUGHT RSU#### EXAMPLE (JNJ) (Cash)'
    });
    expect(result.skippedRowsData).toEqual([
      expect.objectContaining({
        Action: 'REINVESTMENT CASH (315994103) (Cash)',
        'Import issue': 'Unsupported transaction type'
      })
    ]);
  });

  it('creates an RSU tag for preview and retains it when the RSU symbol is unresolved', async () => {
    const importJson = jest
      .spyOn(service, 'importJson')
      .mockRejectedValueOnce({
        error: { message: ['activities.0.symbol ("JNJ") cannot be resolved'] }
      })
      .mockImplementationOnce(async ({ activities }) => ({
        activities: activities.map((_, index) => ({
          id: `${index}`,
          importIndex: index
        })) as Activity[]
      }));
    const row =
      '03/02/2026,YOU BOUGHT RSU123 EXAMPLE,JNJ,Example,Cash,,10,,,,0,0,\n';

    const result = await service.importFidelityCsv({
      fileContent: fidelityHeader + row,
      isDryRun: true,
      selectedAccountId: 'account',
      userAccounts: [],
      userTags: []
    });

    expect(result.tags).toEqual([
      { id: '1ad7d4a2-6b2d-4e0f-9b1f-2c0f8d3e5a7b', name: 'Vested RSUs' }
    ]);
    expect(importJson.mock.calls[1][0].activities[0]).toMatchObject({
      dataSource: 'MANUAL',
      tags: [TAG_ID_DRAFT, result.tags[0].id]
    });
    expect(result.sourceRows[result.activities[0].importIndex!]).toMatchObject({
      Symbol: 'JNJ'
    });
  });

  it('rejects invalid Fidelity headers and reports unsupported or invalid transactions', async () => {
    await expect(
      service.importFidelityCsv({
        fileContent: 'Date,Symbol\n2026-01-01,VOO',
        selectedAccountId: 'account',
        userAccounts: [],
        userTags: []
      })
    ).rejects.toThrow('required Fidelity headers');

    const result = await service.importFidelityCsv({
      fileContent:
        fidelityHeader +
        '02/30/2026,YOU BOUGHT EXAMPLE,VOO,Example,Cash,2,1,,,,2,0,\n' +
        '03/02/2026,YOU BOUGHT EXAMPLE,VOO,Example,Cash,,1,,,,2,0,\n' +
        '03/02/2026,TRANSFER,VOO,Example,Cash,,1,,,,2,0,\n',
      selectedAccountId: 'account',
      userAccounts: [],
      userTags: []
    });

    expect(result.activities).toEqual([]);
    expect(result.skippedRowsData.map((row) => row['Import issue'])).toEqual([
      'Missing or invalid date',
      'Missing or invalid symbol, quantity, price, amount, or fees',
      'Unsupported transaction type'
    ]);
  });

  it('retains the source row of a sorted duplicate and uses the settlement date when needed', async () => {
    const importJson = jest
      .spyOn(service, 'importJson')
      .mockImplementation(async ({ activities }) => ({
        activities: activities
          .map((_, index) => ({
            id: `${index}`,
            importIndex: index,
            ...(index === 0 ? { error: { code: 'IS_DUPLICATE' } } : {})
          }))
          .reverse() as Activity[]
      }));

    const result = await service.importFidelityCsv({
      fileContent:
        fidelityHeader +
        ',YOU BOUGHT EXAMPLE,VOO,"Example, Inc",Cash,2,1,,,,2,0,03/09/2026\n' +
        '03/10/2026,YOU SOLD EXAMPLE,JNJ,Example,Cash,4,-1,,,,4,0,\n',
      isDryRun: true,
      selectedAccountId: 'account',
      userAccounts: [],
      userTags: []
    });

    expect(importJson.mock.calls[0][0].activities[0].date).toContain(
      '2026-03-09'
    );
    const duplicate = result.activities.find(
      ({ error }) => error?.code === 'IS_DUPLICATE'
    )!;
    expect(result.sourceRows[duplicate.importIndex!]).toMatchObject({
      Symbol: 'VOO',
      Description: 'Example, Inc'
    });
  });

  it('retains the original CSV rows when the preview is sorted', async () => {
    jest.spyOn(service, 'importJson').mockResolvedValue({
      activities: [
        { id: 'later', importIndex: 1 },
        { id: 'first', importIndex: 0, error: { code: 'IS_DUPLICATE' } }
      ] as Activity[]
    });

    const result = await service.importCsv({
      fileContent:
        'Date,Symbol,Type,Quantity,UnitPrice,Currency,Fee,Note\n' +
        '2024-01-02,AAPL,Buy,1,100,USD,0,original first\n' +
        '2024-01-01,MSFT,Buy,2,200,USD,0,original second',
      isDryRun: true,
      userAccounts: []
    });

    expect(result.sourceRows[result.activities[1].importIndex!]).toMatchObject({
      Symbol: 'AAPL',
      Note: 'original first'
    });
    expect(result.sourceRows[result.activities[0].importIndex!]).toMatchObject({
      Symbol: 'MSFT',
      Note: 'original second'
    });
  });

  it('maps spreadsheet rows across normal and draft requests and retains skipped rows', async () => {
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(
      workbook,
      XLSX.utils.json_to_sheet([
        {
          'Trade date': '01/02/2024',
          'Transaction type': 'Buy',
          Symbol: 'MISSING',
          Quantity: 1,
          Price: 100,
          Description: 'original draft'
        },
        {
          'Trade date': '01/01/2024',
          'Transaction type': 'Buy',
          Symbol: 'AAPL',
          Quantity: 1,
          Price: 200,
          Description: 'original normal'
        },
        {
          'Trade date': '01/01/2024',
          'Transaction type': 'Unsupported',
          Symbol: 'AAPL',
          Description: 'original skipped'
        }
      ]),
      'Transactions'
    );
    const buffer = XLSX.write(workbook, { bookType: 'xlsx', type: 'array' });
    const file = { arrayBuffer: async () => buffer } as File;
    jest
      .spyOn(service, 'importCsv')
      .mockRejectedValueOnce({
        error: {
          message: ['activities.0.symbol ("MISSING") cannot be resolved']
        }
      })
      .mockResolvedValueOnce({
        activities: [{ id: 'normal', importIndex: 0 }] as Activity[],
        assetProfiles: [],
        sourceRows: []
      })
      .mockResolvedValueOnce({
        activities: [
          { id: 'draft', importIndex: 0, error: { code: 'IS_DUPLICATE' } }
        ] as Activity[],
        assetProfiles: [],
        sourceRows: []
      });

    const result = await service.importXlsx({
      currency: 'USD',
      file,
      isDryRun: true,
      selectedAccountId: 'account',
      userAccounts: []
    });

    expect(result.sourceRows[result.activities[0].importIndex!]).toMatchObject({
      Description: 'original normal'
    });
    expect(result.sourceRows[result.activities[1].importIndex!]).toMatchObject({
      Description: 'original draft'
    });
    expect(result.skippedRowsData).toEqual([
      expect.objectContaining({
        Description: 'original skipped',
        'Import issue': 'Unsupported transaction type'
      })
    ]);
  });

  it('maps a Vanguard workbook through CSV validation to sorted preview activities', async () => {
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(
      workbook,
      XLSX.utils.json_to_sheet([
        {
          'Trade date': '01/02/2024',
          'Transaction type': 'Buy',
          Symbol: 'AAPL',
          Quantity: 1,
          Price: 100,
          Description: 'new'
        },
        {
          'Trade date': '01/01/2024',
          'Transaction type': 'Buy',
          Symbol: 'MSFT',
          Quantity: 2,
          Price: 200,
          Description: 'duplicate'
        }
      ]),
      'Transactions'
    );
    const buffer = XLSX.write(workbook, { bookType: 'xlsx', type: 'array' });
    const importJson = jest.spyOn(service, 'importJson').mockResolvedValue({
      activities: [
        { id: 'duplicate', importIndex: 1, error: { code: 'IS_DUPLICATE' } },
        { id: 'new', importIndex: 0 }
      ] as Activity[]
    });

    const result = await service.importXlsx({
      currency: 'USD',
      file: { arrayBuffer: async () => buffer } as File,
      isDryRun: true,
      platformName: 'Vanguard',
      selectedAccountId: 'account',
      userAccounts: []
    });

    expect(importJson).toHaveBeenCalledWith(
      expect.objectContaining({
        isDryRun: true,
        activities: [
          expect.objectContaining({ accountId: 'account', symbol: 'AAPL' }),
          expect.objectContaining({ accountId: 'account', symbol: 'MSFT' })
        ]
      })
    );
    expect(result.activities.map(({ importIndex }) => importIndex)).toEqual([
      1, 0
    ]);
    expect(result.sourceRows[result.activities[0].importIndex!]).toMatchObject({
      Description: 'duplicate'
    });
    expect(result.sourceRows[result.activities[1].importIndex!]).toMatchObject({
      Description: 'new'
    });
  });

  it('skips symbol-less trades and imports settlement fund dividends at their amount', async () => {
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(
      workbook,
      XLSX.utils.aoa_to_sheet(
        [
          ['Custom report created on: 04/24/2026.'],
          [],
          [
            'Settlement date',
            'Trade date',
            'Symbol',
            'Transaction type',
            'Quantity',
            'Price',
            'Commission & fees**',
            'Amount'
          ],
          [
            '2/1/2021',
            '1/28/2021',
            '',
            'Buy',
            5,
            '$14.6900',
            'Free',
            '-$73.4500'
          ],
          [
            '2/5/2021',
            '2/3/2021',
            '',
            'Sell',
            -5,
            '$9.4636',
            'Free',
            '$47.3131'
          ],
          [
            '5/29/2020',
            '5/29/2020',
            'VMFXX',
            'Dividend',
            '',
            '',
            '',
            '$0.2373'
          ],
          [
            '5/29/2020',
            '5/29/2020',
            'VMFXX',
            'Reinvestment',
            '',
            '',
            '',
            '-$0.2373'
          ],
          [
            '5/8/2020',
            new Date('2020-05-06T00:00:00Z'),
            'BA',
            'Buy',
            3,
            '$139.7810',
            'Free',
            '-$419.3430'
          ]
        ],
        { cellDates: true }
      ),
      'Transaction History'
    );
    const buffer = XLSX.write(workbook, {
      bookType: 'xlsx',
      type: 'array',
      cellDates: true
    });
    const importJson = jest
      .spyOn(service, 'importJson')
      .mockImplementation(async ({ activities }) => ({
        activities: activities.map((_, index) => ({
          id: `${index}`,
          importIndex: index
        })) as Activity[]
      }));

    const result = await service.importXlsx({
      currency: 'USD',
      file: { arrayBuffer: async () => buffer } as File,
      isDryRun: true,
      platformName: 'Vanguard',
      selectedAccountId: 'account',
      userAccounts: []
    });

    expect(importJson.mock.calls[0][0].activities).toMatchObject([
      { symbol: 'VMFXX', type: 'DIVIDEND', quantity: 1, unitPrice: 0.2373 },
      {
        symbol: 'BA',
        type: 'BUY',
        quantity: 3,
        unitPrice: 139.781,
        date: expect.stringContaining('2020-05-06')
      }
    ]);
    expect(result.skippedRowsData.map((row) => row['Import issue'])).toEqual([
      'Missing symbol',
      'Missing symbol',
      'Missing quantity, price, or amount'
    ]);
  });

  it('imports paired Vanguard reinvestments as dividend and buy activities', async () => {
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(
      workbook,
      XLSX.utils.json_to_sheet([
        {
          'Trade date': '03/31/2026',
          'Transaction type': 'Dividend',
          Symbol: 'VBR',
          Amount: 4.746,
          'Commission & fees**': 0,
          Description: 'dividend'
        },
        {
          'Trade date': '03/31/2026',
          'Transaction type': 'Reinvestment',
          Symbol: 'VBR',
          Amount: -4.746,
          Price: 242.5206,
          Quantity: 0.02,
          'Commission & fees**': 0,
          Description: 'reinvestment'
        }
      ]),
      'Transactions'
    );
    const buffer = XLSX.write(workbook, { bookType: 'xlsx', type: 'array' });
    const importJson = jest
      .spyOn(service, 'importJson')
      .mockImplementation(async ({ activities }) => ({
        activities: [
          {
            ...activities[1],
            id: 'buy',
            importIndex: 1,
            error: { code: 'IS_DUPLICATE' }
          },
          { ...activities[0], id: 'dividend', importIndex: 0 }
        ] as unknown as Activity[]
      }));

    const result = await service.importXlsx({
      currency: 'USD',
      file: { arrayBuffer: async () => buffer } as File,
      isDryRun: true,
      platformName: 'Vanguard',
      selectedAccountId: 'account',
      userAccounts: []
    });

    const importedActivities = importJson.mock.calls[0][0].activities;
    expect(importedActivities).toHaveLength(2);
    expect(importedActivities[0]).toMatchObject({
      type: 'DIVIDEND',
      quantity: 1,
      unitPrice: 4.746,
      fee: 0
    });
    expect(importedActivities[1]).toMatchObject({
      type: 'BUY',
      quantity: 0.02,
      unitPrice: 237.3,
      tags: [TAG_ID_DIVIDEND_REINVESTMENT],
      fee: 0
    });
    expect(importJson.mock.calls[0][0].tags).toEqual([
      { id: TAG_ID_DIVIDEND_REINVESTMENT, name: 'Dividend Reinvestment' }
    ]);
    expect(result.activities.map(({ importIndex }) => importIndex)).toEqual([
      1, 0
    ]);
    expect(result.sourceRows[result.activities[0].importIndex!]).toMatchObject({
      Description: 'reinvestment'
    });
    expect(result.sourceRows[result.activities[1].importIndex!]).toMatchObject({
      Description: 'dividend'
    });
  });

  it('leaves unmatched Vanguard dividend and reinvestment rows separate', async () => {
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(
      workbook,
      XLSX.utils.json_to_sheet([
        {
          'Trade date': '01/02/2024',
          'Transaction type': 'Dividend',
          Symbol: 'AAPL',
          Amount: 100,
          Quantity: 1
        },
        {
          'Trade date': '01/03/2024',
          'Transaction type': 'Reinvestment',
          Symbol: 'AAPL',
          Amount: 50,
          Quantity: 1
        }
      ]),
      'Transactions'
    );
    const buffer = XLSX.write(workbook, { bookType: 'xlsx', type: 'array' });
    const importJson = jest
      .spyOn(service, 'importJson')
      .mockImplementation(async ({ activities }) => ({
        activities: activities.map((activity, index) => ({
          ...activity,
          id: `${index}`,
          importIndex: index
        })) as unknown as Activity[]
      }));

    const result = await service.importXlsx({
      currency: 'USD',
      file: { arrayBuffer: async () => buffer } as File,
      isDryRun: true,
      platformName: 'Vanguard',
      selectedAccountId: 'account',
      userAccounts: []
    });

    expect(result.skippedRowsData).toEqual([]);
    expect(result.sourceRows).toHaveLength(2);
    expect(importJson.mock.calls[0][0].activities).toMatchObject([
      { type: 'DIVIDEND', quantity: 1, unitPrice: 100 },
      { type: 'BUY', quantity: 1, unitPrice: 50, tags: [] }
    ]);
    expect(importJson.mock.calls[0][0].tags).toEqual([]);
  });

  it('exports skipped rows with their reason and escaped original values', () => {
    const csv = service.getSkippedRowsCsv([
      { Symbol: 'AAPL', Note: 'a, b', 'Import issue': 'Duplicate record' },
      { Symbol: 'MSFT', 'Import issue': 'Unsupported transaction type' }
    ]);

    expect(
      XLSX.utils.sheet_to_json(XLSX.read(csv, { type: 'string' }).Sheets.Sheet1)
    ).toEqual([
      { Symbol: 'AAPL', Note: 'a, b', 'Import issue': 'Duplicate record' },
      { Symbol: 'MSFT', 'Import issue': 'Unsupported transaction type' }
    ]);
  });
});
