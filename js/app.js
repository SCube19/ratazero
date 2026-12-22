/**
 * RataZero — Decoupled high-responsiveness UI controller.
 *
 * Key architecture:
 * - Slider drag -> 0ms track fill + rAF-coalesced runFastPreview() (<0.5ms) updating KPIs only
 * - Slider release / 140ms pause -> commitFullUpdate() computing RRSO, in-place Chart.js, active tab
 * - Comparator completely decoupled from slider movement
 * - Scroll-spy navbar syncing 01 Kalkulator <-> 02 Porównywarka
 * - Accessible click/hover/Esc info popovers (?) for every financial term
 */
(function initApp(global) {
    'use strict';

    const C = global.RataZeroConstants;
    const M = global.RataZeroMath;
    const S = global.RataZeroStorage;
    const Charts = global.RataZeroCharts;

    function trackUiEvent(eventName, params) {
        if (global.RataZeroAnalytics && typeof global.RataZeroAnalytics.trackEvent === 'function') {
            global.RataZeroAnalytics.trackEvent(eventName, params);
        }
    }

    // --- Application state ---

    const state = {
        theme: 'light',
        viewMode: C.VIEW_MODES.YEARLY,
        monthlyWindowStartYear: 0,
        inputs: cloneDefaultInputs(),
        scenarios: [],
        lastFullAnalysis: null,
        nextLumpId: 1
    };

    const domCache = Object.create(null);
    let fastRafId = null;
    let commitTimerId = null;
    let toastTimerId = null;
    let scrollSpyRafId = null;

    // --- Pure helper functions ---

    function getCurrentYm() {
        const now = new Date();
        return now.getFullYear() + '-' + String(now.getMonth() + 1).padStart(2, '0');
    }

    function cloneDefaultInputs() {
        return Object.assign({}, C.DEFAULT_INPUTS, {
            startDate: getCurrentYm(),
            lumpSums: []
        });
    }

    function escapeHtml(str) {
        return String(str)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function byId(id) {
        if (!(id in domCache)) {
            domCache[id] = document.getElementById(id);
        }
        return domCache[id];
    }

    function updateSliderFill(sliderEl) {
        if (!sliderEl) return;
        const min = parseFloat(sliderEl.min) || 0;
        const max = parseFloat(sliderEl.max) || 100;
        const val = parseFloat(sliderEl.value) || 0;
        const pct = max > min ? M.clamp(((val - min) / (max - min)) * 100, 0, 100) : 0;
        sliderEl.style.setProperty('--slider-pct', pct.toFixed(2) + '%');
    }

    function syncAllSliderFills() {
        ['propertyValueSlider', 'downPaymentSlider', 'principalSlider', 'nominalRateSlider', 'yearsSlider', 'monthlyOverpaymentSlider', 'inflationSlider']
            .forEach(function eachSld(id) { updateSliderFill(byId(id)); });
    }

    function showToast(message) {
        const toast = byId('toastNotification');
        if (!toast) return;
        toast.textContent = message;
        toast.classList.add('is-visible');
        if (toastTimerId) global.clearTimeout(toastTimerId);
        toastTimerId = global.setTimeout(function hideToast() {
            toast.classList.remove('is-visible');
        }, C.UI_TIMING.TOAST_DURATION_MS);
    }

    function downloadCsv(filename, headers, rows) {
        const lines = [headers.join(';')];
        for (let i = 0; i < rows.length; i++) {
            lines.push(rows[i].join(';'));
        }
        const blob = new Blob(['\uFEFF' + lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = filename;
        link.click();
        URL.revokeObjectURL(url);
    }

    function formatCsvNum(num) {
        return (Number.isFinite(num) ? num : 0).toFixed(2).replace('.', ',');
    }

    function parseYm(ymStr) {
        const now = new Date();
        if (typeof ymStr === 'string' && /^\d{4}-\d{2}$/.test(ymStr)) {
            const parts = ymStr.split('-').map(Number);
            if (parts[1] >= 1 && parts[1] <= 12) {
                return { year: parts[0], month: parts[1] };
            }
        }
        return { year: now.getFullYear(), month: now.getMonth() + 1 };
    }

    function populateStartDateSelects() {
        const monthSel = byId('startMonthSelect');
        const yearSel = byId('startYearSelect');
        if (!monthSel || !yearSel) return;

        monthSel.innerHTML = C.MONTH_NAMES_FULL_PL.map(function mapM(name, idx) {
            const val = String(idx + 1).padStart(2, '0');
            return '<option value="' + val + '">' + escapeHtml(name) + '</option>';
        }).join('');

        const curYear = new Date().getFullYear();
        const minY = curYear - C.CALC_LIMITS.START_YEAR_OFFSET_PAST;
        const maxY = curYear + C.CALC_LIMITS.START_YEAR_OFFSET_FUTURE;
        const yearsHtml = [];
        for (let y = minY; y <= maxY; y++) {
            yearsHtml.push('<option value="' + y + '">' + y + '</option>');
        }
        yearSel.innerHTML = yearsHtml.join('');
    }

    // --- Decoupled Update Scheduler ---

    function scheduleFastSliderPreview() {
        if (fastRafId === null) {
            fastRafId = global.requestAnimationFrame(function runFrame() {
                fastRafId = null;
                const preview = M.runFastPreview(state.inputs);
                renderLiveNumbersOnly(preview, state.inputs.currency);
            });
        }

        if (commitTimerId !== null) {
            global.clearTimeout(commitTimerId);
        }
        commitTimerId = global.setTimeout(function runDeferred() {
            commitTimerId = null;
            commitFullUpdate();
        }, C.UI_TIMING.SLIDER_COMMIT_DEBOUNCE_MS);
    }

    function scheduleDebouncedCommit(delayMs) {
        if (fastRafId === null) {
            fastRafId = global.requestAnimationFrame(function runFrame() {
                fastRafId = null;
                const preview = M.runFastPreview(state.inputs);
                renderLiveNumbersOnly(preview, state.inputs.currency);
            });
        }
        if (commitTimerId !== null) {
            global.clearTimeout(commitTimerId);
        }
        commitTimerId = global.setTimeout(function runDeferred() {
            commitTimerId = null;
            commitFullUpdate();
        }, delayMs || C.UI_TIMING.TEXT_INPUT_DEBOUNCE_MS);
    }

    function commitFullUpdate() {
        if (commitTimerId !== null) {
            global.clearTimeout(commitTimerId);
            commitTimerId = null;
        }
        if (fastRafId !== null) {
            global.cancelAnimationFrame(fastRafId);
            fastRafId = null;
        }

        const inp = state.inputs;
        const curr = inp.currency;
        const full = M.runFullAnalysis(inp, {
            includeStress: true,
            includeRecast: inp.loanType === C.LOAN_TYPES.MORTGAGE
        });
        state.lastFullAnalysis = full;

        renderLiveNumbersOnly(full, curr);
        renderDeferredMeta(full, curr);
        renderAllAnalysisPanels(full, curr);
        S.saveLastInputs(inp);
    }

    // --- Theme & Scroll-Spy Navigation ---

    function applyTheme(theme) {
        state.theme = theme === 'dark' ? 'dark' : 'light';
        document.documentElement.setAttribute('data-theme', state.theme);
        S.saveTheme(state.theme);

        const sunIcon = byId('themeIconSun');
        const moonIcon = byId('themeIconMoon');
        const btn = byId('themeToggleBtn');
        if (sunIcon && moonIcon) {
            sunIcon.classList.toggle('hidden', state.theme !== 'dark');
            moonIcon.classList.toggle('hidden', state.theme === 'dark');
        }
        if (btn) {
            btn.setAttribute(
                'aria-label',
                state.theme === 'dark' ? 'Przełącz na tryb jasny' : 'Przełącz na tryb ciemny'
            );
        }
    }

    function setNavActiveSection(sectionKey) {
        const calcLink = byId('navCalcLink');
        const compLink = byId('navCompareLink');
        if (!calcLink || !compLink) return;

        const isComp = sectionKey === 'porownywarka';
        calcLink.classList.toggle('is-current', !isComp);
        compLink.classList.toggle('is-current', isComp);
        if (isComp) {
            compLink.setAttribute('aria-current', 'location');
            calcLink.removeAttribute('aria-current');
        } else {
            calcLink.setAttribute('aria-current', 'location');
            compLink.removeAttribute('aria-current');
        }
    }

    function updateNavFromScroll() {
        const compSection = byId('porownywarka');
        if (!compSection) return;
        const rect = compSection.getBoundingClientRect();
        const threshold = Math.min(260, global.innerHeight * 0.35);
        setNavActiveSection(rect.top <= threshold ? 'porownywarka' : 'kalkulator');
    }

    function initScrollSpy() {
        global.addEventListener('scroll', function onScroll() {
            if (scrollSpyRafId !== null) return;
            scrollSpyRafId = global.requestAnimationFrame(function checkScroll() {
                scrollSpyRafId = null;
                updateNavFromScroll();
            });
        }, { passive: true });

        global.addEventListener('hashchange', function onHash() {
            if (global.location.hash === '#porownywarka') {
                setNavActiveSection('porownywarka');
            } else if (global.location.hash === '#kalkulator') {
                setNavActiveSection('kalkulator');
            }
        });

        if (global.location.hash === '#porownywarka') {
            setNavActiveSection('porownywarka');
        } else {
            updateNavFromScroll();
        }
    }

    // --- Accessible Info Popovers (?) ---

    function closeAllInfoTips(exceptEl) {
        document.querySelectorAll('.info-tip.is-open').forEach(function closeTip(el) {
            if (el !== exceptEl) {
                el.classList.remove('is-open');
                const btn = el.querySelector('.info-tip-btn');
                if (btn) btn.setAttribute('aria-expanded', 'false');
            }
        });
    }

    function initInfoTips() {
        document.querySelectorAll('.info-tip').forEach(function wireTip(tip) {
            const btn = tip.querySelector('.info-tip-btn');
            if (!btn) return;
            btn.addEventListener('click', function onTipClick(e) {
                e.preventDefault();
                e.stopPropagation();
                const willOpen = !tip.classList.contains('is-open');
                closeAllInfoTips(tip);
                tip.classList.toggle('is-open', willOpen);
                btn.setAttribute('aria-expanded', String(willOpen));
            });
        });

        document.addEventListener('click', function onDocClick(e) {
            if (!e.target.closest('.info-tip')) {
                closeAllInfoTips(null);
            }
        });

        document.addEventListener('keydown', function onKeyEsc(e) {
            if (e.key === 'Escape') {
                closeAllInfoTips(null);
            }
        });
    }

    function formatNbpPeriodPl(ymStr) {
        if (typeof ymStr !== 'string' || !/^\d{4}-\d{2}$/.test(ymStr)) return ymStr || '—';
        const parts = ymStr.split('-');
        const mIdx = parseInt(parts[1], 10) - 1;
        const mName = C.MONTH_NAMES_PL[mIdx] || parts[1];
        return mName.toUpperCase() + ' ' + parts[0];
    }

    function formatIsoDatePl(isoStr) {
        if (typeof isoStr !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(isoStr)) return isoStr || '—';
        const p = isoStr.split('-');
        return p[2] + '.' + p[1] + '.' + p[0];
    }

    function renderNbpBenchmarkButtons() {
        const nbp = global.RataZeroNbpData;
        const box = byId('nbpBenchBox');
        const btnWrap = byId('nbpBenchButtons');
        const periodEl = byId('nbpBenchPeriod');
        const metaEl = byId('nbpBenchMeta');
        if (!box || !btnWrap) return;

        const isPln = state.inputs.currency === 'PLN';
        if (!nbp || !isPln) {
            box.classList.add('hidden');
            return;
        }

        const isMortgage = state.inputs.loanType === C.LOAN_TYPES.MORTGAGE;
        const bucket = isMortgage ? nbp.mortgage : nbp.consumer;
        if (!bucket || !Number.isFinite(bucket.newLoansPct)) {
            box.classList.add('hidden');
            return;
        }

        box.classList.remove('hidden');
        if (periodEl) {
            periodEl.textContent = 'ŚREDNIA NBP · ' + formatNbpPeriodPl(bucket.period || nbp.dataPeriod);
        }

        const presets = isMortgage
            ? [
                { label: 'Nowe hipoteki', rate: bucket.newLoansPct, title: 'Średnie oprocentowanie nowych kredytów mieszkaniowych w PLN (bez renegocjacji) wg NBP' },
                { label: 'Zmienne', rate: bucket.variablePct, title: 'Średnie oprocentowanie nowych hipotek ze stopą zmienną wg NBP' },
                { label: 'Stałe >1R', rate: bucket.fixedOver1YPct, title: 'Średnie oprocentowanie nowych hipotek ze stopą okresowo stałą powyżej 1 roku wg NBP' }
            ]
            : [
                { label: 'Nowe gotówkowe', rate: bucket.newLoansPct, title: 'Średnie oprocentowanie nowych kredytów konsumpcyjnych w PLN wg NBP' }
            ];

        btnWrap.innerHTML = presets
            .filter(function valid(p) { return Number.isFinite(p.rate); })
            .map(function mapPreset(p) {
                return '<button type="button" class="chip-btn tabular-nums" data-nbp-rate="' + p.rate.toFixed(2) + '" title="' + escapeHtml(p.title) + '">' +
                    escapeHtml(p.label) + ' · ' + M.formatPercent(p.rate, 2) +
                '</button>';
            }).join('');

        btnWrap.querySelectorAll('[data-nbp-rate]').forEach(function wirePreset(btn) {
            btn.addEventListener('click', function onApplyNbp(e) {
                const rateVal = parseFloat(e.currentTarget.getAttribute('data-nbp-rate'));
                if (!Number.isFinite(rateVal)) return;
                state.inputs.rateMode = C.RATE_MODES.SIMPLE;
                state.inputs.nominalRate = rateVal;
                syncControlsFromState();
                commitFullUpdate();
                trackUiEvent('apply_nbp_rate', { loan_type: state.inputs.loanType });
                showToast('Podstawiono średnią rynkową NBP: ' + M.formatPercent(rateVal, 2));
            });
        });

        if (metaEl) {
            const refPct = nbp.baseRates && Number.isFinite(nbp.baseRates.referenceRatePct)
                ? M.formatPercent(nbp.baseRates.referenceRatePct, 2)
                : '—';
            const effDate = nbp.baseRates && nbp.baseRates.effectiveDate
                ? ' (od ' + formatIsoDatePl(nbp.baseRates.effectiveDate) + ')'
                : '';
            const rrsoTxt = Number.isFinite(bucket.rrsoPct)
                ? ' · Śr. RRSO: ' + M.formatPercent(bucket.rrsoPct, 2)
                : '';
            metaEl.textContent = 'Stopa ref. NBP: ' + refPct + effDate + rrsoTxt;
        }
    }

    function updateNbpComparisonStamp(annualNominalPct) {
        const nbp = global.RataZeroNbpData;
        const stamp = byId('nbpCompareStamp');
        if (!stamp || !nbp || state.inputs.currency !== 'PLN') return;

        const bucket = state.inputs.loanType === C.LOAN_TYPES.MORTGAGE ? nbp.mortgage : nbp.consumer;
        if (!bucket || !Number.isFinite(bucket.newLoansPct)) return;

        const diff = annualNominalPct - bucket.newLoansPct;
        const absDiff = Math.abs(diff);
        stamp.classList.remove('stamp-optimal', 'stamp-warning', 'stamp-danger', 'stamp-neutral');

        if (absDiff <= C.NBP_BENCHMARK_THRESHOLDS.NEUTRAL_BAND_PP) {
            stamp.classList.add('stamp-neutral');
            stamp.textContent = '≈ ŚREDNIA NBP';
        } else if (diff < 0) {
            stamp.classList.add('stamp-optimal');
            stamp.textContent = '−' + absDiff.toFixed(2).replace('.', ',') + ' p.p. PONIŻEJ NBP';
        } else if (diff >= C.NBP_BENCHMARK_THRESHOLDS.HIGH_SPREAD_PP) {
            stamp.classList.add('stamp-danger');
            stamp.textContent = '+' + absDiff.toFixed(2).replace('.', ',') + ' p.p. POWYŻEJ NBP';
        } else {
            stamp.classList.add('stamp-warning');
            stamp.textContent = '+' + absDiff.toFixed(2).replace('.', ',') + ' p.p. POWYŻEJ NBP';
        }
    }

    // --- Sync state -> form controls ---

    function syncControlsFromState() {
        const inp = state.inputs;
        const isMortgage = inp.loanType === C.LOAN_TYPES.MORTGAGE;

        byId('currencySelect').value = inp.currency;

        byId('loanTypeMortgageBtn').setAttribute('aria-pressed', String(isMortgage));
        byId('loanTypeMortgageBtn').classList.toggle('is-active', isMortgage);
        byId('loanTypeOtherBtn').setAttribute('aria-pressed', String(!isMortgage));
        byId('loanTypeOtherBtn').classList.toggle('is-active', !isMortgage);

        document.querySelectorAll('[data-mortgage-only]').forEach(function toggleM(el) {
            el.classList.toggle('hidden', !isMortgage);
        });
        document.querySelectorAll('[data-other-only]').forEach(function toggleO(el) {
            el.classList.toggle('hidden', isMortgage);
        });

        const dp = M.calcDownPaymentBreakdown(inp.propertyValue, inp.downPaymentPct);
        byId('propertyValueInput').value = Math.round(dp.propertyValue);
        byId('propertyValueSlider').value = M.clamp(dp.propertyValue, 150000, 2500000);
        byId('downPaymentPctInput').value = Number(dp.downPaymentPct.toFixed(1));
        byId('downPaymentAmtInput').value = dp.downPaymentAmount;
        byId('downPaymentSlider').value = M.clamp(dp.downPaymentPct, 0, 60);

        if (isMortgage) {
            inp.principal = dp.loanAmount;
        }

        byId('principalInput').value = Math.round(inp.principal);
        byId('principalSlider').value = M.clamp(inp.principal, 10000, 2000000);

        const isSplit = inp.rateMode === C.RATE_MODES.SPLIT;
        byId('rateModeSimpleBtn').classList.toggle('is-active', !isSplit);
        byId('rateModeSimpleBtn').setAttribute('aria-pressed', String(!isSplit));
        byId('rateModeSplitBtn').classList.toggle('is-active', isSplit);
        byId('rateModeSplitBtn').setAttribute('aria-pressed', String(isSplit));
        byId('rateSimpleWrap').classList.toggle('hidden', isSplit);
        byId('rateSplitWrap').classList.toggle('hidden', !isSplit);

        byId('nominalRateInput').value = inp.nominalRate;
        byId('nominalRateSlider').value = M.clamp(inp.nominalRate, 1, 16);
        byId('referenceRateInput').value = inp.referenceRate;
        byId('bankMarginInput').value = inp.bankMargin;

        byId('yearsInput').value = inp.years;
        byId('yearsSlider').value = M.clamp(inp.years, C.CALC_LIMITS.MIN_YEARS, C.CALC_LIMITS.MAX_YEARS);

        const isEqual = inp.installmentType === C.INSTALLMENT_TYPES.EQUAL;
        byId('installmentEqualBtn').classList.toggle('is-active', isEqual);
        byId('installmentEqualBtn').setAttribute('aria-pressed', String(isEqual));
        byId('installmentDecreasingBtn').classList.toggle('is-active', !isEqual);
        byId('installmentDecreasingBtn').setAttribute('aria-pressed', String(!isEqual));
        byId('installmentExplainText').textContent = isEqual
            ? C.EXPLAIN_COPY.INSTALLMENT_EQUAL
            : C.EXPLAIN_COPY.INSTALLMENT_DECREASING;

        const ym = parseYm(inp.startDate);
        byId('startMonthSelect').value = String(ym.month).padStart(2, '0');
        const yearSel = byId('startYearSelect');
        if (yearSel.querySelector('option[value="' + ym.year + '"]')) {
            yearSel.value = String(ym.year);
        }

        const isShorten = inp.overpaymentStrategy === C.OVERPAYMENT_STRATEGIES.SHORTEN_TERM;
        byId('strategyShortenBtn').classList.toggle('is-active', isShorten);
        byId('strategyShortenBtn').setAttribute('aria-pressed', String(isShorten));
        byId('strategyReduceBtn').classList.toggle('is-active', !isShorten);
        byId('strategyReduceBtn').setAttribute('aria-pressed', String(!isShorten));
        byId('strategyExplainText').textContent = isShorten
            ? C.EXPLAIN_COPY.STRATEGY_SHORTEN
            : C.EXPLAIN_COPY.STRATEGY_REDUCE;

        byId('monthlyOverpaymentInput').value = Math.round(inp.monthlyOverpayment);
        byId('monthlyOverpaymentSlider').value = M.clamp(inp.monthlyOverpayment, 0, C.CALC_LIMITS.SLIDER_MAX_OVERPAYMENT);

        byId('commissionInput').value = inp.commissionPct;
        byId('lifeInsModeSelect').value = inp.lifeInsMode;
        byId('lifeInsFixedInput').value = inp.lifeInsFixed;
        byId('lifeInsBalancePctInput').value = inp.lifeInsBalancePct;
        byId('lifeInsFixedWrap').classList.toggle('hidden', inp.lifeInsMode !== C.INSURANCE_MODES.FIXED);
        byId('lifeInsBalanceWrap').classList.toggle('hidden', inp.lifeInsMode !== C.INSURANCE_MODES.BALANCE_PCT);

        byId('homeInsModeSelect').value = inp.homeInsMode;
        byId('homeInsFixedInput').value = inp.homeInsFixed;
        byId('homeInsPropertyPctInput').value = inp.homeInsPropertyPct;
        byId('homeInsBalancePctInput').value = inp.homeInsBalancePct;
        byId('homeInsFixedWrap').classList.toggle('hidden', inp.homeInsMode !== C.INSURANCE_MODES.FIXED);
        byId('homeInsPropertyWrap').classList.toggle('hidden', inp.homeInsMode !== C.INSURANCE_MODES.PROPERTY_PCT);
        byId('homeInsBalanceWrap').classList.toggle('hidden', inp.homeInsMode !== C.INSURANCE_MODES.BALANCE_PCT);

        byId('hoaInput').value = inp.hoaMonthly;
        byId('rentInput').value = inp.rentMonthly;
        byId('inflationInput').value = inp.inflationPct;
        byId('inflationSlider').value = M.clamp(inp.inflationPct, C.CALC_LIMITS.MIN_INFLATION_PCT, C.CALC_LIMITS.SLIDER_MAX_INFLATION_PCT);
        byId('indexRentInflationCheck').checked = Boolean(inp.indexRentWithInflation);
        byId('rentInflationPctBadge').textContent = M.formatPercent(inp.inflationPct, 1);
        byId('netIncomeInput').value = inp.netIncomeMonthly > 0 ? Math.round(inp.netIncomeMonthly) : '';
        byId('marketTypeSelect').value = inp.marketType;
        byId('appraisalFeeInput').value = inp.appraisalFee;
        byId('agencyPctInput').value = inp.agencyPct;

        syncAllSliderFills();
        renderNbpBenchmarkButtons();
        renderLumpSumList();
    }

    // --- Lump sums UI ---

    function renderLumpSumList() {
        const container = byId('lumpSumList');
        if (!container) return;
        container.innerHTML = '';
        const currSymbol = (C.CURRENCIES[state.inputs.currency] || C.CURRENCIES.PLN).symbol;

        if (!state.inputs.lumpSums.length) {
            container.innerHTML = '<p class="empty-inline-note">Brak nadpłat jednorazowych. Dodaj np. premię roczną lub zwrot podatku.</p>';
            return;
        }

        for (let i = 0; i < state.inputs.lumpSums.length; i++) {
            const ls = state.inputs.lumpSums[i];
            const row = document.createElement('div');
            row.className = 'lump-row';
            row.innerHTML =
                '<div class="lump-field lump-field-month">' +
                    '<label class="micro-label" for="lumpMonth_' + ls.id + '">Miesiąc</label>' +
                    '<input id="lumpMonth_' + ls.id + '" type="number" min="1" max="420" step="1" value="' + ls.month + '" data-id="' + ls.id + '" data-field="month" class="input-compact tabular-nums">' +
                '</div>' +
                '<div class="lump-field lump-field-amount">' +
                    '<label class="micro-label" for="lumpAmt_' + ls.id + '">Kwota (' + escapeHtml(currSymbol) + ')</label>' +
                    '<input id="lumpAmt_' + ls.id + '" type="number" min="0" max="5000000" step="1000" value="' + ls.amount + '" data-id="' + ls.id + '" data-field="amount" class="input-compact tabular-nums">' +
                '</div>' +
                '<button type="button" class="icon-btn-danger" data-remove="' + ls.id + '" aria-label="Usuń nadpłatę">' +
                    '<svg aria-hidden="true" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">' +
                        '<path stroke-linecap="square" d="M6 18L18 6M6 6l12 12"/>' +
                    '</svg>' +
                '</button>';
            container.appendChild(row);
        }

        container.querySelectorAll('input').forEach(function bindLumpInput(el) {
            el.addEventListener('input', function onLumpInput(e) {
                const id = Number(e.target.dataset.id);
                const field = e.target.dataset.field;
                const item = state.inputs.lumpSums.find(function findItem(x) { return x.id === id; });
                if (item) {
                    item[field] = Math.max(0, parseFloat(e.target.value) || 0);
                    scheduleDebouncedCommit();
                }
            });
        });

        container.querySelectorAll('button[data-remove]').forEach(function bindRemove(btn) {
            btn.addEventListener('click', function onRemove(e) {
                const id = Number(e.currentTarget.dataset.remove);
                state.inputs.lumpSums = state.inputs.lumpSums.filter(function keep(x) { return x.id !== id; });
                renderLumpSumList();
                commitFullUpdate();
            });
        });
    }

    // --- Fast Render Path (Text-only DOM writes during slider drag) ---

    function renderLiveNumbersOnly(data, curr) {
        const dp = data.downPayment;
        const sim = data.actualSim;
        const base = data.baselineSim;
        const inp = state.inputs;
        const isDecreasing = inp.installmentType === C.INSTALLMENT_TYPES.DECREASING;
        const hasOverpay = inp.monthlyOverpayment > 0 || inp.lumpSums.some(function gt(x) { return x.amount > 0; });

        // Down payment & LTV stamp
        byId('dpMin10Amt').textContent = M.formatMoney(dp.min10Amount, curr, false);
        byId('dpOpt20Amt').textContent = M.formatMoney(dp.optimal20Amount, curr, false);
        byId('derivedPrincipalLabel').textContent = M.formatMoney(dp.loanAmount, curr, false);

        byId('applyDp10Btn').classList.toggle('is-selected', Math.abs(dp.downPaymentPct - C.POLISH_MORTGAGE_RULES.MIN_DOWN_PAYMENT_PCT) < 0.2);
        byId('applyDp20Btn').classList.toggle('is-selected', Math.abs(dp.downPaymentPct - C.POLISH_MORTGAGE_RULES.OPTIMAL_DOWN_PAYMENT_PCT) < 0.2);

        const ltvBadge = byId('ltvStatusBadge');
        const ltvText = byId('ltvGuidanceText');
        ltvBadge.classList.remove('stamp-optimal', 'stamp-warning', 'stamp-danger');

        if (dp.status === 'optimal') {
            ltvBadge.classList.add('stamp-optimal');
            ltvBadge.textContent = 'LTV ' + Math.round(dp.ltvPct) + '% • OPTYMALNY';
            ltvText.textContent = 'Masz co najmniej 20% wkładu własnego — to optymalny próg z dostępem do najlepszych ofert i bez dopłat za niski wkład.';
        } else if (dp.status === 'minimum') {
            ltvBadge.classList.add('stamp-warning');
            ltvBadge.textContent = 'LTV ' + Math.round(dp.ltvPct) + '% • MINIMUM';
            ltvText.textContent = 'Do optymalnych 20% brakuje ' + M.formatMoney(dp.gapToOptimal, curr, false) + '. Przy niższym wkładzie bank zwykle daje wyższą marżę albo dolicza ubezpieczenie niskiego wkładu.';
        } else {
            ltvBadge.classList.add('stamp-danger');
            ltvBadge.textContent = 'LTV ' + Math.round(dp.ltvPct) + '% • PONIŻEJ 10%';
            ltvText.textContent = 'Większość banków wymaga minimum 10% wkładu (' + M.formatMoney(dp.min10Amount, curr, false) + '). Bez wkładu kredyt jest możliwy tylko w programach z gwarancją państwową (BGK).';
        }

        // Inline rates & collapsed section summary badges (so no cost is ever "hidden")
        byId('monthlyRateLabel').textContent = M.formatPercent(data.monthlyRatePct, 3);
        byId('splitRateSumLabel').textContent = M.formatPercent(data.annualNominalPct, 2);
        updateNbpComparisonStamp(data.annualNominalPct);

        const bankExtras = data.firstMonthBankExtras;
        byId('extraCostsSummaryBadge').textContent = bankExtras > 0
            ? '+' + M.formatMoney(bankExtras, curr, false) + '/m'
            : '0 ' + (C.CURRENCIES[curr] || C.CURRENCIES.PLN).symbol;
        byId('startupSummaryBadge').textContent = '+' + M.formatMoney(data.startup.totalExtraStartup, curr, false);

        const isReduceWithOverpay = hasOverpay && inp.overpaymentStrategy === C.OVERPAYMENT_STRATEGIES.REDUCE_PAYMENT;
        const isShortenWithOverpay = hasOverpay && inp.overpaymentStrategy === C.OVERPAYMENT_STRATEGIES.SHORTEN_TERM;

        // Hero Ledger Cell 1: Compact Monthly Rate + Full Monthly Cost Strip
        byId('kpiMonthlyRateTitle').textContent = (isDecreasing || isReduceWithOverpay)
            ? '1. RATA MIESIĘCZNA (UMOWNA)'
            : 'RATA MIESIĘCZNA (UMOWNA)';
        byId('kpiMonthlyRate').textContent = M.formatMoney(base.firstContractualPayment, curr, true);

        const dstiBadge = byId('kpiDstiBadge');
        const budgetResultBox = byId('budgetResultBox');
        if (inp.netIncomeMonthly > 0) {
            const pctRate = Math.round((base.firstContractualPayment / inp.netIncomeMonthly) * 100);
            const pctObligatory = (data.firstMonthMonthlyHousingCost / inp.netIncomeMonthly) * 100;
            const pctOverpay = (Math.max(0, inp.monthlyOverpayment) / inp.netIncomeMonthly) * 100;
            const pctTotal = Math.round((data.firstMonthAllInOutlay / inp.netIncomeMonthly) * 100);
            const leftover = inp.netIncomeMonthly - data.firstMonthAllInOutlay;

            const badgeSuffix = pctTotal > pctRate ? ' · ' + pctTotal + '% ŁĄCZNIE' : '';
            dstiBadge.classList.remove('hidden', 'stamp-optimal', 'stamp-warning', 'stamp-danger');
            if (leftover < 0 || pctRate > C.POLISH_MORTGAGE_RULES.DSTI_CAUTION_MAX_PCT) {
                dstiBadge.classList.add('stamp-danger');
                dstiBadge.textContent = (leftover < 0 ? 'DEFICYT · ' : '') + pctRate + '% RATA' + badgeSuffix;
            } else if (pctRate > C.POLISH_MORTGAGE_RULES.DSTI_SAFE_MAX_PCT || pctTotal > 50) {
                dstiBadge.classList.add('stamp-warning');
                dstiBadge.textContent = pctRate + '% RATA' + badgeSuffix;
            } else {
                dstiBadge.classList.add('stamp-optimal');
                dstiBadge.textContent = pctRate + '% RATA' + badgeSuffix;
            }

            if (budgetResultBox) {
                budgetResultBox.classList.remove('hidden');
                const leftEl = byId('budgetLeftoverValue');
                const ratioEl = byId('budgetRatioSummary');
                const coreEl = byId('budgetGaugeCore');
                const overEl = byId('budgetGaugeOverpay');
                const legendEl = byId('budgetLegendLine');

                leftEl.textContent = leftover < 0
                    ? 'Brakuje ' + M.formatMoney(Math.abs(leftover), curr, false) + ' / mies.'
                    : M.formatMoney(leftover, curr, false) + ' / mies.';

                if (inp.monthlyOverpayment > 0) {
                    ratioEl.textContent =
                        'Rata ' + pctRate + '% · Łącznie z nadpłatą ' + pctTotal + '%';
                } else if (pctTotal > pctRate) {
                    ratioEl.textContent =
                        'Rata ' + pctRate + '% · Z opłatami ' + pctTotal + '%';
                } else {
                    ratioEl.textContent = 'Rata ' + pctRate + '% dochodu';
                }

                const severity = leftover < 0 || pctRate > C.POLISH_MORTGAGE_RULES.DSTI_CAUTION_MAX_PCT
                    ? 'is-danger'
                    : (pctRate > C.POLISH_MORTGAGE_RULES.DSTI_SAFE_MAX_PCT || pctTotal > 50 ? 'is-tight' : '');
                leftEl.classList.remove('is-tight', 'is-danger');
                coreEl.classList.remove('is-tight', 'is-danger');
                if (severity) {
                    leftEl.classList.add(severity);
                    coreEl.classList.add(severity);
                }

                const coreWidth = M.clamp(pctObligatory, 0, 100);
                const overWidth = M.clamp(pctOverpay, 0, Math.max(0, 100 - coreWidth));
                coreEl.style.width = coreWidth.toFixed(1) + '%';
                overEl.style.width = overWidth.toFixed(1) + '%';

                if (legendEl) {
                    if (inp.monthlyOverpayment > 0) {
                        legendEl.classList.remove('hidden');
                        legendEl.textContent =
                            '■ Obowiązkowe (rata + polisy' + (data.hoaMonthly > 0 ? ' + czynsz' : '') + '): ' +
                            Math.round(pctObligatory) + '%  |  ▤ Dobrowolna nadpłata: +' + Math.round(pctOverpay) + '%';
                    } else {
                        legendEl.classList.add('hidden');
                    }
                }
            }
        } else {
            dstiBadge.classList.add('hidden');
            if (budgetResultBox) budgetResultBox.classList.add('hidden');
        }

        // Declining-payment trajectory strip when "Stała nadpłata + niższa rata" or Raty malejące is active
        const trajEl = byId('kpiPaymentTrajectory');
        const showTrajectory = isReduceWithOverpay || isDecreasing;
        if (trajEl) {
            if (showTrajectory && sim.months >= 24) {
                const steps = [];
                if (sim.month60ContractualPayment > 0) {
                    steps.push({
                        label: 'Po 5 latach',
                        val: inp.monthlyOverpayment > 0 ? sim.month60TotalPayment : sim.month60ContractualPayment,
                        sub: inp.monthlyOverpayment > 0
                            ? 'rata ' + M.formatMoney(sim.month60ContractualPayment, curr, false)
                            : 'rata w banku'
                    });
                }
                if (sim.month120ContractualPayment > 0) {
                    steps.push({
                        label: 'Po 10 latach',
                        val: inp.monthlyOverpayment > 0 ? sim.month120TotalPayment : sim.month120ContractualPayment,
                        sub: inp.monthlyOverpayment > 0
                            ? 'rata ' + M.formatMoney(sim.month120ContractualPayment, curr, false)
                            : 'rata w banku'
                    });
                }
                steps.push({
                    label: 'Pod koniec',
                    val: inp.monthlyOverpayment > 0 ? sim.penultimateTotalPayment : sim.penultimateContractualPayment,
                    sub: inp.monthlyOverpayment > 0
                        ? 'rata ' + M.formatMoney(sim.penultimateContractualPayment, curr, false)
                        : 'ostatnia pełna'
                });

                trajEl.style.gridTemplateColumns = 'repeat(' + steps.length + ', minmax(0, 1fr))';
                trajEl.innerHTML = steps.map(function mapStep(st) {
                    return '<div class="trajectory-step">' +
                        '<span class="trajectory-step-label">' + escapeHtml(st.label) + '</span>' +
                        '<strong class="trajectory-step-val">' + M.formatMoney(st.val, curr, false) + '</strong>' +
                        '<span class="trajectory-step-sub">' + escapeHtml(st.sub) + '</span>' +
                    '</div>';
                }).join('');
                trajEl.classList.remove('hidden');
            } else {
                trajEl.classList.add('hidden');
            }
        }

        const extraMonthly = bankExtras + data.hoaMonthly;
        const fullBox = byId('kpiFullMonthlyBox');
        const fullLabel = byId('kpiFullMonthlyLabel');
        const allInNote = byId('kpiAllInMonthlyNote');
        if (extraMonthly > 0 || inp.monthlyOverpayment > 0) {
            fullBox.classList.remove('hidden');
            if (fullLabel) {
                fullLabel.textContent = (isReduceWithOverpay || isDecreasing)
                    ? 'PEŁNY KOSZT W 1. MIESIĄCU (POTEM SPADA)'
                    : (isShortenWithOverpay ? 'STAŁY PEŁNY KOSZT MIESIĘCZNY' : 'PEŁNY KOSZT MIESIĘCZNY');
            }
            byId('kpiFullMonthlyValue').textContent = M.formatMoney(data.firstMonthAllInOutlay, curr, false) + ' / mies.';

            const parts = ['rata ' + M.formatMoney(base.firstContractualPayment, curr, false)];
            if (inp.monthlyOverpayment > 0) parts.push('nadpłata ' + M.formatMoney(inp.monthlyOverpayment, curr, false));
            if (bankExtras > 0) parts.push('polisy ' + M.formatMoney(bankExtras, curr, false));
            if (data.hoaMonthly > 0) parts.push('czynsz ' + M.formatMoney(data.hoaMonthly, curr, false));
            byId('kpiFullMonthlyBreakdown').textContent = parts.join(' + ');

            allInNote.classList.add('hidden');
        } else {
            fullBox.classList.add('hidden');
            allInNote.classList.remove('hidden');
            allInNote.textContent = isDecreasing
                ? 'Rata malejąca — spada co miesiąc (szczegóły w Wykresie 02)'
                : 'Rata stała przy niezmiennej stopie procentowej';
        }

        // Dynamic Breakdown Chart hint reflecting chosen overpayment mode
        const breakdownHint = byId('breakdownHintText');
        if (breakdownHint) {
            if (isReduceWithOverpay) {
                breakdownHint.textContent = C.EXPLAIN_COPY.BREAKDOWN_REDUCE;
            } else if (isShortenWithOverpay) {
                breakdownHint.textContent = C.EXPLAIN_COPY.BREAKDOWN_SHORTEN;
            } else {
                breakdownHint.textContent = 'Na początku spłacasz głównie odsetki banku; z czasem (i dzięki nadpłatom) rośnie udział kapitału.';
            }
        }

        // Hero Ledger Cell 2: Time to Zero
        byId('kpiTimeToZero').textContent = M.formatDuration(sim.months);
        byId('kpiPayoffDate').textContent = 'Koniec spłaty (saldo 0 zł): ' + sim.payoffDateLabel;

        const savedBadge = byId('kpiSavedTimeBadge');
        if (data.savedMonths > 0) {
            savedBadge.classList.remove('hidden');
            savedBadge.textContent = 'SZYBCIEJ O ' + M.formatDuration(data.savedMonths).toUpperCase();
        } else if (isReduceWithOverpay) {
            savedBadge.classList.remove('hidden');
            savedBadge.textContent = 'OKRES BEZ ZMIAN · NIŻSZA RATA';
        } else {
            savedBadge.classList.add('hidden');
        }

        // Secondary Ledger Metrics
        const interestPct = sim.principal > 0 ? (sim.totalInterest / sim.principal) * 100 : 0;
        byId('kpiTotalInterest').textContent = M.formatMoney(sim.totalInterest, curr, false);
        byId('kpiInterestRatio').textContent = M.formatPercent(interestPct, 1) + ' kwoty kredytu';

        byId('kpiTotalCost').textContent = M.formatMoney(data.totalCreditCost, curr, false);

        byId('kpiSavedTotal').textContent = M.formatMoney(data.savedTotal, curr, false);
        byId('kpiSavedSub').textContent = data.savedTotal > 0
            ? 'Odsetki ' + M.formatMoney(data.savedInterest, curr, false) + (data.savedInsurances > 0 ? ' + polisy ' + M.formatMoney(data.savedInsurances, curr, false) : '')
            : 'Włącz nadpłatę w §03';

        if (inp.loanType === C.LOAN_TYPES.MORTGAGE) {
            byId('kpiFourthLabel').textContent = 'GOTÓWKA NA START';
            byId('kpiFourthValue').textContent = M.formatMoney(data.startup.totalCashNeeded, curr, false);
            byId('kpiFourthSub').textContent =
                'Wkład + opłaty ' + M.formatMoney(data.startup.totalExtraStartup, curr, false) + ' · Rozbicie ↗';
        } else {
            byId('kpiFourthLabel').textContent = 'PROWIZJA I POLISY';
            byId('kpiFourthValue').textContent = M.formatMoney(
                data.startup.commissionAmt + sim.totalBankInsurances,
                curr,
                false
            );
            byId('kpiFourthSub').textContent = 'Prowizja: ' + M.formatMoney(data.startup.commissionAmt, curr, false);
        }
    }

    // --- Deferred Meta Render ---

    function renderDeferredMeta(analysis, curr) {
        const rrsoText = M.formatPercent(analysis.rrsoPct, 2);
        byId('inlineRrsoLabel').textContent = rrsoText;
        byId('kpiRrsoLabel').textContent = 'RRSO ' + rrsoText;

        const lifeCalcEl = byId('lifeInsCalcLabel');
        if (lifeCalcEl) {
            lifeCalcEl.textContent = M.formatMoney(analysis.firstMonthLifeIns, curr, true) + ' / mies.';
        }
        const yearlyHome = analysis.firstMonthHomeIns * C.CALC_LIMITS.MONTHS_IN_YEAR;
        const homeFormatted = M.formatMoney(yearlyHome, curr, false) + ' / rok (' + M.formatMoney(analysis.firstMonthHomeIns, curr, true) + ' / mies.)';
        const homeCalcEl = byId('homeInsCalcLabel');
        if (homeCalcEl) homeCalcEl.textContent = homeFormatted;
        const homeBalEl = byId('homeInsBalanceCalcLabel');
        if (homeBalEl) homeBalEl.textContent = homeFormatted;

        const s = analysis.startup;
        const listEl = byId('startupBreakdownList');
        const totalEl = byId('startupTotalCash');
        if (listEl && totalEl) {
            const items = [
                { label: 'Wkład własny (' + Number(analysis.downPayment.downPaymentPct.toFixed(1)) + '%)', value: s.downPayment },
                { label: 'Podatek PCC', value: s.pccTax },
                { label: 'Maks. taksa notarialna (z VAT)', value: s.notaryFee },
                { label: 'Wpisy KW + PCC hipoteki (19 zł)', value: s.courtFees },
                { label: 'Operat szacunkowy (wycena)', value: s.appraisalFee },
                { label: 'Prowizja banku', value: s.commissionAmt }
            ];
            if (s.agencyFee > 0) {
                items.push({ label: 'Biuro nieruchomości', value: s.agencyFee });
            }
            listEl.innerHTML = items.map(function rowHtml(it) {
                return '<div class="breakdown-row"><span>' + escapeHtml(it.label) + '</span><strong class="tabular-nums">' + M.formatMoney(it.value, curr, false) + '</strong></div>';
            }).join('');
            totalEl.textContent = M.formatMoney(s.totalCashNeeded, curr, false);
        }
    }

    // --- Open Analytical Panels Renderer (All plots & tables visible at once) ---

    function renderAllAnalysisPanels(analysis, curr) {
        const totalYears = Math.ceil(analysis.actualSim.months / C.CALC_LIMITS.MONTHS_IN_YEAR);
        const maxWindowStart = Math.max(0, Math.floor((totalYears - 1) / 10) * 10);
        if (state.monthlyWindowStartYear > maxWindowStart) {
            state.monthlyWindowStartYear = 0;
        }

        const windowCtrl = byId('monthlyWindowWrap');
        const windowLabel = byId('monthlyWindowLabel');
        if (windowCtrl && windowLabel) {
            const showWindow = state.viewMode === C.VIEW_MODES.MONTHLY && totalYears > 10;
            windowCtrl.classList.toggle('hidden', !showWindow);
            if (showWindow) {
                const startY = state.monthlyWindowStartYear + 1;
                const endY = Math.min(totalYears, state.monthlyWindowStartYear + 10);
                windowLabel.textContent = 'Lata ' + startY + '–' + endY + ' / ' + totalYears;
                byId('monthlyPrevBtn').disabled = state.monthlyWindowStartYear <= 0;
                byId('monthlyNextBtn').disabled = state.monthlyWindowStartYear >= maxWindowStart;
            }
        }

        Charts.renderBalanceCurve(byId('balanceChart'), analysis, curr, state.theme);
        Charts.renderBreakdownChart(
            byId('breakdownChart'),
            analysis,
            state.viewMode,
            state.monthlyWindowStartYear,
            curr,
            state.theme
        );

        if (state.inputs.loanType === C.LOAN_TYPES.MORTGAGE && analysis.recast) {
            const recast = analysis.recast;
            const ix = recast.intersection;
            byId('rentBreakeven').textContent = !ix
                ? 'Nie spada poniżej najmu'
                : (ix.exactMonths === 0
                    ? 'Od startu (' + ix.dateLabel + ')'
                    : M.formatDuration(ix.exactMonths) + ' (' + ix.dateLabel + ')');
            byId('recast5y').textContent = M.formatMoney(recast.costAt5Years, curr, false);
            byId('monthlyOwnershipExtras').textContent = M.formatMoney(recast.monthlyOwnershipExtras, curr, false);
            Charts.renderRecastChart(byId('recastChart'), analysis, curr, state.theme);
        }

        if (analysis.inflation) {
            renderInflationPanel(analysis, curr);
        }

        renderStressTestTable(analysis, curr);
        renderScheduleTable(analysis, curr);
    }

    function renderInflationPanel(analysis, curr) {
        const infl = analysis.inflation;
        byId('rentInflationPctBadge').textContent = M.formatPercent(infl.inflationPct, 1);

        byId('inflRealTotalCost').textContent = M.formatMoney(infl.realTotalCreditCost, curr, false);
        const realExtraText = infl.realInterestAndFees < 0
            ? 'poniżej kapitału o ' + M.formatMoney(Math.abs(infl.realInterestAndFees), curr, false)
            : 'realny koszt ponad kapitał: ' + M.formatMoney(infl.realInterestAndFees, curr, false);
        byId('inflRealTotalSub').textContent =
            'Nominalnie: ' + M.formatMoney(infl.nominalTotalCreditCost, curr, false) + ' · ' + realExtraText;

        byId('inflCheckpointLabel').textContent = 'Realna wpłata po ' + M.pluralizePl(infl.checkpointYear, 'roku', 'latach', 'latach');
        byId('inflCheckpointValue').textContent = M.formatMoney(infl.checkpointReal, curr, false) + ' / mies.';
        byId('inflCheckpointSub').textContent = 'Nominalnie: ' + M.formatMoney(infl.checkpointNominal, curr, false) + ' / mies.';

        byId('inflFinalValue').textContent = M.formatMoney(infl.finalReal, curr, false) + ' / mies.';
        const dropText = infl.burdenDropPct > 0
            ? 'o ' + infl.burdenDropPct + '% lżejsza niż 1. wpłata'
            : 'taki sam ciężar jak na starcie';
        byId('inflFinalSub').textContent = 'Nominalnie: ' + M.formatMoney(infl.finalNominal, curr, false) + ' · ' + dropText;

        const noteEl = byId('inflationInsightNote');
        if (noteEl) {
            if (infl.inflationPct <= 0) {
                noteEl.textContent = 'Przy 0% inflacji pieniądz nie traci siły nabywczej — realny koszt kredytu jest dokładnie równy nominalnemu.';
            } else if (infl.realInterestAndFees < 0) {
                noteEl.textContent =
                    'Uwaga edukacyjna: przy inflacji (' + M.formatPercent(infl.inflationPct, 1) + ') wyższej niż realne RRSO (' + M.formatPercent(analysis.rrsoPct, 2) + ') suma spłat w dzisiejszych złotych wypada poniżej pożyczonej kwoty. W praktyce długotrwała wysoka inflacja skłania bank centralny do podwyżek stóp, więc rata zmienna (lub po okresie stałym) także wzrasta.';
            } else {
                noteEl.textContent =
                    'Nominalnie oddasz bankowi ' + M.formatMoney(infl.nominalTotalCreditCost, curr, false) +
                    ', ale w dzisiejszej sile nabywczej (przy inflacji ' + M.formatPercent(infl.inflationPct, 1) + '/rok) to ok. ' +
                    M.formatMoney(infl.realTotalCreditCost, curr, false) +
                    ' (realne RRSO ≈ ' + M.formatPercent(infl.realEffectiveRatePct, 2) + '). ' +
                    'Jeśli zarobki rosną w tempie inflacji, ostatnia rata będzie o ' + Math.max(0, infl.burdenDropPct) +
                    '% lżejsza dla budżetu niż pierwsza. Uwaga: model zakłada niezmienne oprocentowanie w całym okresie.';
            }
        }

        Charts.renderInflationChart(byId('inflationChart'), analysis, curr, state.theme);
    }

    function renderStressTestTable(analysis, curr) {
        const tbody = byId('stressTestBody');
        if (!tbody || !analysis.stressTest) return;
        const income = state.inputs.netIncomeMonthly || 0;
        const frag = document.createDocumentFragment();

        for (let i = 0; i < analysis.stressTest.length; i++) {
            const row = analysis.stressTest[i];
            const tr = document.createElement('tr');
            if (row.highlight) tr.className = 'row-highlight';
            const diffPrefix = row.paymentDiff > 0 ? '+' : '';
            const diffClass = row.paymentDiff > 0 ? 'text-danger' : (row.paymentDiff < 0 ? 'text-success' : 'text-muted');

            let incomeBadgeHtml = '';
            if (income > 0) {
                const pctRate = Math.round((row.firstBasePayment / income) * 100);
                const stressTotalOutflow =
                    row.firstBasePayment +
                    analysis.firstMonthBankExtras +
                    analysis.hoaMonthly +
                    Math.max(0, state.inputs.monthlyOverpayment || 0);
                const pctTotal = Math.round((stressTotalOutflow / income) * 100);
                const cls = pctRate > C.POLISH_MORTGAGE_RULES.DSTI_CAUTION_MAX_PCT || pctTotal > 100
                    ? 'text-danger'
                    : (pctRate > C.POLISH_MORTGAGE_RULES.DSTI_SAFE_MAX_PCT ? 'text-muted' : 'text-success');
                incomeBadgeHtml = '<div class="cell-sub ' + cls + '">' +
                    pctRate + '% rata' + (pctTotal > pctRate ? ' · ' + pctTotal + '% łącznie' : '') +
                '</div>';
            }

            tr.innerHTML =
                '<td class="cell-strong">' + escapeHtml(row.label) + '</td>' +
                '<td class="mono">' + M.formatPercent(row.rate, 2) + '</td>' +
                '<td class="text-right cell-strong mono">' + M.formatMoney(row.firstBasePayment, curr, false) + incomeBadgeHtml + '</td>' +
                '<td class="text-right mono ' + diffClass + '">' + (row.highlight ? 'BAZA' : diffPrefix + M.formatMoney(row.paymentDiff, curr, false)) + '</td>' +
                '<td class="mono">' + M.formatDuration(row.months) + '</td>' +
                '<td class="text-right mono">' + M.formatMoney(row.totalInterest, curr, false) + '</td>';
            frag.appendChild(tr);
        }
        tbody.innerHTML = '';
        tbody.appendChild(frag);
    }

    function renderScheduleTable(analysis, curr) {
        const tbody = byId('scheduleBody');
        if (!tbody) return;
        const rows = analysis.actualSim.rows;

        if (!rows.length) {
            tbody.innerHTML = '<tr><td colspan="7" class="empty-table-cell">Brak harmonogramu dla podanych parametrów.</td></tr>';
            return;
        }

        let items;
        if (state.viewMode === C.VIEW_MODES.YEARLY) {
            const byYear = {};
            for (let i = 0; i < rows.length; i++) {
                const r = rows[i];
                if (!byYear[r.year]) {
                    byYear[r.year] = { label: 'Rok ' + r.year, payment: 0, principal: 0, overpayment: 0, interest: 0, balance: r.balance };
                }
                byYear[r.year].payment += r.payment;
                byYear[r.year].principal += r.regularPrincipal;
                byYear[r.year].overpayment += r.overpayment;
                byYear[r.year].interest += r.interest;
                byYear[r.year].balance = r.balance;
            }
            items = Object.values(byYear);
        } else {
            items = rows.map(function mapRow(r) {
                return {
                    label: r.month + '. ' + r.dateLabel,
                    payment: r.payment,
                    principal: r.regularPrincipal,
                    overpayment: r.overpayment,
                    interest: r.interest,
                    balance: r.balance
                };
            });
        }

        const frag = document.createDocumentFragment();
        for (let i = 0; i < items.length; i++) {
            const item = items[i];
            const totalCap = item.principal + item.overpayment;
            const denom = totalCap + item.interest || 1;
            const capPct = Math.round((totalCap / denom) * 100);
            const intPct = 100 - capPct;
            const tr = document.createElement('tr');
            tr.innerHTML =
                '<td class="cell-strong whitespace-nowrap mono">' + escapeHtml(item.label) + '</td>' +
                '<td class="text-right whitespace-nowrap mono">' + M.formatMoney(item.payment, curr, false) + '</td>' +
                '<td class="text-right whitespace-nowrap mono">' + M.formatMoney(item.principal, curr, false) + '</td>' +
                '<td class="text-right whitespace-nowrap mono text-success">' + (item.overpayment > 0 ? '+' + M.formatMoney(item.overpayment, curr, false) : '—') + '</td>' +
                '<td class="text-right whitespace-nowrap mono text-danger">' + M.formatMoney(item.interest, curr, false) + '</td>' +
                '<td>' +
                    '<div class="ratio-bar" title="Kapitał: ' + capPct + '% | Odsetki: ' + intPct + '%">' +
                        '<div class="ratio-bar-cap" style="width:' + capPct + '%"></div>' +
                        '<div class="ratio-bar-int" style="width:' + intPct + '%"></div>' +
                    '</div>' +
                '</td>' +
                '<td class="text-right cell-strong whitespace-nowrap mono">' + M.formatMoney(item.balance, curr, false) + '</td>';
            frag.appendChild(tr);
        }
        tbody.innerHTML = '';
        tbody.appendChild(frag);
    }

    // --- Scenario Comparator ---

    function evaluateSavedScenarios() {
        return state.scenarios.map(function evalItem(sc) {
            return {
                id: sc.id,
                name: sc.name,
                tag: sc.tag || 'Scenariusz',
                notes: sc.notes || '',
                inputs: sc.inputs,
                analysis: M.runFullAnalysis(sc.inputs, { includeStress: false, includeRecast: false, includeInflation: false })
            };
        });
    }

    function renderComparator() {
        const curr = state.inputs.currency;
        const countBadge = byId('navCompareBadge');
        const sectionBadge = byId('compareCountBadge');
        const hintEl = byId('savedCountHint');
        const emptyEl = byId('comparatorEmptyState');
        const contentEl = byId('comparatorContent');
        const tbody = byId('comparatorBody');
        const summaryCardsEl = byId('comparatorWinners');

        const count = state.scenarios.length;
        if (countBadge) {
            countBadge.textContent = String(count);
            countBadge.classList.toggle('hidden', count === 0);
        }
        if (sectionBadge) sectionBadge.textContent = count + ' / ' + C.MAX_SAVED_SCENARIOS;
        if (hintEl) {
            if (count > 0) {
                hintEl.classList.remove('hidden');
                hintEl.classList.add('has-saved');
                hintEl.innerHTML =
                    'Zapisano <strong>' + M.pluralizePl(count, 'ofertę', 'oferty', 'ofert') + '</strong> w pamięci przeglądarki · ' +
                    '<a href="#porownywarka">Przejdź do porównywarki ↓</a>';
            } else {
                hintEl.classList.add('hidden');
                hintEl.classList.remove('has-saved');
                hintEl.textContent = '';
            }
        }

        if (count === 0) {
            emptyEl.classList.remove('hidden');
            contentEl.classList.add('hidden');
            Charts.renderComparatorChart(byId('comparatorChart'), [], curr, state.theme);
            return;
        }

        emptyEl.classList.add('hidden');
        contentEl.classList.remove('hidden');

        const evaluated = evaluateSavedScenarios();
        let bestMonthly = evaluated[0];
        let bestTime = evaluated[0];
        let bestTotalCost = evaluated[0];

        for (let i = 1; i < evaluated.length; i++) {
            const item = evaluated[i];
            if (item.analysis.baselineSim.firstContractualPayment < bestMonthly.analysis.baselineSim.firstContractualPayment) {
                bestMonthly = item;
            }
            if (item.analysis.actualSim.months < bestTime.analysis.actualSim.months) {
                bestTime = item;
            }
            if (item.analysis.totalCreditCost < bestTotalCost.analysis.totalCreditCost) {
                bestTotalCost = item;
            }
        }

        summaryCardsEl.innerHTML =
            '<div class="winner-cell">' +
                '<span class="winner-kicker">01 / NAJNIŻSZA RATA BAZOWA</span>' +
                '<strong class="winner-value tabular-nums">' + M.formatMoney(bestMonthly.analysis.baselineSim.firstContractualPayment, curr, false) + ' / mies.</strong>' +
                '<span class="winner-name">' + escapeHtml(bestMonthly.name) + '</span>' +
            '</div>' +
            '<div class="winner-cell">' +
                '<span class="winner-kicker">02 / NAJSZYBSZA SPŁATA DO ZERA</span>' +
                '<strong class="winner-value tabular-nums">' + M.formatDuration(bestTime.analysis.actualSim.months) + '</strong>' +
                '<span class="winner-name">' + escapeHtml(bestTime.name) + '</span>' +
            '</div>' +
            '<div class="winner-cell winner-cell-best">' +
                '<span class="winner-kicker">03 / NAJNIŻSZY KOSZT CAŁKOWITY</span>' +
                '<strong class="winner-value tabular-nums">' + M.formatMoney(bestTotalCost.analysis.totalCreditCost, curr, false) + '</strong>' +
                '<span class="winner-name">' + escapeHtml(bestTotalCost.name) + '</span>' +
            '</div>';

        const frag = document.createDocumentFragment();
        for (let i = 0; i < evaluated.length; i++) {
            const item = evaluated[i];
            const a = item.analysis;
            const sCurr = item.inputs.currency || curr;
            const costDelta = a.totalCreditCost - bestTotalCost.analysis.totalCreditCost;
            const rateDelta = a.baselineSim.firstContractualPayment - bestMonthly.analysis.baselineSim.firstContractualPayment;
            const isCheapest = item.id === bestTotalCost.id;
            const isLowestRate = item.id === bestMonthly.id;
            const isFastest = item.id === bestTime.id;
            const isMortgage = item.inputs.loanType === C.LOAN_TYPES.MORTGAGE;

            const rateSubParts = [];
            if (evaluated.length > 1 && !isLowestRate && rateDelta > 1) {
                rateSubParts.push('<span class="text-danger">+' + M.formatMoney(rateDelta, sCurr, false) + '/m</span>');
            }
            if (item.inputs.monthlyOverpayment > 0) {
                rateSubParts.push('+' + M.formatMoney(item.inputs.monthlyOverpayment, sCurr, false) + ' nadpł.');
            }
            if (a.firstMonthAllInOutlay > a.baselineSim.firstContractualPayment + 1) {
                rateSubParts.push('Łącznie: ' + M.formatMoney(a.firstMonthAllInOutlay, sCurr, false));
            }
            const rateSubHtml = rateSubParts.length
                ? '<div class="cell-sub">' + rateSubParts.join(' · ') + '</div>'
                : '<div class="cell-sub">Bez dodatkowych opłat</div>';

            const tr = document.createElement('tr');
            if (isCheapest && evaluated.length > 1) tr.className = 'row-best';
            tr.innerHTML =
                '<td>' +
                    '<div class="scenario-title-cell">' +
                        '<span class="scenario-tag">' + escapeHtml(item.tag) + '</span>' +
                        '<strong>' + escapeHtml(item.name) + '</strong>' +
                        (item.notes ? '<span class="scenario-note">' + escapeHtml(item.notes) + '</span>' : '') +
                    '</div>' +
                '</td>' +
                '<td class="text-right whitespace-nowrap mono">' +
                    '<div>' + M.formatMoney(a.actualSim.principal, sCurr, false) + '</div>' +
                    '<div class="cell-sub">' +
                        (isMortgage
                            ? 'Wkład ' + Math.round(item.inputs.downPaymentPct) + '% • Start ' + M.formatMoney(a.startup.totalCashNeeded, sCurr, false)
                            : 'Kredyt gotówkowy / inny') +
                    '</div>' +
                '</td>' +
                '<td class="text-right whitespace-nowrap mono">' +
                    '<div>' + M.formatPercent(a.annualNominalPct, 2) + '</div>' +
                    '<div class="cell-sub">RRSO ' + M.formatPercent(a.rrsoPct, 2) + '</div>' +
                '</td>' +
                '<td class="text-right whitespace-nowrap mono">' +
                    '<div class="cell-strong">' + M.formatMoney(a.baselineSim.firstContractualPayment, sCurr, false) +
                        (isLowestRate && evaluated.length > 1 ? ' <span class="stamp stamp-optimal">MIN</span>' : '') +
                    '</div>' +
                    rateSubHtml +
                '</td>' +
                '<td class="whitespace-nowrap mono">' +
                    '<div class="cell-strong">' + M.formatDuration(a.actualSim.months) +
                        (isFastest && evaluated.length > 1 ? ' <span class="stamp stamp-optimal">TOP</span>' : '') +
                    '</div>' +
                    '<div class="cell-sub">Koniec: ' + escapeHtml(a.actualSim.payoffDateLabel) + '</div>' +
                '</td>' +
                '<td class="text-right whitespace-nowrap mono">' +
                    '<div class="cell-strong">' + M.formatMoney(a.totalCreditCost, sCurr, false) + '</div>' +
                    '<div class="cell-sub ' + (isCheapest ? 'text-success' : 'text-danger') + '">' +
                        (isCheapest
                            ? 'NAJKORZYSTNIEJSZA'
                            : '+' + M.formatMoney(costDelta, sCurr, false) + ' drożej') +
                    '</div>' +
                '</td>' +
                '<td class="text-right whitespace-nowrap">' +
                    '<div class="row-actions">' +
                        '<button type="button" class="btn-ghost-xs" data-load-scenario="' + escapeHtml(item.id) + '">Wczytaj</button>' +
                        '<button type="button" class="btn-ghost-xs" data-dup-scenario="' + escapeHtml(item.id) + '">Kopiuj</button>' +
                        '<button type="button" class="btn-danger-xs" data-del-scenario="' + escapeHtml(item.id) + '" aria-label="Usuń scenariusz">Usuń</button>' +
                    '</div>' +
                '</td>';
            frag.appendChild(tr);
        }

        tbody.innerHTML = '';
        tbody.appendChild(frag);

        tbody.querySelectorAll('[data-load-scenario]').forEach(function bindLoad(btn) {
            btn.addEventListener('click', function onLoad(e) {
                const id = e.currentTarget.getAttribute('data-load-scenario');
                const found = state.scenarios.find(function match(x) { return x.id === id; });
                if (!found) return;
                state.inputs = Object.assign(cloneDefaultInputs(), found.inputs, {
                    lumpSums: (found.inputs.lumpSums || []).map(function copy(x) { return Object.assign({}, x); })
                });
                syncControlsFromState();
                commitFullUpdate();
                showToast('Wczytano scenariusz: ' + found.name);
                byId('kalkulator').scrollIntoView({ behavior: 'smooth', block: 'start' });
            });
        });

        tbody.querySelectorAll('[data-dup-scenario]').forEach(function bindDup(btn) {
            btn.addEventListener('click', function onDup(e) {
                if (state.scenarios.length >= C.MAX_SAVED_SCENARIOS) {
                    showToast('Limit ' + C.MAX_SAVED_SCENARIOS + ' scenariuszy osiągnięty.');
                    return;
                }
                const id = e.currentTarget.getAttribute('data-dup-scenario');
                const found = state.scenarios.find(function match(x) { return x.id === id; });
                if (!found) return;
                state.scenarios.push({
                    id: 'sc_' + Date.now() + '_' + Math.floor(Math.random() * 1000),
                    name: found.name + ' (kopia)',
                    tag: found.tag,
                    notes: found.notes,
                    inputs: JSON.parse(JSON.stringify(found.inputs))
                });
                S.saveScenarios(state.scenarios);
                renderComparator();
                showToast('Zduplikowano scenariusz.');
            });
        });

        tbody.querySelectorAll('[data-del-scenario]').forEach(function bindDel(btn) {
            btn.addEventListener('click', function onDel(e) {
                const id = e.currentTarget.getAttribute('data-del-scenario');
                state.scenarios = state.scenarios.filter(function keep(x) { return x.id !== id; });
                S.saveScenarios(state.scenarios);
                renderComparator();
                showToast('Usunięto scenariusz.');
            });
        });

        Charts.renderComparatorChart(byId('comparatorChart'), evaluated, curr, state.theme);
    }

    function saveCurrentToComparator() {
        if (state.scenarios.length >= C.MAX_SAVED_SCENARIOS) {
            showToast('Możesz porównywać maks. ' + C.MAX_SAVED_SCENARIOS + ' scenariuszy naraz.');
            return;
        }
        const nameInput = byId('scenarioNameInput');
        const tagSelect = byId('scenarioTagSelect');
        const rawName = (nameInput.value || '').trim();
        const isMortgage = state.inputs.loanType === C.LOAN_TYPES.MORTGAGE;
        const autoName = isMortgage
            ? 'Kredyt ' + Math.round(state.inputs.principal / 1000) + ' tys. (' + M.formatPercent(M.resolveAnnualNominalRate(state.inputs), 2) + ', ' + Math.round(state.inputs.downPaymentPct) + '% wkładu)'
            : 'Pożyczka ' + Math.round(state.inputs.principal / 1000) + ' tys. (' + M.formatPercent(M.resolveAnnualNominalRate(state.inputs), 2) + ')';

        const isReduceStrategy = state.inputs.overpaymentStrategy === C.OVERPAYMENT_STRATEGIES.REDUCE_PAYMENT;
        const overpayNote = state.inputs.monthlyOverpayment > 0
            ? (isReduceStrategy
                ? 'Stała nadpłata +' + M.formatMoney(state.inputs.monthlyOverpayment, state.inputs.currency, false) + ' (malejąca wpłata)'
                : 'Stała łączna wpłata (+' + M.formatMoney(state.inputs.monthlyOverpayment, state.inputs.currency, false) + '/m)')
            : (state.inputs.installmentType === C.INSTALLMENT_TYPES.DECREASING ? 'Raty malejące' : 'Raty równe');

        const scenario = {
            id: 'sc_' + Date.now(),
            name: rawName || autoName,
            tag: tagSelect ? tagSelect.value : 'Oferta banku',
            notes: overpayNote,
            inputs: JSON.parse(JSON.stringify(state.inputs))
        };

        state.scenarios.push(scenario);
        S.saveScenarios(state.scenarios);
        nameInput.value = '';
        renderComparator();
        trackUiEvent('save_scenario', {
            loan_type: state.inputs.loanType,
            category: scenario.tag
        });
        showToast('Dodano "' + scenario.name + '" do porównywarki.');
    }

    // --- Scale mode (Yearly / Monthly) ---

    function setViewMode(mode) {
        state.viewMode = mode;
        document.querySelectorAll('[data-view-mode]').forEach(function syncBtn(btn) {
            const match = btn.getAttribute('data-view-mode') === mode;
            btn.classList.toggle('is-active', match);
            btn.setAttribute('aria-pressed', String(match));
        });
        if (state.lastFullAnalysis) {
            renderAllAnalysisPanels(state.lastFullAnalysis, state.inputs.currency);
        }
    }

    // --- AdSense & Consent initialization ---

    function initAdSlots() {
        const slots = document.querySelectorAll('[data-ad-slot-key]');
        if (!slots.length) return;

        if (!C.ADS_CONFIG.enabled) {
            if (!C.ADS_CONFIG.showPlaceholders) {
                slots.forEach(function hideAd(el) { el.classList.add('hidden'); });
            } else {
                slots.forEach(function showPlaceholder(el) { el.classList.remove('hidden'); });
            }
            return;
        }

        const script = document.createElement('script');
        script.async = true;
        script.src = 'https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=' + encodeURIComponent(C.ADS_CONFIG.clientId);
        script.crossOrigin = 'anonymous';
        document.head.appendChild(script);

        slots.forEach(function mountAd(container) {
            const slotKey = container.getAttribute('data-ad-slot-key');
            const slotId = C.ADS_CONFIG.slots[slotKey];
            if (!slotId) return;

            const isSideRail = slotKey === 'sideLeft' || slotKey === 'sideRight';
            container.classList.remove('hidden');
            container.classList.add('ad-slot-live');
            container.innerHTML =
                '<span class="ad-label">REKLAMA</span>' +
                '<ins class="adsbygoogle" ' +
                (isSideRail
                    ? 'style="display:inline-block;width:160px;height:600px" data-ad-format="vertical" '
                    : 'style="display:block" data-ad-format="auto" data-full-width-responsive="true" ') +
                'data-ad-client="' + escapeHtml(C.ADS_CONFIG.clientId) + '" ' +
                'data-ad-slot="' + escapeHtml(slotId) + '"></ins>';
            try {
                (global.adsbygoogle = global.adsbygoogle || []).push({});
            } catch (_err) {
                // AdSense initializes asynchronously
            }
        });
    }

    // --- Event bindings ---

    function bindSlider(sliderId, applyValueFn) {
        const slider = byId(sliderId);
        if (!slider) return;
        slider.addEventListener('input', function onSlideInput(e) {
            updateSliderFill(slider);
            applyValueFn(parseFloat(e.target.value) || 0);
            scheduleFastSliderPreview();
        });
        slider.addEventListener('change', function onSlideRelease() {
            commitFullUpdate();
        });
    }

    function bindEvents() {
        byId('themeToggleBtn').addEventListener('click', function onThemeToggle() {
            applyTheme(state.theme === 'dark' ? 'light' : 'dark');
            if (state.lastFullAnalysis) {
                renderAllAnalysisPanels(state.lastFullAnalysis, state.inputs.currency);
            }
            renderComparator();
        });

        byId('currencySelect').addEventListener('change', function onCurrChange(e) {
            state.inputs.currency = e.target.value;
            renderNbpBenchmarkButtons();
            renderLumpSumList();
            commitFullUpdate();
            renderComparator();
        });

        // Print / Save as PDF (ensures full state committed, hides empty sections & uses light-ink charts)
        let printPrepared = false;

        function preparePrintReport() {
            if (printPrepared) return;
            printPrepared = true;
            commitFullUpdate();

            const compSection = byId('porownywarka');
            if (compSection) {
                compSection.classList.toggle('is-empty-print', state.scenarios.length === 0);
            }
            const budgetPanel = document.querySelector('.budget-panel');
            if (budgetPanel) {
                budgetPanel.classList.toggle('is-empty-print', !(state.inputs.netIncomeMonthly > 0));
            }

            const stamp = byId('printMetaStamp');
            if (stamp) {
                const now = new Date();
                const dateStr = now.toLocaleDateString('pl-PL', { year: 'numeric', month: 'long', day: 'numeric' });
                stamp.textContent = 'RATAZERO · RAPORT KREDYTOWY · WYGENEROWANO: ' + dateStr.toUpperCase();
            }
            if (state.theme === 'dark' && state.lastFullAnalysis) {
                const prevTheme = state.theme;
                state.theme = 'light';
                renderAllAnalysisPanels(state.lastFullAnalysis, state.inputs.currency);
                renderComparator();
                state.theme = prevTheme;
            }
            Charts.prepareForPrint();
        }

        function restoreAfterPrint() {
            printPrepared = false;
            const compSection = byId('porownywarka');
            if (compSection) compSection.classList.remove('is-empty-print');
            const budgetPanel = document.querySelector('.budget-panel');
            if (budgetPanel) budgetPanel.classList.remove('is-empty-print');

            Charts.restoreAfterPrint();
            if (state.theme === 'dark' && state.lastFullAnalysis) {
                renderAllAnalysisPanels(state.lastFullAnalysis, state.inputs.currency);
                renderComparator();
            }
        }

        global.addEventListener('beforeprint', preparePrintReport);
        global.addEventListener('afterprint', restoreAfterPrint);

        byId('printPdfBtn').addEventListener('click', function onPrintPdf() {
            preparePrintReport();
            trackUiEvent('print_pdf', {
                loan_type: state.inputs.loanType,
                scenarios_count: state.scenarios.length
            });
            global.print();
        });

        byId('resetDefaultsBtn').addEventListener('click', function onReset() {
            state.inputs = cloneDefaultInputs();
            syncControlsFromState();
            commitFullUpdate();
            showToast('Przywrócono domyślne parametry.');
        });

        // Loan Type switcher
        byId('loanTypeMortgageBtn').addEventListener('click', function onMortgage() {
            state.inputs.loanType = C.LOAN_TYPES.MORTGAGE;
            const dp = M.calcDownPaymentBreakdown(state.inputs.propertyValue, state.inputs.downPaymentPct);
            state.inputs.principal = dp.loanAmount;
            syncControlsFromState();
            commitFullUpdate();
            trackUiEvent('switch_loan_type', { loan_type: C.LOAN_TYPES.MORTGAGE });
        });

        byId('loanTypeOtherBtn').addEventListener('click', function onOther() {
            state.inputs.loanType = C.LOAN_TYPES.OTHER;
            if (state.inputs.principal > 250000) {
                Object.assign(state.inputs, C.DEFAULT_OTHER_LOAN_PRESET, { lumpSums: [] });
            }
            syncControlsFromState();
            commitFullUpdate();
            trackUiEvent('switch_loan_type', { loan_type: C.LOAN_TYPES.OTHER });
        });

        // Clickable "Gotówka na start" card jumps to §05 breakdown
        byId('kpiFourthCard').addEventListener('click', function onOpenStartup() {
            if (state.inputs.loanType !== C.LOAN_TYPES.MORTGAGE) return;
            const details = byId('startupCostsDetails');
            if (details) {
                details.open = true;
                details.scrollIntoView({ behavior: 'smooth', block: 'center' });
            }
        });

        // Property Value
        function applyPropertyValue(val, fromSlider) {
            const prop = M.clamp(val, C.CALC_LIMITS.MIN_PROPERTY_VALUE, C.CALC_LIMITS.MAX_PROPERTY_VALUE);
            state.inputs.propertyValue = prop;
            const dp = M.calcDownPaymentBreakdown(prop, state.inputs.downPaymentPct);
            state.inputs.principal = dp.loanAmount;
            if (fromSlider) {
                byId('propertyValueInput').value = Math.round(prop);
            } else {
                byId('propertyValueSlider').value = M.clamp(prop, 150000, 2500000);
                updateSliderFill(byId('propertyValueSlider'));
            }
            byId('downPaymentAmtInput').value = dp.downPaymentAmount;
            byId('principalInput').value = dp.loanAmount;
            byId('principalSlider').value = M.clamp(dp.loanAmount, 10000, 2000000);
            updateSliderFill(byId('principalSlider'));
        }
        bindSlider('propertyValueSlider', function onPvSld(v) { applyPropertyValue(v, true); });
        byId('propertyValueInput').addEventListener('input', function onPvInp(e) {
            applyPropertyValue(parseFloat(e.target.value) || 0, false);
            scheduleDebouncedCommit();
        });

        // Down Payment % & Amount
        function applyDownPaymentPct(pct, fromSlider) {
            const clamped = M.clamp(pct, C.CALC_LIMITS.MIN_DOWN_PAYMENT_PCT, C.CALC_LIMITS.MAX_DOWN_PAYMENT_PCT);
            state.inputs.downPaymentPct = clamped;
            const dp = M.calcDownPaymentBreakdown(state.inputs.propertyValue, clamped);
            state.inputs.principal = dp.loanAmount;
            if (fromSlider) {
                byId('downPaymentPctInput').value = Number(clamped.toFixed(1));
            } else {
                byId('downPaymentSlider').value = M.clamp(clamped, 0, 60);
                updateSliderFill(byId('downPaymentSlider'));
            }
            byId('downPaymentAmtInput').value = dp.downPaymentAmount;
            byId('principalInput').value = dp.loanAmount;
            byId('principalSlider').value = M.clamp(dp.loanAmount, 10000, 2000000);
            updateSliderFill(byId('principalSlider'));
        }
        bindSlider('downPaymentSlider', function onDpSld(v) { applyDownPaymentPct(v, true); });
        byId('downPaymentPctInput').addEventListener('input', function onDpPct(e) {
            applyDownPaymentPct(parseFloat(e.target.value) || 0, false);
            scheduleDebouncedCommit();
        });
        byId('downPaymentAmtInput').addEventListener('input', function onDpAmt(e) {
            const prop = Math.max(1, state.inputs.propertyValue);
            const maxAmt = prop * (C.CALC_LIMITS.MAX_DOWN_PAYMENT_PCT / 100);
            const amt = M.clamp(parseFloat(e.target.value) || 0, 0, maxAmt);
            const pct = (amt / prop) * 100;
            state.inputs.downPaymentPct = pct;
            state.inputs.principal = Math.max(0, Math.round(prop - amt));
            byId('downPaymentPctInput').value = Number(pct.toFixed(1));
            byId('downPaymentSlider').value = M.clamp(pct, 0, 60);
            updateSliderFill(byId('downPaymentSlider'));
            byId('principalInput').value = Math.round(state.inputs.principal);
            byId('principalSlider').value = M.clamp(state.inputs.principal, 10000, 2000000);
            updateSliderFill(byId('principalSlider'));
            scheduleDebouncedCommit();
        });

        byId('applyDp10Btn').addEventListener('click', function onApply10() {
            applyDownPaymentPct(C.POLISH_MORTGAGE_RULES.MIN_DOWN_PAYMENT_PCT, false);
            byId('downPaymentPctInput').value = C.POLISH_MORTGAGE_RULES.MIN_DOWN_PAYMENT_PCT;
            commitFullUpdate();
        });
        byId('applyDp20Btn').addEventListener('click', function onApply20() {
            applyDownPaymentPct(C.POLISH_MORTGAGE_RULES.OPTIMAL_DOWN_PAYMENT_PCT, false);
            byId('downPaymentPctInput').value = C.POLISH_MORTGAGE_RULES.OPTIMAL_DOWN_PAYMENT_PCT;
            commitFullUpdate();
        });

        // Principal (visible in "Gotówkowy / inny" mode)
        function applyPrincipal(val, fromSlider) {
            const principal = M.clamp(val, C.CALC_LIMITS.MIN_PRINCIPAL, C.CALC_LIMITS.MAX_PRINCIPAL);
            state.inputs.principal = principal;
            if (fromSlider) {
                byId('principalInput').value = Math.round(principal);
            } else {
                byId('principalSlider').value = M.clamp(principal, 10000, 2000000);
                updateSliderFill(byId('principalSlider'));
            }
        }
        bindSlider('principalSlider', function onPrSld(v) { applyPrincipal(v, true); });
        byId('principalInput').addEventListener('input', function onPrInp(e) {
            applyPrincipal(parseFloat(e.target.value) || 0, false);
            scheduleDebouncedCommit();
        });

        // Rate mode & values
        byId('rateModeSimpleBtn').addEventListener('click', function onRateSimple() {
            state.inputs.nominalRate = Number(M.resolveAnnualNominalRate(state.inputs).toFixed(2));
            state.inputs.rateMode = C.RATE_MODES.SIMPLE;
            syncControlsFromState();
            commitFullUpdate();
        });
        byId('rateModeSplitBtn').addEventListener('click', function onRateSplit() {
            state.inputs.rateMode = C.RATE_MODES.SPLIT;
            state.inputs.bankMargin = Math.max(0, Number((state.inputs.nominalRate - state.inputs.referenceRate).toFixed(2)));
            syncControlsFromState();
            commitFullUpdate();
        });

        function applyNominalRate(val, fromSlider) {
            state.inputs.nominalRate = M.clamp(val, C.CALC_LIMITS.MIN_RATE_PCT, C.CALC_LIMITS.MAX_RATE_PCT);
            if (fromSlider) {
                byId('nominalRateInput').value = state.inputs.nominalRate;
            } else {
                byId('nominalRateSlider').value = M.clamp(state.inputs.nominalRate, 1, 16);
                updateSliderFill(byId('nominalRateSlider'));
            }
        }
        bindSlider('nominalRateSlider', function onNrSld(v) { applyNominalRate(v, true); });
        byId('nominalRateInput').addEventListener('input', function onNrInp(e) {
            applyNominalRate(parseFloat(e.target.value) || 0, false);
            scheduleDebouncedCommit();
        });

        byId('referenceRateInput').addEventListener('input', function onRefRate(e) {
            state.inputs.referenceRate = M.clamp(parseFloat(e.target.value) || 0, 0, 20);
            scheduleDebouncedCommit();
        });
        byId('bankMarginInput').addEventListener('input', function onMargin(e) {
            state.inputs.bankMargin = M.clamp(parseFloat(e.target.value) || 0, 0, 15);
            scheduleDebouncedCommit();
        });

        // Years
        function applyYears(val, fromSlider) {
            const yrs = Math.round(M.clamp(val, C.CALC_LIMITS.MIN_YEARS, C.CALC_LIMITS.MAX_YEARS));
            state.inputs.years = yrs;
            if (fromSlider) {
                byId('yearsInput').value = yrs;
            } else {
                byId('yearsSlider').value = yrs;
                updateSliderFill(byId('yearsSlider'));
            }
        }
        bindSlider('yearsSlider', function onYrSld(v) { applyYears(v, true); });
        byId('yearsInput').addEventListener('input', function onYrInp(e) {
            applyYears(parseInt(e.target.value, 10) || 1, false);
            scheduleDebouncedCommit();
        });

        // Installment Type
        byId('installmentEqualBtn').addEventListener('click', function onEq() {
            state.inputs.installmentType = C.INSTALLMENT_TYPES.EQUAL;
            syncControlsFromState();
            commitFullUpdate();
        });
        byId('installmentDecreasingBtn').addEventListener('click', function onDec() {
            state.inputs.installmentType = C.INSTALLMENT_TYPES.DECREASING;
            syncControlsFromState();
            commitFullUpdate();
        });

        // Start Month & Year selects (zero clipping across all browsers)
        function onStartDateSelectChange() {
            const y = byId('startYearSelect').value;
            const m = byId('startMonthSelect').value;
            state.inputs.startDate = y + '-' + m;
            commitFullUpdate();
        }
        byId('startMonthSelect').addEventListener('change', onStartDateSelectChange);
        byId('startYearSelect').addEventListener('change', onStartDateSelectChange);

        // Overpayments
        byId('strategyShortenBtn').addEventListener('click', function onShorten() {
            state.inputs.overpaymentStrategy = C.OVERPAYMENT_STRATEGIES.SHORTEN_TERM;
            syncControlsFromState();
            commitFullUpdate();
        });
        byId('strategyReduceBtn').addEventListener('click', function onReduce() {
            state.inputs.overpaymentStrategy = C.OVERPAYMENT_STRATEGIES.REDUCE_PAYMENT;
            syncControlsFromState();
            commitFullUpdate();
        });

        function applyOverpay(val, fromSlider) {
            const amt = M.clamp(parseFloat(val) || 0, 0, C.CALC_LIMITS.MAX_MONTHLY_OVERPAYMENT);
            state.inputs.monthlyOverpayment = amt;
            if (fromSlider) {
                byId('monthlyOverpaymentInput').value = Math.round(amt);
            } else {
                byId('monthlyOverpaymentSlider').value = M.clamp(amt, 0, C.CALC_LIMITS.SLIDER_MAX_OVERPAYMENT);
                updateSliderFill(byId('monthlyOverpaymentSlider'));
            }
        }
        bindSlider('monthlyOverpaymentSlider', function onMoSld(v) { applyOverpay(v, true); });
        byId('monthlyOverpaymentInput').addEventListener('input', function onMoInp(e) {
            applyOverpay(e.target.value, false);
            scheduleDebouncedCommit();
        });

        document.querySelectorAll('[data-overpay-chip]').forEach(function bindChip(btn) {
            btn.addEventListener('click', function onChip(e) {
                const v = parseFloat(e.currentTarget.getAttribute('data-overpay-chip')) || 0;
                applyOverpay(v, false);
                byId('monthlyOverpaymentInput').value = Math.round(v);
                commitFullUpdate();
            });
        });

        byId('addLumpSumBtn').addEventListener('click', function onAddLump() {
            const lastMonth = state.inputs.lumpSums.length
                ? state.inputs.lumpSums[state.inputs.lumpSums.length - 1].month + 12
                : 12;
            state.inputs.lumpSums.push({ id: state.nextLumpId++, month: Math.min(420, lastMonth), amount: 15000 });
            renderLumpSumList();
            commitFullUpdate();
        });

        // Household Net Income (DSTI safety gauge + quick chips)
        byId('netIncomeInput').addEventListener('input', function onIncome(e) {
            state.inputs.netIncomeMonthly = Math.max(0, parseFloat(e.target.value) || 0);
            scheduleDebouncedCommit();
        });
        document.querySelectorAll('[data-income-chip]').forEach(function bindIncChip(btn) {
            btn.addEventListener('click', function onIncChip(e) {
                const v = Math.max(0, parseFloat(e.currentTarget.getAttribute('data-income-chip')) || 0);
                state.inputs.netIncomeMonthly = v;
                byId('netIncomeInput').value = v > 0 ? Math.round(v) : '';
                commitFullUpdate();
            });
        });

        // Extra costs & insurances
        byId('commissionInput').addEventListener('input', function onComm(e) {
            state.inputs.commissionPct = M.clamp(parseFloat(e.target.value) || 0, 0, 15);
            scheduleDebouncedCommit();
        });
        byId('lifeInsModeSelect').addEventListener('change', function onLifeMode(e) {
            state.inputs.lifeInsMode = e.target.value;
            byId('lifeInsFixedWrap').classList.toggle('hidden', e.target.value !== C.INSURANCE_MODES.FIXED);
            byId('lifeInsBalanceWrap').classList.toggle('hidden', e.target.value !== C.INSURANCE_MODES.BALANCE_PCT);
            commitFullUpdate();
        });
        byId('lifeInsFixedInput').addEventListener('input', function onLf(e) {
            state.inputs.lifeInsFixed = Math.max(0, parseFloat(e.target.value) || 0);
            scheduleDebouncedCommit();
        });
        byId('lifeInsBalancePctInput').addEventListener('input', function onLb(e) {
            state.inputs.lifeInsBalancePct = Math.max(0, parseFloat(e.target.value) || 0);
            scheduleDebouncedCommit();
        });
        byId('homeInsModeSelect').addEventListener('change', function onHomeMode(e) {
            state.inputs.homeInsMode = e.target.value;
            byId('homeInsFixedWrap').classList.toggle('hidden', e.target.value !== C.INSURANCE_MODES.FIXED);
            byId('homeInsPropertyWrap').classList.toggle('hidden', e.target.value !== C.INSURANCE_MODES.PROPERTY_PCT);
            byId('homeInsBalanceWrap').classList.toggle('hidden', e.target.value !== C.INSURANCE_MODES.BALANCE_PCT);
            commitFullUpdate();
        });
        byId('homeInsFixedInput').addEventListener('input', function onHf(e) {
            state.inputs.homeInsFixed = Math.max(0, parseFloat(e.target.value) || 0);
            scheduleDebouncedCommit();
        });
        byId('homeInsPropertyPctInput').addEventListener('input', function onHp(e) {
            state.inputs.homeInsPropertyPct = Math.max(0, parseFloat(e.target.value) || 0);
            scheduleDebouncedCommit();
        });
        byId('homeInsBalancePctInput').addEventListener('input', function onHb(e) {
            state.inputs.homeInsBalancePct = Math.max(0, parseFloat(e.target.value) || 0);
            scheduleDebouncedCommit();
        });
        byId('hoaInput').addEventListener('input', function onHoa(e) {
            state.inputs.hoaMonthly = Math.max(0, parseFloat(e.target.value) || 0);
            scheduleDebouncedCommit();
        });
        byId('rentInput').addEventListener('input', function onRent(e) {
            state.inputs.rentMonthly = Math.max(0, parseFloat(e.target.value) || 0);
            scheduleDebouncedCommit();
        });
        byId('indexRentInflationCheck').addEventListener('change', function onIndexRent(e) {
            state.inputs.indexRentWithInflation = Boolean(e.target.checked);
            commitFullUpdate();
            trackUiEvent('toggle_rent_inflation', { enabled: state.inputs.indexRentWithInflation });
        });

        function applyInflation(val, fromSlider) {
            const pct = M.clamp(val, C.CALC_LIMITS.MIN_INFLATION_PCT, C.CALC_LIMITS.MAX_INFLATION_PCT);
            state.inputs.inflationPct = Number(pct.toFixed(1));
            if (fromSlider) {
                byId('inflationInput').value = state.inputs.inflationPct;
            } else {
                byId('inflationSlider').value = M.clamp(state.inputs.inflationPct, C.CALC_LIMITS.MIN_INFLATION_PCT, C.CALC_LIMITS.SLIDER_MAX_INFLATION_PCT);
                updateSliderFill(byId('inflationSlider'));
            }
            byId('rentInflationPctBadge').textContent = M.formatPercent(state.inputs.inflationPct, 1);
        }
        bindSlider('inflationSlider', function onInflSld(v) { applyInflation(v, true); });
        byId('inflationInput').addEventListener('input', function onInflInp(e) {
            applyInflation(parseFloat(e.target.value) || 0, false);
            scheduleDebouncedCommit();
        });
        document.querySelectorAll('[data-inflation-chip]').forEach(function bindInflChip(btn) {
            btn.addEventListener('click', function onInflChip(e) {
                const v = parseFloat(e.currentTarget.getAttribute('data-inflation-chip')) || 0;
                applyInflation(v, false);
                byId('inflationInput').value = Number(v.toFixed(1));
                commitFullUpdate();
            });
        });
        byId('marketTypeSelect').addEventListener('change', function onMarket(e) {
            state.inputs.marketType = e.target.value;
            commitFullUpdate();
        });
        byId('appraisalFeeInput').addEventListener('input', function onAppraisal(e) {
            state.inputs.appraisalFee = Math.max(0, parseFloat(e.target.value) || 0);
            scheduleDebouncedCommit();
        });
        byId('agencyPctInput').addEventListener('input', function onAgency(e) {
            state.inputs.agencyPct = M.clamp(parseFloat(e.target.value) || 0, 0, 10);
            scheduleDebouncedCommit();
        });

        // View mode (Yearly / Monthly) & pagination
        document.querySelectorAll('[data-view-mode]').forEach(function bindView(btn) {
            btn.addEventListener('click', function onView(e) {
                setViewMode(e.currentTarget.getAttribute('data-view-mode'));
            });
        });

        byId('monthlyPrevBtn').addEventListener('click', function onPrevWindow() {
            state.monthlyWindowStartYear = Math.max(0, state.monthlyWindowStartYear - 10);
            if (state.lastFullAnalysis) renderAllAnalysisPanels(state.lastFullAnalysis, state.inputs.currency);
        });
        byId('monthlyNextBtn').addEventListener('click', function onNextWindow() {
            state.monthlyWindowStartYear += 10;
            if (state.lastFullAnalysis) renderAllAnalysisPanels(state.lastFullAnalysis, state.inputs.currency);
        });

        // Comparator controls
        byId('saveScenarioBtn').addEventListener('click', saveCurrentToComparator);
        byId('saveFirstScenarioBtn').addEventListener('click', saveCurrentToComparator);
        byId('scenarioNameInput').addEventListener('keydown', function onKey(e) {
            if (e.key === 'Enter') {
                e.preventDefault();
                saveCurrentToComparator();
            }
        });
        byId('clearScenariosBtn').addEventListener('click', function onClear() {
            state.scenarios = [];
            S.saveScenarios(state.scenarios);
            renderComparator();
            showToast('Wyczyszczono porównywarkę.');
        });
        byId('exportComparatorCsvBtn').addEventListener('click', function onExportComp() {
            const evaluated = evaluateSavedScenarios();
            if (!evaluated.length) return;
            const headers = [
                'Scenariusz', 'Kategoria', 'Kwota kredytu', 'Wklad wlasny (%)', 'Gotowka na start',
                'Oprocentowanie (%)', 'RRSO (%)', 'Rata bazowa', 'Czynsz adm.', 'Pelny koszt mies.',
                'Nadplata mies.', 'Czas do zera (mies.)', 'Suma odsetek', 'Calkowity koszt kredytu'
            ];
            const rows = evaluated.map(function mapCsv(item) {
                const a = item.analysis;
                return [
                    '"' + item.name.replace(/"/g, '""') + '"',
                    '"' + item.tag.replace(/"/g, '""') + '"',
                    formatCsvNum(a.actualSim.principal),
                    formatCsvNum(item.inputs.downPaymentPct),
                    formatCsvNum(a.startup.totalCashNeeded),
                    formatCsvNum(a.annualNominalPct),
                    formatCsvNum(a.rrsoPct),
                    formatCsvNum(a.baselineSim.firstContractualPayment),
                    formatCsvNum(a.hoaMonthly),
                    formatCsvNum(a.firstMonthAllInOutlay),
                    formatCsvNum(item.inputs.monthlyOverpayment),
                    String(a.actualSim.months),
                    formatCsvNum(a.actualSim.totalInterest),
                    formatCsvNum(a.totalCreditCost)
                ];
            });
            downloadCsv('ratazero_porownanie_ofert.csv', headers, rows);
            trackUiEvent('export_csv', { source: 'comparator' });
        });

        byId('exportScheduleCsvBtn').addEventListener('click', function onExportSched() {
            if (!state.lastFullAnalysis || !state.lastFullAnalysis.actualSim.rows.length) return;
            const headers = ['Miesiac', 'Data', 'Wplata razem', 'Kapital bazowy', 'Nadplata', 'Odsetki', 'Ubezpieczenia', 'Pozostaly dlug'];
            const rows = state.lastFullAnalysis.actualSim.rows.map(function mapSched(r) {
                return [
                    String(r.month),
                    r.dateLabel,
                    formatCsvNum(r.payment),
                    formatCsvNum(r.regularPrincipal),
                    formatCsvNum(r.overpayment),
                    formatCsvNum(r.interest),
                    formatCsvNum(r.lifeIns + r.homeIns),
                    formatCsvNum(r.balance)
                ];
            });
            downloadCsv('ratazero_harmonogram_splat.csv', headers, rows);
            trackUiEvent('export_csv', { source: 'schedule' });
        });
    }

    // --- Boot ---

    function init() {
        applyTheme(S.loadTheme());
        populateStartDateSelects();

        const savedInputs = S.loadLastInputs();
        if (savedInputs) {
            state.inputs = Object.assign(state.inputs, savedInputs);
        }
        if (!Array.isArray(state.inputs.lumpSums)) {
            state.inputs.lumpSums = [];
        }
        state.nextLumpId = state.inputs.lumpSums.reduce(function maxId(m, x) {
            return Math.max(m, (Number(x.id) || 0) + 1);
        }, 1);

        state.scenarios = S.loadScenarios();

        syncControlsFromState();
        bindEvents();
        initInfoTips();
        initScrollSpy();
        commitFullUpdate();
        renderComparator();
        initAdSlots();
    }

    document.addEventListener('DOMContentLoaded', init);
})(window);
