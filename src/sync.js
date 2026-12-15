import { supabase } from "./supabaseClient.js";
import { getCurrentUser } from "./auth.js";
import { getActiveHouseholdId } from "./household.js";
import {
  registerRetryable,
  enqueueRetry,
  isTransientError,
} from "./syncQueue.js";

export function isCloudMode() {
  return !!supabase && !!getCurrentUser();
}

function scoped(table, user, householdId) {
  let q = supabase.from(table).select("*");
  return householdId
    ? q.eq("household_id", householdId)
    : q.eq("user_id", user.id).is("household_id", null);
}

// Wallets are the one table where a household member can ALSO keep rows
// private: a private wallet is saved with household_id = null even while the
// owner is in a household. So inside a household the load is "the household's
// wallets, plus my own private ones".
function scopedWallets(user, householdId) {
  const q = supabase.from("kwenta_wallets").select("*");
  return householdId
    ? q.or(
        `household_id.eq.${householdId},and(user_id.eq.${user.id},household_id.is.null)`,
      )
    : q.eq("user_id", user.id).is("household_id", null);
}

// supabase-js does NOT throw on a failed request — it resolves with
// { data, error }. Every write below runs its result through this, so a
// failure becomes a real rejected promise and the callers' existing
// `.catch(notifySyncError)` actually fires.
function check(result) {
  if (result && result.error) throw result.error;
  return result;
}

// PostgREST returns at most "Max Rows" rows per request (Supabase default:
// 1000, Settings → API). A plain `select *` therefore silently dropped every
// row past the first 1000 — older transactions vanished, and anything summed
// across all time (wallet balances, goal progress, utang) came out wrong with
// no error. This pulls every page instead.
//
// PAGE must be <= your project's Max Rows setting, or pages would overlap
// the cap and rows would be skipped. 1000 matches the default.
const PAGE = 1000;

async function fetchAll(build, orderBy) {
  const rows = [];
  for (let from = 0; ; from += PAGE) {
    // A stable order is required: without it, rows can repeat or go missing
    // between pages while the table is being written to.
    let q = build();
    orderBy.forEach((col) => {
      q = q.order(col);
    });
    const { data } = check(await q.range(from, from + PAGE - 1));
    const batch = data || [];
    rows.push(...batch);
    if (batch.length < PAGE) break;
  }
  return rows;
}

// HOUSEHOLD OWNERSHIP
// Shared tables are keyed by (user_id, id): the row belongs to whoever
// CREATED it, even when the whole household can see and edit it. Loaded
// objects therefore carry `userId`, and every write sends the row's real
// owner. Previously every write used the CURRENT user's id, so:
//   - editing a row another member created inserted a second copy under
//     YOUR id (the original stayed, so the entry appeared twice), and
//   - deleting it matched nothing (filtered by your id) and the entry came
//     back on the next reload.
const ownerOf = (item, user) => item.userId || user.id;

// ── Raw executors ────────────────────────────────────────────────────────
// Each takes plain-JSON arguments (the user id / household id are captured
// by the caller at the moment of the edit, NOT looked up again at replay
// time), so the retry queue can store and replay them safely later.
async function rawUpsert(table, row) {
  check(await supabase.from(table).upsert(row));
}

// Kept for salary rows and for any "deleteRow" jobs already sitting in a
// device's retry queue from an older version.
async function rawDelete(table, match) {
  let q = supabase.from(table).delete();
  for (const [col, val] of Object.entries(match)) q = q.eq(col, val);
  check(await q);
}

// Deletes one row by id, scoped exactly like loads are: a household's rows,
// or my own personal rows. Row Level Security still decides what is allowed.
async function rawDeleteById({ table, id, householdId, userId }) {
  let q = supabase.from(table).delete().eq("id", id);
  q = householdId
    ? q.eq("household_id", householdId)
    : q.eq("user_id", userId).is("household_id", null);
  check(await q);
}

// Budgets are a special case (primary key is (user_id, category), so a
// household's dedupe lives here instead of in a DB constraint).
async function rawBudget({ category, amount, householdId, userId }) {
  const clearing =
    amount === undefined || amount === null || Number.isNaN(Number(amount));

  if (householdId) {
    const { data: existing, error: selectError } = await supabase
      .from("kwenta_budgets")
      .select("user_id")
      .eq("household_id", householdId)
      .eq("category", category)
      .maybeSingle();
    if (selectError) throw selectError;

    if (clearing) {
      if (existing)
        check(
          await supabase
            .from("kwenta_budgets")
            .delete()
            .eq("household_id", householdId)
            .eq("category", category),
        );
      return;
    }
    if (existing) {
      check(
        await supabase
          .from("kwenta_budgets")
          .update({ amount, updated_at: new Date().toISOString() })
          .eq("household_id", householdId)
          .eq("category", category),
      );
    } else {
      check(
        await supabase.from("kwenta_budgets").insert({
          user_id: userId,
          household_id: householdId,
          category,
          amount,
        }),
      );
    }
    return;
  }

  if (clearing) {
    check(
      await supabase
        .from("kwenta_budgets")
        .delete()
        .eq("user_id", userId)
        .eq("category", category)
        .is("household_id", null),
    );
  } else {
    check(
      await supabase
        .from("kwenta_budgets")
        .upsert({ user_id: userId, category, amount, household_id: null }),
    );
  }
}

// Wraps a raw executor: on a TRANSIENT failure (offline, server hiccup) the
// call is queued for automatic retry and the error is still thrown so the
// person sees the toast. Permanent failures (permissions, constraint
// violations) are thrown but NOT queued — retrying them forever can't help.
function withRetry(kind, raw) {
  registerRetryable(kind, raw);
  return async (...args) => {
    try {
      await raw(...args);
    } catch (e) {
      if (isTransientError(e)) enqueueRetry(kind, args);
      throw e;
    }
  };
}

const upsertRow = withRetry("upsertRow", rawUpsert);
const deleteRow = withRetry("deleteRow", rawDelete);
const deleteById = withRetry("deleteById", rawDeleteById);
const writeBudget = withRetry("budget", rawBudget);

function removeById(table, id) {
  const user = getCurrentUser();
  if (!supabase || !user) return Promise.resolve();
  return deleteById({
    table,
    id,
    householdId: getActiveHouseholdId(),
    userId: user.id,
  });
}

// ── Load ────────────────────────────────────────────────────────────────
export async function cloudLoadAll() {
  const user = getCurrentUser();
  if (!supabase || !user) return null;
  const householdId = getActiveHouseholdId();

  // Every table is read page by page (see fetchAll) — never a bare select.
  const [
    salaryRows,
    txRows,
    budgetRows,
    recurringRows,
    billRows,
    goalRows,
    loanRows,
    walletRows,
    installmentRows,
  ] = await Promise.all([
    fetchAll(
      () => supabase.from("kwenta_salary").select("*").eq("user_id", user.id),
      ["month_key"],
    ),
    fetchAll(
      () => scoped("kwenta_transactions", user, householdId),
      ["user_id", "id"],
    ),
    fetchAll(
      () => scoped("kwenta_budgets", user, householdId),
      ["user_id", "category"],
    ),
    fetchAll(
      () => scoped("kwenta_recurring", user, householdId),
      ["user_id", "id"],
    ),
    fetchAll(
      () => scoped("kwenta_bills", user, householdId),
      ["user_id", "id"],
    ),
    fetchAll(
      () => scoped("kwenta_goals", user, householdId),
      ["user_id", "id"],
    ),
    fetchAll(
      () => scoped("kwenta_loans", user, householdId),
      ["user_id", "id"],
    ),
    fetchAll(() => scopedWallets(user, householdId), ["user_id", "id"]),
    fetchAll(
      () => scoped("kwenta_installments", user, householdId),
      ["user_id", "id"],
    ),
  ]);

  const salary = {};
  salaryRows.forEach((r) => {
    salary[r.month_key] = Number(r.amount);
  });

  const transactions = txRows.map((r) => ({
    id: r.id,
    userId: r.user_id,
    type: r.type,
    desc: r.description || "",
    amount: Number(r.amount),
    category: r.category,
    date: r.date,
    recurringId: r.recurring_id || undefined,
    billId: r.bill_id || undefined,
    goalId: r.goal_id || undefined,
    loanId: r.loan_id || undefined,
    loanKind: r.loan_kind || undefined,
    walletId: r.wallet_id || undefined,
    // Links the two legs of a wallet transfer. Without it the legs came back
    // as ordinary income/expense after a reload.
    transferId: r.transfer_id || undefined,
    installmentId: r.installment_id || undefined,
    tags: r.tags && r.tags.length ? r.tags : undefined,
  }));

  const budgets = {};
  budgetRows.forEach((r) => {
    budgets[r.category] = Number(r.amount);
  });

  const recurring = recurringRows.map((r) => ({
    id: r.id,
    userId: r.user_id,
    type: r.type,
    desc: r.description || "",
    amount: Number(r.amount),
    category: r.category,
    day: r.day_of_month,
    startMonth: r.start_month,
    walletId: r.wallet_id || undefined,
    active: r.active,
  }));

  const bills = billRows.map((r) => ({
    id: r.id,
    userId: r.user_id,
    name: r.name,
    category: r.category,
    customCategory: r.custom_category || undefined,
    dueDay: r.due_day,
    estimatedAmount:
      r.estimated_amount === null ? undefined : Number(r.estimated_amount),
    active: r.active,
  }));

  const goals = goalRows.map((r) => ({
    id: r.id,
    userId: r.user_id,
    name: r.name,
    targetAmount: Number(r.target_amount),
    targetMonth: r.target_month || undefined,
    active: r.active,
  }));

  const loans = loanRows.map((r) => ({
    id: r.id,
    userId: r.user_id,
    person: r.person,
    direction: r.direction,
    amount: Number(r.amount),
    date: r.date,
    note: r.note || undefined,
    active: r.active,
  }));

  const wallets = walletRows.map((r) => ({
    id: r.id,
    userId: r.user_id,
    name: r.name,
    provider: r.provider || "other",
    startingBalance: Number(r.starting_balance) || 0,
    active: r.active,
    // Shared = saved against a household. (Outside a household everything is
    // personal, so this reads false until a household exists.)
    shared: !!r.household_id,
  }));

  const installments = installmentRows.map((r) => ({
    id: r.id,
    userId: r.user_id,
    name: r.name,
    totalAmount: Number(r.total_amount),
    monthlyAmount: Number(r.monthly_amount),
    totalMonths: r.total_months,
    remainingMonths: r.remaining_months,
    dueRule: r.due_rule,
    active: r.active,
  }));

  return {
    salary,
    transactions,
    budgets,
    recurring,
    bills,
    goals,
    loans,
    wallets,
    installments,
  };
}

// ── Salary ──────────────────────────────────────────────────────────────
export async function cloudUpsertSalary(monthKey, amount) {
  const user = getCurrentUser();
  if (!supabase || !user) return;
  if (amount === undefined || amount === null || isNaN(amount)) {
    await deleteRow("kwenta_salary", { user_id: user.id, month_key: monthKey });
  } else {
    await upsertRow("kwenta_salary", {
      user_id: user.id,
      month_key: monthKey,
      amount,
    });
  }
}

// ── Transactions ────────────────────────────────────────────────────────
export async function cloudUpsertTransaction(tx) {
  const user = getCurrentUser();
  if (!supabase || !user) return;
  await upsertRow("kwenta_transactions", {
    id: tx.id,
    user_id: ownerOf(tx, user),
    household_id: getActiveHouseholdId(),
    type: tx.type,
    description: tx.desc || "",
    amount: tx.amount,
    category: tx.category,
    date: tx.date,
    recurring_id: tx.recurringId || null,
    bill_id: tx.billId || null,
    goal_id: tx.goalId || null,
    loan_id: tx.loanId || null,
    loan_kind: tx.loanKind || null,
    wallet_id: tx.walletId || null,
    transfer_id: tx.transferId || null, // migration 20261215000000
    installment_id: tx.installmentId || null, // migration 20261113000000
    tags: tx.tags && tx.tags.length ? tx.tags : null,
  });
}

export async function cloudDeleteTransaction(id) {
  await removeById("kwenta_transactions", id);
}

// ── Budgets ─────────────────────────────────────────────────────────────
export async function cloudUpsertBudget(category, amount) {
  const user = getCurrentUser();
  if (!supabase || !user) return;
  await writeBudget({
    category,
    amount: amount === undefined ? null : amount,
    householdId: getActiveHouseholdId(),
    userId: user.id,
  });
}

// ── Recurring ───────────────────────────────────────────────────────────
export async function cloudUpsertRecurring(rule) {
  const user = getCurrentUser();
  if (!supabase || !user) return;
  await upsertRow("kwenta_recurring", {
    id: rule.id,
    user_id: ownerOf(rule, user),
    household_id: getActiveHouseholdId(),
    type: rule.type,
    description: rule.desc || "",
    amount: rule.amount,
    category: rule.category,
    day_of_month: rule.day,
    start_month: rule.startMonth,
    wallet_id: rule.walletId || null,
    active: rule.active,
  });
}

export async function cloudDeleteRecurring(id) {
  await removeById("kwenta_recurring", id);
}

// ── Bills ───────────────────────────────────────────────────────────────
export async function cloudUpsertBill(bill) {
  const user = getCurrentUser();
  if (!supabase || !user) return;
  await upsertRow("kwenta_bills", {
    id: bill.id,
    user_id: ownerOf(bill, user),
    household_id: getActiveHouseholdId(),
    name: bill.name,
    category: bill.category,
    custom_category: bill.customCategory || null,
    due_day: bill.dueDay,
    estimated_amount:
      bill.estimatedAmount === undefined ? null : bill.estimatedAmount,
    active: bill.active,
  });
}

export async function cloudDeleteBill(id) {
  await removeById("kwenta_bills", id);
}

// ── Goals ───────────────────────────────────────────────────────────────
export async function cloudUpsertGoal(goal) {
  const user = getCurrentUser();
  if (!supabase || !user) return;
  await upsertRow("kwenta_goals", {
    id: goal.id,
    user_id: ownerOf(goal, user),
    household_id: getActiveHouseholdId(),
    name: goal.name,
    target_amount: goal.targetAmount,
    target_month: goal.targetMonth || null,
    active: goal.active,
  });
}

export async function cloudDeleteGoal(id) {
  await removeById("kwenta_goals", id);
}

// ── Loans (utang) ───────────────────────────────────────────────────────
export async function cloudUpsertLoan(loan) {
  const user = getCurrentUser();
  if (!supabase || !user) return;
  await upsertRow("kwenta_loans", {
    id: loan.id,
    user_id: ownerOf(loan, user),
    household_id: getActiveHouseholdId(),
    person: loan.person,
    direction: loan.direction,
    amount: loan.amount,
    date: loan.date,
    note: loan.note || null,
    active: loan.active,
  });
}

export async function cloudDeleteLoan(id) {
  await removeById("kwenta_loans", id);
}

// ── Wallets (GCash, GoTyme, Maribank, …) ───────────────────────────────
export async function cloudUpsertWallet(wallet) {
  const user = getCurrentUser();
  if (!supabase || !user) return;
  await upsertRow("kwenta_wallets", {
    id: wallet.id,
    user_id: ownerOf(wallet, user),
    household_id: wallet.shared === false ? null : getActiveHouseholdId(),
    name: wallet.name,
    provider: wallet.provider || "other",
    starting_balance: wallet.startingBalance || 0,
    active: wallet.active,
  });
}

// By id only (row-level security still limits it to my own rows and my
// household's): a private wallet has no household_id, so the household-scoped
// delete used for the other tables would miss it.
export async function cloudDeleteWallet(id) {
  await deleteRow("kwenta_wallets", { id });
}

// ── Installments (SPayLater and similar) ───────────────────────────────
export async function cloudUpsertInstallment(plan) {
  const user = getCurrentUser();
  if (!supabase || !user) return;
  await upsertRow("kwenta_installments", {
    id: plan.id,
    user_id: ownerOf(plan, user),
    household_id: getActiveHouseholdId(),
    name: plan.name,
    total_amount: plan.totalAmount,
    monthly_amount: plan.monthlyAmount,
    total_months: plan.totalMonths,
    remaining_months: plan.remainingMonths,
    due_rule: plan.dueRule,
    active: plan.active,
  });
}

export async function cloudDeleteInstallment(id) {
  await removeById("kwenta_installments", id);
}

// ── First sign-in: push local data up if the account is empty ──────────
// Local objects may carry a `userId` from an earlier cloud load (they're kept
// in the on-device cache). It must be dropped here: this data is being
// adopted by the CURRENT account, and writing another user's id would be
// refused by Row Level Security.
const adopt = (item) => ({ ...item, userId: undefined });

export async function cloudMigrateLocalDataIfEmpty(localData) {
  const existing = await cloudLoadAll();
  if (!existing) return false;
  const isEmpty =
    Object.keys(existing.salary).length === 0 &&
    existing.transactions.length === 0 &&
    Object.keys(existing.budgets).length === 0 &&
    existing.recurring.length === 0 &&
    existing.bills.length === 0 &&
    existing.goals.length === 0 &&
    existing.loans.length === 0 &&
    existing.wallets.length === 0 &&
    existing.installments.length === 0;
  if (!isEmpty) return false;

  const jobs = [];
  Object.entries(localData.salary || {}).forEach(([mk, amt]) => {
    if (amt) jobs.push(cloudUpsertSalary(mk, amt));
  });
  (localData.transactions || []).forEach((tx) =>
    jobs.push(cloudUpsertTransaction(adopt(tx))),
  );
  Object.entries(localData.budgets || {}).forEach(([cat, amt]) => {
    if (amt) jobs.push(cloudUpsertBudget(cat, amt));
  });
  (localData.recurring || []).forEach((rule) =>
    jobs.push(cloudUpsertRecurring(adopt(rule))),
  );
  (localData.bills || []).forEach((bill) =>
    jobs.push(cloudUpsertBill(adopt(bill))),
  );
  (localData.goals || []).forEach((goal) =>
    jobs.push(cloudUpsertGoal(adopt(goal))),
  );
  (localData.loans || []).forEach((loan) =>
    jobs.push(cloudUpsertLoan(adopt(loan))),
  );
  (localData.wallets || []).forEach((wallet) =>
    jobs.push(cloudUpsertWallet(adopt(wallet))),
  );
  (localData.installments || []).forEach((plan) =>
    jobs.push(cloudUpsertInstallment(adopt(plan))),
  );
  await Promise.all(jobs);
  return true;
}
