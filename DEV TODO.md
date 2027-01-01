# Development TODO

## UI

- [ ] Add a last refresh date to the individual holdings in the gather market data tab on the admin page
- [ ] loading symbols or spinning to make it look responsive and not stuck during bulk import process
- [ ] add an import completed popup after bulk import is finished
- [ ] add a last update date that stores the max transaction date of that account
- [ ] add a contributions area to track yearly contributions to retirement accounts
- [ ] show a total value of equity on the overview page equity display

## Bugfixes

- [ ] the global filters are sometimes applied but not able to reset and not showing current filters

## Importing

- [ ] add cash management for vanguard imports? roth only? is this needed?

## Account Types

- [ ] add zillow

## Planning

- [ ] Add FIRE/coast-FIRE support
- [ ] add networth tracking sheet analysis
- [ ] add salary sheet tracking analysis (Career Tab?)
- [ ] add pension estimates to retirement tracker page

## Analysis

- [ ] Roth vs traditional vs taxable analysis
- [ ] end/start of day email summary + analysis of moves to make
- [ ] single stock performance view to see portfolio work of only single stocks without
      etfs, better understand the success and failures of single stock selections
- [ ] Better view of vested options included in analysis pages to show JNJ allocation
      and unrealized value
- [ ] add potential awards for RSU to charts and slides in overview and other pages to show value of stock options that are increasing, add a toggle for vested vs both vested and unvested showing.
- [x] add a personal contributions line to the analysis as well as the invested capital

## Backend Work

- [ ] Backend Database querying and structure analysis
- [ ] encrypted backup process

# Development Completed

## UI

- [x] Differentiate development and production instances
- [x] fix side to side scrolling because of long names in tables
- [x] Inlaw mode - Settings can hide monetary amounts for the current browser tab while retaining charts and percentages. Exports and copies still contain real values; free-form text can reveal amounts.
- [x] Admin access to all accounts on server to switch back and forth between them all - Use Admin Control > Users to switch; security, sharing, and server-wide admin operations are protected while switched.
- [x] Draft mode in the activities table to show drafts that need correcting - The Drafts only filter combines with the other activity filters. Bulk export and delete apply to all matching drafts, including those on other pages.
- [x] add Filter to activities for specific holding - Includes holdings with any activity, including sold holdings; the filter applies to the activity list, export, and bulk delete.
- [x] add total value and dollar change to overview and portfolio charts

## Bugfixes

- [x] Overview not showing any value after vanguard import process 55% to 66% = 11%
      -[x] Yahoo API retrieve limit?
      -[x] Longer Development code cache
      -[x] Yahoo Request Throttling
      -[x] Rate limit backoff
      -[x] persistent redis cache
      -[x] reduced historical refresh frequency

## Importing

- [x] Correct the Vanguard import process 24% to 55% = 31% used
  - [x] added flexible import checks for flexible loads with metadata at top of file
  - [x] added downloadable csv for failed rows
  - [x] failed symbols are loaded as drafts to be updated later
  - [x] added xlsx as file type
  - [x] fix dividend handling process
  - [x] import specific processes based on platform of the account
- [x] Correct Fidelity import process - Fidelity brokerage CSVs are imported locally in USD for Fidelity accounts. Unsupported transactions and cash reinvestments are available in the skipped-rows download; cash balances are not updated. - Vested RSU acquisitions are imported as drafts tagged `Vested RSUs`. Enter the vest-date cost basis from the vesting records and remove `DRAFT` after correcting the activity. Drafts are excluded from portfolio calculations until corrected.
- [x] Correct 401k import process (needs to split roth and trad transactions)
- [x] Prevent duplicate records from loading - Duplicate imports are checked by account, timestamp, type, asset, quantity, price, currency, and fees. Skipped rows can be downloaded from the import preview. - Simultaneous imports are not serialized and may still race; matching transactions can represent legitimate separate trades.
- [x] fix the dividend reinvestment logic for vanguard - Matched two-row dividend/reinvestment imports create a DIVIDEND and a BUY tagged `Dividend Reinvestment`; the tag is carried through import preview and submission. For older imports, change the combined dividend to quantity 1 and the full payout value, then add a BUY using the previous quantity and per-share price.
- [x] Dividend Help in Activities - Reviews filtered dividends across pages, links and tags uniquely matched buys, creates selected missing buys as drafts, and prevents duplicate helper-created buys with persistent links. Ambiguous matches remain for manual review; legacy combined dividends remain a manual correction.
- [x] Does this handle stock splits? - vanguard - should this be manual as its really an exception process?

## Account Types

- [x] Add RSU support
- [x] Add options support
- [x] Add proxy values for 401(k) holdings to map to current prices - Supported funds use estimates anchored to imported NAVs; unavailable or unsuitable proxy data remains stale or unproxied.
- [x] Add Platform selection (vanguard, Fidelity, JNJ 401k) 9% to 18% = 9% used
- [x] Add Account type (Roth IRA, Taxable Brokerage, Traditional IRA, Roth 401K, Traditional 401K) 19% to 24% = 5% used

## Planning

## Analysis

## Backend Work

- [x] added skill for fast and easy development enviroment start up process
- [x] suggested copilot skills, instructions, and hooks to improve processes
- [x] SSH coding set up with laptop
- [x] Reset admin passcode to regular password
- [x] add cash contributed for gifts and RSUs
- [x] historical price info for market benchmarks should start one year before the earliest account transaction
