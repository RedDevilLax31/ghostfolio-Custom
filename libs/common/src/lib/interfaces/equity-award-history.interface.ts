export interface EquityAwardHistory {
  id: string;
  employer: string;
  symbol: string;
  currency: string;
  points: {
    date: string;
    value: number | null;
    change: number | null;
    changePercent: number | null;
  }[];
}
