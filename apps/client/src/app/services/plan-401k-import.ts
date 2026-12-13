import { TAG_ID_DIVIDEND_REINVESTMENT } from '@ghostfolio/common/config';
import { CreateOrderDto, CreateTagDto } from '@ghostfolio/common/dtos';
import { isValidDateAfter1970 } from '@ghostfolio/common/helper';
import { DataSource } from '@ghostfolio/prisma/enums';

import Big from 'big.js';
import { parse as csvToJson } from 'papaparse';
import { v4 as uuidv4 } from 'uuid';

const REQUIRED_HEADERS = [
  'VALUATION DATE',
  'POSTING DATE',
  'ACTIVITY TYPE',
  'PLAN',
  'ACCOUNT',
  'FUND',
  'AMOUNT',
  'FUND NAV/PRICE',
  'FUND UNITS'
];

const ACCOUNT_SOURCES = {
  'Post-2003 Company Match (Restricted)': '401(k) Company Match',
  'Pre-tax Contributions': '401(k) Employee Contribution',
  'Roth 401(k)': '401(k) Roth Contribution'
} as const;

const MOVEMENT_TYPES = new Set([
  'Fund Transfers',
  'Automatic Rebalancing',
  'Salaried Plan Fund Reallocation'
]);

const DIVIDEND_TYPES = new Set(['Dividends', 'J&J Stock Dividend Payout']);

type PlanAccount = keyof typeof ACCOUNT_SOURCES;
type SourceRow = Record<string, string>;

export function isPlan401kDividendType(type: string) {
  return DIVIDEND_TYPES.has(type.trim());
}

export function getPlan401kFundName(plan: string, fund: string) {
  return `401(k) ${plan.trim()}: ${fund.trim()}`;
}

function parseDate(value: string) {
  const match = /^(\d{1,2})-(\d{1,2})-(\d{4})$/.exec(value);
  if (!match) {
    return undefined;
  }
  const [, month, day, year] = match;
  const iso = `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`;
  const date = new Date(`${iso}T00:00:00Z`);
  return Number.isFinite(date.getTime()) &&
    date.toISOString().startsWith(iso) &&
    isValidDateAfter1970(iso)
    ? iso
    : undefined;
}

function parseNumber(value: string) {
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(value)) {
    return undefined;
  }
  const result = Number(value);
  return Number.isFinite(result) ? result : undefined;
}

export function isPlan401kCsv(fileContent: string) {
  const result = csvToJson<string[]>(fileContent, {
    preview: 1,
    skipEmptyLines: 'greedy'
  });
  const headers = new Set(result.data[0]?.map((value) => value.trim()));
  return REQUIRED_HEADERS.every((header) => headers.has(header));
}

export function preparePlan401kImport({
  fileContent,
  rothAccountId,
  traditionalAccountId,
  userTags
}: {
  fileContent: string;
  rothAccountId: string;
  traditionalAccountId: string;
  userTags: { id: string; name: string }[];
}) {
  if (
    !rothAccountId ||
    !traditionalAccountId ||
    rothAccountId === traditionalAccountId
  ) {
    throw new Error('Select distinct traditional and Roth accounts');
  }

  const parsed = csvToJson<SourceRow>(fileContent, {
    header: true,
    skipEmptyLines: 'greedy',
    transformHeader: (header) => header.trim()
  });
  if (
    REQUIRED_HEADERS.some((header) => !parsed.meta.fields?.includes(header))
  ) {
    throw new Error('The CSV does not contain the required 401(k) headers');
  }
  if (parsed.errors.some(({ type }) => type !== 'FieldMismatch')) {
    throw new Error('The 401(k) CSV could not be parsed');
  }

  const activities: CreateOrderDto[] = [];
  const sourceRows: SourceRow[] = [];
  const skippedRowsData: Record<string, unknown>[] = [];
  const fundSymbols = new Map<string, string>();
  const prices = new Map<string, Map<string, number>>();
  const distributions = new Map<string, Set<string>>();
  const candidates: {
    amount: number;
    date: string;
    fund: string;
    planAccount: PlanAccount;
    postingDate: string;
    price: number;
    row: SourceRow;
    source: string;
    type: string;
    units: number;
  }[] = [];
  const conflictingPrices = new Set<string>();
  const tags: CreateTagDto[] = [];
  const tagsBySource = new Map<PlanAccount, string>();

  for (const row of parsed.data) {
    if (
      REQUIRED_HEADERS.some((header) => !(header in row)) ||
      '__parsed_extra' in row
    ) {
      continue;
    }

    const date = parseDate(row['VALUATION DATE'].trim());
    const plan = row.PLAN.trim();
    const fundName = row.FUND.trim();
    const price = parseNumber(row['FUND NAV/PRICE'].trim());
    if (!date || !plan || !fundName) {
      continue;
    }

    const fund = getPlan401kFundName(plan, fundName);
    if (isPlan401kDividendType(row['ACTIVITY TYPE'])) {
      const dates = distributions.get(fund) ?? new Set<string>();
      dates.add(date);
      distributions.set(fund, dates);
    }
    if (price === undefined || price <= 0) {
      continue;
    }
    const pricesForFund = prices.get(fund) ?? new Map<string, number>();
    const previousPrice = pricesForFund.get(date);
    if (previousPrice !== undefined && previousPrice !== price) {
      conflictingPrices.add(JSON.stringify([fund, date]));
    }
    pricesForFund.set(date, price);
    prices.set(fund, pricesForFund);
  }

  for (const row of parsed.data) {
    const skip = (issue: string) => {
      skippedRowsData.push({ ...row, 'Import issue': issue });
    };
    if (
      REQUIRED_HEADERS.some((header) => !(header in row)) ||
      '__parsed_extra' in row
    ) {
      skip('Malformed row');
      continue;
    }

    const source = row.ACCOUNT.trim();
    if (!Object.hasOwn(ACCOUNT_SOURCES, source)) {
      skip('Unknown account source');
      continue;
    }
    const planAccount = source as PlanAccount;
    const type = row['ACTIVITY TYPE'].trim();
    const contribution = type === source;
    const dividend = isPlan401kDividendType(type);
    const units = parseNumber(row['FUND UNITS'].trim());
    if (
      !contribution &&
      !dividend &&
      !MOVEMENT_TYPES.has(type) &&
      !(type === '' && units !== undefined && units < 0)
    ) {
      skip('Unsupported or ambiguous transaction type');
      continue;
    }

    const date = parseDate(row['VALUATION DATE'].trim());
    const postingDate = parseDate(row['POSTING DATE'].trim());
    const plan = row.PLAN.trim();
    const fund = getPlan401kFundName(plan, row.FUND);
    const amount = parseNumber(row.AMOUNT.trim());
    const price = parseNumber(row['FUND NAV/PRICE'].trim());
    if (
      !date ||
      !postingDate ||
      !plan ||
      !row.FUND.trim() ||
      amount === undefined ||
      price === undefined ||
      units === undefined ||
      price <= 0 ||
      units === 0 ||
      amount === 0 ||
      Math.sign(amount) !== Math.sign(units)
    ) {
      skip('Invalid date, fund, amount, NAV, or units');
      continue;
    }
    if ((contribution || dividend) && units < 0) {
      skip('Unexpected negative contribution or dividend');
      continue;
    }
    if (new Big(units).times(price).minus(amount).abs().gt(0.02)) {
      skip('Amount does not agree with units and NAV');
      continue;
    }

    candidates.push({
      amount,
      date,
      fund,
      planAccount,
      postingDate,
      price,
      row,
      source,
      type,
      units
    });
  }

  const candidateKeys = candidates.map(
    ({ date, fund, planAccount, postingDate, price, type, units }) =>
      JSON.stringify([date, fund, planAccount, postingDate, price, type, units])
  );
  const countsByKey = new Map<string, number>();
  for (const key of candidateKeys) {
    countsByKey.set(key, (countsByKey.get(key) ?? 0) + 1);
  }

  for (const [index, candidate] of candidates.entries()) {
    const {
      amount,
      date,
      fund,
      planAccount,
      postingDate,
      price,
      row,
      source,
      type,
      units
    } = candidate;
    if (conflictingPrices.has(JSON.stringify([fund, date]))) {
      skippedRowsData.push({ ...row, 'Import issue': 'Conflicting fund NAV' });
      continue;
    }
    if ((countsByKey.get(candidateKeys[index]) ?? 0) > 1) {
      skippedRowsData.push({
        ...row,
        'Import issue': 'Indistinguishable transactions require review'
      });
      continue;
    }
    let symbol = fundSymbols.get(fund);
    if (!symbol) {
      const tickerName =
        row.FUND.trim()
          .replace(/[^a-z0-9]+/gi, '_')
          .replace(/^_+|_+$/g, '')
          .slice(0, 32)
          .toUpperCase() || 'FUND';
      symbol = `GF_401K_${tickerName}_${uuidv4()}`;
      fundSymbols.set(fund, symbol);
    }
    let tagId = tagsBySource.get(planAccount);
    if (type === source && !tagId) {
      const name = ACCOUNT_SOURCES[planAccount];
      const existing = userTags.find(
        (userTag) => userTag.name.trim().toLowerCase() === name.toLowerCase()
      );
      const tag = existing ?? { id: uuidv4(), name };
      tagId = tag.id;
      tagsBySource.set(planAccount, tagId);
      if (!existing) {
        tags.push(tag);
      }
    }
    const common = {
      accountId:
        planAccount === 'Roth 401(k)' ? rothAccountId : traditionalAccountId,
      comment: `401(k) source: ${source}; activity: ${type}; posting date: ${postingDate}`,
      currency: 'USD',
      dataSource: DataSource.MANUAL,
      date,
      fee: 0,
      symbol,
      tags: type === source && tagId ? [tagId] : [],
      updateAccountBalance: false
    };
    if (isPlan401kDividendType(type)) {
      activities.push({
        ...common,
        quantity: 1,
        type: 'DIVIDEND',
        unitPrice: amount
      });
      sourceRows.push(row);
    }
    activities.push({
      ...common,
      quantity: Math.abs(units),
      tags: isPlan401kDividendType(type)
        ? [...common.tags, TAG_ID_DIVIDEND_REINVESTMENT]
        : common.tags,
      type: units > 0 ? 'BUY' : 'SELL',
      unitPrice: price
    });
    sourceRows.push(row);
  }

  return {
    activities,
    assetProfiles: [...fundSymbols].map(([name, symbol]) => ({
      currency: 'USD',
      dataSource: DataSource.MANUAL,
      name,
      symbol,
      plan401kDistributionDates: [...(distributions.get(name) ?? [])],
      marketData: [...(prices.get(name) ?? [])]
        .filter(
          ([date]) => !conflictingPrices.has(JSON.stringify([name, date]))
        )
        .map(([date, marketPrice]) => ({ date, marketPrice }))
    })),
    skippedRowsData,
    sourceRows,
    tags
  };
}
