/* Reads configuration from environment variables at call time (never cached),
   so it works the same on Netlify, a Node host, or locally. */

export function loadConfig(env = process.env) {
    const production = (env.MPESA_ENV || '').toLowerCase() === 'production';
    const transactionType = env.MPESA_TRANSACTION_TYPE || 'CustomerBuyGoodsOnline';
    const isTill = transactionType === 'CustomerBuyGoodsOnline';

    const cfg = {
        production,
        // MPESA_BASE_URL is for automated tests against a local fake Safaricom. It is ignored in production.
        baseUrl: production
            ? 'https://api.safaricom.co.ke'
            : (env.MPESA_BASE_URL || 'https://sandbox.safaricom.co.ke'),
        consumerKey: env.MPESA_CONSUMER_KEY,
        consumerSecret: env.MPESA_CONSUMER_SECRET,
        passkey: env.MPESA_PASSKEY,
        shortcode: env.MPESA_SHORTCODE,
        transactionType,
        // Till payments: money goes to the Till (PartyB). Paybill: PartyB is the shortcode itself.
        partyB: isTill ? env.MPESA_TILL_NUMBER : env.MPESA_SHORTCODE,
        callbackUrl: env.MPESA_CALLBACK_URL,
        // Daraja limits: AccountReference 12 chars, TransactionDesc 13 chars
        accountReference: (env.MPESA_ACCOUNT_REFERENCE || 'HelaLoan').slice(0, 12),
        transactionDesc: (env.MPESA_TRANSACTION_DESC || 'Loan fee').slice(0, 13),
        adminToken: env.ADMIN_TOKEN || ''
    };

    const required = {
        MPESA_CONSUMER_KEY: cfg.consumerKey,
        MPESA_CONSUMER_SECRET: cfg.consumerSecret,
        MPESA_PASSKEY: cfg.passkey,
        MPESA_SHORTCODE: cfg.shortcode,
        [isTill ? 'MPESA_TILL_NUMBER' : 'MPESA_SHORTCODE']: cfg.partyB,
        MPESA_CALLBACK_URL: cfg.callbackUrl
    };
    cfg.missing = Object.keys(required).filter(k => !required[k]);
    if (cfg.callbackUrl && !/^https:\/\//i.test(cfg.callbackUrl)) cfg.missing.push('MPESA_CALLBACK_URL (must be https)');
    return cfg;
}
