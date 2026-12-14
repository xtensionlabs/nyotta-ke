/* Processing fee. Must stay in sync with feeFor() in public/templatemo-catalyst-script.js.
   The server always recomputes the fee itself and never trusts the amount sent by the browser. */

export const MIN_LOAN = 10000;
export const MAX_LOAN = 100000;

export const FLAT_FEE = 99;

/* One flat fee whatever the amount (the argument is kept so the sliding scale can come back). */
export function feeFor() {
    return FLAT_FEE;
}
