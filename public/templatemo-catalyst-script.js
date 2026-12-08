/* Hela Loan - based on TemplateMo 618 The Catalyst */

const prefersReduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/* ===== Shared helpers ===== */
const MIN_LOAN = 10000;
const MAX_LOAN = 100000;

/* Indicative processing fee: KSh 100 at the lowest loan, rising evenly to a cap of KSh 199. */
function feeFor(amount) {
    const a = Math.min(MAX_LOAN, Math.max(MIN_LOAN, Number(amount) || MIN_LOAN));
    return Math.min(199, Math.round(100 + ((a - MIN_LOAN) / (MAX_LOAN - MIN_LOAN)) * 99));
}

const fmt = n => Number(n).toLocaleString('en-KE');

/* Owner-only test mode: open the site with ?test in the address to reveal a test-fee box.
   The server only honours a test fee when the correct admin token is sent with it. */
const testMode = new URLSearchParams(location.search).has('test');

/* ===== Mobile Nav Toggle ===== */
const navToggle = document.getElementById('navToggle');
const navLinks  = document.getElementById('navLinks');

navToggle.addEventListener('click', () => {
    navToggle.classList.toggle('active');
    navLinks.classList.toggle('open');
    document.body.style.overflow = navLinks.classList.contains('open') ? 'hidden' : '';
    navToggle.setAttribute('aria-expanded', navToggle.classList.contains('active'));
});

navLinks.querySelectorAll('a').forEach(link => {
    link.addEventListener('click', () => {
        navToggle.classList.remove('active');
        navLinks.classList.remove('open');
        document.body.style.overflow = '';
        navToggle.setAttribute('aria-expanded', 'false');
    });
});

/* Nav shadow once the page scrolls */
const nav = document.querySelector('.nav');
const onScroll = () => nav.classList.toggle('scrolled', window.scrollY > 8);
window.addEventListener('scroll', onScroll, { passive: true });
onScroll();

/* ===== Hero: typing effect on the changing word ===== */
const rotWord = document.getElementById('rotWord');
if (rotWord && !prefersReduced) {
    const words = ['future leaders', 'students', 'entrepreneurs', 'professionals'];
    let wi = 0;
    let ci = words[0].length;
    let deleting = false;

    (function tick() {
        const word = words[wi];
        let delay;
        if (!deleting) {
            if (ci < word.length) { ci++; delay = 80; }
            else { deleting = true; delay = 1900; }
        } else if (ci > 0) {
            ci--; delay = 40;
        } else {
            deleting = false;
            wi = (wi + 1) % words.length;
            delay = 350;
        }
        rotWord.textContent = words[wi].slice(0, ci);
        setTimeout(tick, delay);
    })();
}

/* ===== Loan Estimator ===== */
const loanAmount = document.getElementById('loanAmount');
const amountOut  = document.getElementById('amountOut');
const rowAmount  = document.getElementById('rowAmount');
const rowFee     = document.getElementById('rowFee');

function paintRange(input) {
    const pct = ((input.value - MIN_LOAN) / (MAX_LOAN - MIN_LOAN)) * 100;
    input.style.backgroundImage = `linear-gradient(to right, var(--accent) ${pct}%, var(--border) ${pct}%)`;
}

function updateEstimate() {
    const v = Number(loanAmount.value);
    amountOut.textContent = fmt(v);
    rowAmount.textContent = 'KSh ' + fmt(v);
    rowFee.textContent = 'KSh ' + feeFor(v);
    paintRange(loanAmount);
}

loanAmount.addEventListener('input', updateEstimate);
updateEstimate();

/* ===== FAQ Accordion ===== */
function faqOpen(item) {
    const answer = item.querySelector('.faq-answer');
    item.classList.add('open');
    answer.style.maxHeight = answer.scrollHeight + 'px';
    item.querySelector('.faq-question').setAttribute('aria-expanded', 'true');
}

function faqClose(item) {
    const answer = item.querySelector('.faq-answer');
    item.classList.remove('open');
    answer.style.maxHeight = '0';
    item.querySelector('.faq-question').setAttribute('aria-expanded', 'false');
}

document.querySelectorAll('.faq-question').forEach(btn => {
    btn.addEventListener('click', () => {
        const item = btn.closest('.faq-item');
        item.classList.contains('open') ? faqClose(item) : faqOpen(item);
    });
});

/* ===== Application Modal ===== */
/* The website talks to these same-origin endpoints. On Netlify they are redirected to
   /netlify/functions; on a Node host (server/index.js) they are served directly. */
const API = { apply: '/api/apply', status: '/api/status' };

const modal      = document.getElementById('applyModal');
const form       = document.getElementById('applyForm');
const panes      = [...form.querySelectorAll('.step-pane')];
const prevBtn    = document.getElementById('prevBtn');
const nextBtn    = document.getElementById('nextBtn');
const stepLabel  = document.getElementById('stepLabel');
const stepPct    = document.getElementById('stepPct');
const fill       = document.getElementById('progressFill');
const mAmount    = document.getElementById('mAmount');
const mAmountOut = document.getElementById('mAmountOut');
const mFee       = document.getElementById('mFee');
const quick      = document.querySelectorAll('#quickAmounts button');

const STEP_NAMES = ['Personal details', 'Loan details', 'Review & pay'];
const testBox   = document.getElementById('testBox');
const fTestFee  = document.getElementById('fTestFee');
const fTestToken = document.getElementById('fTestToken');
if (testMode) testBox.hidden = false;

/* The fee the customer will actually be charged */
function activeFee() {
    if (testMode) {
        const t = Number(fTestFee.value);
        if (fTestFee.value !== '' && Number.isInteger(t) && t >= 1 && t <= 199) return t;
    }
    return feeFor(mAmount.value);
}
let step = 1;
let submitting = false;
let submitted = false;

const val = id => document.getElementById(id).value.trim();

/* Accepts 07XXXXXXXX, 01XXXXXXXX, +2547XXXXXXXX, 2547XXXXXXXX. Returns 2547XXXXXXXX or null. */
function normalisePhone(raw) {
    const m = raw.replace(/[\s-]/g, '').match(/^(?:\+?254|0)([17]\d{8})$/);
    return m ? '254' + m[1] : null;
}

function setAmount(v) {
    mAmount.value = v;
    mAmountOut.textContent = fmt(mAmount.value);
    mFee.textContent = 'KSh ' + activeFee();
    paintRange(mAmount);
    quick.forEach(b => b.classList.toggle('active', Number(b.dataset.amt) === Number(mAmount.value)));
}

mAmount.addEventListener('input', () => setAmount(mAmount.value));
fTestFee.addEventListener('input', () => setAmount(mAmount.value));
quick.forEach(b => b.addEventListener('click', () => setAmount(b.dataset.amt)));

function showStep(n) {
    step = n;
    panes.forEach(p => { p.hidden = Number(p.dataset.step) !== n; });
    const pct = Math.round((n / 3) * 100);
    fill.style.width = pct + '%';
    stepPct.textContent = pct + '%';
    stepLabel.textContent = `Step ${n} of 3 · ${STEP_NAMES[n - 1]}`;
    prevBtn.hidden = n === 1;
    nextBtn.textContent = n === 3 ? `Pay KSh ${activeFee()} & submit` : 'Continue';
    if (n === 3) fillReview();
    const first = panes[n - 1].querySelector('input, select, textarea');
    if (first && n !== 3) setTimeout(() => first.focus({ preventScroll: true }), 50);
    modal.querySelector('.modal-body').scrollTop = 0;
}

function fail(field, bad) {
    const wrap = form.querySelector(`[data-field="${field}"]`);
    if (wrap) wrap.classList.toggle('invalid', bad);
    return bad;
}

function validate(n) {
    let bad = false;
    if (n === 1) {
        bad = fail('name', val('fName').split(/\s+/).filter(Boolean).length < 2) || bad;
        bad = fail('phone', !normalisePhone(val('fPhone'))) || bad;
        bad = fail('email', val('fEmail') !== '' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(val('fEmail'))) || bad;
    }
    if (n === 2) {
        bad = fail('purpose', val('fPurpose') === '') || bad;
        bad = fail('plan', val('fPlan').length < 10) || bad;
        if (testMode && fTestFee.value !== '') {
            const t = Number(fTestFee.value);
            bad = fail('testfee', !(Number.isInteger(t) && t >= 1 && t <= 199) || fTestToken.value === '') || bad;
        }
    }
    if (n === 3) {
        bad = fail('consent', !document.getElementById('fConsent').checked) || bad;
    }
    if (bad) {
        const firstBad = panes[n - 1].querySelector('.invalid input, .invalid select, .invalid textarea');
        if (firstBad) firstBad.focus();
    }
    return !bad;
}

function collect() {
    const amount = Number(mAmount.value);
    return {
        name: val('fName'),
        phone: normalisePhone(val('fPhone')),
        email: val('fEmail') || null,
        amount,
        fee: activeFee(),
        purpose: val('fPurpose'),
        plan: val('fPlan')
    };
}

function fillReview() {
    const d = collect();
    const set = (k, v) => { form.querySelector(`[data-r="${k}"]`).textContent = v; };
    set('name', d.name);
    set('phone', '0' + d.phone.slice(3));
    set('email', d.email || '—');
    set('purpose', d.purpose);
    set('plan', d.plan.length > 80 ? d.plan.slice(0, 80) + '…' : d.plan);
    set('amount', 'KSh ' + fmt(d.amount));
    set('fee', 'KSh ' + d.fee);
}

const payPane  = document.getElementById('successPane');
const payTitle = document.getElementById('payTitle');
const payMsg   = document.getElementById('successMsg');
const payRetry = document.getElementById('payRetry');
const payDone  = document.getElementById('payDone');
const formError = document.getElementById('formError');

const FAIL_MESSAGES = {
    cancelled: 'The M-Pesa request was cancelled. No money was taken.',
    insufficient_funds: 'There was not enough balance in your M-Pesa for the fee. No money was taken.',
    timeout: 'The M-Pesa prompt timed out before you entered your PIN. No money was taken.',
    wrong_pin: 'The M-Pesa PIN was entered incorrectly. No money was taken.',
    could_not_send: "We couldn't send the M-Pesa prompt. Check your number and try again.",
    failed: 'The payment did not go through. No money was taken.'
};

let pollRun = 0; // bumped to cancel an in-flight poll

async function api(url, options) {
    const res = await fetch(url, options);
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error(body.error || 'Something went wrong on our side. Please try again in a moment.'), { status: res.status, body });
    return body;
}

function showPay(state, title, message) {
    panes.forEach(p => { p.hidden = true; });
    modal.classList.add('done');
    payPane.hidden = false;
    payPane.dataset.state = state;
    payTitle.textContent = title;
    payMsg.textContent = message;
    payRetry.hidden = state !== 'failed';
    payDone.hidden = state === 'waiting' || state === 'failed';
}

async function pollStatus(id, data) {
    const run = ++pollRun;
    const started = Date.now();
    while (run === pollRun && Date.now() - started < 150000) {
        await new Promise(r => setTimeout(r, 3000));
        if (run !== pollRun) return;
        let s;
        try { s = await api(`${API.status}?id=${encodeURIComponent(id)}`); }
        catch { continue; } // a dropped request is fine, try again

        if (s.status === 'paid') {
            const first = data.name.split(/\s+/)[0];
            showPay('paid', 'Payment received',
                `Thank you, ${first}. Your application is in and will be assessed. ` +
                (s.receipt ? `M-Pesa receipt: ${s.receipt}.` : ''));
            return;
        }
        if (s.status === 'failed') {
            showPay('failed', 'Payment not completed', FAIL_MESSAGES[s.reason] || FAIL_MESSAGES.failed);
            return;
        }
        if (s.status === 'review') {
            showPay('paid', 'Payment received', "We're confirming your payment and will be in touch about your application.");
            return;
        }
    }
    if (run === pollRun) {
        showPay('paid', 'Still waiting for M-Pesa',
            "We haven't had confirmation yet. If you entered your PIN, your application will still be processed. You can close this window.");
    }
}

function showFormError(text) {
    formError.textContent = text;
    formError.hidden = !text;
}

const STEP_OF_FIELD = { name: 1, phone: 1, email: 1, amount: 2, purpose: 2, plan: 2, testFee: 2, consent: 3 };

form.addEventListener('submit', async e => {
    e.preventDefault();
    if (submitting || !validate(step)) return;
    if (step < 3) { showStep(step + 1); return; }

    submitting = true;
    showFormError('');
    nextBtn.disabled = true;
    nextBtn.textContent = 'Sending M-Pesa prompt…';
    const data = collect();
    try {
        const sent = await api(API.apply, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                ...data,
                consent: true,
                ...(testMode && fTestFee.value !== '' ? { testFee: Number(fTestFee.value), testToken: fTestToken.value } : {})
            })
        });
        submitted = true;
        showPay('waiting', 'Check your phone',
            `We've sent an M-Pesa prompt for KSh ${sent.fee} to 0${data.phone.slice(3)}. Enter your PIN to pay the processing fee. Keep this window open.`);
        pollStatus(sent.id, data);
    } catch (err) {
        const fields = err.body && err.body.fields;
        if (fields) {
            const names = Object.keys(fields);
            names.forEach(f => fail(f, true));
            showStep(Math.min(...names.map(f => STEP_OF_FIELD[f] || 3)));
        } else {
            showFormError(err.message === 'Failed to fetch' ? 'No connection. Check your internet and try again.' : err.message);
        }
    } finally {
        submitting = false;
        nextBtn.disabled = false;
        if (!modal.classList.contains('done')) nextBtn.textContent = `Pay KSh ${activeFee()} & submit`;
    }
});

payRetry.addEventListener('click', () => {
    pollRun++;
    modal.classList.remove('done');
    payPane.hidden = true;
    showFormError('');
    showStep(3);
});

prevBtn.addEventListener('click', () => { if (step > 1) showStep(step - 1); });

form.addEventListener('input', e => {
    const wrap = e.target.closest('.field');
    if (wrap) wrap.classList.remove('invalid');
});

function openModal(amount) {
    if (modal.open) return;
    if (submitted) { form.reset(); submitted = false; }
    pollRun++;
    showFormError('');
    modal.classList.remove('done');
    payPane.hidden = true;
    setAmount(amount || mAmount.value);
    showStep(1);
    modal.showModal();
    document.documentElement.classList.add('modal-open');
}

function closeModal() { if (modal.open) modal.close(); }

modal.addEventListener('close', () => {
    pollRun++; // stop checking once the window is closed
    document.documentElement.classList.remove('modal-open');
    form.querySelectorAll('.invalid').forEach(f => f.classList.remove('invalid'));
});

modal.addEventListener('click', e => {
    if (e.target === modal) closeModal(); // backdrop click
});

document.querySelectorAll('[data-close]').forEach(b => b.addEventListener('click', closeModal));

document.querySelectorAll('[data-apply]').forEach(a => {
    a.addEventListener('click', e => {
        e.preventDefault();
        openModal(a.hasAttribute('data-from-estimator') ? loanAmount.value : null);
    });
});

/* ===== Scroll Reveal (fade only) ===== */
/* Once an element has faded in, the reveal classes are dropped so cards get
   their normal hover transitions back. */
const revealEls = document.querySelectorAll('.reveal');

function finishReveal(el) {
    el.classList.remove('reveal', 'visible');
}

if (prefersReduced || !('IntersectionObserver' in window)) {
    revealEls.forEach(finishReveal);
} else {
    const observer = new IntersectionObserver(entries => {
        entries.forEach(entry => {
            if (!entry.isIntersecting) return;
            const el = entry.target;
            el.classList.add('visible');
            el.addEventListener('transitionend', () => finishReveal(el), { once: true });
            observer.unobserve(el);
        });
    }, { threshold: 0.1, rootMargin: '0px 0px -40px 0px' });
    revealEls.forEach(el => observer.observe(el));
}
