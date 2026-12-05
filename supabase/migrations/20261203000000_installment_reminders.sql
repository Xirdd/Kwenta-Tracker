-- Installment due-date push reminders (SPayLater and similar).
--
-- Sends the plan's owner a push notification
--   * once when the due date is 1-3 days away ("due in 3 days"), and
--   * once on the due day itself,
-- but only while the plan still has payments left and this month's payment
-- hasn't been recorded. Each reminder is sent at most once per plan per month.
--
-- How it runs: the existing daily cron job "kwenta-bill-reminders"
-- (select kwenta_send_bill_reminders();) is extended to also call the new
-- check, so NO new cron job is needed. That job fires at 09:00 UTC, which is
-- 5:00 pm in the Philippines.
--
-- Dedupe uses kwenta_bill_reminders_sent (user_id, bill_id, month_key): the
-- plan id goes in bill_id and the month_key is 'YYYY-MM-d3' / 'YYYY-MM-d0', so
-- it can never clash with a bill reminder (those use a plain 'YYYY-MM').
--
-- Idempotent: safe to run twice.

create or replace function public.check_upcoming_installments()
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  p record;
  v_today date := (now() at time zone 'Asia/Manila')::date;
  v_month text := to_char((now() at time zone 'Asia/Manila')::date, 'YYYY-MM');
  v_due date;
  v_days int;
  v_key text;
  v_when text;
begin
  for p in
    select id, user_id, name, monthly_amount, due_rule
    from kwenta_installments
    where active is not false
      and coalesce(remaining_months, 0) > 0
  loop
    -- This month's due date: the 15th, or the real last day of the month.
    v_due := case p.due_rule
      when '15th' then make_date(
        extract(year from v_today)::int, extract(month from v_today)::int, 15)
      else (date_trunc('month', v_today) + interval '1 month - 1 day')::date
    end;
    v_days := v_due - v_today;

    if v_days = 0 then
      v_key := v_month || '-d0';
      v_when := 'due today';
    elsif v_days between 1 and 3 then
      -- Any day in the 3-day window counts, so one missed run doesn't skip it.
      v_key := v_month || '-d3';
      v_when := 'due in ' || v_days || (case when v_days = 1 then ' day' else ' days' end);
    else
      continue;
    end if;

    -- Already paid this month? (A payment is an expense linked by installment_id.)
    if exists (
      select 1 from kwenta_transactions t
      where t.installment_id = p.id
        and to_char(t.date::date, 'YYYY-MM') = v_month
    ) then
      continue;
    end if;

    -- Already reminded for this window this month?
    insert into kwenta_bill_reminders_sent (user_id, bill_id, month_key)
    values (p.user_id, p.id, v_key)
    on conflict do nothing;
    if not found then
      continue;
    end if;

    perform notify_user_push(
      p.user_id,
      'Installment ' || case when v_days = 0 then 'due today' else 'due soon' end,
      p.name || ' — ₱' || to_char(p.monthly_amount, 'FM999,999,990.00') || ' ' || v_when || '.',
      '/'
    );
  end loop;
exception when others then
  raise warning 'check_upcoming_installments failed (non-fatal): %', sqlerrm;
end;
$$;

-- The daily job's entry point now runs both checks. Each is isolated, so a
-- problem in one never stops the other.
create or replace function public.kwenta_send_bill_reminders()
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  begin
    perform public.check_upcoming_bills();
  exception when others then
    raise warning 'check_upcoming_bills failed (non-fatal): %', sqlerrm;
  end;
  begin
    perform public.check_upcoming_installments();
  exception when others then
    raise warning 'check_upcoming_installments failed (non-fatal): %', sqlerrm;
  end;
end;
$$;

-- Internal only (same rule as the other push helpers): called by cron, not the app.
revoke execute on function public.check_upcoming_installments() from public, anon, authenticated;
revoke execute on function public.kwenta_send_bill_reminders() from public, anon, authenticated;