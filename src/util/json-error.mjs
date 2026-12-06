// A JSON.parse error of the runtime quotes the text near the mistake. That text is from
// a file this program was given (an inventory, a layout, a template), so it is never
// printed: only where the mistake is.

/** ' (near character N)' for a JSON.parse error, or '' when the runtime does not say where. */
export function jsonErrorPlace(err) {
  const where = /position (\d+)/.exec(String(err?.message ?? ''))?.[1];
  return where ? ` (near character ${where})` : '';
}
