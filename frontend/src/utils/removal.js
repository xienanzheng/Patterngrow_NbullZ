const READ_MS = 500;

/**
 * What a press on a remove button does. The first one asks. The second confirms, but not so soon after
 * the question that it can only be the other half of a double tap. `askedAt` is null while nothing is asked.
 */
export function pressResult(askedAt, now) {
  if (askedAt == null) return 'ask';
  return now - askedAt < READ_MS ? 'ignore' : 'confirm';
}
