// Section codes are ASCII, but may contain several numeric runs (B12-04,
// B2-101). Reuse one numeric collator across refreshes and exports.
export const seatOrder = new Intl.Collator('en', { numeric: true }).compare
