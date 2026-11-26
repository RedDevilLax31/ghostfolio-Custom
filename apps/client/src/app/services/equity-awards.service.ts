import { EquityAwardDto } from '@ghostfolio/common/dtos';
import { EquityAwardHistory } from '@ghostfolio/common/interfaces';
import {
  DataSource,
  EquityAwardAdjustmentType,
  EquityAwardType
} from '@ghostfolio/prisma/enums';

import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';

export interface EquityAward {
  id: string;
  accountId: string | null;
  employer: string;
  type: EquityAwardType;
  grantDate: string;
  quantity: number;
  grantPrice: number;
  strikePrice: number | null;
  expirationDate: string | null;
  comment: string | null;
  vesting: { date: string; quantity: number }[];
  adjustments: {
    date: string;
    quantity: number;
    type: EquityAwardAdjustmentType;
  }[];
  symbolProfile: {
    dataSource: DataSource;
    symbol: string;
    name: string | null;
    currency: string;
  };
  remaining: number;
  expired: boolean;
  marketPrice: number | null;
  priceDate: string | null;
  priceSource: 'QUOTE' | 'HISTORICAL' | 'UNAVAILABLE';
  value: number | null;
}

@Injectable({ providedIn: 'root' })
export class EquityAwardsService {
  private readonly http = inject(HttpClient);
  private readonly url = '/api/v1/equity-awards';

  public list() {
    return this.http.get<EquityAward[]>(this.url);
  }

  public history(from: string, to: string) {
    return this.http.get<EquityAwardHistory[]>(`${this.url}/history`, {
      params: { from, to }
    });
  }

  public save(data: EquityAwardDto, id?: string) {
    return id
      ? this.http.put(`${this.url}/${id}`, data)
      : this.http.post(this.url, data);
  }

  public delete(id: string) {
    return this.http.delete<void>(`${this.url}/${id}`);
  }
}
