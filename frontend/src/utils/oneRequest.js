/** Gives `run`, which starts a request, and does nothing while the one before is still out. `onBusy` is told true and false. */
export function oneAtATime(onBusy) {
  let isOut = false;
  return async (request) => {
    if (isOut) return;
    isOut = true;
    onBusy(true);
    try {
      await request();
    } finally {
      isOut = false;
      onBusy(false);
    }
  };
}
