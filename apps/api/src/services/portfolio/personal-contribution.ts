import { ExchangeRateDataService } from '@ghostfolio/api/services/exchange-rate-data/exchange-rate-data.service';
import { TAG_ID_DIVIDEND_REINVESTMENT } from '@ghostfolio/common/config';
import { DATE_FORMAT } from '@ghostfolio/common/helper';
import { Activity, HistoricalDataItem } from '@ghostfolio/common/interfaces';

import Big from 'big.js';
import { endOfDay, format, isFuture } from 'date-fns';

const PLAN_MOVEMENT =
  /^401\(k\) source: .+; activity: (Fund Transfers|Automatic Rebalancing|Salaried Plan Fund Reallocation); posting date: \d{4}-\d{2}-\d{2}$/;
const COMPANY_MATCH_SOURCE = /^401\(k\) source: [^;]*company match/i;

export async function getPersonalContributionHistory({
  activities,
  chart,
  exchangeRateDataService,
  userCurrency
}: {
  activities: Activity[];
  chart: HistoricalDataItem[];
  exchangeRateDataService: Pick<ExchangeRateDataService, 'toCurrencyAtDate'>;
  userCurrency: string;
}): Promise<number[] | undefined> {
  const buys = activities
    .filter(({ comment, personalContribution, tags, type }) => {
      if (type !== 'BUY') return false;
      if (tags?.some(({ id }) => id === TAG_ID_DIVIDEND_REINVESTMENT)) {
        return false;
      }
      if (comment && PLAN_MOVEMENT.test(comment)) return false;
      if (
        personalContribution == null &&
        (COMPANY_MATCH_SOURCE.test(comment ?? '') ||
          tags?.some(
            ({ name }) => name.trim().toLowerCase() === '401(k) company match'
          ))
      ) {
        return false;
      }
      return true;
    })
    .map((activity) => ({
      activity,
      date: format(
        isFuture(activity.date) ? endOfDay(new Date()) : activity.date,
        DATE_FORMAT
      )
    }))
    .sort((a, b) => a.date.localeCompare(b.date));

  const rates = new Map<string, number>();
  const totals: number[] = [];
  let total = new Big(0);
  let index = 0;

  for (const { date } of chart) {
    while (index < buys.length && buys[index].date <= date) {
      const { activity } = buys[index++];
      const amount =
        activity.personalContribution == null
          ? new Big(activity.quantity).mul(activity.unitPrice)
          : new Big(activity.personalContribution);

      if (amount.eq(0)) continue;

      const currency = activity.currency ?? activity.assetProfile.currency;
      if (!currency) return undefined;
      const key = `${currency}:${format(activity.date, DATE_FORMAT)}`;
      let rate = rates.get(key);
      if (rate === undefined) {
        rate = await exchangeRateDataService.toCurrencyAtDate(
          1,
          currency,
          userCurrency,
          activity.date,
          { requireHistoricalRate: true }
        );
        if (rate === undefined || !Number.isFinite(rate) || rate <= 0) {
          return undefined;
        }
        rates.set(key, rate);
      }
      total = total.plus(amount.mul(rate));
    }

    totals.push(total.toNumber());
  }

  return totals;
}
