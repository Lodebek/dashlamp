/**
 * "Back goes to the Queue": when the first app page of a tab is not the Queue, the Queue is put
 * underneath it (go to /app, then forward to the page that was asked for), so Back returns there.
 *
 * The page that was asked for is mounted twice by this, and whatever was done to the first mount
 * (an open sheet, a picked answer, typed text) is thrown away with it. So while the move is under
 * way the app takes no input: non-null here means "moving".
 */
export type Move = { to: string; from: string; stage: 'under' | 'forward' } | null;

/** The move to make for the first app page shown. `here` is its path with query and hash. */
export function startMove(first: boolean, pathname: string, here: string): Move {
  return first && pathname !== '/app' ? { to: here, from: pathname, stage: 'under' } : null;
}

/** What follows from the path now shown. `push` is where to go next, if anywhere. */
export function moveStep(move: Move, pathname: string): { move: Move; push?: string } {
  if (!move) return { move };
  if (move.stage === 'under') {
    if (pathname === '/app') return { move: { ...move, stage: 'forward' }, push: move.to };
    // Gone somewhere else meanwhile: leave the person there.
    return { move: pathname === move.from ? move : null };
  }
  // Forward again: done as soon as the Queue is no longer what is shown.
  return { move: pathname === '/app' ? move : null };
}
