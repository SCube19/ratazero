/**
 * RataZero — Shared constants, Polish regulatory rules, clean defaults,
 * plain-Polish explanations, AdSense config, and Editorial chart palettes.
 */
(function initConstants(global) {
    'use strict';

    const BRAND_NAME = 'RataZero';
    const STORAGE_KEYS = Object.freeze({
        SCENARIOS: 'ratazero_scenarios_v1',
        THEME: 'ratazero_theme_v1',
        CONSENT_NOTICE: 'ratazero_consent_notice_v1',
        LAST_INPUTS: 'ratazero_last_inputs_v2'
    });

    const LOAN_TYPES = Object.freeze({
        MORTGAGE: 'mortgage',
        OTHER: 'other'
    });

    const INSTALLMENT_TYPES = Object.freeze({
        EQUAL: 'equal',
        DECREASING: 'decreasing'
    });

    const OVERPAYMENT_STRATEGIES = Object.freeze({
        SHORTEN_TERM: 'shorten_term',
        REDUCE_PAYMENT: 'reduce_payment'
    });

    const RATE_MODES = Object.freeze({
        SIMPLE: 'simple',
        SPLIT: 'split'
    });

    const MARKET_TYPES = Object.freeze({
        PRIMARY: 'primary',
        SECONDARY_FIRST: 'secondary_first',
        SECONDARY_NEXT: 'secondary_next'
    });

    const INSURANCE_MODES = Object.freeze({
        FIXED: 'fixed',
        BALANCE_PCT: 'balance_pct',
        PROPERTY_PCT: 'property_pct'
    });

    const VIEW_MODES = Object.freeze({
        YEARLY: 'yearly',
        MONTHLY: 'monthly'
    });

    const CURRENCIES = Object.freeze({
        PLN: Object.freeze({ code: 'PLN', symbol: 'zł', locale: 'pl-PL' }),
        EUR: Object.freeze({ code: 'EUR', symbol: '€', locale: 'pl-PL' }),
        USD: Object.freeze({ code: 'USD', symbol: '$', locale: 'pl-PL' }),
        GBP: Object.freeze({ code: 'GBP', symbol: '£', locale: 'pl-PL' })
    });

    const MONTH_NAMES_PL = Object.freeze([
        'sty', 'lut', 'mar', 'kwi', 'maj', 'cze',
        'lip', 'sie', 'wrz', 'paź', 'lis', 'gru'
    ]);

    const MONTH_NAMES_FULL_PL = Object.freeze([
        'Styczeń', 'Luty', 'Marzec', 'Kwiecień', 'Maj', 'Czerwiec',
        'Lipiec', 'Sierpień', 'Wrzesień', 'Październik', 'Listopad', 'Grudzień'
    ]);

    // Polish regulatory thresholds (KNF Rekomendacja S, Ustawa o kredycie hipotecznym)
    const POLISH_MORTGAGE_RULES = Object.freeze({
        MIN_DOWN_PAYMENT_PCT: 10,
        OPTIMAL_DOWN_PAYMENT_PCT: 20,
        MAX_LTV_STANDARD_PCT: 90,
        OPTIMAL_LTV_PCT: 80,
        PCC_SECONDARY_RATE_PCT: 2,
        FREE_OVERPAYMENT_AFTER_MONTHS: 36,
        COURT_OWNERSHIP_ENTRY_FEE: 200,
        COURT_MORTGAGE_ENTRY_FEE: 200,
        MORTGAGE_PCC_TAX: 19,
        NOTARY_COPIES_ESTIMATE: 300,
        NOTARY_VAT_MULTIPLIER: 1.23,
        DEFAULT_APPRAISAL_FEE: 600,
        DSTI_SAFE_MAX_PCT: 30,
        DSTI_CAUTION_MAX_PCT: 40
    });

    // Statutory maximum notary fee brackets (Rozporządzenie Ministra Sprawiedliwości)
    const NOTARY_FEE_BRACKETS = Object.freeze([
        Object.freeze({ upTo: 3000, base: 100, rate: 0, over: 0 }),
        Object.freeze({ upTo: 10000, base: 100, rate: 0.03, over: 3000 }),
        Object.freeze({ upTo: 30000, base: 310, rate: 0.02, over: 10000 }),
        Object.freeze({ upTo: 60000, base: 710, rate: 0.01, over: 30000 }),
        Object.freeze({ upTo: 1000000, base: 1010, rate: 0.004, over: 60000 }),
        Object.freeze({ upTo: 2000000, base: 4770, rate: 0.002, over: 1000000 }),
        Object.freeze({ upTo: Infinity, base: 6770, rate: 0.0025, over: 2000000 })
    ]);
    const NOTARY_FEE_MAX_NET = 10000;

    // Input clamping bounds & calculation constants
    const CALC_LIMITS = Object.freeze({
        MIN_PROPERTY_VALUE: 50000,
        MAX_PROPERTY_VALUE: 10000000,
        MIN_PRINCIPAL: 5000,
        MAX_PRINCIPAL: 10000000,
        MIN_DOWN_PAYMENT_PCT: 0,
        MAX_DOWN_PAYMENT_PCT: 90,
        MIN_RATE_PCT: 0,
        MAX_RATE_PCT: 30,
        MIN_YEARS: 1,
        MAX_YEARS: 35,
        SLIDER_MAX_OVERPAYMENT: 20000,
        MAX_MONTHLY_OVERPAYMENT: 200000,
        MIN_INFLATION_PCT: 0,
        MAX_INFLATION_PCT: 15,
        SLIDER_MAX_INFLATION_PCT: 8,
        START_YEAR_OFFSET_PAST: 1,
        START_YEAR_OFFSET_FUTURE: 10,
        MAX_SIMULATION_MONTHS: 600,
        EPSILON_BALANCE: 0.01,
        MONTHS_IN_YEAR: 12,
        MAX_MONTHLY_CHART_BARS: 120,
        IRR_MAX_NEWTON_ITERATIONS: 16,
        IRR_MAX_BISECTION_ITERATIONS: 45,
        IRR_TOLERANCE: 1e-6,
        IRR_MIN_BOUND: -0.9,
        IRR_MAX_BOUND: 4.0
    });

    // Interaction timing for decoupled slider pipeline
    const UI_TIMING = Object.freeze({
        SLIDER_COMMIT_DEBOUNCE_MS: 140,
        TEXT_INPUT_DEBOUNCE_MS: 180,
        TOAST_DURATION_MS: 3000
    });

    // Dynamic plain-Polish explanations for binary toggles
    const EXPLAIN_COPY = Object.freeze({
        INSTALLMENT_EQUAL: 'Płacisz co miesiąc taką samą ratę (dopóki oprocentowanie się nie zmieni). Łatwiej dostać kredyt, ale łącznie zapłacisz więcej odsetek niż w ratach malejących.',
        INSTALLMENT_DECREASING: 'Na początku rata jest wyższa, ale z każdym miesiącem spada. Od razu oddajesz więcej pożyczonego kapitału, więc całkowite odsetki są wyraźnie niższe.',
        STRATEGY_SHORTEN: 'Co miesiąc przelewasz łącznie tyle samo (rata + nadpłata = stała kwota). Najszybsza spłata do zera i największa oszczędność odsetek.',
        STRATEGY_REDUCE: 'Po każdej nadpłacie bank obniża ratę, a Ty dopłacasz tę samą nadwyżkę ponad nową ratę — więc łączny miesięczny wydatek maleje co rok.',
        BREAKDOWN_SHORTEN: 'Przy stałej miesięcznej wpłacie wysokość słupków pozostaje równa, a część kapitałowa szybko wypiera odsetki — aż dług znika znacznie wcześniej.',
        BREAKDOWN_REDUCE: 'Zwróć uwagę, jak wysokość słupków (Twój łączny wydatek) maleje z każdym rokiem — to efekt obniżania obowiązkowej raty przez bank po nadpłatach.'
    });

    // Clean, transparent starting defaults (0 hidden overpayments so initial term matches contractual years!)
    const DEFAULT_INPUTS = Object.freeze({
        loanType: LOAN_TYPES.MORTGAGE,
        currency: 'PLN',
        propertyValue: 650000,
        downPaymentPct: 20,
        principal: 520000,
        rateMode: RATE_MODES.SIMPLE,
        nominalRate: 6.0,
        referenceRate: 3.8,
        bankMargin: 2.2,
        years: 25,
        installmentType: INSTALLMENT_TYPES.EQUAL,
        monthlyOverpayment: 0,
        overpaymentStrategy: OVERPAYMENT_STRATEGIES.SHORTEN_TERM,
        commissionPct: 0,
        lifeInsMode: INSURANCE_MODES.BALANCE_PCT,
        lifeInsFixed: 120,
        lifeInsBalancePct: 0.035,
        homeInsMode: INSURANCE_MODES.PROPERTY_PCT,
        homeInsFixed: 520,
        homeInsPropertyPct: 0.08,
        homeInsBalancePct: 0.08,
        hoaMonthly: 650,
        rentMonthly: 3500,
        inflationPct: 2.5,
        indexRentWithInflation: false,
        netIncomeMonthly: 0,
        marketType: MARKET_TYPES.SECONDARY_FIRST,
        appraisalFee: POLISH_MORTGAGE_RULES.DEFAULT_APPRAISAL_FEE,
        agencyPct: 0,
        lumpSums: Object.freeze([])
    });

    const DEFAULT_OTHER_LOAN_PRESET = Object.freeze({
        loanType: LOAN_TYPES.OTHER,
        principal: 50000,
        nominalRate: 9.9,
        years: 5,
        commissionPct: 0,
        monthlyOverpayment: 0,
        lifeInsMode: INSURANCE_MODES.FIXED,
        lifeInsFixed: 0,
        homeInsMode: INSURANCE_MODES.FIXED,
        homeInsFixed: 0,
        hoaMonthly: 0,
        lumpSums: Object.freeze([])
    });

    const STRESS_TEST_DELTAS = Object.freeze([
        Object.freeze({ label: 'Spadek -1,5 p.p.', delta: -1.5, highlight: false }),
        Object.freeze({ label: 'Spadek -1,0 p.p.', delta: -1.0, highlight: false }),
        Object.freeze({ label: 'Obecne oprocentowanie', delta: 0, highlight: true }),
        Object.freeze({ label: 'Wzrost +1,0 p.p.', delta: 1.0, highlight: false }),
        Object.freeze({ label: 'Wzrost +2,0 p.p.', delta: 2.0, highlight: false }),
        Object.freeze({ label: 'Wzrost +3,0 p.p.', delta: 3.0, highlight: false })
    ]);

    const RECAST_CHECKPOINT_YEAR = 5;
    const RECAST_HORIZON_YEARS = 30;
    const INFLATION_CHECKPOINT_YEAR = 10;
    const NBP_INFLATION_TARGET_PCT = 2.5;
    const MAX_SAVED_SCENARIOS = 10;

    // Spread thresholds (in percentage points) for comparing user rate against official NBP average
    const NBP_BENCHMARK_THRESHOLDS = Object.freeze({
        NEUTRAL_BAND_PP: 0.15,
        HIGH_SPREAD_PP: 0.75
    });

    // Fixed A4 print canvas dimensions (scaled proportionally via CSS width: 100%; height: auto)
    const PRINT_CHART_CONFIG = Object.freeze({
        WIDTH_PX: 640,
        HEIGHT_PX: 230,
        HEIGHT_SM_PX: 205,
        MIN_DPR: 2
    });

    /**
     * Google AdSense configuration.
     * - showPlaceholders: true shows subtle layout boxes before AdSense approval.
     * - enabled: true mounts live Google AdSense scripts and units using clientId & slots.
     */
    const ADS_CONFIG = Object.freeze({
        enabled: false,
        showPlaceholders: false,
        clientId: 'ca-pub-XXXXXXXXXXXXXXXX',
        slots: Object.freeze({
            topBanner: '1111111111',
            inContent: '2222222222',
            bottomBanner: '3333333333',
            sideLeft: '4444444444',
            sideRight: '5555555555'
        })
    });

    // Editorial Paper / Ink / Terracotta / Pine chart palettes
    const CHART_THEMES = Object.freeze({
        light: Object.freeze({
            text: '#151412',
            mutedText: '#645E53',
            grid: 'rgba(21, 20, 18, 0.11)',
            principal: '#151412',
            overpay: '#175943',
            interest: '#B83B1D',
            fees: '#8B7D6B',
            baselineLine: '#7C7466',
            overpayLine: '#175943',
            overpayFill: 'rgba(23, 89, 67, 0.12)',
            rentLine: '#B83B1D',
            tooltipBg: '#151412',
            tooltipText: '#F4EFE6'
        }),
        dark: Object.freeze({
            text: '#F2ECE1',
            mutedText: '#9E9586',
            grid: 'rgba(242, 236, 225, 0.12)',
            principal: '#D9D0C1',
            overpay: '#3CB388',
            interest: '#E86A4A',
            fees: '#7C7466',
            baselineLine: '#999081',
            overpayLine: '#3CB388',
            overpayFill: 'rgba(60, 179, 136, 0.14)',
            rentLine: '#E86A4A',
            tooltipBg: '#26231F',
            tooltipText: '#F2ECE1'
        })
    });

    global.RataZeroConstants = Object.freeze({
        BRAND_NAME,
        STORAGE_KEYS,
        LOAN_TYPES,
        INSTALLMENT_TYPES,
        OVERPAYMENT_STRATEGIES,
        RATE_MODES,
        MARKET_TYPES,
        INSURANCE_MODES,
        VIEW_MODES,
        CURRENCIES,
        MONTH_NAMES_PL,
        MONTH_NAMES_FULL_PL,
        POLISH_MORTGAGE_RULES,
        NOTARY_FEE_BRACKETS,
        NOTARY_FEE_MAX_NET,
        CALC_LIMITS,
        UI_TIMING,
        EXPLAIN_COPY,
        DEFAULT_INPUTS,
        DEFAULT_OTHER_LOAN_PRESET,
        STRESS_TEST_DELTAS,
        RECAST_CHECKPOINT_YEAR,
        RECAST_HORIZON_YEARS,
        INFLATION_CHECKPOINT_YEAR,
        NBP_INFLATION_TARGET_PCT,
        MAX_SAVED_SCENARIOS,
        NBP_BENCHMARK_THRESHOLDS,
        PRINT_CHART_CONFIG,
        ADS_CONFIG,
        CHART_THEMES
    });
})(window);
