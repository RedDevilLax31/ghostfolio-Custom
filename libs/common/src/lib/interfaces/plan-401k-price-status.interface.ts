export interface Plan401kPriceStatus {
  kind:
    | 'ACTUAL'
    | 'CALIBRATED'
    | 'DIRECT'
    | 'RETROSPECTIVE'
    | 'STALE'
    | 'UNPROXIED'
    | 'UNKNOWN';
  isEstimate: boolean;
  lastNavDate?: string;
  priceDate?: string;
  proxyQuoteAt?: string;
  proxySymbol?: string;
}
