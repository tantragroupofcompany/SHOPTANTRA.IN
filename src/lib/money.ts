/** Round at the paise boundary for both the displayed quote and the stored order. */
export const paise = (rupees: number) => Math.round((rupees + Number.EPSILON) * 100);
export const percentOfInr = (rupees: number, percent: number) =>
  Math.round(paise(rupees) * percent / 100) / 100;
export const checkoutGst = (taxable: number) => percentOfInr(taxable, 18);
