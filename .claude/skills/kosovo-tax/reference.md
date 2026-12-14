# Kosovo tax and accounting rules in 4VD

Paths are under `backend/src/`. Each rule names the file and symbol that holds it; change it there and nowhere else.
**Default, unconfirmed** = a guess waiting on the accountant (handoff.md, "Accountant"). Legal sources are the ones the code comments cite; read the comment before you change a figure.

## 1. VAT (TVSH)

- **Rates:** 18% standard, 8% reduced, 0%, exempt. 16% is the old standard rate, still on some bills; it goes in the 18% boxes. Bill rates: `BILL_VAT_RATES` (`constants/bills.ts`). VAT split from a gross price: `vatOf` (`services/books/entryBuilder.ts`).
- **The return (ATK form "TV", boxes 9 to 72):** `services/vat/vatReturn.ts`. Each document becomes one `VatItem` with its boxes. The sales book, purchase book, return totals and "documents behind a box" all read those same items. Box map: `CHARGED_ROWS`, `CLAIM_ROWS`. Helpers: `saleBoxes`, `localPurchaseBoxes`, `importBoxes`, `asSupplierCredit`. Totals: `vatResult`.
  - Sales: exempt → 9, 0% → 10, 18%/16% → 12/13, 8% → 14/15. Box 11 (exports) unused.
  - Customer returns (credit notes the shop issues): 18% → 53/54, 8% → 55/56. **Default, unconfirmed.**
  - Kosovo supplier bills: 18%/16% → 43/44, 8% → 45/46, equipment 47/48 and 49/50, no VAT → 31 (equipment 32).
  - Imports: customs VAT spread over the goods by value and rate → 35/36, 37/38, equipment 39/40, 41/42.
  - Customs papers (`customs_papers`, `services/bills/customsPapers.ts`): an import's goods and their customs VAT count in the month of the **customs paper's date**, not the supplier bill's (`billItems`/`billBoxes` part 'goods' in `VatService.ts`); a paper dated in a filed month counts in the next open one (`vat_month`, like a late bill). Without a paper the goods sit in 31/32 in the bill's month. **Default, unconfirmed** (normal Kosovo rule: import VAT is claimed on the customs declaration). If the bill's month was filed before the paper came, the goods are in 31 there and in 35/37 again in the paper's month.
  - Service from abroad (reverse charge): 28/29 and 65/66.
  - Supplier returns/credits: 18% → 16/17, 8% → 18/19.
  - Fixed asset sold: like a sale, in the normal sales boxes. **Default, unconfirmed.**
  - Not used yet (stay 0): bad debt, other adjustments, non-deductible (33/34), farmers (51/52).
  - Result: 30 = VAT charged, 67 = VAT claimable, 68 = credit carried in, 69 credit, 70 refund asked (capped at 69), 71 carried to next month, 72 to pay.
- **Left off the return:** wages and taxes (`NOT_PURCHASES` in `services/vat/VatService.ts`); carwash takings and wages. **Default, unconfirmed.**
- **Due:** by the 20th of the next month (`DUE_DAY`, `VatService.ts`).
- **Checks before filing** (`VatService.ts`, `CheckKind`):
  - Cash purchases over €500 are listed, because such a cost may not be deductible unless paid by bank (`CASH_LIMIT`). **Default, unconfirmed.**
  - Missing NUI: only domestic bills that claim VAT (`no_nui`). **Default, unconfirmed.**
  - A month can be filed only once it is over. **Default, unconfirmed.**
  - Box 68 is typed by hand only in the first books month; later months carry it from the month before (`carriedInto`). **Default, unconfirmed.**
- **Locks:** `services/vat/periodLock.ts`. A filed month or closed year refuses changes (`PERIOD_FILED`, `YEAR_CLOSED`); the accountant or owner can reopen with a reason. A bill dated in a filed month counts in the next open month (`vatMonthForBill`). **Default, unconfirmed.** Re-posting after a Books Settings change may touch filed months. **Default, unconfirmed.**
- **ATK EDI books upload ("Ngarko Librin"):** `EDI_FORMAT` in `services/vat/vatExport.ts`. The column map is a best guess: dates dd.mm.yyyy, plain decimal numbers, one `[box]` column per box. **Default, unconfirmed:** waiting on ATK's sample file. Change only `EDI_FORMAT` when it comes.
- **Compare with TREFIN:** `services/vat/TrefinCompareService.ts`. Every TREFIN bill must also be in 4VD, or the VAT to pay comes out too high.

## 2. Payroll

All figures: `PAYROLL_RULES` in `services/payroll/payrollRules.ts`, one set per start month (`rulesFor`). Months already confirmed keep their figures. Add a new set when the law changes; don't edit the old one.

- **Law:** Law 05/L-028 on Personal Income Tax as amended by 08/L-142 (in force 23 Aug 2024; first full month September 2024). Not 08/L-257, which is the tax procedures law.
- **Monthly wage tax bands on taxable pay:** 0% up to €250, 8% from €250.01 to €450, 10% above.
- **Taxable pay** = gross − the employee's pension, the voluntary extra included. **Default, unconfirmed.**
- **Trust pension** (Law 04/L-101): 5% employee (held back from gross) + 5% employer (on top). Each side may add a voluntary extra, capped at 15% per side in all (`maxPensionEachSide`). **Default, unconfirmed** (sources disagree).
- **Second job:** all taxable pay at a flat 10%, no tax-free band (`secondaryRate`). **Default, unconfirmed.**
- **Non-resident:** no Trust pension, normal tax bands (`payFromGross`, `nonResident`). **Default, unconfirmed.**
- **Minimum wage:** €350 gross for a full-time main job, from 1 Oct 2024. 4VD only warns, never blocks (`minimumWage`). **Default, unconfirmed.**
- **Net-agreed pay:** `grossFromNet` finds the lowest gross whose net is at least the agreed net, to the cent. **Default, unconfirmed.**
- **Part month:** only warned about, not prorated; the gross is changed by hand. **Default, unconfirmed.**
- **Declare and pay ATK** by the 15th of the next month (`dueDay`, `dueDayOf`). **Default, unconfirmed.**
- **ATK payroll declaration file:** `DECLARATION_FORMAT` in `services/payroll/payrollExport.ts`, TREFIN's monthly payroll columns. **Default, unconfirmed:** waiting on ATK's sample file.
- **Leave** (`services/payroll/leave.ts`, Labour Law 03/L-212 Art. 32): at least 20 working days a year, +1 day per full 5 years of service (treated as law: **default, unconfirmed**). Earned 1/12 of the year per whole month worked (`earnedDays`). Untaken days carry on without limit. Leave days count Monday to Friday with no public holidays (`workingDays`). All **default, unconfirmed.**
- **Carwash staff** are on the same ATK declaration but not booked, so declared payroll won't match the books and those wages aren't deducted for profit tax (`payroll` in `services/books/postingRules.ts`). **Default, unconfirmed.**

## 3. Profit tax, TM instalments, yearly declaration

- **Company (sh.p.k., sh.a.):** files the CD, 10% corporate income tax (Law 06/L-105). Rate is in two places: `CORPORATE_RATE` (`services/statements/taxRules.ts`) and `PROFIT_TAX_RATE` (`services/statements/YearService.ts`). Keep them equal.
- **Individual business (B.I.):** files the PD. Bands = the monthly wage bands × 12: 0% to €3,000, 8% to €5,400, 10% above (`personalBands`). Real-profit filers only, not the 3%/9% turnover scheme under €30,000. **Default, unconfirmed.** Which form: `formOf`.
- **TM instalments** (`YearService.ts`): a business over €30,000 a year pays each quarter by the 15th after it (`TM_DUE_DAY`, `quarterDue`): ¼ × 110% × last year's tax (Law 06/L-105 Art. 38.2.2, `LAST_YEAR_FACTOR`). First year, or after a loss: estimated from this year's profit (`TmMethod`). The rest is paid with the declaration by 31 March (`DECLARATION_DUE_MONTH_DAY`). A PD business uses the same 110% rule. **Default, unconfirmed.**
- **Posting:** paying a TM: 2350 against the till, safe or bank. Closing a year: profit tax 8900 against 2350, then every income and cost account into retained earnings 3400, dated 31 December; the year is then locked. Direct cash flow method. **Default, unconfirmed.**
- **CD/PD figures** (`services/statements/DeclarationService.ts`): income, costs, book profit, adjustments, losses carried forward, taxable profit, tax, instalments, rest. **Default, unconfirmed:** ATK's real box layout isn't known (`DECLARATION_LAYOUT`); figures are typed into EDI by hand.
  - Representation (6020, 6910) deductible up to 2% of income (`REPRESENTATION_LIMIT`). **Default, unconfirmed.**
  - Gifts and donations (6300, 6600) up to 10% of taxable profit (`DONATIONS_LIMIT`). **Default, unconfirmed.**
  - Losses carried 6 years, oldest first (`LOSS_YEARS`). **Default, unconfirmed.**
  - Carwash on the CD: two lines, takings (incl. the change machine) and costs (wages gross + employer pension, carwash bills incl. VAT), behind the `includeCarwash` switch, on by default (`EMPTY_INPUTS`, `carwash`). **Default, unconfirmed.**

## 4. Chart of accounts and posting

- **Chart:** `TREFIN_ACCOUNTS` in `constants/chartOfAccounts.ts`: TREFIN's 144 accounts plus 8900. TREFIN codes never show in the UI as codes to type.
- **Link keys:** `DEFAULT_ACCOUNT_LINKS` (same file). Post with the key, never the number. Every document's posting: `services/books/postingRules.ts` (the comment above `PostingRules` lists them all).

| Key | Default | Used for |
|---|---|---|
| `owner_in` / `owner_out` | 3000 / 3100 | owner capital / drawings; money from / to a carwash till |
| `receivables` | 1230 | customer tabs, bonus |
| `vat_in` / `vat_out` | 1260 / 2340 | VAT to claim / VAT owed |
| `stock` | 1340 | stock (goods ready for sale) |
| `payables` | 2000 | owed to suppliers |
| `refunds_owed` | 2430 | refunds owed to customers by bank transfer until marked sent (card refunds come off the bank `places.defaultBank` on the return day) — **default, unconfirmed** |
| `revenue` / `sales_returns` | 4000 / 4200 | sales / returns and customer bonus |
| `cost_of_sales` | 5000 | cost of goods sold |
| `stock_corrections` | 5400 | write-offs, stock count lines, manual corrections, stock documents |
| `expense:wages` | 6500 | gross wages |
| `employer_pension` | 6520 | employer Trust pension |
| `wages_payable` | 2100 | net pay owed |
| `pension_payable_employer` / `_employee` | 2200 / 2210 | pension owed |
| `wage_tax_payable` | 2310 | wage tax owed |
| `depreciation` / `amortisation` | 6150 / 6040 | monthly depreciation / intangibles |
| `asset:*`, `accumulated:*` | 16xx–19xx, 1910–1960 | fixed assets and their depreciation so far |
| `asset_gain` / `asset_loss` | 7200 / 8200 | asset sold above / below value left |
| `withholding` | 2370 | tax held back on a bill for ATK |
| `profit_tax` / `profit_tax_payable` | 8900 / 2350 | year's profit tax / owed (TM paid sits here) |
| `retained_earnings` | 3400 | where a closed year's profit goes |

- Payroll posting (6500, 6520, 2100, 2200/2210, 2310) is TREFIN's: **default, unconfirmed.**
- **Money places** (`database/places.ts`, `accountForPlace`): each till, safe and bank has its own account. The shop till is 1110 itself, the first bank 1120 itself. New tills and safes get the next free number under 1110 (1111…1119, then 111010…), so the safe is usually 1111 and a carwash till 1112, but the number is given in order, not fixed. Carwash tills are outside the books (`loadPlaceAccounts`, `inBooks: false`). Handoff's money defaults: "cash" payments come from the safe; each carwash till gets its own sub-account. **Default, unconfirmed.**
- **Customs paper** posts its own entry on its own date (`customs` in `postingRules.ts`): VAT to 1260, duty and excise onto the goods (stock 1340, an equipment's asset account), paid from the bank or, in cash, from the shop till. **Cash from the till: default, unconfirmed.** The bill's entry posts the goods without the duty (`bill_lines.duty`, already in `landed`).
- **Duty that comes after some units were sold** (customs put on a saved bill, `spreadDuty` in `customsPapers.ts`): goes onto the cost of the units still in stock; sold units keep their cost; none left → cost of sales 5000 (`bill_lines.duty_expensed`). Equipment's duty can't change after the bill is saved. **Default, unconfirmed.**
- **Cash count differences** (till counts, `services/CashCountService.ts`) are **not posted**. **Default, unconfirmed.** Don't confuse with stock count lines, which do post to 5400.
- **Stock in at net cost, cost of sales VAT-inclusive:** **default, unconfirmed.** TREFIN's trial balance is €976.78 off from 4VD's.
- **Stock documents** (in/out) post to 5400 at current cost, goods received free included (`stockDocument`). **Default, unconfirmed.**
- **A delivery received before its bill** (an order ticked off, or staff's "A delivery came" with no order, `PurchaseOrderService.arrived`): the units go into stock at once at the order line's cost (no order: the product's cost price then), and nothing is booked until the bill. The order-linked bill then posts stock 1340 at the paper's total less its VAT (`bill` in `postingRules.ts`, "the paper's total wins"), whatever staff counted. A scanned bill photographed with a delivery already in stock (`bill_scans.arrived_order_id`: ticked off, or come without an order, and no bill yet) sets the lines' costs and saves the bill without adding the counted goods again.
- **Customer bonus:** 4200 against 1230 (`bonus`). Whether VAT applies to it: **default, unconfirmed.**
- **Starting stock** typed with a new product (stock_adjustments reason 'Initial stock', `startingStock` in `postingRules.ts`) posts Dr stock 1340 / Cr owner capital 3000 (`owner_in`) at the cost price as kept (VAT-inclusive), dated the day it was typed. Nothing for stock from before the books start, or covered by an Opening posted before this rule (no `initialStockApart` in `opening_posted`); the Opening (`OpeningService`) leaves starting stock typed on or after the books start out of its stock line. **Default, unconfirmed.**
- **Make** (`services/MakeService.ts`): parts and made product are both stock 1340, so a Make posts nothing. **Default, unconfirmed.**
- **Profit by project** (`services/ProjectService.ts`): income without VAT, costs as kept (stock cost is VAT-inclusive). **Default, unconfirmed.**

## 5. Fixed assets

`DEFAULT_RATES` and `SMALL_ASSET_LIMIT` in `services/assets/depreciation.ts`; disposal in `services/FixedAssetService.ts`; assets from bill lines in `services/assets/billAssets.ts`. All **default, unconfirmed.**
- Straight-line, one schedule for books and tax (Law 06/L-105).
- Rates a year: buildings 5%, furniture / equipment / vehicles 20%, other 10%, intangibles 20%, land 0. Each asset can have its own rate.
- Starts the month after it's put in use, runs through the month it leaves. A month is worked out once it's over; a month in a closed year is caught up in the first open month.
- Under €1,000: flagged "may be a cost at once".
- Leaving: gain 7200 / loss 8200. Returned to the supplier: only the depreciation it had goes back out of 6150. Sale VAT in the normal sales boxes.
- Carwash assets are not posted. A part credit on equipment leaves the asset unchanged (known gap).

## 6. Carwash outside the books (summary)

The carwash belongs to 4VD SH.P.K. (one NUI) but is kept outside the books: its tills (`inBooks: false`), bills, assets and staff wages post nothing. Money crossing between a carwash till and the books is owner capital 3000 / drawings 3100. It still appears on the ATK payroll declaration and, behind a switch, on the CD. Its takings and wages stay off the VAT return. All **default, unconfirmed.**

## 7. Still waiting on files from the accountant

ATK's EDI books sample (`EDI_FORMAT`), ATK's payroll declaration sample (`DECLARATION_FORMAT`), a filed CD and PD (`DECLARATION_LAYOUT`), TREFIN exports (trial balance, partner balances, one month's books and VAT return), and a real Kosovo bank statement for the statement reader (`services/money/statementFile.ts`).

## 8. Checked against the law text (2026-12-14)

Read from https://github.com/lexifina/kosovo-law (the Gazette's text, Albanian checked for every figure below). The repo holds each act **as enacted**: amendments are separate acts, not applied to the text, so read the amending acts too (`data/amendments.csv`). What the code does stays in sections 1-6; this section says where the law agrees or not. Nothing in the code was changed by this check.

**Law says otherwise than the code** (decide with the user, then fix):
- **Representation:** law 1% of gross yearly income (06/L-105 Art. 12.2; PD: 05/L-028 Art. 16.2). Code 2% (`REPRESENTATION_LIMIT`).
- **Gifts and entertainment are not deductible at all** (06/L-105 Art. 9.1.8 and 9.1.13; 05/L-028 Art. 30.1.7-1.8). Gifts with the business name and logo count as representation. Code puts 6600 (gifts) with donations under the 10% limit (`DONATION_ACCOUNTS`) and 6910 (entertainment) with representation (`REPRESENTATION_ACCOUNTS`).
- **Donations** (6300): 10% of taxable income before them is right (06/L-105 Art. 11.1), but only to public-benefit bodies and with a receipt.
- **Losses carried forward:** company (CD) 4 tax periods (06/L-105 Art. 24.2); individual business (PD) 6 years (05/L-028 Art. 26.2). Code 6 for both (`LOSS_YEARS`).
- **PD turnover threshold is €50,000, not €30,000** (05/L-028 Art. 43.2: 3%/9% scheme up to €50,000; real-profit and TM instalments above). €30,000 is the company figure (06/L-105 Art. 38.2.1). Code comments use €30,000 for both (`taxRules.ts`, `YearService.ts`).
- **Intangibles:** straight line over the life in the contract, else 20 years = 5% (06/L-105 Art. 20). Code 20% (`DEFAULT_RATES.intangible`).
- **Category 3 is 10%:** plant and machinery and all not in 1 or 2; Category 2 (20%) is vehicles, computers, office furniture and office equipment (06/L-105 Art. 16.3-16.4). Code's "equipment 20%" is right only for office/IT equipment.
- **Small assets:** "up to €1,000" includes €1,000 (Art. 16.7); code flags `cost < SMALL_ASSET_LIMIT`.
- **Cash payments between businesses: limit €300**, and €100 where part is paid in kind (08/L-257 Art. 6.9-6.10). Code lists cash bills over €500 (`CASH_LIMIT`). The €500 in that law is the yearly statement of purchases over €500 per supplier (Art. 3.1.26.2), a separate duty.
- **Wages must be paid through a licensed financial institution** (08/L-257 Art. 6.13). Payroll lets any money place pay, the till and safe included (`PayrollService.checkPlace`).
- **Leave on public holidays:** an official holiday on a working day is not a leave day (Labour Law 03/L-212 Art. 34.1). Code counts Monday to Friday with no holidays (`workingDays`).
- **Leave carry-over:** all leave must be used by 30 June of the next year (03/L-212 Art. 37.6); unused leave is paid out only when the job ends (Art. 32.5), or if the employer's fault kept it untaken (Art. 38.2). Code carries untaken days without limit.
- **VAT refund (box 70):** only after 3 months in a row in credit and over €3,000 at the end of the third (exporters: over €3,000 any month), and all returns filed (05/L-037 Art. 40.2). Code caps the refund only at box 69 (`vatResult`).
- **Pension under the minimum wage:** if a full-time wage is below the minimum wage, the employer pays 5% of the minimum wage (04/L-101 Art. 6.6). Code takes 5% of the actual gross.

**Law confirms a default** (can leave the Accountant list):
- Rates 18% and 8% (05/L-037 Art. 26); VAT return and payment by the 20th (Art. 54.1); monthly periods (Art. 53).
- Import VAT is deducted on the customs declaration (SAD) naming the shop as importer (05/L-037 Art. 37.2.1): supports counting it in the customs paper's month.
- A late purchase bill can still be claimed in a later month, but no later than the last month of the following calendar year (05/L-037 Art. 38.2). Code moves it to the next open month (no cut-off yet).
- Wage tax and pension withheld: declare and pay within 15 days after the month (05/L-028 Art. 38.5; 06/L-105 Art. 31.1.4).
- Second job: flat 10% (05/L-028 Art. 38.3). Note the law says "10% of the wages"; whether the employee's pension is taken off first is in the sub-law act (AI 01/2016), not the law.
- Yearly bands 0% to €3,000, 8% to €5,400, 10% above (05/L-028 Art. 6 as replaced by 08/L-142 Art. 5, in force on publication 23 Aug 2024); the monthly bands are these ÷ 12.
- Corporate rate 10% (06/L-105 Art. 7). TM: by 15 Apr, Jul, Oct, Jan; ¼ of estimated tax, or from the second period ¼ × 110% of last year's tax; after a loss year only the estimate (Art. 38.1, 38.2.2, 38.7.4); final by 31 March (Art. 38.4). PD the same (05/L-028 Art. 43.2.2, 43.4).
- Trust pension 5% + 5%, each side may add voluntarily up to 15% in all (04/L-101 Art. 6). Contributions above that maximum are taxable (05/L-028 Art. 30.2.1).
- Leave: at least 4 weeks (20 working days), +1 day per 5 years of service (03/L-212 Art. 32.1-32.2). A first-year employee gets leave after 6 months, in proportion (Art. 35); at least 1.5 days per month worked (Art. 36). Code's 1/12 a month (≈1.67) is above that floor.
- Depreciation: straight line, buildings 5%, Category 2 20%, Category 3 10%, starts when put in service (06/L-105 Art. 16).

**The law is silent** (sub-law act, ATK form or the accountant): VAT return box numbers, customer returns' boxes, EDI and payroll file formats, CD/PD layout, the minimum wage figure (the Government sets it yearly, 03/L-212 Art. 57 as amended by 08/L-142), taxable pay and the pension (law text unclear: 05/L-028 Art. 9.3 vs 30.2), net-agreed pay, part months, the carwash outside the books, posting accounts, stock at net vs gross cost, customer bonus VAT.

**Amendments read:** 05/L-037 by 08/L-276 Art. 48 (2025-01-11: only reverse charge for forced sales of real estate; nothing for 4VD); 05/L-028 and 03/L-212 by 08/L-142; 06/L-032 by 10/L-025. No amendment listed for 06/L-105 or 08/L-257 (the Constitutional Court's KO159/24 struck parts of 08/L-257 Art. 9, 14, 16, 26, 79.4, 89.12, not Art. 6). 04/L-101's amendments 04/L-115, 04/L-168, 05/L-116 not read in full (05/L-116 Art. 4 is about investment limits).

**Sub-law acts in the repo** (`registry/data/laws.csv`, kind `udhezim`, 654 administrative instructions): AI 01/2016 implementing 05/L-028 (personal income tax: pension, second job, payroll details), AI MF 06/2016 amending AI 03/2015 on VAT (the base AI 03/2015 itself is not in the repo), AI MF 01/2026 on fiscal devices, fiscal systems and fiscal software (the Counter and Windows app). No AI for 06/L-105. Read these before asking the accountant.
