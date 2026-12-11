import { getPlan401kProxyMapping } from './plan-401k-mappings';

describe('401(k) proxy mappings', () => {
  it('maps the approved plan and keeps the benchmark change date', () => {
    expect(
      getPlan401kProxyMapping(
        '401(k) Salaried Savings Plan: Diversified Equity'
      )
    ).toEqual({
      priorProxySymbol: 'IVV',
      proxyEffectiveDate: new Date('2023-12-29T00:00:00.000Z'),
      proxySymbol: 'IWB'
    });
    expect(
      getPlan401kProxyMapping('401(k) Salaried Savings Plan: U.S. Bond Index')
    ).toEqual({ proxySymbol: 'AGG' });
  });

  it('does not apply private plan defaults to other plans or unmapped funds', () => {
    expect(
      getPlan401kProxyMapping('401(k) Other Plan: Russell 3000 Index')
    ).toBeUndefined();
    expect(
      getPlan401kProxyMapping('401(k) Salaried Savings Plan: Fixed Interest')
    ).toBeUndefined();
  });
});
