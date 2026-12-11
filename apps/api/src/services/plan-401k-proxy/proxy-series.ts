import {
  estimateProxyPrice,
  smoothHistoricalProxyPrice
} from './proxy-pricing';

export interface ProxyHistory {
  prices: { date: string; price: number }[];
  quote?: { date: string; price: number; quoteAt: Date };
}

export interface ProxyFund {
  observations: { date: Date; marketPrice: number }[];
  distributions: { date: Date }[];
  priorProxySymbol: string | null;
  proxyEffectiveDate: Date | null;
  proxySymbol: string;
}

export interface ComputedEstimate {
  date: Date;
  kind: 'DIRECT' | 'RETROSPECTIVE';
  marketPrice: number;
  proxyQuoteAt?: Date;
  proxySymbol: string;
}

const dayString = (date: Date) => date.toISOString().slice(0, 10);
const dayDate = (date: string) => new Date(`${date}T00:00:00.000Z`);

function priceOnOrBefore(history: ProxyHistory, date: string) {
  let low = 0;
  let high = history.prices.length;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (history.prices[middle].date <= date) {
      low = middle + 1;
    } else {
      high = middle;
    }
  }
  const point = history.prices[low - 1];
  if (!point) {
    return undefined;
  }
  const age =
    (dayDate(date).getTime() - dayDate(point.date).getTime()) / 86400000;
  return age >= 0 && age <= 4 ? point.price : undefined;
}

function segmentMovement(
  history: ProxyHistory | undefined,
  start: string,
  end: string
) {
  if (!history) {
    return undefined;
  }
  const startPrice = priceOnOrBefore(history, start);
  const endPrice = priceOnOrBefore(history, end);
  return startPrice && endPrice ? endPrice / startPrice : undefined;
}

export function getProxyMovement({
  end,
  fund,
  histories,
  start
}: {
  end: string;
  fund: Pick<
    ProxyFund,
    'priorProxySymbol' | 'proxyEffectiveDate' | 'proxySymbol'
  >;
  histories: Record<string, ProxyHistory>;
  start: string;
}) {
  if (start > end) {
    throw new Error('Proxy movement end date precedes start date');
  }
  const effective = fund.proxyEffectiveDate
    ? dayString(fund.proxyEffectiveDate)
    : undefined;
  if (!effective || !fund.priorProxySymbol || start >= effective) {
    return segmentMovement(histories[fund.proxySymbol], start, end);
  }
  if (end < effective) {
    return segmentMovement(histories[fund.priorProxySymbol], start, end);
  }
  const boundary = dayString(new Date(dayDate(effective).getTime() - 86400000));
  const previous = segmentMovement(
    histories[fund.priorProxySymbol],
    start,
    boundary
  );
  const current = segmentMovement(histories[fund.proxySymbol], boundary, end);
  return previous && current ? previous * current : undefined;
}

export function calculateFundEstimates({
  fund,
  histories
}: {
  fund: ProxyFund;
  histories: Record<string, ProxyHistory>;
}): ComputedEstimate[] {
  const observations = [...fund.observations].sort(
    (a, b) => a.date.getTime() - b.date.getTime()
  );
  const estimates: ComputedEstimate[] = [];

  for (let index = 0; index < observations.length; index++) {
    const anchor = observations[index];
    const next = observations[index + 1];
    const start = dayString(anchor.date);
    const end = next ? dayString(next.date) : undefined;
    if (next && end) {
      const movement = getProxyMovement({ fund, histories, start, end });
      if (movement) {
        const totalDays =
          (next.date.getTime() - anchor.date.getTime()) / 86400000;
        for (let offset = 1; offset < totalDays; offset++) {
          const date = new Date(anchor.date.getTime() + offset * 86400000);
          const day = dayString(date);
          const intermediate = getProxyMovement({
            fund,
            histories,
            start,
            end: day
          });
          if (!intermediate) {
            continue;
          }
          estimates.push({
            date,
            kind: 'RETROSPECTIVE',
            marketPrice: smoothHistoricalProxyPrice({
              anchorNav: anchor.marketPrice,
              anchorProxyPrice: 1,
              proxyPrice: intermediate,
              endNav: next.marketPrice,
              endProxyPrice: movement,
              fraction: offset / totalDays
            }),
            proxySymbol:
              fund.proxyEffectiveDate &&
              date < fund.proxyEffectiveDate &&
              fund.priorProxySymbol
                ? fund.priorProxySymbol
                : fund.proxySymbol
          });
        }
      }
      continue;
    }

    const history = histories[fund.proxySymbol];
    const quote = history?.quote;
    if (!quote || quote.date <= start) {
      continue;
    }
    const totalDays =
      (dayDate(quote.date).getTime() - dayDate(start).getTime()) / 86400000;
    for (let offset = 1; offset <= totalDays; offset++) {
      const date = new Date(dayDate(start).getTime() + offset * 86400000);
      const day = dayString(date);
      const movement = getProxyMovement({ fund, histories, start, end: day });
      if (!movement) {
        continue;
      }
      estimates.push({
        date,
        kind: 'DIRECT',
        marketPrice: estimateProxyPrice({
          anchorNav: anchor.marketPrice,
          anchorProxyPrice: 1,
          proxyPrice: movement
        }),
        ...(day === quote.date ? { proxyQuoteAt: quote.quoteAt } : {}),
        proxySymbol:
          fund.proxyEffectiveDate &&
          date < fund.proxyEffectiveDate &&
          fund.priorProxySymbol
            ? fund.priorProxySymbol
            : fund.proxySymbol
      });
    }
  }
  return estimates;
}
