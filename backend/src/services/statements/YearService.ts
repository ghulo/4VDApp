import { sql } from 'kysely';
import type { DatabaseClient } from '../../database/connection.js';
import { ensurePlaces } from '../../database/places.js';
import type { UserRole } from '../../database/types.js';
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from '../../errors/httpErrors.js';
import { ActivityLogRepository } from '../../repositories/ActivityLogRepository.js';
import { VatMonthRepository } from '../../repositories/VatMonthRepository.js';
import { formatEuro, roundMoney } from '../../utils/money.js';
import { canReopen } from '../../utils/roles.js';
import { zonedDay } from '../../utils/zonedDates.js';
import { type BooksPoster, insertLines, lockPosting, reverseEntry } from '../books/BooksPoster.js';
import { assertMonthsOpen } from '../vat/periodLock.js';
import { CLOSING_PREFIX, type StatementsService } from './StatementsService.js';
import { type DeclarationForm, formOf, incomeTax } from './taxRules.js';

/**
 * 4VD SH.P.K. pays corporate income tax: 10% of the year's profit (Law
 * 06/L-105). A company over €30,000 a year (an individual business: €50,000,
 * 05/L-028 Art. 43) pays it ahead each quarter, by the
 * 15th after the quarter: a quarter of 110% of last year's tax. In its first
 * year, or after a year with a loss, it estimates from this year's profit
 * instead. What is left after the four instalments is paid with the annual
 * return by 31 March. The accountant can always pay another amount.
 */
export const PROFIT_TAX_RATE = 0.1;
/** Each quarter's instalment is due by the 15th of the month after it. */
export const TM_DUE_DAY = 15;
export const PROFIT_TAX_KEY = 'profit_tax:';
export const TM_KEY = 'tm:';
/** The two figures 4VD can't know: last year's tax (from the annual return) and profit made before the books start (still in TREFIN). */
export const TAX_INPUTS_KEY = 'profit_tax_year:';
/** Instalments on last year's tax are 110% of it, in four parts. */
export const LAST_YEAR_FACTOR = 1.1;

export type QuarterStatus = 'later' | 'running' | 'due' | 'late' | 'paid' | 'nothing' | 'before';
/** 'last_year': a quarter of 110% of last year's tax; 'estimate': from this year's profit (first year, or last year had no tax). */
export type TmMethod = 'last_year' | 'estimate';

export interface InstalmentDto {
  id: number;
  amount: number;
  paidOn: string;
  place: { id: number; kind: 'till' | 'safe' | 'bank'; name: string | null };
  entryId: number | null;
  note: string | null;
  by: string | null;
}

export interface QuarterDto {
  quarter: 1 | 2 | 3 | 4;
  /** First and last day of the quarter. */
  from: string;
  to: string;
  due: string;
  status: QuarterStatus;
  /** Profit before tax from 1 January to the quarter's end (or today, while it runs); null before it starts. */
  profit: number | null;
  /** Tax on that profit. */
  tax: number | null;
  /** What the quarters before paid. */
  paidBefore: number;
  /** What 4VD suggests paying for this quarter. */
  suggested: number | null;
  instalment: InstalmentDto | null;
}

export interface YearDto {
  year: number;
  rate: number;
  /** 'CD' for a company (10%), 'PD' for an individual business (the yearly personal bands). */
  form: DeclarationForm;
  method: TmMethod;
  /** Last year's profit tax, from 4VD's closed year or typed from the annual return; null when not known. */
  previousTax: number | null;
  previousTaxSource: 'closed' | 'typed' | null;
  /** Each quarter's part when it follows last year's tax. */
  share: number | null;
  /** Profit this year before the books start (typed, from TREFIN); counted for the tax, never posted. */
  profitBefore: number;
  /** The books' first day when it falls in this year: profit before it isn't in 4VD. */
  startsInYear: string | null;
  quarters: QuarterDto[];
  paid: number;
  close: {
    closed: { at: string; by: string | null; profit: number; tax: number; taxEntryId: number | null; closeEntryId: number | null } | null;
    /** Why the year can't be closed yet. */
    blockers: Array<'not_over' | 'earlier_open' | 'empty'>;
    earlierOpen: number | null;
    /** VAT months of the year not marked as filed: a warning, not a blocker. */
    unfiledMonths: string[];
    /** Profit before tax for the whole year: the books' plus profitBefore. */
    profitBeforeTax: number;
    booksProfit: number;
    suggestedTax: number;
    /** The rest of the year's tax is paid with the annual return. */
    finalDue: string;
    canReopen: boolean;
  };
}

const pad = (value: number) => String(value).padStart(2, '0');
const lastDay = (year: number, month: number) => new Date(Date.UTC(year, month, 0)).getUTCDate();
export const quarterRange = (year: number, quarter: number) => ({
  from: `${year}-${pad(quarter * 3 - 2)}-01`,
  to: `${year}-${pad(quarter * 3)}-${pad(lastDay(year, quarter * 3))}`,
});
export const quarterDue = (year: number, quarter: number) => (quarter < 4 ? `${year}-${pad(quarter * 3 + 1)}-${pad(TM_DUE_DAY)}` : `${year + 1}-01-${pad(TM_DUE_DAY)}`);
/**
 * A quarter's instalment: the tax on the profit so far, less what earlier
 * quarters paid or still owe (an unpaid quarter stays its own To do, so its
 * share isn't asked for twice).
 */
const instalmentFor = (taxToDate: number, taxBefore: number, paidBefore: number) => Math.max(0, roundMoney(taxToDate - Math.max(taxBefore, paidBefore)));

/**
 * Closing a year and the quarterly profit tax instalments (TM).
 *
 * Paying an instalment debits what is owed on profit tax (2350) from the till,
 * safe or bank. Closing a year posts the year's profit tax (8900 against 2350,
 * so the TM paid comes off it) and then empties every income and cost account
 * into retained earnings (3400), both dated 31 December; the year is then
 * locked like a filed VAT month.
 */
export class YearService {
  private readonly periods: VatMonthRepository;

  constructor(
    private readonly db: DatabaseClient,
    private readonly poster: BooksPoster,
    private readonly statements: StatementsService,
    private readonly timeZone: string,
  ) {
    this.periods = new VatMonthRepository(db);
  }

  /** CD or PD, from the business's legal form. */
  async form(): Promise<DeclarationForm> {
    const row = await this.db.selectFrom('businesses').select('legal_form').where('id', '=', sql<number>`current_business_id()`).executeTakeFirst();
    return formOf(row?.legal_form ?? 'company');
  }

  async instalments(year: number | null): Promise<Array<InstalmentDto & { year: number; quarter: number }>> {
    let query = this.db
      .selectFrom('tax_instalments as t')
      .innerJoin('money_places as p', 'p.id', 't.place_id')
      .leftJoin('users as u', 'u.id', 't.created_by')
      .select([
        't.id',
        't.year',
        't.quarter',
        't.amount',
        sql<string>`to_char(t.paid_on, 'YYYY-MM-DD')`.as('paid_on'),
        't.entry_id',
        't.note',
        'p.id as place_id',
        'p.kind as place_kind',
        'p.name as place_name',
        'u.name as by_name',
      ])
      .where('t.undone_at', 'is', null);
    if (year !== null) query = query.where('t.year', '=', year);
    const rows = await query.orderBy('t.quarter').execute();
    return rows.map((row) => ({
      id: row.id,
      year: row.year,
      quarter: row.quarter,
      amount: Number(row.amount),
      paidOn: row.paid_on,
      place: { id: row.place_id, kind: row.place_kind, name: row.place_name },
      entryId: row.entry_id,
      note: row.note,
      by: row.by_name,
    }));
  }

  /** What the year's instalments are based on: last year's tax when there was one, else an estimate from this year's profit. */
  private async basis(year: number): Promise<{ method: TmMethod; previousTax: number | null; previousTaxSource: 'closed' | 'typed' | null; share: number | null; profitBefore: number }> {
    const [closed, typed] = await Promise.all([
      this.db.selectFrom('book_years').select('tax').where('year', '=', year - 1).executeTakeFirst(),
      this.db.selectFrom('settings').select('value').where('key', '=', `${TAX_INPUTS_KEY}${year}`).executeTakeFirst(),
    ]);
    const inputs = (typed?.value ?? {}) as { previousTax?: number | null; profitBefore?: number | null };
    const previousTax = closed ? Number(closed.tax) : typeof inputs.previousTax === 'number' ? inputs.previousTax : null;
    const method: TmMethod = previousTax !== null && previousTax > 0 ? 'last_year' : 'estimate';
    return {
      method,
      previousTax,
      previousTaxSource: closed ? 'closed' : previousTax !== null ? 'typed' : null,
      share: method === 'last_year' ? roundMoney((previousTax! * LAST_YEAR_FACTOR) / 4) : null,
      profitBefore: typeof inputs.profitBefore === 'number' ? inputs.profitBefore : 0,
    };
  }

  /** The year's four instalments and whether it can be closed. */
  async year(year: number, actorRole: UserRole, now = new Date()): Promise<YearDto> {
    const today = zonedDay(now, this.timeZone);
    const [startDay, instalments, basis, form] = await Promise.all([this.poster.startDay(), this.instalments(year), this.basis(year), this.form()]);
    const taxOn = (profit: number) => incomeTax(form, profit, year);
    const quarters: QuarterDto[] = [];
    let paidBefore = 0;
    let taxBefore = 0;
    for (const quarter of [1, 2, 3, 4] as const) {
      const { from, to } = quarterRange(year, quarter);
      const due = quarterDue(year, quarter);
      const instalment = instalments.find((row) => row.quarter === quarter) ?? null;
      const started = today >= from;
      // A quarter over before the books start was paid while the shop used TREFIN.
      const beforeBooks = startDay !== null && to < startDay;
      const booksProfit = started && !beforeBooks ? await this.statements.profitBeforeTax({ from: `${year}-01-01`, to: today < to ? today : to }) : null;
      const profit = booksProfit === null ? null : roundMoney(booksProfit + basis.profitBefore);
      const tax = profit === null ? null : taxOn(profit);
      const suggested = !started || beforeBooks ? null : basis.share ?? instalmentFor(tax ?? 0, taxBefore, paidBefore);
      const status: QuarterStatus = instalment
        ? 'paid'
        : beforeBooks
          ? 'before'
          : !started
            ? 'later'
            : today <= to
              ? 'running'
              : suggested === 0
                ? 'nothing'
                : today <= due
                  ? 'due'
                  : 'late';
      quarters.push({ quarter, from, to, due, status, profit, tax, paidBefore, suggested, instalment: instalment && { ...instalment } });
      paidBefore = roundMoney(paidBefore + (instalment?.amount ?? 0));
      taxBefore = tax ?? taxBefore;
    }
    return {
      year,
      rate: PROFIT_TAX_RATE,
      form,
      ...basis,
      startsInYear: startDay && startDay > `${year}-01-01` && startDay <= `${year}-12-31` ? startDay : null,
      quarters,
      paid: paidBefore,
      close: await this.closeView(year, actorRole, today, basis.profitBefore),
    };
  }

  /** Save last year's tax and the profit made before the books start, as typed by the accountant (null clears one). */
  async setInputs(year: number, input: { previousTax: number | null; profitBefore: number | null }, actor: { id: number; role: UserRole }, now = new Date()): Promise<YearDto> {
    if (await this.db.selectFrom('book_years').select('year').where('year', '=', year).executeTakeFirst()) {
      throw new ConflictError(`${year} is closed. Reopen it to change what its profit tax is based on.`);
    }
    if ((input.previousTax ?? 0) < 0) throw new ValidationError("Last year's tax can't be below zero; type 0 for a year with a loss.");
    const value = JSON.stringify({ previousTax: input.previousTax === null ? null : roundMoney(input.previousTax), profitBefore: input.profitBefore === null ? null : roundMoney(input.profitBefore) });
    await this.db.transaction().execute(async (trx) => {
      await trx
        .insertInto('settings')
        .values({ key: `${TAX_INPUTS_KEY}${year}`, value, updated_by: actor.id, updated_at: new Date() })
        .onConflict((conflict) => conflict.columns(['business_id', 'key']).doUpdateSet({ value, updated_by: actor.id, updated_at: new Date() }))
        .execute();
      await new ActivityLogRepository(trx).create({ userId: actor.id, action: 'books.tax_inputs_changed', entityType: null, entityId: null, say: { key: 'taxInputsChanged', params: { year } }, details: JSON.parse(value) });
    });
    return this.year(year, actor.role, now);
  }

  private async closeView(year: number, actorRole: UserRole, today: string, profitBefore: number): Promise<YearDto['close']> {
    const record = await this.db
      .selectFrom('book_years as y')
      .leftJoin('users as u', 'u.id', 'y.closed_by')
      .select(['y.closed_at', 'u.name as by_name', 'y.profit', 'y.tax', 'y.tax_entry_id', 'y.close_entry_id'])
      .where('y.year', '=', year)
      .executeTakeFirst();
    const [later, earlierOpen, firstYear, filed] = await Promise.all([
      this.db.selectFrom('book_years').select('year').where('year', '>', year).executeTakeFirst(),
      this.earliestOpenBefore(year),
      sql<{ year: number | null }>`select extract(year from min(entry_date))::int as year from ledger_entries`.execute(this.db),
      this.periods.between(`${year}-01-01`, `${year}-12-01`),
    ]);
    const first = firstYear.rows[0]?.year ?? null;
    const blockers: YearDto['close']['blockers'] = [];
    if (today <= `${year}-12-31`) blockers.push('not_over');
    if (earlierOpen !== null) blockers.push('earlier_open');
    if (first === null || first > year) blockers.push('empty');
    const startMonth = Math.max(1, first === year ? Number((await this.poster.startDay())?.slice(5, 7) ?? 1) : 1);
    const lastMonth = today.slice(0, 4) === String(year) ? Number(today.slice(5, 7)) - 1 : 12;
    const filedMonths = new Set(filed.filter((row) => row.filed_at !== null).map((row) => row.month.slice(0, 7)));
    const unfiledMonths: string[] = [];
    if (first !== null && first <= year) {
      for (let month = startMonth; month <= lastMonth; month++) if (!filedMonths.has(`${year}-${pad(month)}`)) unfiledMonths.push(`${year}-${pad(month)}`);
    }
    const booksProfit = await this.statements.profitBeforeTax({ from: `${year}-01-01`, to: `${year}-12-31` });
    // Once closed, the year's profit is what was taxed; before, the books' profit plus what TREFIN made before them.
    const profitBeforeTax = record ? Number(record.profit) : roundMoney(booksProfit + profitBefore);
    return {
      closed: record ? {
        at: record.closed_at.toISOString(),
        by: record.by_name,
        profit: Number(record.profit),
        tax: Number(record.tax),
        taxEntryId: record.tax_entry_id,
        closeEntryId: record.close_entry_id,
      } : null,
      blockers: record ? [] : blockers,
      earlierOpen,
      unfiledMonths: record ? [] : unfiledMonths,
      profitBeforeTax,
      booksProfit,
      suggestedTax: incomeTax(await this.form(), profitBeforeTax, year),
      finalDue: `${year + 1}-03-31`,
      canReopen: Boolean(record) && !later && canReopen(actorRole),
    };
  }

  /** The first year before `year` that has entries and isn't closed. */
  private async earliestOpenBefore(year: number): Promise<number | null> {
    const { rows } = await sql<{ year: number }>`
      select distinct extract(year from e.entry_date)::int as year from ledger_entries e
      where e.entry_date < ${`${year}-01-01`}::date
        and not exists (select 1 from book_years y where y.year = extract(year from e.entry_date)::int)
      order by year limit 1
    `.execute(this.db);
    return rows[0]?.year ?? null;
  }

  private async manualEntry(db: DatabaseClient, values: { date: string; sourceKey: string; description: string; by: number }, lines: Parameters<typeof insertLines>[2]): Promise<number> {
    const entry = await db
      .insertInto('ledger_entries')
      .values({ entry_date: values.date, kind: 'manual', source_key: values.sourceKey, description: values.description, created_by: values.by })
      .returning('id')
      .executeTakeFirstOrThrow();
    await insertLines(db, entry.id, lines);
    return entry.id;
  }

  private async linkOf(db: DatabaseClient, key: string): Promise<number> {
    const row = await db.selectFrom('ledger_links').select('account_id').where('key', '=', key).executeTakeFirst();
    if (!row) throw new Error(`The books have no account for: ${key}`);
    return row.account_id;
  }

  /**
   * Close a year: post its profit tax and the closing entry, then lock it.
   * `tax` is what the accountant settles on; it defaults to 10% of the profit.
   */
  async close(year: number, input: { tax?: number }, actor: { id: number; role: UserRole }, now = new Date()): Promise<YearDto> {
    if (!canReopen(actor.role)) throw new ForbiddenError('Only the accountant or the owner can close a year');
    await this.poster.sync();
    const view = await this.closeView(year, actor.role, zonedDay(now, this.timeZone), (await this.basis(year)).profitBefore);
    if (view.closed) throw new ConflictError(`${year} is already closed.`);
    if (view.blockers.includes('not_over')) throw new ValidationError(`${year} isn't over yet. A year can be closed from 1 January of the next.`);
    if (view.blockers.includes('earlier_open')) throw new ValidationError(`Close ${view.earlierOpen} first: years close in order.`);
    if (view.blockers.includes('empty')) throw new ValidationError(`The books have nothing in ${year}.`);
    const tax = roundMoney(input.tax ?? view.suggestedTax);
    const day = `${year}-12-31`;

    await this.db.transaction().execute(async (trx) => {
      await lockPosting(trx);
      if (await trx.selectFrom('book_years').select('year').where('year', '=', year).executeTakeFirst()) throw new ConflictError(`${year} is already closed.`);
      let taxEntryId: number | null = null;
      if (tax > 0) {
        taxEntryId = await this.manualEntry(
          trx,
          { date: day, sourceKey: `${PROFIT_TAX_KEY}${year}`, description: `Profit tax for ${year}: ${formatEuro(tax)}`, by: actor.id },
          [
            { accountId: await this.linkOf(trx, 'profit_tax'), debit: tax, credit: 0, supplierId: null, customerId: null },
            { accountId: await this.linkOf(trx, 'profit_tax_payable'), debit: 0, credit: tax, supplierId: null, customerId: null },
          ],
        );
      }
      // Every income and cost account back to zero; what is left over is the year's profit after tax.
      const accounts = await this.statements.profitAccounts(year, trx);
      const net = roundMoney(-accounts.reduce((sum, row) => sum + row.net, 0));
      let closeEntryId: number | null = null;
      if (accounts.length > 0) {
        const lines = accounts.map((row) => ({ accountId: row.accountId, debit: row.net < 0 ? -row.net : 0, credit: row.net > 0 ? row.net : 0, supplierId: null, customerId: null }));
        const retained = await this.linkOf(trx, 'retained_earnings');
        if (net !== 0) lines.push({ accountId: retained, debit: net < 0 ? -net : 0, credit: net > 0 ? net : 0, supplierId: null, customerId: null });
        closeEntryId = await this.manualEntry(
          trx,
          { date: day, sourceKey: `${CLOSING_PREFIX}${year}`, description: `Closing ${year}: ${net >= 0 ? 'profit' : 'loss'} of ${formatEuro(Math.abs(net))} moved into retained earnings`, by: actor.id },
          lines,
        );
      }
      await trx
        .insertInto('book_years')
        .values({ year, profit: view.profitBeforeTax, tax, tax_entry_id: taxEntryId, close_entry_id: closeEntryId, closed_by: actor.id })
        .execute();
      await new ActivityLogRepository(trx).create({
        userId: actor.id,
        action: 'books.year_closed',
        entityType: null,
        entityId: null,
        say: { key: 'yearClosed', params: { year, profit: net, tax } },
        details: { year, profitBeforeTax: view.profitBeforeTax, tax, netProfit: net, taxEntryId, closeEntryId, unfiledMonths: view.unfiledMonths },
      });
    });
    return this.year(year, actor.role, now);
  }

  /** Open a closed year again: both its entries are reversed. Only the last closed year, and with a reason. */
  async reopen(year: number, reason: string, actor: { id: number; role: UserRole }, now = new Date()): Promise<YearDto> {
    if (!canReopen(actor.role)) throw new ForbiddenError('Only the accountant or the owner can reopen a year');
    const why = reason.trim();
    if (why.length < 3) throw new ValidationError('Say why the year is being reopened, so the books keep the reason.');
    await this.db.transaction().execute(async (trx) => {
      await lockPosting(trx);
      const record = await trx.selectFrom('book_years').selectAll().where('year', '=', year).executeTakeFirst();
      if (!record) throw new NotFoundError(`${year} isn't closed.`);
      const later = await trx.selectFrom('book_years').select('year').where('year', '>', year).orderBy('year').executeTakeFirst();
      if (later) throw new ValidationError(`Reopen ${later.year} first: years reopen from the newest.`);
      await trx.deleteFrom('book_years').where('year', '=', year).execute();
      for (const id of [record.close_entry_id, record.tax_entry_id]) if (id !== null) await reverseEntry(trx, id, actor.id, null);
      await new ActivityLogRepository(trx).create({
        userId: actor.id,
        action: 'books.year_reopened',
        entityType: null,
        entityId: null,
        say: { key: 'yearReopened', params: { year, reason: why } },
        details: { year, reason: why, profit: Number(record.profit), tax: Number(record.tax) },
      });
    });
    return this.year(year, actor.role, now);
  }

  /** Record a quarter's instalment as paid from a till, the safe or a bank account. */
  async pay(
    year: number,
    quarter: number,
    input: { amount: number; day: string; placeId: number; note?: string | null },
    actor: { id: number; role: UserRole },
    now = new Date(),
  ): Promise<YearDto> {
    const amount = roundMoney(input.amount);
    if (amount <= 0) throw new ValidationError('Type the amount paid.');
    if (input.day > zonedDay(now, this.timeZone)) throw new ValidationError("The day paid can't be in the future.");
    // Quarter 0 is the rest of the year's tax, paid with the declaration once the year is over.
    if (quarter === 0 && input.day <= `${year}-12-31`) throw new ValidationError(`The rest of the ${year} tax is paid with the declaration, from 1 January ${year + 1}.`);
    const start = await this.poster.startDay();
    if (start && input.day < start) throw new ValidationError(`The books start on ${start}; a payment from before that belongs in the opening balances.`);
    await assertMonthsOpen(this.periods, [input.day]);
    await this.db.transaction().execute(async (trx) => {
      await ensurePlaces(trx as never);
      const place = await trx.selectFrom('money_places').select(['id', 'account_id', 'carwash_id', 'archived_at']).where('id', '=', input.placeId).executeTakeFirst();
      if (!place || place.archived_at) throw new ValidationError('Pick the till, safe or bank account the money came from.');
      if (place.carwash_id !== null || place.account_id === null) throw new ValidationError("A carwash's till is outside the books; pay from the shop's till, the safe or a bank account.");
      if (await trx.selectFrom('tax_instalments').select('id').where('year', '=', year).where('quarter', '=', quarter).where('undone_at', 'is', null).executeTakeFirst()) {
        throw new ConflictError(quarter === 0 ? `The rest of the ${year} tax is already marked as paid. Take that payment back first to change it.` : `Q${quarter} ${year} is already marked as paid. Take that payment back first to change it.`);
      }
      const note = input.note?.trim() || null;
      const row = await trx
        .insertInto('tax_instalments')
        .values({ year, quarter, amount, paid_on: input.day, place_id: place.id, note, created_by: actor.id })
        .returning('id')
        .executeTakeFirstOrThrow();
      const entryId = await this.manualEntry(
        trx,
        { date: input.day, sourceKey: `${TM_KEY}${row.id}`, description: quarter === 0 ? `Income tax for ${year}, paid with the yearly declaration` : `Profit tax instalment (TM) for Q${quarter} ${year}`, by: actor.id },
        [
          { accountId: await this.linkOf(trx, 'profit_tax_payable'), debit: amount, credit: 0, supplierId: null, customerId: null },
          { accountId: place.account_id, debit: 0, credit: amount, supplierId: null, customerId: null },
        ],
      );
      await trx.updateTable('tax_instalments').set({ entry_id: entryId }).where('id', '=', row.id).execute();
      await new ActivityLogRepository(trx).create({
        userId: actor.id,
        action: 'books.tm_paid',
        entityType: null,
        entityId: null,
        say: { key: 'tmPaid', params: { year, quarter, amount, day: input.day } },
        details: { instalmentId: row.id, entryId, placeId: place.id, note },
      });
    });
    return this.year(year, actor.role, now);
  }

  /** Take back an instalment recorded by mistake: its entry is reversed. */
  async undo(id: number, actor: { id: number; role: UserRole }, now = new Date()): Promise<YearDto> {
    const row = await this.db
      .selectFrom('tax_instalments')
      .select(['id', 'year', 'quarter', 'amount', 'entry_id', sql<string>`to_char(paid_on, 'YYYY-MM-DD')`.as('paid_on')])
      .where('id', '=', id)
      .where('undone_at', 'is', null)
      .executeTakeFirst();
    if (!row) throw new NotFoundError(`Instalment ${id} doesn't exist or was taken back already.`);
    await assertMonthsOpen(this.periods, [row.paid_on]);
    await this.db.transaction().execute(async (trx) => {
      await trx.updateTable('tax_instalments').set({ undone_at: new Date(), undone_by: actor.id }).where('id', '=', id).execute();
      if (row.entry_id !== null) await reverseEntry(trx, row.entry_id, actor.id, null);
      await new ActivityLogRepository(trx).create({
        userId: actor.id,
        action: 'books.tm_undone',
        entityType: null,
        entityId: null,
        say: { key: 'tmUndone', params: { year: row.year, quarter: row.quarter, amount: Number(row.amount) } },
        details: { instalmentId: id, entryId: row.entry_id },
      });
    });
    return this.year(row.year, actor.role, now);
  }

  /** Quarters over, with tax to pay and nothing paid yet: each is a To do until paid. */
  async dueInstalments(now = new Date()): Promise<Array<{ year: number; quarter: number; due: string; amount: number; late: boolean }>> {
    const today = zonedDay(now, this.timeZone);
    const start = await this.poster.startDay();
    if (!start) return [];
    const thisYear = Number(today.slice(0, 4));
    const form = await this.form();
    const out: Array<{ year: number; quarter: number; due: string; amount: number; late: boolean }> = [];
    // This year and last (Q4 is due in January); never before the books start.
    // Only quarters over and unpaid cost a look at the books, so the badge stays quick.
    const [paid, closed] = await Promise.all([
      this.db.selectFrom('tax_instalments').select(['year', 'quarter', 'amount']).where('undone_at', 'is', null).where('year', '>=', thisYear - 1).execute(),
      this.db.selectFrom('book_years').select('year').where('year', '>=', thisYear - 1).execute(),
    ]);
    for (const year of [thisYear - 1, thisYear]) {
      if (`${year}-12-31` < start || closed.some((row) => row.year === year)) continue;
      const basis = await this.basis(year);
      const taxOn = (profit: number) => incomeTax(form, profit, year);
      // Profit so far, with what TREFIN made before the books start.
      const profitTo = async (day: string) => (await this.statements.profitBeforeTax({ from: `${year}-01-01`, to: day })) + basis.profitBefore;
      for (const quarter of [1, 2, 3, 4]) {
        const { to } = quarterRange(year, quarter);
        if (to >= today || to < start || paid.some((row) => row.year === year && row.quarter === quarter)) continue;
        const paidBefore = paid.filter((row) => row.year === year && row.quarter >= 1 && row.quarter < quarter).reduce((sum, row) => sum + Number(row.amount), 0);
        const amount =
          basis.share ??
          instalmentFor(taxOn(await profitTo(to)), quarter === 1 ? 0 : taxOn(await profitTo(quarterRange(year, quarter - 1).to)), paidBefore);
        const due = quarterDue(year, quarter);
        if (amount > 0) out.push({ year, quarter, due, amount, late: today > due });
      }
    }
    return out;
  }
}
