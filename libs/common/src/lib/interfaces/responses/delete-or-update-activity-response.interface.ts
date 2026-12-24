import type { Order } from '@ghostfolio/prisma/browser';

export type DeleteOrUpdateActivityResponse = Pick<
  Order,
  | 'accountId'
  | 'accountUserId'
  | 'comment'
  | 'createdAt'
  | 'currency'
  | 'date'
  | 'fee'
  | 'id'
  | 'personalContribution'
  | 'quantity'
  | 'symbolProfileId'
  | 'type'
  | 'unitPrice'
  | 'updatedAt'
  | 'userId'
>;
