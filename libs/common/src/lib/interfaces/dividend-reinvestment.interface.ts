import { DataSource } from '@ghostfolio/prisma/enums';

export interface DividendReinvestmentBuyCandidate {
  accountName: string | null;
  currency: string;
  date: string;
  fee: number;
  id: string;
  isLinkedToOtherDividend?: boolean;
  quantity: number;
  unitPrice: number;
}

export interface DividendReinvestmentCandidate {
  accountName: string | null;
  currency: string;
  dataSource: DataSource;
  date: string;
  id: string;
  matchingBuys: DividendReinvestmentBuyCandidate[];
  name: string;
  payout: number;
  priceDate?: string;
  priceEstimate?: number;
  quantityEstimate?: number;
  status: 'AMBIGUOUS' | 'ELIGIBLE' | 'LINKED';
  symbol: string;
}

export interface DividendReinvestmentReviewResponse {
  activities: DividendReinvestmentCandidate[];
}

export interface DividendReinvestmentSubmitResponse {
  created: number;
  linked: number;
}
