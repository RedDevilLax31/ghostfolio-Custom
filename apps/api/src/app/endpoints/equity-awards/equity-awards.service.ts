import { DataProviderService } from '@ghostfolio/api/services/data-provider/data-provider.service';
import { MarketDataService } from '@ghostfolio/api/services/market-data/market-data.service';
import { PrismaService } from '@ghostfolio/api/services/prisma/prisma.service';
import { DataGatheringService } from '@ghostfolio/api/services/queues/data-gathering/data-gathering.service';
import { DATA_GATHERING_QUEUE_PRIORITY_HIGH } from '@ghostfolio/common/config';
import { EquityAwardDto } from '@ghostfolio/common/dtos';
import { EquityAwardBackupPriceDto } from '@ghostfolio/common/dtos/equity-award.dto';
import { getAssetProfileIdentifier } from '@ghostfolio/common/helper';
import { EquityAwardHistory } from '@ghostfolio/common/interfaces';
import type { UserWithSettings } from '@ghostfolio/common/types';

import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException
} from '@nestjs/common';
import {
  DataSource,
  EquityAwardAdjustmentType,
  EquityAwardType
} from '@prisma/client';
import Big from 'big.js';

@Injectable()
export class EquityAwardsService {
  private readonly logger = new Logger(EquityAwardsService.name);

  public constructor(
    private readonly prisma: PrismaService,
    private readonly dataProvider: DataProviderService,
    private readonly marketData: MarketDataService,
    private readonly dataGathering: DataGatheringService
  ) {}

  public async list(
    userId: string,
    subscription: UserWithSettings['subscription']
  ) {
    const awards = await this.prisma.equityAward.findMany({
      where: { userId },
      include: { adjustments: true, vesting: true, symbolProfile: true },
      orderBy: { grantDate: 'desc' }
    });
    const items = awards
      .filter(
        ({ symbolProfile }) =>
          symbolProfile.dataSource !== DataSource.MANUAL &&
          !this.dataProvider.isPremiumRequired({
            dataSource: symbolProfile.dataSource,
            subscription
          })
      )
      .map(({ symbolProfile }) => ({
        dataSource: symbolProfile.dataSource,
        symbol: symbolProfile.symbol
      }));

    let quotes: Awaited<ReturnType<DataProviderService['getQuotes']>> = {};
    if (items.length) {
      try {
        quotes = await this.dataProvider.getQuotes({
          items,
          subscriptionType: subscription?.type
        });
      } catch (error) {
        this.logger.warn(`Award quotes unavailable: ${error}`);
      }
    }

    return Promise.all(
      awards.map(async (award) => {
        const { dataSource, symbol } = award.symbolProfile;
        const today = new Date().toISOString().slice(0, 10);
        const quote = quotes[getAssetProfileIdentifier({ dataSource, symbol })];
        const quotePrice = quote?.marketPrice;
        const hasQuote =
          dataSource !== DataSource.MANUAL &&
          Number.isFinite(quotePrice) &&
          quotePrice >= 0;
        const historical = hasQuote
          ? null
          : await this.marketData.getLatest({
              dataSource,
              symbol,
              asOf: new Date(`${today}T23:59:59.999Z`)
            });
        const restoredPrice = !hasQuote
          ? await this.prisma.equityAwardBackupPrice.findFirst({
              where: {
                awardId: award.id,
                date: { lte: new Date(`${today}T23:59:59.999Z`) }
              },
              orderBy: { date: 'desc' }
            })
          : null;
        const latestHistorical =
          restoredPrice && (!historical || restoredPrice.date > historical.date)
            ? restoredPrice
            : historical;
        const hasHistoricalPrice =
          Number.isFinite(latestHistorical?.marketPrice) &&
          latestHistorical!.marketPrice >= 0;
        const price = hasQuote
          ? quotePrice
          : hasHistoricalPrice
            ? latestHistorical!.marketPrice
            : null;
        const adjusted = award.adjustments
          .filter(({ date }) => date.toISOString().slice(0, 10) <= today)
          .reduce((sum, { quantity }) => sum.plus(quantity), new Big(0));
        const remaining =
          award.grantDate.toISOString().slice(0, 10) > today
            ? 0
            : new Big(award.quantity).minus(adjusted).toNumber();
        const expired =
          award.type === EquityAwardType.OPTION &&
          award.expirationDate!.toISOString().slice(0, 10) < today;
        const value =
          expired || remaining === 0
            ? 0
            : price === null
              ? null
              : new Big(remaining)
                  .times(
                    award.type === EquityAwardType.RSU
                      ? price
                      : Math.max(price - award.strikePrice!, 0)
                  )
                  .toNumber();

        return {
          ...award,
          remaining,
          expired,
          marketPrice: price,
          priceDate: hasHistoricalPrice ? latestHistorical!.date : null,
          priceSource: hasQuote
            ? 'QUOTE'
            : hasHistoricalPrice
              ? 'HISTORICAL'
              : 'UNAVAILABLE',
          value
        };
      })
    );
  }

  public async history(
    userId: string,
    from: string,
    to: string
  ): Promise<EquityAwardHistory[]> {
    const parseDay = (value: string) => {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(value ?? '')) {
        throw new BadRequestException('History dates must be YYYY-MM-DD');
      }
      const date = new Date(`${value}T00:00:00.000Z`);
      if (
        !Number.isFinite(date.getTime()) ||
        date.toISOString().slice(0, 10) !== value
      ) {
        throw new BadRequestException('Invalid history date');
      }
      return date;
    };
    const startDate = parseDay(from);
    const endDate = parseDay(to);
    const dayInMilliseconds = 24 * 60 * 60 * 1000;
    if (
      startDate > endDate ||
      endDate.getTime() - startDate.getTime() > 365 * dayInMilliseconds
    ) {
      throw new BadRequestException('History range must be at most 366 days');
    }

    const awards = await this.prisma.equityAward.findMany({
      where: { userId, grantDate: { lte: endDate } },
      include: { adjustments: true, symbolProfile: true, backupPrices: true },
      orderBy: { grantDate: 'desc' }
    });
    if (!awards.length) {
      return [];
    }
    const prices = await this.marketData.getRange({
      assetProfileIdentifiers: awards.map(({ symbolProfile }) => ({
        dataSource: symbolProfile.dataSource,
        symbol: symbolProfile.symbol
      })),
      dateQuery: {
        gte: startDate,
        lt: new Date(endDate.getTime() + dayInMilliseconds)
      }
    });
    const grantPrices = await this.prisma.marketData.findMany({
      where: {
        OR: awards.map(({ grantDate, symbolProfile }) => ({
          dataSource: symbolProfile.dataSource,
          symbol: symbolProfile.symbol,
          date: grantDate
        }))
      }
    });
    const pricesByDay = new Map(
      prices
        .filter(
          ({ isCarriedForward, marketPrice }) =>
            !isCarriedForward &&
            Number.isFinite(marketPrice) &&
            marketPrice >= 0
        )
        .map(({ dataSource, symbol, date, marketPrice }) => [
          `${getAssetProfileIdentifier({ dataSource, symbol })}:${date.toISOString().slice(0, 10)}`,
          marketPrice
        ])
    );
    const days: Date[] = [];
    for (
      let time = startDate.getTime();
      time <= endDate.getTime();
      time += dayInMilliseconds
    ) {
      days.push(new Date(time));
    }

    return Promise.all(
      awards.map(async (award) => {
        const { dataSource, symbol, currency } = award.symbolProfile;
        const identifier = getAssetProfileIdentifier({ dataSource, symbol });
        const restoredPricesByDay = new Map(
          award.backupPrices
            .filter(
              ({ isCarriedForward, marketPrice }) =>
                !isCarriedForward &&
                Number.isFinite(marketPrice) &&
                marketPrice >= 0
            )
            .map(({ date, marketPrice }) => [date.getTime(), marketPrice])
        );
        const grantPrice = grantPrices.find(
          (item) =>
            item.dataSource === dataSource &&
            item.symbol === symbol &&
            item.date.getTime() === award.grantDate.getTime() &&
            !item.isCarriedForward &&
            Number.isFinite(item.marketPrice) &&
            item.marketPrice >= 0
        );
        const baselinePrice =
          grantPrice?.marketPrice ??
          restoredPricesByDay.get(award.grantDate.getTime()) ??
          null;
        const baseline =
          baselinePrice === null
            ? null
            : award.type === EquityAwardType.RSU
              ? baselinePrice
              : Math.max(baselinePrice - award.strikePrice!, 0);
        const adjustments = [...award.adjustments].sort(
          (a, b) => a.date.getTime() - b.date.getTime()
        );
        let adjusted = new Big(0);
        let index = 0;
        const points = days
          .filter((date) => date >= award.grantDate)
          .map((date) => {
            while (
              index < adjustments.length &&
              adjustments[index].date <= date
            ) {
              adjusted = adjusted.plus(adjustments[index].quantity);
              index++;
            }
            const remaining = new Big(award.quantity).minus(adjusted);
            const expired =
              award.type === EquityAwardType.OPTION &&
              date > award.expirationDate!;
            const price =
              pricesByDay.get(
                `${identifier}:${date.toISOString().slice(0, 10)}`
              ) ?? restoredPricesByDay.get(date.getTime());
            const unitValue = expired
              ? 0
              : price === undefined
                ? null
                : award.type === EquityAwardType.RSU
                  ? price
                  : Math.max(price - award.strikePrice!, 0);
            const value = remaining.eq(0)
              ? 0
              : unitValue === null
                ? null
                : remaining.times(unitValue).toNumber();
            const change =
              value === null || baseline === null
                ? null
                : new Big(value).minus(remaining.times(baseline)).toNumber();
            return {
              date: date.toISOString().slice(0, 10),
              value,
              change,
              changePercent:
                change === null ||
                baseline === null ||
                baseline === 0 ||
                remaining.eq(0)
                  ? null
                  : new Big(change).div(remaining.times(baseline)).toNumber()
            };
          });
        return {
          id: award.id,
          employer: award.employer,
          symbol,
          currency,
          points
        };
      })
    );
  }

  public async save(
    userId: string,
    data: EquityAwardDto,
    subscription: UserWithSettings['subscription'],
    id?: string,
    backupId?: string,
    backupPrices: EquityAwardBackupPriceDto[] = []
  ) {
    this.validate(data);

    let existingSymbolProfileId: string | undefined;
    if (id) {
      const existing = await this.prisma.equityAward.findFirst({
        where: { id, userId },
        select: { id: true, symbolProfileId: true }
      });
      if (!existing) {
        throw new NotFoundException('Equity award not found');
      }
      existingSymbolProfileId = existing.symbolProfileId;
    }

    if (data.accountId) {
      const account = await this.prisma.account.findUnique({
        where: { id_userId: { id: data.accountId, userId } }
      });
      if (!account) {
        throw new BadRequestException('Account not found');
      }
    }

    const requiresPremium = await this.validateProviderAccess(
      userId,
      data,
      subscription
    );

    let profile = await this.prisma.symbolProfile.findUnique({
      where: {
        dataSource_symbol: { dataSource: data.dataSource, symbol: data.symbol }
      }
    });
    if (
      profile?.dataSource === DataSource.MANUAL &&
      profile.userId !== userId
    ) {
      throw new BadRequestException('Asset profile not found');
    }
    if (!profile) {
      if (data.dataSource === DataSource.MANUAL) {
        throw new BadRequestException('Asset profile not found');
      }
      const identifier = { dataSource: data.dataSource, symbol: data.symbol };
      const profiles = await this.dataProvider.getAssetProfiles([identifier]);
      const resolved = profiles[getAssetProfileIdentifier(identifier)];
      if (!resolved?.currency) {
        throw new BadRequestException('Asset profile not found');
      }
      profile = await this.prisma.symbolProfile.upsert({
        where: { dataSource_symbol: identifier },
        create: {
          ...identifier,
          currency: resolved.currency,
          name: resolved.name
        },
        update: {}
      });
    }

    const values = {
      employer: data.employer.trim(),
      type: data.type,
      grantDate: this.date(data.grantDate),
      quantity: data.quantity,
      grantPrice: data.grantPrice,
      strikePrice:
        data.type === EquityAwardType.OPTION ? data.strikePrice : null,
      expirationDate:
        data.type === EquityAwardType.OPTION
          ? this.date(data.expirationDate!)
          : null,
      comment: data.comment?.trim() || null,
      accountId: data.accountId || null,
      accountUserId: data.accountId ? userId : null,
      symbolProfileId: profile.id
    };
    const vesting = data.vesting.map(({ date, quantity }) => ({
      date: this.date(date),
      quantity
    }));
    const adjustments = data.adjustments.map(({ date, quantity, type }) => ({
      date: this.date(date),
      quantity,
      type
    }));

    const award = await this.prisma.$transaction(async (tx) => {
      if (id) {
        await tx.equityAwardVesting.deleteMany({ where: { awardId: id } });
        await tx.equityAwardAdjustment.deleteMany({ where: { awardId: id } });
        if (existingSymbolProfileId !== profile.id) {
          await tx.equityAwardBackupPrice.deleteMany({
            where: { awardId: id }
          });
        }
        return tx.equityAward.update({
          where: { id, userId },
          data: {
            ...values,
            vesting: { create: vesting },
            adjustments: { create: adjustments }
          }
        });
      }
      return tx.equityAward.create({
        data: {
          ...values,
          ...(backupId ? { backupId } : {}),
          userId,
          backupPrices: {
            create: backupPrices.map(
              ({ date, marketPrice, isCarriedForward }) => ({
                date: this.date(date),
                marketPrice,
                isCarriedForward
              })
            )
          },
          vesting: { create: vesting },
          adjustments: { create: adjustments }
        }
      });
    });

    if (profile.dataSource !== DataSource.MANUAL && !requiresPremium) {
      try {
        await this.dataGathering.gatherSymbols({
          dataGatheringItems: [
            {
              dataSource: profile.dataSource,
              symbol: profile.symbol,
              date: values.grantDate
            }
          ],
          priority: DATA_GATHERING_QUEUE_PRIORITY_HIGH
        });
      } catch (error) {
        this.logger.warn(`Unable to queue award market data: ${error}`);
      }
    }

    return award;
  }

  public async delete(userId: string, id: string) {
    const result = await this.prisma.equityAward.deleteMany({
      where: { id, userId }
    });
    if (!result.count) {
      throw new NotFoundException('Equity award not found');
    }
  }

  public async validateProviderAccess(
    userId: string,
    data: EquityAwardDto,
    subscription: UserWithSettings['subscription']
  ) {
    if (!(await this.dataProvider.getDataSources()).includes(data.dataSource)) {
      throw new BadRequestException('Data source is not available');
    }
    const requiresPremium = this.dataProvider.isPremiumRequired({
      dataSource: data.dataSource,
      subscription
    });
    if (requiresPremium) {
      const ownedProfile = await this.prisma.symbolProfile.findFirst({
        where: {
          dataSource: data.dataSource,
          symbol: data.symbol,
          OR: [
            { activities: { some: { userId } } },
            { equityAwards: { some: { userId } } }
          ]
        }
      });
      if (!ownedProfile) {
        throw new BadRequestException(
          'Data source requires Ghostfolio Premium'
        );
      }
    }
    return requiresPremium;
  }

  private date(value: string) {
    return new Date(`${value.slice(0, 10)}T00:00:00.000Z`);
  }

  public validate(data: EquityAwardDto) {
    const grantDate = this.date(data.grantDate);
    if (!data.employer.trim()) {
      throw new BadRequestException('Employer is required');
    }
    if (
      data.type === EquityAwardType.OPTION &&
      (data.strikePrice == null ||
        !data.expirationDate ||
        this.date(data.expirationDate) < grantDate)
    ) {
      throw new BadRequestException(
        'Options require a strike price and valid expiration date'
      );
    }
    if (
      data.type === EquityAwardType.RSU &&
      (data.strikePrice != null || data.expirationDate != null)
    ) {
      throw new BadRequestException('RSUs cannot have option fields');
    }
    if (
      data.type === EquityAwardType.OPTION &&
      [
        ...data.vesting,
        ...data.adjustments.filter(
          ({ type }) => type === EquityAwardAdjustmentType.EXERCISED
        )
      ].some(({ date }) => this.date(date) > this.date(data.expirationDate!))
    ) {
      throw new BadRequestException(
        'Option vesting and exercise cannot follow expiration'
      );
    }
    if (
      [...data.vesting, ...data.adjustments].some(
        ({ date }) => this.date(date) < grantDate
      )
    ) {
      throw new BadRequestException(
        'Vesting and adjustment dates cannot precede the grant'
      );
    }
    if (
      data.adjustments.some(({ type }) =>
        data.type === EquityAwardType.RSU
          ? type === EquityAwardAdjustmentType.EXERCISED
          : type === EquityAwardAdjustmentType.DELIVERED
      )
    ) {
      throw new BadRequestException('Adjustment type does not match the award');
    }
    for (const entries of [data.vesting, data.adjustments]) {
      const total = entries.reduce(
        (sum, entry) => sum.plus(entry.quantity),
        new Big(0)
      );
      if (total.gt(data.quantity)) {
        throw new BadRequestException(
          'Scheduled or adjusted quantity exceeds grant quantity'
        );
      }
    }
  }
}
