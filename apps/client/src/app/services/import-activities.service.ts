import {
  NON_INVESTMENT_ACTIVITY_TYPES,
  TAG_ID_DRAFT,
  TAG_ID_DIVIDEND_REINVESTMENT
} from '@ghostfolio/common/config';
import {
  CreateAccountWithBalancesDto,
  CreateAssetProfileWithMarketDataDto,
  CreateOrderDto,
  CreatePlatformDto,
  CreateTagDto,
  EquityAwardBackupDto
} from '@ghostfolio/common/dtos';
import {
  isValidCustomAssetProfileSymbol,
  isValidDateAfter1970,
  parseDate as parseDateHelper
} from '@ghostfolio/common/helper';
import { Activity, ImportResponse } from '@ghostfolio/common/interfaces';
import type { Account } from '@ghostfolio/prisma/browser';
import { DataSource, Type as ActivityType } from '@ghostfolio/prisma/enums';

import { HttpClient } from '@angular/common/http';
import { inject, Service } from '@angular/core';
import Big from 'big.js';
import { isFinite, isNumber, isString } from 'lodash-es';
import { parse as csvToJson } from 'papaparse';
import { firstValueFrom } from 'rxjs';
import { v4 as uuidv4 } from 'uuid';
import * as XLSX from 'xlsx';

interface SpreadsheetImportRow {
  Currency: string;
  Date: string;
  Fee: number;
  Quantity: number;
  Symbol: unknown;
  Type: unknown;
  UnitPrice: number;
}

@Service()
export class ImportActivitiesService {
  private static ACCOUNT_KEYS = ['account', 'accountid'];
  private static COMMENT_KEYS = ['comment', 'note'];
  private static CURRENCY_KEYS = ['ccy', 'currency', 'currencyprimary'];
  private static DATA_SOURCE_KEYS = ['datasource'];
  private static DATE_KEYS = ['date', 'tradedate'];
  private static FEE_KEYS = ['commission', 'fee', 'ibcommission'];
  private static QUANTITY_KEYS = ['qty', 'quantity', 'shares', 'units'];
  private static SYMBOL_KEYS = ['code', 'symbol', 'ticker'];
  private static TYPE_KEYS = ['action', 'buy/sell', 'type'];
  private static UNIT_PRICE_KEYS = [
    'price',
    'tradeprice',
    'unitprice',
    'value'
  ];

  private readonly http = inject(HttpClient);

  /**
   * Gives the number of the lines of a CSV file which are not empty, without
   * the first line
   */
  public getDataRowCountOfCsv(fileContent: string) {
    const lineCount = fileContent.split(/\r\n|\r|\n/).filter((line) => {
      return line.trim().length > 0;
    }).length;

    return Math.max(lineCount - 1, 0);
  }

  public getSkippedRowsCsv(rows: Record<string, unknown>[]) {
    const serializableRows = rows.map((row) =>
      Object.fromEntries(
        Object.entries(row).map(([key, value]) => [
          key,
          value instanceof Date
            ? value.toISOString()
            : value !== null && typeof value === 'object'
              ? JSON.stringify(value)
              : value
        ])
      )
    );

    return XLSX.utils.sheet_to_csv(XLSX.utils.json_to_sheet(serializableRows), {
      blankrows: false
    });
  }

  public async importCsv({
    activityTagIds,
    activityTagIdsByRow,
    fileContent,
    isDryRun = false,
    selectedAccountId,
    tags,
    userAccounts
  }: {
    activityTagIds?: string[];
    activityTagIdsByRow?: string[][];
    fileContent: string;
    isDryRun?: boolean;
    selectedAccountId?: string;
    tags?: CreateTagDto[];
    userAccounts: Account[];
  }): Promise<{
    activities: Activity[];
    assetProfiles: CreateAssetProfileWithMarketDataDto[];
    skippedActivities?: Activity[];
    sourceRows: Record<string, unknown>[];
  }> {
    const content = csvToJson<Record<string, unknown>>(fileContent, {
      dynamicTyping: (field) => {
        return [
          ...ImportActivitiesService.FEE_KEYS,
          ...ImportActivitiesService.QUANTITY_KEYS,
          ...ImportActivitiesService.UNIT_PRICE_KEYS
        ].includes(String(field).toLowerCase());
      },
      header: true,
      skipEmptyLines: true,
      transform: (value) => {
        const trimmedValue = value.trim();

        return trimmedValue === '' ? null : trimmedValue;
      }
    }).data;
    const sourceRows = csvToJson<Record<string, unknown>>(fileContent, {
      header: true,
      skipEmptyLines: true
    }).data;

    const activities: CreateOrderDto[] = [];
    const assetProfiles: CreateAssetProfileWithMarketDataDto[] = [];
    const assetProfileSymbolMapping = new Map<string, string>();

    for (const [index, item] of content.entries()) {
      const currency = this.parseCurrency({ content, index, item });
      const type = this.parseType({ content, index, item });

      let dataSource = this.parseDataSource({ item });
      let symbol = this.parseSymbol({ content, index, item });

      if (!dataSource && NON_INVESTMENT_ACTIVITY_TYPES.includes(type)) {
        // Apply the same data source as the import service
        dataSource = DataSource.MANUAL;
      }

      if (dataSource === DataSource.MANUAL) {
        const name = symbol;

        if (!isValidCustomAssetProfileSymbol(symbol)) {
          // Generate a symbol and keep the free text as the name
          symbol = assetProfileSymbolMapping.get(name) ?? uuidv4();
          assetProfileSymbolMapping.set(name, symbol);
        }

        const isExistingAssetProfile = assetProfiles.some((assetProfile) => {
          return assetProfile.symbol === symbol;
        });

        if (!isExistingAssetProfile) {
          // Create synthetic asset profile for MANUAL data source
          assetProfiles.push({
            currency,
            name,
            symbol,
            assetClass: undefined,
            assetSubClass: undefined,
            comment: undefined,
            countries: [],
            cusip: undefined,
            dataSource: DataSource.MANUAL,
            figi: undefined,
            figiComposite: undefined,
            figiShareClass: undefined,
            holdings: [],
            isActive: true,
            isin: undefined,
            marketData: [],
            sectors: [],
            url: undefined
          });
        }
      }

      activities.push({
        currency,
        dataSource,
        symbol,
        type,
        accountId:
          selectedAccountId ?? this.parseAccount({ item, userAccounts }),
        comment: this.parseComment({ item }),
        date: this.parseDate({ content, index, item }),
        fee: this.parseFee({ content, index, item }),
        quantity: this.parseQuantity({ content, index, item }),
        tags: activityTagIdsByRow
          ? [
              ...new Set([
                ...(activityTagIds ?? []),
                ...(activityTagIdsByRow[index] ?? [])
              ])
            ]
          : activityTagIds,
        unitPrice: this.parseUnitPrice({ content, index, item }),
        updateAccountBalance: false
      });
    }

    const result = await this.importJson({
      activities,
      assetProfiles,
      isDryRun,
      tags
    });
    return { ...result, assetProfiles, sourceRows };
  }

  public async importXlsx({
    currency,
    file,
    isDryRun = false,
    platformName,
    selectedAccountId,
    userAccounts
  }: {
    currency: string;
    file: File;
    isDryRun?: boolean;
    platformName?: string;
    selectedAccountId: string;
    userAccounts: Account[];
  }) {
    const workbook = XLSX.read(await file.arrayBuffer(), {
      cellDates: true,
      type: 'array'
    });
    const worksheet = workbook.Sheets[workbook.SheetNames[0]];

    if (!worksheet) {
      throw new Error('The workbook does not contain a worksheet');
    }

    const rows = this.getSpreadsheetRows(worksheet);
    const skippedRowsData: Record<string, unknown>[] = [];
    const sourceRows: Record<string, unknown>[] = [];
    const originalRows = new Map<
      Record<string, unknown>,
      Record<string, unknown>
    >();
    const relatedSourceRows: Record<number, Record<string, unknown>[]> = {};
    const pairedReinvestmentIndexes = new Set<number>();
    const pairedReinvestmentBuyRows = new WeakSet<Record<string, unknown>>();
    const rowTagIds = new Map<SpreadsheetImportRow, string[]>();
    const preparedRows =
      platformName?.toLowerCase() === 'vanguard'
        ? rows.flatMap((row, index) => {
            if (String(row['Transaction type']).toLowerCase() !== 'dividend') {
              return [row];
            }

            const dividendAmount = this.parseSpreadsheetNumber(row.Amount);
            const dividendDate = this.formatSpreadsheetDate({
              primary: row['Trade date'],
              fallback: row['Settlement date']
            });
            const reinvestmentIndex = rows.findIndex(
              (candidate, candidateIndex) => {
                if (
                  candidateIndex === index ||
                  pairedReinvestmentIndexes.has(candidateIndex) ||
                  String(candidate['Transaction type']).toLowerCase() !==
                    'reinvestment' ||
                  candidate.Symbol !== row.Symbol
                ) {
                  return false;
                }

                const reinvestmentDate = this.formatSpreadsheetDate({
                  primary: candidate['Trade date'],
                  fallback: candidate['Settlement date']
                });
                const reinvestmentAmount = this.parseSpreadsheetNumber(
                  candidate.Amount
                );

                return (
                  dividendDate === reinvestmentDate &&
                  dividendAmount !== undefined &&
                  reinvestmentAmount === dividendAmount
                );
              }
            );

            if (reinvestmentIndex >= 0) {
              const reinvestment = rows[reinvestmentIndex];
              const quantity = this.parseSpreadsheetNumber(
                reinvestment.Quantity
              );

              if (quantity && dividendAmount !== undefined) {
                pairedReinvestmentIndexes.add(reinvestmentIndex);

                const preparedDividendRow = {
                  ...row,
                  Price: dividendAmount,
                  Quantity: 1
                };
                const preparedBuyRow = {
                  ...reinvestment,
                  'Transaction type': 'Buy',
                  Price: dividendAmount / quantity,
                  Quantity: quantity
                };
                pairedReinvestmentBuyRows.add(preparedBuyRow);
                originalRows.set(preparedDividendRow, row);
                originalRows.set(preparedBuyRow, reinvestment);
                return [preparedDividendRow, preparedBuyRow];
              }
            }

            return [row];
          })
        : rows;
    const supportedRows = preparedRows.flatMap((row) => {
      if (
        String(row['Transaction type']).toLowerCase() === 'reinvestment' &&
        pairedReinvestmentIndexes.has(rows.indexOf(row))
      ) {
        return [];
      }

      const transactionType = String(row['Transaction type']).toLowerCase();
      const type =
        transactionType === 'reinvestment' ? 'Buy' : row['Transaction type'];

      if (
        !['buy', 'sell', 'dividend', 'fee', 'interest', 'liability'].includes(
          String(type).toLowerCase()
        )
      ) {
        skippedRowsData.push({
          ...row,
          'Import issue': 'Unsupported transaction type'
        });
        return [];
      }

      const amount = this.parseSpreadsheetNumber(row.Amount);
      const price = this.parseSpreadsheetNumber(row.Price);
      const normalizedType = String(type).toLowerCase();
      const quantity =
        this.parseSpreadsheetNumber(row.Quantity) ??
        (['dividend', 'fee', 'interest', 'liability'].includes(normalizedType)
          ? 1
          : undefined);

      if (
        ['buy', 'sell', 'dividend'].includes(normalizedType) &&
        !String(row.Symbol ?? '').trim()
      ) {
        skippedRowsData.push({
          ...row,
          'Import issue': 'Missing symbol'
        });
        return [];
      }

      if (!quantity || (!price && !amount)) {
        skippedRowsData.push({
          ...row,
          'Import issue': 'Missing quantity, price, or amount'
        });
        return [];
      }

      const date = this.formatSpreadsheetDate({
        primary: row['Trade date'],
        fallback: row['Settlement date']
      });

      if (!date) {
        skippedRowsData.push({
          ...row,
          'Import issue': 'Missing or invalid date'
        });
        return [];
      }

      sourceRows.push(originalRows.get(row) ?? row);
      const supportedRow: SpreadsheetImportRow = {
        Currency: currency,
        Date: date,
        Fee: this.parseSpreadsheetNumber(row['Commission & fees**']) ?? 0,
        Quantity: quantity,
        Symbol: String(row.Symbol ?? '').trim() || 'CASH',
        Type: type,
        UnitPrice: price ?? Math.abs(amount ?? 0)
      };

      if (pairedReinvestmentBuyRows.has(row)) {
        rowTagIds.set(supportedRow, [TAG_ID_DIVIDEND_REINVESTMENT]);
      }

      return [supportedRow];
    });

    const result = await this.importSpreadsheetRows({
      isDryRun,
      rowTagIds,
      selectedAccountId,
      supportedRows,
      tags:
        rowTagIds.size > 0
          ? [
              {
                id: TAG_ID_DIVIDEND_REINVESTMENT,
                name: 'Dividend Reinvestment'
              }
            ]
          : [],
      userAccounts
    });

    if (!result) {
      throw new Error('The workbook does not contain importable activities');
    }

    const skippedRows = skippedRowsData.length;

    return {
      ...result,
      relatedSourceRows,
      sourceRows,
      skippedRowsData,
      skippedRows,
      skippedRowsFileContent: skippedRows
        ? XLSX.utils.sheet_to_csv(XLSX.utils.json_to_sheet(skippedRowsData), {
            blankrows: false
          })
        : undefined
    };
  }

  public async importFidelityCsv({
    fileContent,
    isDryRun = false,
    selectedAccountId,
    userAccounts,
    userTags
  }: {
    fileContent: string;
    isDryRun?: boolean;
    selectedAccountId: string;
    userAccounts: Account[];
    userTags: { id: string; name: string }[];
  }) {
    const parsed = csvToJson<Record<string, string>>(fileContent, {
      header: true,
      skipEmptyLines: 'greedy'
    });
    const headers = new Map(
      (parsed.meta.fields ?? []).map((header) => [
        this.normalizeSpreadsheetHeader(header),
        header
      ])
    );
    const requiredHeaders = [
      'rundate',
      'action',
      'symbol',
      'price',
      'quantity',
      'commission',
      'fees',
      'amount',
      'settlementdate'
    ];

    if (requiredHeaders.some((header) => !headers.has(header))) {
      throw new Error('The CSV does not contain the required Fidelity headers');
    }

    if (parsed.errors.some(({ type }) => type !== 'FieldMismatch')) {
      throw new Error('The Fidelity CSV could not be parsed');
    }

    const value = (row: Record<string, string>, header: string) => {
      const actualHeader = headers.get(header);
      if (!actualHeader) {
        throw new Error(
          'The CSV does not contain the required Fidelity headers'
        );
      }
      return (row[actualHeader] ?? '').trim();
    };
    const supportedRows: SpreadsheetImportRow[] = [];
    const sourceRows: Record<string, unknown>[] = [];
    const skippedRowsData: Record<string, unknown>[] = [];
    const rsuRows: SpreadsheetImportRow[] = [];

    for (const row of parsed.data) {
      const runDate = value(row, 'rundate');
      if (
        runDate
          .toLowerCase()
          .startsWith('the data and information in this spreadsheet')
      ) {
        break;
      }

      const action = value(row, 'action').toUpperCase();
      const isRsu = /^YOU BOUGHT RSU[A-Z0-9#-]*(?:\s|$)/.test(action);
      let type: ActivityType;
      if (/^YOU BOUGHT\b/.test(action)) {
        type = 'BUY';
      } else if (/^YOU SOLD\b/.test(action)) {
        type = 'SELL';
      } else if (/^DIVIDEND RECEIVED\b/.test(action)) {
        type = 'DIVIDEND';
      } else if (/^INTEREST EARNED\b/.test(action)) {
        type = 'INTEREST';
      } else {
        skippedRowsData.push({
          ...row,
          'Import issue': 'Unsupported transaction type'
        });
        continue;
      }

      const date = this.parseFidelityDate(
        runDate || value(row, 'settlementdate')
      );
      const symbol = type === 'INTEREST' ? 'CASH' : value(row, 'symbol');
      const quantity =
        type === 'DIVIDEND' || type === 'INTEREST'
          ? 1
          : this.parseFidelityNumber(value(row, 'quantity'));
      const price = this.parseFidelityNumber(value(row, 'price'));
      const amount = this.parseFidelityNumber(value(row, 'amount'));
      const commissionText = value(row, 'commission');
      const feesText = value(row, 'fees');
      const commission = commissionText
        ? this.parseFidelityNumber(commissionText)
        : 0;
      const fees = feesText ? this.parseFidelityNumber(feesText) : 0;
      const unitPrice =
        type === 'DIVIDEND' || type === 'INTEREST'
          ? amount
          : isRsu && price === undefined
            ? 0
            : price;

      if (!date) {
        skippedRowsData.push({
          ...row,
          'Import issue': 'Missing or invalid date'
        });
        continue;
      }
      if (
        !symbol ||
        !quantity ||
        unitPrice === undefined ||
        (!isRsu && unitPrice === 0) ||
        commission === undefined ||
        fees === undefined ||
        (value(row, 'price') && price === undefined) ||
        (value(row, 'amount') && amount === undefined) ||
        requiredHeaders.some((header) => {
          const actualHeader = headers.get(header);
          return !actualHeader || !(actualHeader in row);
        }) ||
        '__parsed_extra' in row
      ) {
        skippedRowsData.push({
          ...row,
          'Import issue':
            'Missing or invalid symbol, quantity, price, amount, or fees'
        });
        continue;
      }

      const preparedRow: SpreadsheetImportRow = {
        Currency: 'USD',
        Date: date,
        Fee: new Big(commission).plus(fees).toNumber(),
        Quantity: quantity,
        Symbol: symbol,
        Type: type,
        UnitPrice: unitPrice
      };
      sourceRows.push(row);
      supportedRows.push(preparedRow);
      if (isRsu) {
        rsuRows.push(preparedRow);
      }
    }

    const existingRsuTag = userTags.find(
      ({ name }) => name.trim().toLowerCase() === 'vested rsus'
    );
    const rsuTag =
      rsuRows.length > 0
        ? (existingRsuTag ?? { id: uuidv4(), name: 'Vested RSUs' })
        : undefined;
    const tags = rsuTag && !existingRsuTag ? [rsuTag] : [];
    const rowTagIds = new Map<SpreadsheetImportRow, string[]>();
    if (rsuTag) {
      for (const row of rsuRows) {
        rowTagIds.set(row, [TAG_ID_DRAFT, rsuTag.id]);
      }
    }
    const result = await this.importSpreadsheetRows({
      isDryRun,
      rowTagIds,
      selectedAccountId,
      supportedRows,
      tags,
      userAccounts
    });

    return {
      activities: result?.activities ?? [],
      assetProfiles: result?.assetProfiles ?? [],
      sourceRows,
      skippedRows: skippedRowsData.length,
      skippedRowsData,
      tags
    };
  }

  private parseFidelityDate(value: string) {
    const match = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(value);
    if (!match) {
      return undefined;
    }
    const [, month, day, year] = match;
    const isoDate = `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`;
    const date = new Date(`${isoDate}T00:00:00Z`);
    return Number.isFinite(date.getTime()) &&
      date.toISOString().startsWith(isoDate) &&
      isValidDateAfter1970(isoDate)
      ? isoDate
      : undefined;
  }

  private parseFidelityNumber(value: string) {
    if (!value || !/^-?\$?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?$/.test(value)) {
      return undefined;
    }
    const number = Number(value.replace(/[$,]/g, ''));
    return Number.isFinite(number) ? Math.abs(number) : undefined;
  }

  private async importSpreadsheetRows({
    isDryRun,
    rowTagIds = new Map(),
    selectedAccountId,
    supportedRows,
    tags = [],
    userAccounts
  }: {
    isDryRun: boolean;
    rowTagIds?: Map<SpreadsheetImportRow, string[]>;
    selectedAccountId: string;
    supportedRows: SpreadsheetImportRow[];
    tags?: CreateTagDto[];
    userAccounts: Account[];
  }) {
    let rowsToImport = supportedRows;
    const draftRows: SpreadsheetImportRow[] = [];
    let result:
      Awaited<ReturnType<ImportActivitiesService['importCsv']>> | undefined;

    while (rowsToImport.length > 0) {
      try {
        result = await this.importCsv({
          activityTagIdsByRow: rowsToImport.map(
            (row) => rowTagIds.get(row) ?? []
          ),
          fileContent: XLSX.utils.sheet_to_csv(
            XLSX.utils.json_to_sheet(rowsToImport),
            { blankrows: false }
          ),
          isDryRun,
          selectedAccountId,
          tags,
          userAccounts
        });
        result.activities = result.activities.map((activity) => {
          const row = rowsToImport[activity.importIndex ?? -1];
          const importIndex = supportedRows.indexOf(row);

          if (importIndex < 0) {
            throw new Error(
              'The imported activity could not be matched to its source row'
            );
          }

          return { ...activity, importIndex };
        });

        break;
      } catch (error) {
        const unresolvableSymbol = this.getUnresolvableSymbol(error);

        if (!unresolvableSymbol) {
          throw error;
        }

        const filteredRows = rowsToImport.filter(({ Symbol }) => {
          return String(Symbol) !== unresolvableSymbol;
        });

        if (filteredRows.length === rowsToImport.length) {
          throw error;
        }

        draftRows.push(
          ...rowsToImport.filter(({ Symbol }) => {
            return String(Symbol) === unresolvableSymbol;
          })
        );
        rowsToImport = filteredRows;
      }
    }

    if (draftRows.length > 0) {
      const draftResult = await this.importCsv({
        activityTagIds: [TAG_ID_DRAFT],
        activityTagIdsByRow: draftRows.map((row) => rowTagIds.get(row) ?? []),
        fileContent: XLSX.utils.sheet_to_csv(
          XLSX.utils.json_to_sheet(
            draftRows.map((row) => ({
              ...row,
              DataSource: DataSource.MANUAL
            }))
          ),
          { blankrows: false }
        ),
        isDryRun,
        selectedAccountId,
        tags: [...tags, { id: TAG_ID_DRAFT, name: 'DRAFT' }],
        userAccounts
      });
      draftResult.activities = draftResult.activities.map((activity) => {
        const row = draftRows[activity.importIndex ?? -1];
        const importIndex = supportedRows.indexOf(row);

        if (importIndex < 0) {
          throw new Error(
            'The imported activity could not be matched to its source row'
          );
        }

        return { ...activity, importIndex };
      });

      result = result
        ? {
            activities: [...result.activities, ...draftResult.activities],
            assetProfiles: [
              ...result.assetProfiles,
              ...draftResult.assetProfiles
            ],
            sourceRows: []
          }
        : draftResult;
    }

    return result;
  }

  private formatSpreadsheetDate({
    fallback,
    primary
  }: {
    fallback: unknown;
    primary: unknown;
  }) {
    const value =
      primary instanceof Date ||
      (typeof primary === 'string' && primary.trim().length > 0)
        ? primary
        : fallback;

    if (value instanceof Date) {
      return value.toISOString().slice(0, 10);
    }

    if (typeof value === 'string') {
      const match = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(value.trim());

      if (match) {
        const [, month, day, year] = match;
        return `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`;
      }
    }

    const parsedDate = parseDateHelper(String(value).trim());

    return parsedDate?.toISOString();
  }

  private getSpreadsheetRows(worksheet: XLSX.WorkSheet) {
    const rawRows = XLSX.utils.sheet_to_json<unknown[]>(worksheet, {
      header: 1,
      defval: ''
    });
    const headerRowIndex = rawRows.findIndex((row) => {
      const headers = new Set(
        row.map((value) => this.normalizeSpreadsheetHeader(value))
      );

      return (
        headers.has('symbol') &&
        headers.has('transactiontype') &&
        (headers.has('tradedate') || headers.has('settlementdate'))
      );
    });

    if (headerRowIndex < 0) {
      throw new Error(
        'The workbook does not contain a recognizable transaction header row'
      );
    }

    const headers = rawRows[headerRowIndex].map((value) => {
      return this.getSpreadsheetHeaderName(value);
    });

    return rawRows.slice(headerRowIndex + 1).map((row) => {
      return Object.fromEntries(
        headers.map((header, index) => [header, row[index] ?? ''])
      );
    });
  }

  private getSpreadsheetHeaderName(value: unknown) {
    switch (this.normalizeSpreadsheetHeader(value)) {
      case 'commissionfees':
        return 'Commission & fees**';
      case 'amount':
        return 'Amount';
      case 'price':
        return 'Price';
      case 'quantity':
        return 'Quantity';
      case 'settlementdate':
        return 'Settlement date';
      case 'symbol':
        return 'Symbol';
      case 'tradedate':
        return 'Trade date';
      case 'transactiontype':
        return 'Transaction type';
      default:
        return String(value);
    }
  }

  private normalizeSpreadsheetHeader(value: unknown) {
    return String(value)
      .toLowerCase()
      .replace(/[^a-z0-9]/g, '');
  }

  private getUnresolvableSymbol(error: unknown) {
    if (!error || typeof error !== 'object' || !('error' in error)) {
      return undefined;
    }

    const response = error.error;

    if (!response || typeof response !== 'object' || !('message' in response)) {
      return undefined;
    }

    const messages = Array.isArray(response.message)
      ? response.message
      : [response.message];

    for (const message of messages) {
      if (isString(message)) {
        const match =
          /activities\.\d+\.symbol \("([^"]+)"\) cannot be resolved/.exec(
            message
          );

        if (match) {
          return match[1];
        }
      }
    }

    return undefined;
  }

  private parseSpreadsheetNumber(value: unknown) {
    if (typeof value === 'number' && isFinite(value)) {
      return Math.abs(value);
    }

    if (typeof value === 'string') {
      if (!value.trim()) {
        return undefined;
      }

      const parsed = Number(value.replace(/[$,]/g, ''));

      return isFinite(parsed) ? Math.abs(parsed) : undefined;
    }

    return undefined;
  }

  public importJson({
    accounts,
    activities,
    assetProfiles,
    equityAwards,
    isDryRun = false,
    isPlan401k = false,
    isPlan401kNavOnly = false,
    platforms,
    selectedAccountId,
    tags
  }: {
    activities: CreateOrderDto[];
    accounts?: CreateAccountWithBalancesDto[];
    assetProfiles?: CreateAssetProfileWithMarketDataDto[];
    equityAwards?: EquityAwardBackupDto[];
    isDryRun?: boolean;
    isPlan401k?: boolean;
    isPlan401kNavOnly?: boolean;
    platforms?: CreatePlatformDto[];
    selectedAccountId?: string;
    tags?: CreateTagDto[];
  }): Promise<ImportResponse> {
    return firstValueFrom(
      this.postImport(
        {
          accounts,
          activities: selectedAccountId
            ? activities.map((activity) => ({
                ...activity,
                accountId: selectedAccountId
              }))
            : activities,
          assetProfiles,
          equityAwards,
          isPlan401k,
          isPlan401kNavOnly,
          platforms,
          tags
        },
        isDryRun
      )
    );
  }

  public importSelectedActivities({
    accounts,
    activities,
    assetProfiles,
    equityAwards,
    isPlan401k = false,
    isPlan401kNavOnly = false,
    platforms,
    selectedAccountId,
    tags
  }: {
    accounts?: CreateAccountWithBalancesDto[];
    activities: Activity[];
    assetProfiles?: CreateAssetProfileWithMarketDataDto[];
    equityAwards?: EquityAwardBackupDto[];
    isPlan401k?: boolean;
    isPlan401kNavOnly?: boolean;
    platforms?: CreatePlatformDto[];
    selectedAccountId?: string;
    tags?: CreateTagDto[];
  }): Promise<ImportResponse> {
    const importData = activities.map((activity) =>
      this.convertToCreateOrderDto(activity)
    );

    return this.importJson({
      accounts,
      assetProfiles,
      equityAwards,
      isPlan401k,
      isPlan401kNavOnly,
      platforms,
      selectedAccountId,
      tags,
      activities: importData
    });
  }

  private convertToCreateOrderDto({
    accountId,
    assetProfile,
    comment,
    currency,
    date,
    fee,
    personalContribution,
    quantity,
    tags,
    type,
    unitPrice,
    updateAccountBalance
  }: Activity): CreateOrderDto {
    return {
      fee,
      personalContribution,
      quantity,
      type,
      unitPrice,
      updateAccountBalance,
      accountId: accountId ?? undefined,
      comment: comment ?? undefined,
      currency: currency ?? assetProfile.currency ?? '',
      dataSource: assetProfile.dataSource,
      date: date.toString(),
      symbol: assetProfile.symbol,
      tags: tags?.map(({ id }) => {
        return id;
      })
    };
  }

  private lowercaseKeys(
    aObject: Record<string, unknown>
  ): Record<string, unknown> {
    return Object.fromEntries(
      Object.entries(aObject).map(([key, val]) => {
        return [key.toLowerCase(), val];
      })
    );
  }

  private parseAccount({
    item,
    userAccounts
  }: {
    item: Record<string, unknown>;
    userAccounts: Account[];
  }) {
    item = this.lowercaseKeys(item);

    for (const key of ImportActivitiesService.ACCOUNT_KEYS) {
      const value = item[key];

      if (isString(value)) {
        return userAccounts.find(({ id, name }) => {
          return (
            id === value || name?.trim().toLowerCase() === value.toLowerCase()
          );
        })?.id;
      }
    }

    return undefined;
  }

  private parseComment({ item }: { item: Record<string, unknown> }) {
    item = this.lowercaseKeys(item);

    for (const key of ImportActivitiesService.COMMENT_KEYS) {
      const value = item[key];

      if (isString(value)) {
        return value;
      }
    }

    return undefined;
  }

  private parseCurrency({
    content,
    index,
    item
  }: {
    content: Record<string, unknown>[];
    index: number;
    item: Record<string, unknown>;
  }) {
    item = this.lowercaseKeys(item);

    for (const key of ImportActivitiesService.CURRENCY_KEYS) {
      const value = item[key];

      if (isString(value)) {
        return value;
      }
    }

    throw {
      activities: content,
      message: `activities.${index}.currency is not valid`
    };
  }

  private parseDataSource({ item }: { item: Record<string, unknown> }) {
    item = this.lowercaseKeys(item);

    for (const key of ImportActivitiesService.DATA_SOURCE_KEYS) {
      const value = item[key];

      if (isString(value)) {
        return DataSource[value.toUpperCase() as keyof typeof DataSource];
      }
    }

    return undefined;
  }

  private parseDate({
    content,
    index,
    item
  }: {
    content: Record<string, unknown>[];
    index: number;
    item: Record<string, unknown>;
  }) {
    item = this.lowercaseKeys(item);

    for (const key of ImportActivitiesService.DATE_KEYS) {
      const value = item[key];

      if (isString(value)) {
        try {
          const parsedDate = parseDateHelper(value);

          if (parsedDate) {
            return parsedDate.toISOString();
          }
        } catch {}
      }
    }

    throw {
      activities: content,
      message: `activities.${index}.date is not valid`
    };
  }

  private parseFee({
    content,
    index,
    item
  }: {
    content: Record<string, unknown>[];
    index: number;
    item: Record<string, unknown>;
  }) {
    item = this.lowercaseKeys(item);

    for (const key of ImportActivitiesService.FEE_KEYS) {
      const value = item[key];

      if (isNumber(value) && isFinite(value)) {
        return Math.abs(value);
      }
    }

    throw {
      activities: content,
      message: `activities.${index}.fee is not valid`
    };
  }

  private parseQuantity({
    content,
    index,
    item
  }: {
    content: Record<string, unknown>[];
    index: number;
    item: Record<string, unknown>;
  }) {
    item = this.lowercaseKeys(item);

    for (const key of ImportActivitiesService.QUANTITY_KEYS) {
      const value = item[key];

      if (isNumber(value) && isFinite(value)) {
        return Math.abs(value);
      }
    }

    throw {
      activities: content,
      message: `activities.${index}.quantity is not valid`
    };
  }

  private parseSymbol({
    content,
    index,
    item
  }: {
    content: Record<string, unknown>[];
    index: number;
    item: Record<string, unknown>;
  }) {
    item = this.lowercaseKeys(item);

    for (const key of ImportActivitiesService.SYMBOL_KEYS) {
      const value = item[key];

      if (isString(value)) {
        return value;
      }
    }

    throw {
      activities: content,
      message: `activities.${index}.symbol is not valid`
    };
  }

  private parseType({
    content,
    index,
    item
  }: {
    content: Record<string, unknown>[];
    index: number;
    item: Record<string, unknown>;
  }): ActivityType {
    item = this.lowercaseKeys(item);

    for (const key of ImportActivitiesService.TYPE_KEYS) {
      const value = item[key];

      if (isString(value)) {
        switch (value.toLowerCase()) {
          case 'buy':
            return 'BUY';
          case 'dividend':
            return 'DIVIDEND';
          case 'fee':
            return 'FEE';
          case 'interest':
            return 'INTEREST';
          case 'liability':
            return 'LIABILITY';
          case 'sell':
            return 'SELL';
          default:
            break;
        }
      }
    }

    throw {
      activities: content,
      message: `activities.${index}.type is not valid`
    };
  }

  private parseUnitPrice({
    content,
    index,
    item
  }: {
    content: Record<string, unknown>[];
    index: number;
    item: Record<string, unknown>;
  }) {
    item = this.lowercaseKeys(item);

    for (const key of ImportActivitiesService.UNIT_PRICE_KEYS) {
      const value = item[key];

      if (isNumber(value) && isFinite(value)) {
        return Math.abs(value);
      }
    }

    throw {
      activities: content,
      message: `activities.${index}.unitPrice is not valid`
    };
  }

  private postImport(
    aImportData: {
      accounts?: CreateAccountWithBalancesDto[];
      activities: CreateOrderDto[];
      assetProfiles?: CreateAssetProfileWithMarketDataDto[];
      equityAwards?: EquityAwardBackupDto[];
      isPlan401k?: boolean;
      isPlan401kNavOnly?: boolean;
      platforms?: CreatePlatformDto[];
      tags?: CreateTagDto[];
    },
    aIsDryRun = false
  ) {
    return this.http.post<ImportResponse>(
      `/api/v1/import?dryRun=${aIsDryRun}`,
      aImportData
    );
  }
}
