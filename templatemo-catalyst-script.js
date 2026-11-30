/* Nyotta Kenya - based on TemplateMo 618 The Catalyst */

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
/* Set this to your backend URL. It receives a JSON POST with the application and should
   trigger the M-Pesa STK push. While it is null, submitting only simulates success and
   NO payment prompt is sent. */
const APPLY_ENDPOINT = null;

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
    mFee.textContent = 'KSh ' + feeFor(mAmount.value);
    paintRange(mAmount);
    quick.forEach(b => b.classList.toggle('active', Number(b.dataset.amt) === Number(mAmount.value)));
}

mAmount.addEventListener('input', () => setAmount(mAmount.value));
quick.forEach(b => b.addEventListener('click', () => setAmount(b.dataset.amt)));

function showStep(n) {
    step = n;
    panes.forEach(p => { p.hidden = Number(p.dataset.step) !== n; });
    const pct = Math.round((n / 3) * 100);
    fill.style.width = pct + '%';
    stepPct.textContent = pct + '%';
    stepLabel.textContent = `Step ${n} of 3 · ${STEP_NAMES[n - 1]}`;
    prevBtn.hidden = n === 1;
    nextBtn.textContent = n === 3 ? `Pay KSh ${feeFor(mAmount.value)} & submit` : 'Continue';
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
        fee: feeFor(amount),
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

async function submitApplication(data) {
    if (APPLY_ENDPOINT) {
        const res = await fetch(APPLY_ENDPOINT, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(data)
        });
        if (!res.ok) throw new Error('Request failed: ' + res.status);
        return res.json().catch(() => ({}));
    }
    await new Promise(r => setTimeout(r, 1200)); // placeholder until a backend is connected
    return {};
}

form.addEventListener('submit', async e => {
    e.preventDefault();
    if (submitting || !validate(step)) return;
    if (step < 3) { showStep(step + 1); return; }

    submitting = true;
    nextBtn.disabled = true;
    nextBtn.textContent = 'Sending M-Pesa prompt…';
    const data = collect();
    try {
        await submitApplication(data);
        submitted = true;
        document.getElementById('successMsg').textContent =
            `We've sent an M-Pesa prompt for KSh ${data.fee} to 0${data.phone.slice(3)}. Enter your PIN to pay the processing fee and your application goes in for assessment.`;
        panes.forEach(p => { p.hidden = true; });
        modal.classList.add('done');
        document.getElementById('successPane').hidden = false;
    } catch (err) {
        nextBtn.textContent = 'Something went wrong, tap to retry';
    } finally {
        submitting = false;
        nextBtn.disabled = false;
    }
});

prevBtn.addEventListener('click', () => { if (step > 1) showStep(step - 1); });

form.addEventListener('input', e => {
    const wrap = e.target.closest('.field');
    if (wrap) wrap.classList.remove('invalid');
});

function openModal(amount) {
    if (modal.open) return;
    if (submitted) { form.reset(); submitted = false; }
    modal.classList.remove('done');
    document.getElementById('successPane').hidden = true;
    setAmount(amount || mAmount.value);
    showStep(1);
    modal.showModal();
    document.documentElement.classList.add('modal-open');
}

function closeModal() { if (modal.open) modal.close(); }

modal.addEventListener('close', () => {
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
