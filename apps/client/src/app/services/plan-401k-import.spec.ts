import { TAG_ID_DIVIDEND_REINVESTMENT } from '@ghostfolio/common/config';

import { isPlan401kCsv, preparePlan401kImport } from './plan-401k-import';

jest.mock('uuid', () => {
  let id = 0;
  return {
    v4: () => `00000000-0000-4000-8000-${String(++id).padStart(12, '0')}`
  };
});

const header =
  'VALUATION DATE,POSTING DATE,ACTIVITY TYPE,PLAN,ACCOUNT,FUND,AMOUNT,FUND NAV/PRICE,FUND UNITS\n';
const tags = [
  { id: 'match', name: '401(k) Company Match' },
  { id: 'employee', name: '401(k) Employee Contribution' },
  { id: 'roth', name: '401(k) Roth Contribution' }
];

function prepare(rows: string) {
  return preparePlan401kImport({
    fileContent: header + rows,
    rothAccountId: 'roth-account',
    traditionalAccountId: 'traditional-account',
    userTags: tags
  });
}

describe('401(k) CSV preparation', () => {
  it('detects the format and routes and tags contributions and transfers', () => {
    const rows =
      '01-01-2024,01-03-2024,Pre-tax Contributions,Plan,Pre-tax Contributions,Fund,20,10,2\n' +
      '01-01-2024,01-01-2024,Post-2003 Company Match (Restricted),Plan,Post-2003 Company Match (Restricted),Fund,10,10,1\n' +
      '01-02-2024,01-02-2024,Fund Transfers,Plan,Roth 401(k),Fund,-5,10,-0.5\n';
    expect(isPlan401kCsv(header + rows)).toBe(true);
    expect(isPlan401kCsv('Date,Symbol\n')).toBe(false);
    const result = prepare(rows);
    expect(result.activities).toEqual([
      expect.objectContaining({
        accountId: 'traditional-account',
        type: 'BUY',
        quantity: 2,
        unitPrice: 10,
        tags: ['employee'],
        date: '2024-01-01'
      }),
      expect.objectContaining({
        accountId: 'traditional-account',
        type: 'BUY',
        tags: ['match']
      }),
      expect.objectContaining({
        accountId: 'roth-account',
        type: 'SELL',
        quantity: 0.5,
        tags: []
      })
    ]);
    expect(result.activities[0].comment).toContain('posting date: 2024-01-03');
    expect(result.assetProfiles).toHaveLength(1);
    expect(result.assetProfiles[0].symbol).toMatch(
      /^GF_401K_FUND_[0-9a-f-]{36}$/
    );
    expect(result.activities[0].symbol).toBe(result.assetProfiles[0].symbol);
    expect(result.assetProfiles[0].marketData).toEqual([
      { date: '2024-01-01', marketPrice: 10 },
      { date: '2024-01-02', marketPrice: 10 }
    ]);
    expect(result.tags).toEqual([]);
    expect(result.skippedRowsData).toEqual([]);
  });

  it('reports all rows with conflicting NAVs for the same fund and date', () => {
    const result = prepare(
      '01-01-2024,01-01-2024,Roth 401(k),Plan,Roth 401(k),Fund,10,10,1\n' +
        '01-01-2024,01-01-2024,Roth 401(k),Plan,Roth 401(k),Fund,11,11,1\n'
    );
    expect(result.activities).toEqual([]);
    expect(result.assetProfiles).toEqual([]);
    expect(result.skippedRowsData.map((row) => row['Import issue'])).toEqual([
      'Conflicting fund NAV',
      'Conflicting fund NAV'
    ]);
  });

  it('retains independently valid NAVs from unsupported transactions', () => {
    const result = prepare(
      '01-01-2024,01-01-2024,Roth 401(k),Plan,Roth 401(k),Fund,10,10,1\n' +
        '01-02-2024,01-02-2024,Unknown,Plan,Roth 401(k),Fund,,11,\n'
    );
    expect(result.activities).toHaveLength(1);
    expect(result.assetProfiles[0].marketData).toEqual([
      { date: '2024-01-01', marketPrice: 10 },
      { date: '2024-01-02', marketPrice: 11 }
    ]);
    expect(result.skippedRowsData).toHaveLength(1);
  });

  it('does not import an activity whose NAV conflicts with an unsupported row', () => {
    const result = prepare(
      '01-01-2024,01-01-2024,Roth 401(k),Plan,Roth 401(k),Fund,10,10,1\n' +
        '01-01-2024,01-01-2024,Unknown,Plan,Roth 401(k),Fund,,11,\n'
    );
    expect(result.activities).toHaveLength(0);
    expect(result.skippedRowsData).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ 'Import issue': 'Conflicting fund NAV' })
      ])
    );
  });

  it('keeps funds with the same name in different plans separate', () => {
    const result = prepare(
      '01-01-2024,01-01-2024,Roth 401(k),Plan A,Roth 401(k),Fund,10,10,1\n' +
        '01-01-2024,01-01-2024,Roth 401(k),Plan B,Roth 401(k),Fund,11,11,1\n'
    );
    expect(result.assetProfiles.map(({ name }) => name)).toEqual([
      '401(k) Plan A: Fund',
      '401(k) Plan B: Fund'
    ]);
    expect(result.activities).toHaveLength(2);
    expect(result.activities[0].symbol).not.toEqual(
      result.activities[1].symbol
    );
    expect(result.skippedRowsData).toEqual([]);
  });

  it.each(['Dividends', 'J&J Stock Dividend Payout'])(
    'records %s as income and a purchase from the same row',
    (type) => {
      const result = prepare(
        `01-02-2024,01-02-2024,${type},Plan,Roth 401(k),Fund,5,10,0.5\n`
      );
      expect(
        result.activities.map(({ type, quantity, unitPrice }) => ({
          type,
          quantity,
          unitPrice
        }))
      ).toEqual([
        { type: 'DIVIDEND', quantity: 1, unitPrice: 5 },
        { type: 'BUY', quantity: 0.5, unitPrice: 10 }
      ]);
      expect(result.sourceRows).toHaveLength(2);
      expect(result.assetProfiles[0].plan401kDistributionDates).toEqual([
        '2024-01-02'
      ]);
      expect(result.sourceRows[0]).toEqual(result.sourceRows[1]);
      expect(result.activities[0].tags).toEqual([]);
      expect(result.activities[1].tags).toEqual([TAG_ID_DIVIDEND_REINVESTMENT]);
      expect(result.tags).toEqual([]);
      expect(result.activities[0].comment).toContain(`activity: ${type}`);
    }
  );

  it('imports only valid negative-unit blank types as sells', () => {
    const result = prepare(
      '01-01-2024,01-01-2024, ,Plan,Roth 401(k),Fund,-5,10,-0.5\n' +
        '01-02-2024,01-02-2024,,Plan,Pre-tax Contributions,Fund,-10,10,-1\n' +
        '01-03-2024,01-03-2024,,Plan,Roth 401(k),Fund,10,10,1\n' +
        '01-04-2024,01-04-2024,,Plan,Roth 401(k),Fund,0,10,0\n' +
        '01-05-2024,01-05-2024,,Plan,Roth 401(k),Fund,-1,10,invalid\n' +
        '01-06-2024,01-06-2024,,Plan,Roth 401(k),Fund,5,10,-0.5\n'
    );

    expect(result.activities).toEqual([
      expect.objectContaining({
        accountId: 'roth-account',
        type: 'SELL',
        quantity: 0.5,
        unitPrice: 10,
        tags: []
      }),
      expect.objectContaining({
        accountId: 'traditional-account',
        type: 'SELL',
        quantity: 1,
        tags: []
      })
    ]);
    expect(result.skippedRowsData.map((row) => row['Import issue'])).toEqual([
      'Unsupported or ambiguous transaction type',
      'Unsupported or ambiguous transaction type',
      'Unsupported or ambiguous transaction type',
      'Invalid date, fund, amount, NAV, or units'
    ]);
  });

  it('rejects negative J&J dividend units like other dividends', () => {
    const result = prepare(
      '01-01-2024,01-01-2024,J&J Stock Dividend Payout,Plan,Roth 401(k),Fund,-10,10,-1\n'
    );
    expect(result.activities).toEqual([]);
    expect(result.skippedRowsData[0]['Import issue']).toBe(
      'Unexpected negative contribution or dividend'
    );
  });

  it('reports all indistinguishable rows instead of importing the first', () => {
    const row =
      '01-01-2024,01-01-2024,Roth 401(k),Plan,Roth 401(k),Fund,10,10,1\n';
    const result = prepare(row + row);

    expect(result.activities).toEqual([]);
    expect(result.skippedRowsData.map((item) => item['Import issue'])).toEqual([
      'Indistinguishable transactions require review',
      'Indistinguishable transactions require review'
    ]);
  });

  it('tags contribution rows and purchases created from dividend rows', () => {
    const result = prepare(
      '01-01-2024,01-01-2024,Pre-tax Contributions,Plan,Pre-tax Contributions,Fund,10,10,1\n' +
        '01-02-2024,01-02-2024,Fund Transfers,Plan,Pre-tax Contributions,Fund,-10,10,-1\n' +
        '01-03-2024,01-03-2024,Dividends,Plan,Pre-tax Contributions,Fund,10,10,1\n'
    );
    expect(result.activities.map(({ tags }) => tags)).toEqual([
      ['employee'],
      [],
      [],
      [TAG_ID_DIVIDEND_REINVESTMENT]
    ]);
    expect(
      result.activities.every(({ comment }) =>
        comment?.includes('Pre-tax Contributions')
      )
    ).toBe(true);
  });

  it('reports ambiguous, inconsistent and invalid rows without inventing activities', () => {
    const result = prepare(
      '01-01-2024,01-01-2024,,Plan,Roth 401(k),Fund,1,10,0.1\n' +
        '01-01-2024,01-01-2024,Unknown,Plan,Roth 401(k),Fund,-1,10,-0.1\n' +
        '01-01-2024,01-01-2024,Roth 401(k),Plan,Roth 401(k),Fund,20,10,1\n' +
        '02-30-2024,02-30-2024,Roth 401(k),Plan,Roth 401(k),Fund,10,10,1\n'
    );
    expect(result.activities).toEqual([]);
    expect(result.skippedRowsData.map((row) => row['Import issue'])).toEqual([
      'Unsupported or ambiguous transaction type',
      'Unsupported or ambiguous transaction type',
      'Amount does not agree with units and NAV',
      'Invalid date, fund, amount, NAV, or units'
    ]);
    expect(() =>
      preparePlan401kImport({
        fileContent: header,
        rothAccountId: 'same',
        traditionalAccountId: 'same',
        userTags: []
      })
    ).toThrow('distinct traditional and Roth accounts');
  });
});
