/* Processing fee. Must stay in sync with feeFor() in public/templatemo-catalyst-script.js.
   The server always recomputes the fee itself and never trusts the amount sent by the browser. */

export const MIN_LOAN = 10000;
export const MAX_LOAN = 100000;

export function feeFor(amount) {
    const a = Math.min(MAX_LOAN, Math.max(MIN_LOAN, Number(amount) || MIN_LOAN));
    return Math.min(199, Math.round(100 + ((a - MIN_LOAN) / (MAX_LOAN - MIN_LOAN)) * 99));
}
