// Keyboard flow for lists of work, in the manner of Superhuman and Linear: j and
// k move through the rows, x ticks one, e opens it, c starts a new one and / goes
// to search. They only act when no field has focus and nothing is open over the
// page, so typing is never swallowed. Task rows are already focusable and already
// answer Enter and Space, so moving is just moving focus.

function flowRows() {
  return [...document.querySelectorAll("#content .task")].filter((r) => r.offsetParent !== null);
}

function flowRowOf(node) {
  return node && node.closest ? node.closest(".task") : null;
}

function flowMove(step) {
  const rows = flowRows();
  if (!rows.length) return false;
  const at = rows.indexOf(flowRowOf(document.activeElement));
  const next = rows[Math.min(rows.length - 1, Math.max(0, at < 0 ? (step > 0 ? 0 : rows.length - 1) : at + step))];
  next.focus({ preventScroll: true });
  next.scrollIntoView({ block: "nearest" });
  return true;
}

function flowComposer() {
  const field = document.querySelector("#content .add-row input, #content .add-row textarea");
  if (!field) return false;
  field.focus();
  return true;
}

function installFlow() {
  document.addEventListener("keydown", (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey || typing(e.target) || dialogStack.length) return;
    if (document.querySelector(".overlay, .mc-drawer")) return;
    const row = flowRowOf(document.activeElement);
    let handled = false;
    if (e.key === "j" || (e.key === "ArrowDown" && row)) handled = flowMove(1);
    else if (e.key === "k" || (e.key === "ArrowUp" && row)) handled = flowMove(-1);
    else if (e.key === "x" && row) { const c = row.querySelector(".check"); if (c) { c.click(); handled = true; } }
    else if (e.key === "e" && row) { row.click(); handled = true; }
    else if (e.key === "c") handled = flowComposer();
    else if (e.key === "/") { const s = document.getElementById("search"); if (s) { s.focus(); s.select(); handled = true; } }
    if (handled) e.preventDefault();
  });
}
