/**
 * What to say while the first answer is on its way. Timed by CSS (globals.css, "wait-first" and
 * "wait-second"), not by a script, so it works in the prerendered page before any script has run.
 * Nothing shows for the first 1.5 seconds: a warm service answers within that.
 */
export function WaitingStatus() {
  return (
    <p role="status" className="grid text-sm font-medium text-ink-2">
      <span className="wait-first col-start-1 row-start-1">Waking up your DashLamp…</span>
      <span className="wait-second col-start-1 row-start-1">Still waking up. This can take about 10 seconds after a quiet spell.</span>
    </p>
  );
}
