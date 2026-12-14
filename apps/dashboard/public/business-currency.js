// Presentation only: ISO codes and amounts remain unchanged in stored contracts.
// Shared by business-money views (budgets, revenue, sales, CPL/CPA, etc.).
// Provider billing views deliberately do not use this formatter.
const displaySymbols = new Map([["MYR", "RM"], ["USD", "US$"]]);
const numbers = new Intl.NumberFormat("en-GB", { maximumFractionDigits: 2 });

function isoCode(currencyCode) {
  if (typeof currencyCode !== "string" || !/^[A-Z]{3}$/.test(currencyCode)) {
    throw new TypeError("Business currency must be an ISO currency code.");
  }
  return currencyCode;
}

export function registerBusinessCurrencyDisplay(currencyCode, symbol) {
  isoCode(currencyCode);
  if (typeof symbol !== "string" || !symbol.trim()) throw new TypeError("Currency display symbol is required.");
  displaySymbols.set(currencyCode, symbol);
}

export function formatBusinessMoney(amount, currencyCode) {
  const code = isoCode(currencyCode);
  if (typeof amount !== "number" || !Number.isFinite(amount)) throw new TypeError("Business amount must be finite.");
  const prefix = displaySymbols.get(code) ?? `${code} `;
  return `${amount < 0 ? "−" : ""}${prefix}${numbers.format(Math.abs(amount))}`;
}

export function businessCurrencyDisplayName(currencyCode) {
  const code = isoCode(currencyCode);
  const symbol = displaySymbols.get(code);
  return symbol ? `${code} / ${symbol}` : code;
}
