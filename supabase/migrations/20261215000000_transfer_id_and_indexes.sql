-- Wallet transfers now survive a reload, and household queries get indexes.
--
--  1. kwenta_transactions.transfer_id — the client has always tagged the two
--     legs of a wallet transfer with a transferId, but the column didn't exist,
--     so it was never saved. After the next sign-in both legs came back as
--     ordinary income + expense and inflated every total.
--  2. Optional backfill for transfers made BEFORE this fix, using the default
--     descriptions the app generates ("Transfer to X" / "Transfer from Y").
--     Transfers with a custom note can't be matched safely and are left alone.
--  3. restore_my_data now restores transfer_id (wallet_id was already there).
--  4. Indexes on household_id (every household query filters on it) and on
--     (user_id, date) for transactions.
--
-- Idempotent: safe to run twice. Run `npm run db:push` BEFORE deploying the
-- matching app code — the new app sends transfer_id on every transaction save.

-- ══ 1. Column ═════════════════════════════════════════════════════════════
alter table public.kwenta_transactions add column if not exists transfer_id text;

create index if not exists kwenta_transactions_transfer_idx
  on public.kwenta_transactions (transfer_id)
  where transfer_id is not null;

-- ══ 2. Backfill (optional — delete this section to skip) ══════════════════
-- Pairs an expense "Transfer to …" with an income "Transfer from …" that share
-- user, date and amount and sit in different wallets. Only touches rows that
-- have no transfer_id yet. The household activity trigger is switched off for
-- the update so it doesn't log a burst of "updated" entries.
alter table public.kwenta_transactions disable trigger kwenta_transactions_activity_log;

with out_tx as (
  select user_id, id, date, amount, wallet_id,
         row_number() over (partition by user_id, date, amount order by id) as rn
  from public.kwenta_transactions
  where type = 'expense' and category = 'other' and transfer_id is null
    and wallet_id is not null and description like 'Transfer to %'
),
in_tx as (
  select user_id, id, date, amount, wallet_id,
         row_number() over (partition by user_id, date, amount order by id) as rn
  from public.kwenta_transactions
  where type = 'income' and category = 'other' and transfer_id is null
    and wallet_id is not null and description like 'Transfer from %'
),
pairs as (
  select o.user_id, o.id as out_id, i.id as in_id,
         'xfer-backfill-' || md5(o.user_id::text || o.id || i.id) as tid
  from out_tx o
  join in_tx i
    on i.user_id = o.user_id and i.date = o.date
   and i.amount = o.amount and i.rn = o.rn
   and i.wallet_id <> o.wallet_id
)
update public.kwenta_transactions t
   set transfer_id = p.tid
  from pairs p
 where t.user_id = p.user_id and t.id in (p.out_id, p.in_id);

alter table public.kwenta_transactions enable trigger kwenta_transactions_activity_log;

-- ══ 3. Restore ════════════════════════════════════════════════════════════
create or replace function public.restore_my_data(payload jsonb, p_household_id uuid default null::uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    raise exception 'Not signed in';
  end if;
  if to_regprocedure('kwenta_mfa_ok()') is not null then
    if not kwenta_mfa_ok() then
      raise exception 'Two-factor verification required';
    end if;
  end if;
  if p_household_id is not null and not is_household_member(p_household_id) then
    raise exception 'Not a member of that household';
  end if;

  delete from kwenta_transactions       where user_id = v_uid and household_id is not distinct from p_household_id;
  delete from kwenta_recurring          where user_id = v_uid and household_id is not distinct from p_household_id;
  delete from kwenta_bills              where user_id = v_uid and household_id is not distinct from p_household_id;
  delete from kwenta_goals              where user_id = v_uid and household_id is not distinct from p_household_id;
  delete from kwenta_loans              where user_id = v_uid and household_id is not distinct from p_household_id;
  -- Private wallets (household_id null) belong to the backup too, so inside a
  -- household both the household's wallets AND my private ones are replaced.
  delete from kwenta_wallets            where user_id = v_uid and (household_id is not distinct from p_household_id or household_id is null);
  delete from kwenta_budgets            where user_id = v_uid and household_id is not distinct from p_household_id;
  delete from kwenta_custom_categories  where user_id = v_uid and household_id is not distinct from p_household_id;
  delete from kwenta_salary             where user_id = v_uid;

  insert into kwenta_salary (user_id, month_key, amount)
  select v_uid, month_key, amount
  from jsonb_populate_recordset(null::kwenta_salary, coalesce(payload->'salary', '[]'::jsonb));

  insert into kwenta_custom_categories (id, user_id, household_id, label, color, icon, active)
  select id, v_uid, p_household_id, label, color, icon, coalesce(active, true)
  from jsonb_populate_recordset(null::kwenta_custom_categories, coalesce(payload->'custom_categories', '[]'::jsonb));

  insert into kwenta_budgets (user_id, household_id, category, amount, amount_second)
  select v_uid, p_household_id, category, coalesce(amount, 0), amount_second
  from jsonb_populate_recordset(null::kwenta_budgets, coalesce(payload->'budgets', '[]'::jsonb));

  -- "shared" is not a column (it is household_id being set or null), so the
  -- payload is read with an explicit column list. Backups made before the flag
  -- existed are treated as shared, which is what they were.
  insert into kwenta_wallets (id, user_id, household_id, name, provider, starting_balance, active)
  select w.id, v_uid,
         case when coalesce(w.shared, true) and p_household_id is not null then p_household_id else null end,
         w.name, coalesce(w.provider, 'other'), coalesce(w.starting_balance, 0), coalesce(w.active, true)
  from jsonb_to_recordset(coalesce(payload->'wallets', '[]'::jsonb))
    as w(id text, name text, provider text, starting_balance numeric, active boolean, shared boolean);

  insert into kwenta_recurring (id, user_id, household_id, type, description, amount, category, day_of_month, start_month, wallet_id, active)
  select id, v_uid, p_household_id, type, description, amount, category, day_of_month, start_month, wallet_id, coalesce(active, true)
  from jsonb_populate_recordset(null::kwenta_recurring, coalesce(payload->'recurring', '[]'::jsonb));

  insert into kwenta_bills (id, user_id, household_id, name, category, custom_category, due_day, estimated_amount, active)
  select id, v_uid, p_household_id, name, category, custom_category, due_day, estimated_amount, coalesce(active, true)
  from jsonb_populate_recordset(null::kwenta_bills, coalesce(payload->'bills', '[]'::jsonb));

  insert into kwenta_goals (id, user_id, household_id, name, target_amount, target_month, active)
  select id, v_uid, p_household_id, name, target_amount, target_month, coalesce(active, true)
  from jsonb_populate_recordset(null::kwenta_goals, coalesce(payload->'goals', '[]'::jsonb));

  insert into kwenta_loans (id, user_id, household_id, person, direction, amount, date, note, active)
  select id, v_uid, p_household_id, person, direction, amount, date, note, coalesce(active, true)
  from jsonb_populate_recordset(null::kwenta_loans, coalesce(payload->'loans', '[]'::jsonb));

  insert into kwenta_transactions (id, user_id, household_id, type, description, amount, category, date,
                                   recurring_id, bill_id, goal_id, loan_id, loan_kind, tags, wallet_id, transfer_id)
  select id, v_uid, p_household_id, type, coalesce(description, ''), amount, category, date,
         recurring_id, bill_id, goal_id, loan_id, loan_kind, tags, wallet_id, transfer_id
  from jsonb_populate_recordset(null::kwenta_transactions, coalesce(payload->'transactions', '[]'::jsonb));
end;
$$;

-- ══ 4. Indexes ════════════════════════════════════════════════════════════
create index if not exists kwenta_transactions_household_idx on public.kwenta_transactions (household_id);
create index if not exists kwenta_transactions_user_date_idx  on public.kwenta_transactions (user_id, date);
create index if not exists kwenta_budgets_household_idx       on public.kwenta_budgets (household_id);
create index if not exists kwenta_recurring_household_idx     on public.kwenta_recurring (household_id);
create index if not exists kwenta_bills_household_idx         on public.kwenta_bills (household_id);
create index if not exists kwenta_goals_household_idx         on public.kwenta_goals (household_id);
create index if not exists kwenta_loans_household_idx         on public.kwenta_loans (household_id);