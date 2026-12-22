/**
 * RataZero — High-performance Polish mortgage & loan math engine.
 *
 * Performance architecture:
 * - Zero Date/Intl allocations inside simulation loops (O(1) Polish month lookup)
 * - Cached Intl.NumberFormat formatters
 * - Fast Newton-Raphson + multiplicative discount RRSO solver (only ~6 Math.pow calls)
 * - Separate runFastPreview() (<0.1ms) for 120fps live slider feedback vs runFullAnalysis()
 */
(function initMathEngine(global) {
    'use strict';

    const C = global.RataZeroConstants;

    // Cached currency formatters (eliminates per-call Intl.NumberFormat allocation)
    const moneyFormatterCache = Object.create(null);

    // --- Private helpers ---

    function clamp(value, min, max) {
        const num = Number(value);
        if (!Number.isFinite(num)) return min;
        return Math.min(max, Math.max(min, num));
    }

    function getNominalMonthlyRate(annualNominalPct) {
        return Math.max(0, annualNominalPct) / 100 / C.CALC_LIMITS.MONTHS_IN_YEAR;
    }

    function calcAnnuityPayment(principal, monthlyRate, months) {
        if (principal <= 0 || months <= 0) return 0;
        if (monthlyRate <= 0) return principal / months;
        const factor = Math.pow(1 + monthlyRate, months);
        return principal * (monthlyRate * factor) / (factor - 1);
    }

    function calcNotaryFeeGross(propertyValue) {
        if (propertyValue <= 0) return 0;
        let netFee = 0;
        for (let i = 0; i < C.NOTARY_FEE_BRACKETS.length; i++) {
            const bracket = C.NOTARY_FEE_BRACKETS[i];
            if (propertyValue <= bracket.upTo) {
                netFee = bracket.base + (propertyValue - bracket.over) * bracket.rate;
                break;
            }
        }
        const cappedNet = Math.min(C.NOTARY_FEE_MAX_NET, netFee);
        return Math.round(
            cappedNet * C.POLISH_MORTGAGE_RULES.NOTARY_VAT_MULTIPLIER +
            C.POLISH_MORTGAGE_RULES.NOTARY_COPIES_ESTIMATE
        );
    }

    function calcMonthlyLifeInsurance(startBalance, inputs) {
        if (startBalance <= C.CALC_LIMITS.EPSILON_BALANCE) return 0;
        if (inputs.lifeInsMode === C.INSURANCE_MODES.BALANCE_PCT) {
            return startBalance * (Math.max(0, inputs.lifeInsBalancePct) / 100);
        }
        return Math.max(0, inputs.lifeInsFixed);
    }

    function calcMonthlyHomeInsurance(startBalance, inputs, activeLoan) {
        if (inputs.loanType !== C.LOAN_TYPES.MORTGAGE) return 0;
        if (inputs.homeInsMode === C.INSURANCE_MODES.PROPERTY_PCT) {
            return (Math.max(0, inputs.propertyValue) * (Math.max(0, inputs.homeInsPropertyPct) / 100)) /
                C.CALC_LIMITS.MONTHS_IN_YEAR;
        }
        if (inputs.homeInsMode === C.INSURANCE_MODES.BALANCE_PCT) {
            if (!activeLoan || startBalance <= C.CALC_LIMITS.EPSILON_BALANCE) return 0;
            return (startBalance * (Math.max(0, inputs.homeInsBalancePct) / 100)) /
                C.CALC_LIMITS.MONTHS_IN_YEAR;
        }
        return Math.max(0, inputs.homeInsFixed) / C.CALC_LIMITS.MONTHS_IN_YEAR;
    }

    function buildLumpSumMap(lumpSums) {
        if (!Array.isArray(lumpSums) || lumpSums.length === 0) return null;
        const map = Object.create(null);
        let hasAny = false;
        for (let i = 0; i < lumpSums.length; i++) {
            const ls = lumpSums[i];
            const month = parseInt(ls.month, 10);
            const amount = parseFloat(ls.amount);
            if (Number.isFinite(month) && month >= 1 && Number.isFinite(amount) && amount > 0) {
                map[month] = (map[month] || 0) + amount;
                hasAny = true;
            }
        }
        return hasAny ? map : null;
    }

    function parseStartYearMonth(startDateStr) {
        if (typeof startDateStr === 'string' && startDateStr.length === 7 && startDateStr.charCodeAt(4) === 45) {
            const year = parseInt(startDateStr.slice(0, 4), 10);
            const month = parseInt(startDateStr.slice(5, 7), 10);
            if (Number.isFinite(year) && Number.isFinite(month) && month >= 1 && month <= 12) {
                return { year, month };
            }
        }
        const now = new Date();
        return { year: now.getFullYear(), month: now.getMonth() + 1 };
    }

    // O(1) Polish short month label without Date or Intl allocation
    function formatMonthLabelFast(startYear, startMonth, offsetMonths) {
        const zeroBased = (startMonth - 1) + offsetMonths;
        const yearOffset = Math.floor(zeroBased / C.CALC_LIMITS.MONTHS_IN_YEAR);
        const monthIdx = zeroBased - yearOffset * C.CALC_LIMITS.MONTHS_IN_YEAR;
        return C.MONTH_NAMES_PL[monthIdx] + ' ' + (startYear + yearOffset);
    }

    // Evaluates NPV & d(NPV)/d(r_m) in a single O(M) pass with zero Math.pow inside the loop
    function evaluateNpvMonthly(monthlyEffRate, netDisbursement, flows) {
        const inv = 1 / (1 + monthlyEffRate);
        let discount = inv;
        let npv = -netDisbursement;
        let dNpv = 0;
        for (let i = 0; i < flows.length; i++) {
            const term = flows[i] * discount;
            npv += term;
            dNpv -= (i + 1) * term * inv;
            discount *= inv;
        }
        return { npv, dNpv };
    }

    function calcRrsoPercent(principal, upfrontCreditCosts, baselineRows) {
        const netDisbursement = principal - upfrontCreditCosts;
        const count = baselineRows.length;
        if (netDisbursement <= 0 || count === 0) return 0;

        const flows = new Float64Array(count);
        for (let i = 0; i < count; i++) {
            const r = baselineRows[i];
            flows[i] = r.payment + r.lifeIns + r.homeIns;
        }

        // Fast Newton-Raphson on monthly effective rate r_m; convert via (1 + r_m)^12 - 1
        let rm = 0.005;
        let converged = false;
        for (let iter = 0; iter < C.CALC_LIMITS.IRR_MAX_NEWTON_ITERATIONS; iter++) {
            const res = evaluateNpvMonthly(rm, netDisbursement, flows);
            if (Math.abs(res.npv) < 1e-4) {
                converged = true;
                break;
            }
            if (!Number.isFinite(res.dNpv) || Math.abs(res.dNpv) < 1e-12) {
                break;
            }
            const nextRm = rm - res.npv / res.dNpv;
            if (!Number.isFinite(nextRm) || nextRm <= -0.5 || nextRm > 1.0) {
                break;
            }
            if (Math.abs(nextRm - rm) < C.CALC_LIMITS.IRR_TOLERANCE) {
                rm = nextRm;
                converged = true;
                break;
            }
            rm = nextRm;
        }

        if (converged && rm >= 0) {
            return Math.max(0, (Math.pow(1 + rm, C.CALC_LIMITS.MONTHS_IN_YEAR) - 1) * 100);
        }

        // Guaranteed-convergence bisection fallback
        let low = -0.05;
        let high = 0.5;
        for (let iter = 0; iter < C.CALC_LIMITS.IRR_MAX_BISECTION_ITERATIONS; iter++) {
            const mid = (low + high) * 0.5;
            const npvMid = evaluateNpvMonthly(mid, netDisbursement, flows).npv;
            if (Math.abs(npvMid) < 1e-3 || (high - low) < C.CALC_LIMITS.IRR_TOLERANCE) {
                rm = mid;
                break;
            }
            if (npvMid > 0) {
                low = mid;
            } else {
                high = mid;
            }
            rm = mid;
        }
        return Math.max(0, (Math.pow(1 + rm, C.CALC_LIMITS.MONTHS_IN_YEAR) - 1) * 100);
    }

    // --- Public API ---

    function resolveAnnualNominalRate(inputs) {
        if (inputs.rateMode === C.RATE_MODES.SPLIT) {
            return clamp(
                (parseFloat(inputs.referenceRate) || 0) + (parseFloat(inputs.bankMargin) || 0),
                C.CALC_LIMITS.MIN_RATE_PCT,
                C.CALC_LIMITS.MAX_RATE_PCT
            );
        }
        return clamp(inputs.nominalRate, C.CALC_LIMITS.MIN_RATE_PCT, C.CALC_LIMITS.MAX_RATE_PCT);
    }

    function calcDownPaymentBreakdown(propertyValue, downPaymentPct) {
        const prop = Math.max(0, Number(propertyValue) || 0);
        const pct = clamp(downPaymentPct, C.CALC_LIMITS.MIN_DOWN_PAYMENT_PCT, C.CALC_LIMITS.MAX_DOWN_PAYMENT_PCT);
        const amount = Math.round(prop * (pct / 100));
        const loanAmount = Math.max(0, prop - amount);
        const ltvPct = prop > 0 ? (loanAmount / prop) * 100 : 0;
        const min10Amount = Math.round(prop * (C.POLISH_MORTGAGE_RULES.MIN_DOWN_PAYMENT_PCT / 100));
        const optimal20Amount = Math.round(prop * (C.POLISH_MORTGAGE_RULES.OPTIMAL_DOWN_PAYMENT_PCT / 100));
        const gapToOptimal = Math.max(0, optimal20Amount - amount);

        let status = 'optimal';
        if (pct < C.POLISH_MORTGAGE_RULES.MIN_DOWN_PAYMENT_PCT) {
            status = 'below_min';
        } else if (pct < C.POLISH_MORTGAGE_RULES.OPTIMAL_DOWN_PAYMENT_PCT) {
            status = 'minimum';
        }

        return {
            propertyValue: prop,
            downPaymentPct: pct,
            downPaymentAmount: amount,
            loanAmount,
            ltvPct,
            min10Amount,
            optimal20Amount,
            gapToOptimal,
            status
        };
    }

    function calcStartupCosts(inputs) {
        const principal = Math.max(0, Number(inputs.principal) || 0);
        const commissionAmt = Math.round(principal * (Math.max(0, Number(inputs.commissionPct) || 0) / 100));

        if (inputs.loanType !== C.LOAN_TYPES.MORTGAGE) {
            return {
                downPayment: 0,
                pccTax: 0,
                notaryFee: 0,
                courtFees: 0,
                appraisalFee: 0,
                commissionAmt,
                agencyFee: 0,
                totalExtraStartup: commissionAmt,
                totalCashNeeded: commissionAmt,
                upfrontCreditCostsForRrso: commissionAmt
            };
        }

        const prop = Math.max(0, Number(inputs.propertyValue) || 0);
        const downPayment = Math.max(0, prop - principal);
        const pccTax = inputs.marketType === C.MARKET_TYPES.SECONDARY_NEXT
            ? Math.round(prop * (C.POLISH_MORTGAGE_RULES.PCC_SECONDARY_RATE_PCT / 100))
            : 0;
        const notaryFee = calcNotaryFeeGross(prop);
        const courtFees =
            C.POLISH_MORTGAGE_RULES.COURT_OWNERSHIP_ENTRY_FEE +
            C.POLISH_MORTGAGE_RULES.COURT_MORTGAGE_ENTRY_FEE +
            C.POLISH_MORTGAGE_RULES.MORTGAGE_PCC_TAX;
        const appraisalFee = Math.max(0, Math.round(Number(inputs.appraisalFee) || 0));
        const agencyFee = Math.round(prop * (Math.max(0, Number(inputs.agencyPct) || 0) / 100));

        const totalExtraStartup = pccTax + notaryFee + courtFees + appraisalFee + commissionAmt + agencyFee;
        const totalCashNeeded = downPayment + totalExtraStartup;
        const upfrontCreditCostsForRrso =
            commissionAmt +
            appraisalFee +
            C.POLISH_MORTGAGE_RULES.COURT_MORTGAGE_ENTRY_FEE +
            C.POLISH_MORTGAGE_RULES.MORTGAGE_PCC_TAX;

        return {
            downPayment,
            pccTax,
            notaryFee,
            courtFees,
            appraisalFee,
            commissionAmt,
            agencyFee,
            totalExtraStartup,
            totalCashNeeded,
            upfrontCreditCostsForRrso
        };
    }

    function simulateLoan(inputs, options) {
        const opts = options || {};
        const ignoreOverpayments = Boolean(opts.ignoreOverpayments);
        const collectRows = opts.collectRows !== false;
        const rateOverride = typeof opts.rateOverride === 'number' ? opts.rateOverride : null;

        const principal = clamp(inputs.principal, 0, C.CALC_LIMITS.MAX_PRINCIPAL);
        const annualNominalPct = rateOverride !== null
            ? clamp(rateOverride, C.CALC_LIMITS.MIN_RATE_PCT, C.CALC_LIMITS.MAX_RATE_PCT)
            : resolveAnnualNominalRate(inputs);
        const contractMonths = Math.round(
            clamp(inputs.years, C.CALC_LIMITS.MIN_YEARS, C.CALC_LIMITS.MAX_YEARS) *
            C.CALC_LIMITS.MONTHS_IN_YEAR
        );
        const monthlyRate = getNominalMonthlyRate(annualNominalPct);
        const isDecreasing = (inputs.installmentType || C.INSTALLMENT_TYPES.EQUAL) === C.INSTALLMENT_TYPES.DECREASING;
        const isReduceStrategy = (inputs.overpaymentStrategy || C.OVERPAYMENT_STRATEGIES.SHORTEN_TERM) === C.OVERPAYMENT_STRATEGIES.REDUCE_PAYMENT;

        const recurringExtra = ignoreOverpayments ? 0 : Math.max(0, Number(inputs.monthlyOverpayment) || 0);
        const lumpMap = ignoreOverpayments ? null : buildLumpSumMap(inputs.lumpSums);
        const startYM = parseStartYearMonth(inputs.startDate);

        let balance = principal;
        let currentAnnuityPmt = calcAnnuityPayment(principal, monthlyRate, contractMonths);
        let currentDecreasingCap = contractMonths > 0 ? principal / contractMonths : principal;

        const firstContractualPayment = isDecreasing
            ? currentDecreasingCap + principal * monthlyRate
            : currentAnnuityPmt;

        let totalInterest = 0;
        let totalPaid = 0;
        let totalOverpayments = 0;
        let totalLifeIns = 0;
        let totalHomeIns = 0;
        let firstTotalPayment = 0;
        let lastContractualPayment = 0;
        let month13ContractualPayment = 0;
        let month60ContractualPayment = 0;
        let month60TotalPayment = 0;
        let month120ContractualPayment = 0;
        let month120TotalPayment = 0;
        let penultimateContractualPayment = firstContractualPayment;
        let penultimateTotalPayment = 0;
        let minContractualPaymentAfterFirst = firstContractualPayment;
        let firstMonthLifeIns = 0;
        let firstMonthHomeIns = 0;
        let month = 0;
        const rows = collectRows ? [] : null;

        while (balance > C.CALC_LIMITS.EPSILON_BALANCE && month < C.CALC_LIMITS.MAX_SIMULATION_MONTHS) {
            month++;
            const startBalance = balance;
            const interest = startBalance * monthlyRate;
            const lifeIns = calcMonthlyLifeInsurance(startBalance, inputs);
            const homeIns = calcMonthlyHomeInsurance(startBalance, inputs, true);

            let plannedPrincipal;
            let contractualPayment;
            if (isDecreasing) {
                plannedPrincipal = currentDecreasingCap;
                contractualPayment = plannedPrincipal + interest;
            } else {
                contractualPayment = currentAnnuityPmt;
                plannedPrincipal = contractualPayment > interest ? contractualPayment - interest : 0;
            }

            const lumpExtra = lumpMap ? (lumpMap[month] || 0) : 0;
            const rawExtra = recurringExtra + lumpExtra;

            let actualRegularPrincipal = startBalance < plannedPrincipal ? startBalance : plannedPrincipal;
            const remainingAfterRegular = startBalance - actualRegularPrincipal;
            const actualExtra = remainingAfterRegular < rawExtra ? remainingAfterRegular : rawExtra;

            const totalPrincipal = actualRegularPrincipal + actualExtra;
            const leftover = startBalance - totalPrincipal;
            if (leftover > 0 && leftover <= C.CALC_LIMITS.EPSILON_BALANCE) {
                actualRegularPrincipal += leftover;
            }

            const finalPrincipal = Math.min(startBalance, actualRegularPrincipal + actualExtra);
            const paymentThisMonth = finalPrincipal + interest;
            const clampedContractual = contractualPayment < paymentThisMonth ? contractualPayment : paymentThisMonth;
            balance = Math.max(0, startBalance - finalPrincipal);

            if (month === 1) {
                firstTotalPayment = paymentThisMonth;
                firstMonthLifeIns = lifeIns;
                firstMonthHomeIns = homeIns;
            }
            if (month === 13) {
                month13ContractualPayment = clampedContractual;
            }
            if (month === 60) {
                month60ContractualPayment = clampedContractual;
                month60TotalPayment = clampedContractual + recurringExtra;
            }
            if (month === 120) {
                month120ContractualPayment = clampedContractual;
                month120TotalPayment = clampedContractual + recurringExtra;
            }
            if (balance > C.CALC_LIMITS.EPSILON_BALANCE) {
                penultimateContractualPayment = clampedContractual;
                penultimateTotalPayment = clampedContractual + recurringExtra;
            }
            if (month > 1 && balance > C.CALC_LIMITS.EPSILON_BALANCE && clampedContractual < minContractualPaymentAfterFirst) {
                minContractualPaymentAfterFirst = clampedContractual;
            }
            lastContractualPayment = clampedContractual;

            totalInterest += interest;
            totalPaid += paymentThisMonth;
            totalOverpayments += actualExtra;
            totalLifeIns += lifeIns;
            totalHomeIns += homeIns;

            if (collectRows) {
                rows.push({
                    month,
                    year: Math.ceil(month / C.CALC_LIMITS.MONTHS_IN_YEAR),
                    dateLabel: formatMonthLabelFast(startYM.year, startYM.month, month - 1),
                    contractualPayment: clampedContractual,
                    payment: paymentThisMonth,
                    principal: finalPrincipal,
                    regularPrincipal: actualRegularPrincipal,
                    overpayment: actualExtra,
                    lumpSum: lumpExtra < actualExtra ? lumpExtra : actualExtra,
                    interest,
                    lifeIns,
                    homeIns,
                    balance
                });
            }

            if (isReduceStrategy && actualExtra > 0 && balance > C.CALC_LIMITS.EPSILON_BALANCE) {
                const remainingMonths = contractMonths - month;
                if (remainingMonths > 0) {
                    if (isDecreasing) {
                        currentDecreasingCap = balance / remainingMonths;
                    } else {
                        currentAnnuityPmt = calcAnnuityPayment(balance, monthlyRate, remainingMonths);
                    }
                }
            }
        }

        return {
            principal,
            annualNominalPct,
            monthlyRate,
            contractMonths,
            months: month,
            payoffDateLabel: month > 0 ? formatMonthLabelFast(startYM.year, startYM.month, month - 1) : '—',
            firstContractualPayment,
            firstTotalPayment,
            lastContractualPayment,
            month13ContractualPayment: month13ContractualPayment || lastContractualPayment,
            month60ContractualPayment,
            month60TotalPayment,
            month120ContractualPayment,
            month120TotalPayment,
            penultimateContractualPayment,
            penultimateTotalPayment,
            minContractualPaymentAfterFirst,
            firstMonthLifeIns,
            firstMonthHomeIns,
            totalInterest,
            totalPaid,
            totalOverpayments,
            totalLifeIns,
            totalHomeIns,
            totalBankInsurances: totalLifeIns + totalHomeIns,
            rows: rows || []
        };
    }

    /**
     * Ultra-fast preview path (<0.1ms) used during active slider dragging.
     * Skips row allocation, RRSO solver, stress tests, and rent recast.
     */
    function runFastPreview(inputs) {
        const annualNominalPct = resolveAnnualNominalRate(inputs);
        const startup = calcStartupCosts(inputs);
        const downPayment = calcDownPaymentBreakdown(inputs.propertyValue, inputs.downPaymentPct);

        const actualSim = simulateLoan(inputs, { ignoreOverpayments: false, collectRows: false });
        const baselineSim = simulateLoan(inputs, { ignoreOverpayments: true, collectRows: false });

        const savedInterest = Math.max(0, baselineSim.totalInterest - actualSim.totalInterest);
        const savedInsurances = Math.max(0, baselineSim.totalBankInsurances - actualSim.totalBankInsurances);
        const savedMonths = Math.max(0, baselineSim.months - actualSim.months);

        const totalCreditCost =
            actualSim.principal +
            actualSim.totalInterest +
            startup.commissionAmt +
            actualSim.totalBankInsurances;

        const hoaMonthly = inputs.loanType === C.LOAN_TYPES.MORTGAGE
            ? Math.max(0, Number(inputs.hoaMonthly) || 0)
            : 0;
        const firstMonthBankExtras = actualSim.firstMonthLifeIns + actualSim.firstMonthHomeIns;
        const firstMonthMonthlyHousingCost =
            baselineSim.firstContractualPayment + firstMonthBankExtras + hoaMonthly;
        const firstMonthAllInOutlay =
            firstMonthMonthlyHousingCost + Math.max(0, Number(inputs.monthlyOverpayment) || 0);

        return {
            isPreview: true,
            annualNominalPct,
            monthlyRatePct: actualSim.monthlyRate * 100,
            rrsoPct: null,
            downPayment,
            startup,
            actualSim,
            baselineSim,
            savedInterest,
            savedInsurances,
            savedTotal: savedInterest + savedInsurances,
            savedMonths,
            totalCreditCost,
            firstMonthLifeIns: actualSim.firstMonthLifeIns,
            firstMonthHomeIns: actualSim.firstMonthHomeIns,
            firstMonthBankExtras,
            hoaMonthly,
            firstMonthMonthlyHousingCost,
            firstMonthAllInOutlay
        };
    }

    /**
     * Full analysis used on commit (slider release / debounce / tab open / comparator).
     */
    function runFullAnalysis(inputs, options) {
        const opts = options || {};
        const includeStress = opts.includeStress !== false;
        const includeRecast = opts.includeRecast !== false;

        const annualNominalPct = resolveAnnualNominalRate(inputs);
        const startup = calcStartupCosts(inputs);
        const downPayment = calcDownPaymentBreakdown(inputs.propertyValue, inputs.downPaymentPct);

        const actualSim = simulateLoan(inputs, { ignoreOverpayments: false, collectRows: true });
        const baselineSim = simulateLoan(inputs, { ignoreOverpayments: true, collectRows: true });

        const rrsoPct = calcRrsoPercent(
            actualSim.principal,
            startup.upfrontCreditCostsForRrso,
            baselineSim.rows
        );

        const savedInterest = Math.max(0, baselineSim.totalInterest - actualSim.totalInterest);
        const savedInsurances = Math.max(0, baselineSim.totalBankInsurances - actualSim.totalBankInsurances);
        const savedMonths = Math.max(0, baselineSim.months - actualSim.months);

        const totalCreditCost =
            actualSim.principal +
            actualSim.totalInterest +
            startup.commissionAmt +
            actualSim.totalBankInsurances;

        const hoaMonthly = inputs.loanType === C.LOAN_TYPES.MORTGAGE
            ? Math.max(0, Number(inputs.hoaMonthly) || 0)
            : 0;
        const firstMonthBankExtras = actualSim.firstMonthLifeIns + actualSim.firstMonthHomeIns;
        const firstMonthMonthlyHousingCost =
            baselineSim.firstContractualPayment + firstMonthBankExtras + hoaMonthly;
        const firstMonthAllInOutlay =
            firstMonthMonthlyHousingCost + Math.max(0, Number(inputs.monthlyOverpayment) || 0);

        const stressTest = includeStress
            ? C.STRESS_TEST_DELTAS.map(function mapStress(scenario) {
                const rate = clamp(annualNominalPct + scenario.delta, 0.1, C.CALC_LIMITS.MAX_RATE_PCT);
                const sim = simulateLoan(inputs, { rateOverride: rate, ignoreOverpayments: false, collectRows: false });
                const baseSim = simulateLoan(inputs, { rateOverride: rate, ignoreOverpayments: true, collectRows: false });
                return {
                    label: scenario.label,
                    delta: scenario.delta,
                    highlight: scenario.highlight,
                    rate,
                    firstBasePayment: baseSim.firstContractualPayment,
                    months: sim.months,
                    totalInterest: sim.totalInterest,
                    paymentDiff: baseSim.firstContractualPayment - baselineSim.firstContractualPayment
                };
            })
            : null;

        const recast = includeRecast
            ? calcRecastVsRent(inputs, actualSim, baselineSim, hoaMonthly)
            : null;

        const includeInflation = opts.includeInflation !== false;
        const inflation = includeInflation
            ? calcInflationAnalysis(inputs, actualSim, startup, rrsoPct)
            : null;

        return {
            isPreview: false,
            annualNominalPct,
            monthlyRatePct: actualSim.monthlyRate * 100,
            rrsoPct,
            downPayment,
            startup,
            actualSim,
            baselineSim,
            savedInterest,
            savedInsurances,
            savedTotal: savedInterest + savedInsurances,
            savedMonths,
            totalCreditCost,
            firstMonthLifeIns: actualSim.firstMonthLifeIns,
            firstMonthHomeIns: actualSim.firstMonthHomeIns,
            firstMonthBankExtras,
            hoaMonthly,
            firstMonthMonthlyHousingCost,
            firstMonthAllInOutlay,
            stressTest,
            recast,
            inflation
        };
    }

    function calcRecastVsRent(inputs, actualSim, baselineSim, hoaMonthly) {
        const horizonYears = Math.max(
            C.RECAST_HORIZON_YEARS,
            Math.ceil(baselineSim.contractMonths / C.CALC_LIMITS.MONTHS_IN_YEAR)
        );
        const totalHorizonMonths = baselineSim.contractMonths;
        const rentMonthly = Math.max(0, Number(inputs.rentMonthly) || 0);
        const indexRent = Boolean(inputs.indexRentWithInflation);
        const inflationRate = clamp(
            Number(inputs.inflationPct) || 0,
            C.CALC_LIMITS.MIN_INFLATION_PCT,
            C.CALC_LIMITS.MAX_INFLATION_PCT
        ) / 100;

        const labels = [];
        const recastSeries = [];
        const baselineSeries = [];
        const rentSeries = [];
        let breakevenYear = null;

        const startYM = parseStartYearMonth(inputs.startDate);
        let intersection = null;

        const isDecreasing = (inputs.installmentType || C.INSTALLMENT_TYPES.EQUAL) === C.INSTALLMENT_TYPES.DECREASING;

        for (let y = 0; y <= horizonYears; y++) {
            labels.push('Rok ' + y);
            const monthIdx = y * C.CALC_LIMITS.MONTHS_IN_YEAR;
            const remMonths = totalHorizonMonths - monthIdx;

            let remBalanceActual = actualSim.principal;
            if (monthIdx > 0) {
                const row = actualSim.rows[monthIdx - 1];
                remBalanceActual = row ? row.balance : 0;
            }

            let remBalanceBase = baselineSim.principal;
            if (monthIdx > 0) {
                const rowB = baselineSim.rows[monthIdx - 1];
                remBalanceBase = rowB ? rowB.balance : 0;
            }

            const activeActual = remBalanceActual > C.CALC_LIMITS.EPSILON_BALANCE && remMonths > 0;
            const activeBase = remBalanceBase > C.CALC_LIMITS.EPSILON_BALANCE && remMonths > 0;

            const newMortgageActual = activeActual
                ? (isDecreasing
                    ? (remBalanceActual / remMonths) + remBalanceActual * actualSim.monthlyRate
                    : calcAnnuityPayment(remBalanceActual, actualSim.monthlyRate, remMonths))
                : 0;
            const lifeActual = activeActual ? calcMonthlyLifeInsurance(remBalanceActual, inputs) : 0;
            const homeActual = calcMonthlyHomeInsurance(remBalanceActual, inputs, activeActual);
            const totalActual = Math.round(newMortgageActual + lifeActual + homeActual + hoaMonthly);

            const baseMortgage = activeBase
                ? (isDecreasing
                    ? (remBalanceBase / remMonths) + remBalanceBase * baselineSim.monthlyRate
                    : calcAnnuityPayment(remBalanceBase, baselineSim.monthlyRate, remMonths))
                : 0;
            const lifeBase = activeBase ? calcMonthlyLifeInsurance(remBalanceBase, inputs) : 0;
            const homeBase = calcMonthlyHomeInsurance(remBalanceBase, inputs, activeBase);
            const totalBase = Math.round(baseMortgage + lifeBase + homeBase + hoaMonthly);

            const rentAtYear = indexRent
                ? Math.round(rentMonthly * Math.pow(1 + inflationRate, y))
                : Math.round(rentMonthly);

            recastSeries.push(totalActual);
            baselineSeries.push(totalBase);
            rentSeries.push(rentAtYear);

            if (breakevenYear === null && rentMonthly > 0 && totalActual <= rentAtYear) {
                breakevenYear = y;
                if (y === 0) {
                    intersection = {
                        exactYear: 0,
                        exactMonths: 0,
                        value: totalActual,
                        dateLabel: formatMonthLabelFast(startYM.year, startYM.month, 0)
                    };
                } else {
                    const prevVal = recastSeries[y - 1];
                    const prevRent = rentSeries[y - 1];
                    const prevDiff = prevVal - prevRent;
                    const currDiff = totalActual - rentAtYear;
                    const denom = prevDiff - currDiff;
                    const frac = denom > 0 ? clamp(prevDiff / denom, 0, 1) : 1;
                    const exactYear = (y - 1) + frac;
                    const exactMonths = Math.round(exactYear * C.CALC_LIMITS.MONTHS_IN_YEAR);
                    const crossVal = Math.round(prevRent + frac * (rentAtYear - prevRent));
                    intersection = {
                        exactYear,
                        exactMonths,
                        value: crossVal,
                        dateLabel: formatMonthLabelFast(startYM.year, startYM.month, exactMonths)
                    };
                }
            }
        }

        const checkpointIdx = Math.min(C.RECAST_CHECKPOINT_YEAR, recastSeries.length - 1);
        return {
            labels,
            recastSeries,
            baselineSeries,
            rentSeries,
            breakevenYear,
            intersection,
            indexRentWithInflation: indexRent,
            inflationPct: inflationRate * 100,
            costAt5Years: recastSeries[checkpointIdx] || 0,
            monthlyOwnershipExtras: Math.round(
                calcMonthlyHomeInsurance(actualSim.principal, inputs, true) + hoaMonthly
            )
        };
    }

    function calcInflationAnalysis(inputs, actualSim, startup, rrsoPct) {
        const inflationPct = clamp(
            Number(inputs.inflationPct) || 0,
            C.CALC_LIMITS.MIN_INFLATION_PCT,
            C.CALC_LIMITS.MAX_INFLATION_PCT
        );
        const pi = inflationPct / 100;
        const rows = actualSim.rows || [];
        const recurringExtra = Math.max(0, Number(inputs.monthlyOverpayment) || 0);
        const monthsInYear = C.CALC_LIMITS.MONTHS_IN_YEAR;

        let realTotalCreditCost = startup.commissionAmt;
        for (let i = 0; i < rows.length; i++) {
            const r = rows[i];
            const discount = Math.pow(1 + pi, r.month / monthsInYear);
            realTotalCreditCost += (r.payment + r.lifeIns + r.homeIns) / discount;
        }

        const nominalTotalCreditCost =
            actualSim.totalPaid +
            startup.commissionAmt +
            actualSim.totalBankInsurances;
        const realInterestAndFees = realTotalCreditCost - actualSim.principal;
        const realEffectiveRatePct = ((1 + (rrsoPct / 100)) / (1 + pi) - 1) * 100;

        const totalMonths = rows.length;
        const totalYears = Math.ceil(totalMonths / monthsInYear);
        // Use penultimate month as last full recurring installment to avoid a small stub drop on final month
        const lastFullIdx = totalMonths > 1 ? totalMonths - 2 : 0;

        function getRecurringPaymentAt(idx) {
            if (!rows.length) return 0;
            const row = rows[clamp(idx, 0, rows.length - 1)];
            return row.contractualPayment + recurringExtra;
        }

        const labels = [];
        const nominalSeries = [];
        const realSeries = [];

        if (totalMonths > 0) {
            const startNominal = getRecurringPaymentAt(0);
            labels.push('START');
            nominalSeries.push(Math.round(startNominal));
            realSeries.push(Math.round(startNominal));

            for (let y = 1; y <= totalYears; y++) {
                const isFinal = y === totalYears;
                const sampleMonth = isFinal ? totalMonths : y * monthsInYear;
                const sampleIdx = isFinal ? lastFullIdx : Math.min(lastFullIdx, y * monthsInYear - 1);
                const nomVal = getRecurringPaymentAt(sampleIdx);
                const realVal = nomVal / Math.pow(1 + pi, sampleMonth / monthsInYear);

                labels.push('R' + y);
                nominalSeries.push(Math.round(nomVal));
                realSeries.push(Math.round(realVal));
            }
        }

        // Dynamic mid-loan checkpoint: Year 10 for long loans, or midpoint year for shorter loans
        const checkpointYear = totalYears >= C.INFLATION_CHECKPOINT_YEAR
            ? C.INFLATION_CHECKPOINT_YEAR
            : Math.max(1, Math.floor(totalYears / 2));
        const checkpointNominal = nominalSeries[checkpointYear] || 0;
        const checkpointReal = realSeries[checkpointYear] || 0;

        const startPayment = nominalSeries[0] || 0;
        const finalNominal = nominalSeries[nominalSeries.length - 1] || 0;
        const finalReal = realSeries[realSeries.length - 1] || 0;
        const burdenDropPct = startPayment > 0
            ? Math.round((1 - finalReal / startPayment) * 100)
            : 0;

        return {
            inflationPct,
            labels,
            nominalSeries,
            realSeries,
            nominalTotalCreditCost,
            realTotalCreditCost,
            realInterestAndFees,
            realEffectiveRatePct,
            checkpointYear,
            checkpointNominal,
            checkpointReal,
            startPayment,
            finalNominal,
            finalReal,
            burdenDropPct,
            totalMonths
        };
    }

    function pluralizePl(n, one, few, many) {
        const abs = Math.abs(Math.round(n));
        if (abs === 1) return abs + ' ' + one;
        const mod10 = abs % 10;
        const mod100 = abs % 100;
        if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) {
            return abs + ' ' + few;
        }
        return abs + ' ' + many;
    }

    function formatDuration(months) {
        if (!Number.isFinite(months) || months <= 0) return '0 mies.';
        const years = Math.floor(months / C.CALC_LIMITS.MONTHS_IN_YEAR);
        const remMonths = months % C.CALC_LIMITS.MONTHS_IN_YEAR;
        const parts = [];
        if (years > 0) parts.push(pluralizePl(years, 'rok', 'lata', 'lat'));
        if (remMonths > 0) parts.push(pluralizePl(remMonths, 'mies.', 'mies.', 'mies.'));
        return parts.join(' ');
    }

    function formatMoney(value, currencyCode, exact) {
        const curr = C.CURRENCIES[currencyCode] || C.CURRENCIES.PLN;
        const key = curr.code + ':' + (exact ? '2' : '0');
        let formatter = moneyFormatterCache[key];
        if (!formatter) {
            formatter = new Intl.NumberFormat(curr.locale, {
                style: 'currency',
                currency: curr.code,
                minimumFractionDigits: exact ? 2 : 0,
                maximumFractionDigits: exact ? 2 : 0
            });
            moneyFormatterCache[key] = formatter;
        }
        return formatter.format(Number.isFinite(value) ? value : 0);
    }

    function formatPercent(value, decimals) {
        const places = typeof decimals === 'number' ? decimals : 2;
        const num = Number.isFinite(value) ? value : 0;
        return num.toFixed(places).replace('.', ',') + '%';
    }

    global.RataZeroMath = Object.freeze({
        clamp,
        getNominalMonthlyRate,
        calcAnnuityPayment,
        resolveAnnualNominalRate,
        calcDownPaymentBreakdown,
        calcStartupCosts,
        simulateLoan,
        runFastPreview,
        runFullAnalysis,
        pluralizePl,
        formatDuration,
        formatMoney,
        formatPercent
    });
})(window);
