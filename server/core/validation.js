import { MIN_LOAN, MAX_LOAN } from './fee.js';

export const PURPOSES = [
    'Education',
    'Business / entrepreneurship',
    'Professional development',
    'Personal development',
    'Other'
];

/* Accepts 07XXXXXXXX, 01XXXXXXXX, +2547XXXXXXXX, 2547XXXXXXXX. Returns 2547XXXXXXXX / 2541XXXXXXXX or null. */
export function normalisePhone(raw) {
    if (typeof raw !== 'string') return null;
    const m = raw.replace(/[\s-]/g, '').match(/^(?:\+?254|0)([17]\d{8})$/);
    return m ? '254' + m[1] : null;
}

const str = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

/* Returns { ok:true, data } or { ok:false, fields:{ name:'message', ... } } */
export function validateApplication(input) {
    const body = input && typeof input === 'object' ? input : {};
    const fields = {};

    const name = str(body.name, 80);
    if (name.split(/\s+/).filter(Boolean).length < 2) fields.name = 'Please enter your full name.';

    const phone = normalisePhone(body.phone);
    if (!phone) fields.phone = 'Enter a valid Safaricom number, e.g. 0712345678.';

    const email = str(body.email, 120);
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) fields.email = 'That email does not look right.';

    const amount = Number(body.amount);
    if (!Number.isInteger(amount) || amount < MIN_LOAN || amount > MAX_LOAN) {
        fields.amount = `Loan amount must be between KSh ${MIN_LOAN.toLocaleString('en-KE')} and KSh ${MAX_LOAN.toLocaleString('en-KE')}.`;
    }

    const purpose = str(body.purpose, 60);
    if (!PURPOSES.includes(purpose)) fields.purpose = 'Pick what the loan is for.';

    const plan = str(body.plan, 500);
    if (plan.length < 10) fields.plan = 'Tell us a little more (at least 10 characters).';

    if (body.consent !== true) fields.consent = 'Please confirm to continue.';

    if (Object.keys(fields).length) return { ok: false, fields };
    return { ok: true, data: { name, phone, email: email || null, amount, purpose, plan } };
}
