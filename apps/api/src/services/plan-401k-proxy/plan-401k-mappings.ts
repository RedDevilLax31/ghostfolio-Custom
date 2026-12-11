interface ProxyMapping {
  priorProxySymbol?: string;
  proxyEffectiveDate?: Date;
  proxySymbol: string;
}

export const PLAN_401K_PROXY_SYMBOLS = [
  'IWV',
  'IWM',
  'IWB',
  'IVV',
  'ACWX',
  'AGG',
  'SGOV',
  'JNJ'
] as const;

const SALARIED_PLAN_MAPPINGS: Record<string, ProxyMapping> = {
  'Russell 3000 Index': { proxySymbol: 'IWV' },
  'U.S. Small Cap': { proxySymbol: 'IWM' },
  'Diversified Equity': {
    priorProxySymbol: 'IVV',
    proxyEffectiveDate: new Date('2023-12-29T00:00:00.000Z'),
    proxySymbol: 'IWB'
  },
  'International Equity': { proxySymbol: 'ACWX' },
  'International Equity Index': { proxySymbol: 'ACWX' },
  'Intermediate Bond': { proxySymbol: 'AGG' },
  'U.S. Bond Index': { proxySymbol: 'AGG' },
  'U.S. Government Securities': { proxySymbol: 'SGOV' },
  'J&J Stock': { proxySymbol: 'JNJ' }
};

export function getPlan401kProxyMapping(name: string | null | undefined) {
  const prefix = '401(k) Salaried Savings Plan: ';
  return name?.startsWith(prefix)
    ? SALARIED_PLAN_MAPPINGS[name.slice(prefix.length)]
    : undefined;
}
