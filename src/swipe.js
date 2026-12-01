import { DATA, saveData } from "./state.js";
import { isCloudMode, cloudDeleteTransaction } from "./sync.js";
import { notifySyncError } from "./toast.js";
import { scheduleUndoableDelete } from "./undo.js";
import { stopRecurringRule } from "./recurring.js";

// Swipe a transaction row left to delete it (iPhone). Works on any
// ".row[data-edit]" — the expense and income lists. It reuses the same
// "delete now, undo for 6 seconds" flow as the Delete button in the edit
// sheet, so nothing is lost by an accidental swipe.

let rerender = () => {};
export function initSwipeDelete(rerenderCallback) {
  rerender = rerenderCallback;
}

const MAX_DRAG = 120; // how far the row can be pulled
const THRESHOLD = 80; // past this, letting go deletes

function deleteTransaction(id) {
  const tx = DATA.transactions.find((t) => t.id === id);
  if (!tx) return;
  const isRecurring = !!tx.recurringId;
  scheduleUndoableDelete({
    label: tx.type === "expense" ? "Expense" : "Income entry",
    remove: () => {
      DATA.transactions = DATA.transactions.filter((t) => t.id !== tx.id);
      rerender();
    },
    restore: () => {
      DATA.transactions.push(tx);
      saveData();
      rerender();
    },
    commit: () => {
      saveData();
      if (isCloudMode())
        cloudDeleteTransaction(tx.id).catch((e) => notifySyncError(e));
      if (isRecurring) stopRecurringRule(tx.recurringId); // same as the edit sheet
    },
  });
}

// Safe to call after every render: a row is only wired once.
export function wireSwipeDelete(root = document) {
  root.querySelectorAll(".row[data-edit]").forEach((row) => {
    if (row.dataset.swipe) return;
    row.dataset.swipe = "1";

    const label = document.createElement("span");
    label.className = "swipe-del";
    label.textContent = "Delete";
    label.setAttribute("aria-hidden", "true");
    row.appendChild(label);

    let startX = 0;
    let startY = 0;
    let dx = 0;
    let axis = null; // "x" once we know it's a sideways swipe, "y" for a scroll
    let active = false;
    let swiped = false;

    row.addEventListener(
      "touchstart",
      (e) => {
        if (e.touches.length !== 1) return;
        startX = e.touches[0].clientX;
        startY = e.touches[0].clientY;
        dx = 0;
        axis = null;
        swiped = false;
        active = true;
        row.style.transition = "none";
      },
      { passive: true },
    );

    row.addEventListener(
      "touchmove",
      (e) => {
        if (!active) return;
        const t = e.touches[0];
        const mx = t.clientX - startX;
        const my = t.clientY - startY;
        if (axis === null) {
          if (Math.abs(mx) < 8 && Math.abs(my) < 8) return;
          axis = Math.abs(mx) > Math.abs(my) * 1.2 ? "x" : "y";
        }
        if (axis !== "x") return; // vertical = normal scrolling
        e.preventDefault();
        swiped = true;
        dx = Math.max(-MAX_DRAG, Math.min(0, mx));
        row.style.transform = `translateX(${dx}px)`;
      },
      { passive: false },
    );

    const finish = () => {
      if (!active) return;
      active = false;
      row.style.transition = "transform 0.2s ease";
      if (axis === "x" && dx <= -THRESHOLD) {
        row.style.transform = "translateX(-100%)";
        setTimeout(() => deleteTransaction(row.dataset.edit), 180);
      } else {
        row.style.transform = "";
      }
      if (swiped) setTimeout(() => (swiped = false), 400);
    };
    row.addEventListener("touchend", finish);
    row.addEventListener("touchcancel", finish);

    // A swipe must not also open the edit sheet.
    row.addEventListener(
      "click",
      (e) => {
        if (swiped) {
          e.stopImmediatePropagation();
          e.preventDefault();
        }
      },
      true,
    );
  });
}
