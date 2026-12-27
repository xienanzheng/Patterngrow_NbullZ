/** Brokers write amounts as text, and leave out what they do not know. */
export const number = (value) => (value == null || value === '' || !Number.isFinite(Number(value)) ? null : Number(value));

const dollars = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 4 });
export const money = (value) => dollars.format(value);
