import { COMMENT_MAXIMUM_LENGTH } from '@ghostfolio/common/config';

import { BadRequestException, ValidationPipe } from '@nestjs/common';
import { DataSource, EquityAwardType, Type } from '@prisma/client';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { ImportDataDto } from './import-data.dto';

const validationPipe = new ValidationPipe({
  forbidNonWhitelisted: true,
  transform: true,
  whitelist: true
});

function loadImportData(directory: string, fileName: string): ImportDataDto {
  const { accounts, activities, assetProfiles, platforms, tags } = JSON.parse(
    readFileSync(
      join(__dirname, '../../../../../test/import', directory, fileName),
      'utf8'
    )
  ) as ImportDataDto;

  return { accounts, activities, assetProfiles, platforms, tags };
}

describe('ImportDataDto', () => {
  it('validates nested award backups instead of accepting malformed grants', async () => {
    const award = {
      backupId: '4a42a6c4-3c3b-4aba-8bbb-96a483dce66c',
      employer: 'Example',
      type: EquityAwardType.RSU,
      dataSource: DataSource.YAHOO,
      symbol: 'ABC',
      grantDate: '2024-01-01',
      quantity: 10,
      grantPrice: 0,
      vesting: [{ date: '2025-01-01', quantity: 5 }],
      adjustments: [],
      marketData: [
        { date: '2024-01-01', marketPrice: 10, isCarriedForward: false }
      ]
    };
    const metadata = { metatype: ImportDataDto, type: 'body' } as const;
    await expect(
      validationPipe.transform(
        { activities: [], equityAwards: [award] },
        metadata
      )
    ).resolves.toBeInstanceOf(ImportDataDto);
    await expect(
      validationPipe.transform(
        {
          activities: [],
          equityAwards: [
            { ...award, vesting: [{ date: '2025-02-30', quantity: -1 }] }
          ]
        },
        metadata
      )
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      validationPipe.transform(
        {
          activities: [],
          equityAwards: [
            {
              ...award,
              marketData: [
                { date: '2024-01-01', marketPrice: 1, isCarriedForward: false },
                {
                  date: '2024-01-01T00:00:00.000Z',
                  marketPrice: 2,
                  isCarriedForward: false
                }
              ]
            }
          ]
        },
        metadata
      )
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      validationPipe.transform(
        {
          activities: [],
          equityAwards: [
            {
              ...award,
              marketData: [
                { date: '2024-01-01', marketPrice: -1, isCarriedForward: false }
              ]
            }
          ]
        },
        metadata
      )
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it.each(['asset-profile-with-holdings.json', 'sample.json'])(
    'accepts %s',
    async (fileName) => {
      await expect(
        validationPipe.transform(loadImportData('ok', fileName), {
          metatype: ImportDataDto,
          type: 'body'
        })
      ).resolves.toBeInstanceOf(ImportDataDto);
    }
  );

  it('refuses a comment of an account balance which exceeds the maximum length', async () => {
    const importData = loadImportData('ok', 'sample.json');
    const balance = importData.accounts?.[0]?.balances?.[0];

    if (!balance) {
      throw new Error('Expected account balance in sample.json');
    }

    balance.comment = 'a'.repeat(COMMENT_MAXIMUM_LENGTH + 1);

    const error: unknown = await validationPipe
      .transform(importData, {
        metatype: ImportDataDto,
        type: 'body'
      })
      .catch((validationError: unknown) => validationError);

    expect(error).toBeInstanceOf(BadRequestException);

    expect((error as BadRequestException).getResponse()).toMatchObject({
      message: [
        `accounts.0.balances.0.comment must be shorter than or equal to ${COMMENT_MAXIMUM_LENGTH} characters`
      ]
    });
  });

  it.each([
    {
      fileName: 'invalid-data-source.json',
      messages: [
        `activities.0.dataSource must be one of the following values: ${Object.values(DataSource).join(', ')}`
      ]
    },
    {
      fileName: 'invalid-date-before-min.json',
      messages: ['activities.0.date must be after 1970']
    },
    {
      fileName: 'invalid-date.json',
      messages: [
        'activities.0.date must be after 1970',
        'activities.0.date must be a valid ISO 8601 date string'
      ]
    },
    {
      fileName: 'invalid-holding.json',
      messages: [
        'assetProfiles.0.holdings.0.allocationInPercentage must not be less than 0',
        'assetProfiles.0.holdings.0.allocationInPercentage must not be greater than 1',
        'assetProfiles.0.holdings.0.allocationInPercentage must be a number conforming to the specified constraints',
        'assetProfiles.0.holdings.0.weight must not be less than 0',
        'assetProfiles.0.holdings.0.weight must not be greater than 1',
        'assetProfiles.0.holdings.0.weight must be a number conforming to the specified constraints'
      ]
    },
    {
      fileName: 'invalid-type.json',
      messages: [
        `activities.0.type must be one of the following values: ${Object.values(Type).join(', ')}`
      ]
    }
  ])('refuses $fileName', async ({ fileName, messages }) => {
    const error: unknown = await validationPipe
      .transform(loadImportData('not-ok', fileName), {
        metatype: ImportDataDto,
        type: 'body'
      })
      .catch((validationError: unknown) => validationError);

    expect(error).toBeInstanceOf(BadRequestException);

    expect((error as BadRequestException).getResponse()).toMatchObject({
      message: messages
    });
  });
});
