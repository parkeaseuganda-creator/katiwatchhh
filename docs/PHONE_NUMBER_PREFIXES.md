# Uganda Mobile Money Phone Prefixes

The payment page detects the network from the phone number, and the server refuses
numbers whose prefix it doesn't recognise (before contacting MakyPay).

## Accepted today

| Network | Prefixes | Source |
|---------|----------|--------|
| MTN Mobile Money | 077, 078, 076, 039 | MakyPay API docs (https://wire.makylegacy.com/api-docs) |
| Airtel Money | 070, 074, 075 | MakyPay API docs |

Numbers can be typed as `0772123456`, `772123456`, `256772123456` or
`+256772123456`. They are sent to MakyPay as `256XXXXXXXXX`.

## Open question: 079 (MTN) and 073 (Airtel)

MakyPay's public API page lists only the prefixes above. Their reference file for
integrators (https://wire-api.makylegacy.com/llms.txt) also lists **079** (MTN) and
**073** (Airtel). Our code currently rejects 079 and 073, and the tests check that
it does. Ask MakyPay support whether they accept them before changing this.

## Where the prefixes live

Both lists must stay the same:

- `lib/makypay.ts`: `MakyPayService.getProviderFromPhone`, used by the server when starting a payment.
- `lib/phone-utils.ts`: `getProviderFromPhone`, used by the payment page to show the detected network.
- Tests: `__tests__/makypay-service.test.ts` and `__tests__/phone-utils.test.ts`.
