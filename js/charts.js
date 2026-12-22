/**
 * RataZero — High-speed, in-place Chart.js visualizations.
 *
 * Updates existing Chart instances in-place via chart.update('none') instead
 * of destroying and rebuilding canvases — eliminating layout jank and flicker.
 */
(function initCharts(global) {
    'use strict';

    const C = global.RataZeroConstants;
    const M = global.RataZeroMath;

    const instances = {
        balance: null,
        breakdown: null,
        recast: null,
        inflation: null,
        comparator: null
    };

    const instanceMeta = {
        balance: { currency: 'PLN', theme: 'light' },
        breakdown: { currency: 'PLN', theme: 'light' },
        recast: { currency: 'PLN', theme: 'light' },
        inflation: { currency: 'PLN', theme: 'light' },
        comparator: { currency: 'PLN', theme: 'light' }
    };

    // --- Private helpers ---

    function getThemeColors(theme) {
        return theme === 'dark' ? C.CHART_THEMES.dark : C.CHART_THEMES.light;
    }

    function buildChartOptions(colors, currencyCode, stacked, chartKey) {
        return {
            responsive: true,
            maintainAspectRatio: false,
            animation: false,
            interaction: { mode: 'index', intersect: false },
            plugins: {
                legend: {
                    position: 'top',
                    align: 'start',
                    labels: {
                        color: colors.text,
                        boxWidth: 10,
                        boxHeight: 10,
                        padding: 14,
                        font: { family: "'JetBrains Mono', monospace", size: 11, weight: '500' }
                    }
                },
                tooltip: {
                    backgroundColor: colors.tooltipBg,
                    titleColor: colors.tooltipText,
                    bodyColor: colors.tooltipText,
                    footerColor: colors.tooltipText,
                    padding: 12,
                    cornerRadius: 0,
                    displayColors: true,
                    titleFont: { family: "'JetBrains Mono', monospace", size: 11, weight: '700' },
                    bodyFont: { family: "'Space Grotesk', sans-serif", size: 12 },
                    footerFont: { family: "'JetBrains Mono', monospace", size: 11.5, weight: '700' },
                    footerMarginTop: 8,
                    callbacks: {
                        label: function formatTip(ctx) {
                            return ctx.dataset.label + ': ' + M.formatMoney(ctx.parsed.y, currencyCode, false);
                        },
                        footer: function formatFooter(items) {
                            if (!stacked || !items || !items.length) return '';

                            let total = 0;
                            let overpay = 0;
                            for (let i = 0; i < items.length; i++) {
                                const val = Number(items[i].parsed && items[i].parsed.y) || 0;
                                total += val;
                                if (items[i].dataset && items[i].dataset.role === 'overpay') {
                                    overpay += val;
                                }
                            }

                            if (chartKey === 'breakdown') {
                                if (overpay > 0) {
                                    return [
                                        '─────────────────',
                                        'RATA W BANKU: ' + M.formatMoney(total - overpay, currencyCode, false),
                                        'SUMA WPŁATY:  ' + M.formatMoney(total, currencyCode, false)
                                    ];
                                }
                                return [
                                    '─────────────────',
                                    'SUMA RATY: ' + M.formatMoney(total, currencyCode, false)
                                ];
                            }

                            if (chartKey === 'comparator') {
                                return [
                                    '─────────────────',
                                    'KOSZT CAŁKOWITY: ' + M.formatMoney(total, currencyCode, false)
                                ];
                            }
                            return '';
                        }
                    }
                }
            },
            scales: {
                x: {
                    stacked: Boolean(stacked),
                    grid: { display: false },
                    border: { color: colors.grid },
                    ticks: {
                        color: colors.mutedText,
                        maxRotation: 0,
                        autoSkipPadding: 14,
                        font: { family: "'JetBrains Mono', monospace", size: 10 }
                    }
                },
                y: {
                    stacked: Boolean(stacked),
                    beginAtZero: true,
                    grid: { color: colors.grid },
                    border: { display: false },
                    ticks: {
                        color: colors.mutedText,
                        font: { family: "'JetBrains Mono', monospace", size: 10 },
                        callback: function formatTick(val) {
                            return M.formatMoney(val, currencyCode, false);
                        }
                    }
                }
            }
        };
    }

    // Custom Chart.js plugin: draws the exact rent-breakeven intersection point & date badge
    const recastIntersectionPlugin = {
        id: 'recastIntersectionMarker',
        afterDatasetsDraw: function drawMarker(chart) {
            const cfg = chart.options && chart.options.plugins && chart.options.plugins.recastIntersectionMarker;
            if (!cfg || !cfg.point) return;

            const pt = cfg.point;
            const colors = cfg.colors;
            const xScale = chart.scales.x;
            const yScale = chart.scales.y;
            const area = chart.chartArea;
            if (!xScale || !yScale || !area) return;

            const maxIdx = Math.max(0, (chart.data.labels ? chart.data.labels.length - 1 : 0));
            const baseIdx = Math.min(maxIdx, Math.floor(pt.exactYear));
            const nextIdx = Math.min(maxIdx, baseIdx + 1);
            const frac = pt.exactYear - baseIdx;

            const x0 = xScale.getPixelForValue(baseIdx);
            const x1 = xScale.getPixelForValue(nextIdx);
            const px = x0 + frac * (x1 - x0);
            const py = yScale.getPixelForValue(pt.value);
            if (!Number.isFinite(px) || !Number.isFinite(py)) return;

            const ctx = chart.ctx;
            ctx.save();

            // Vertical dashed drop line to X axis
            ctx.beginPath();
            ctx.setLineDash([3, 3]);
            ctx.strokeStyle = colors.rentLine;
            ctx.lineWidth = 1.25;
            ctx.moveTo(px, py);
            ctx.lineTo(px, area.bottom);
            ctx.stroke();
            ctx.setLineDash([]);

            // Outer ring + filled terracotta center dot
            ctx.beginPath();
            ctx.arc(px, py, 6.5, 0, Math.PI * 2);
            ctx.fillStyle = colors.tooltipText;
            ctx.fill();
            ctx.lineWidth = 2;
            ctx.strokeStyle = colors.tooltipBg;
            ctx.stroke();

            ctx.beginPath();
            ctx.arc(px, py, 3.6, 0, Math.PI * 2);
            ctx.fillStyle = colors.rentLine;
            ctx.fill();

            // Callout label box with exact crossing date & monthly value
            const labelText = 'PRÓG: ' + pt.dateLabel.toUpperCase() + ' · ' + M.formatMoney(pt.value, cfg.currencyCode, false);
            ctx.font = "700 10.5px 'JetBrains Mono', monospace";
            const padX = 8;
            const boxH = 22;
            const textW = ctx.measureText(labelText).width;
            const boxW = textW + padX * 2;

            let bx = px - boxW * 0.5;
            if (bx < area.left + 4) bx = area.left + 4;
            if (bx + boxW > area.right - 4) bx = area.right - boxW - 4;

            let by = py - boxH - 12;
            if (by < area.top + 4) {
                by = py + 12;
            }

            ctx.fillStyle = colors.tooltipBg;
            ctx.fillRect(bx, by, boxW, boxH);
            ctx.strokeStyle = colors.rentLine;
            ctx.lineWidth = 1.25;
            ctx.strokeRect(bx, by, boxW, boxH);

            ctx.fillStyle = colors.tooltipText;
            ctx.textBaseline = 'middle';
            ctx.textAlign = 'left';
            ctx.fillText(labelText, bx + padX, by + boxH * 0.5 + 0.5);

            ctx.restore();
        }
    };

    function upsertChart(key, canvasEl, type, labels, datasets, stacked, currencyCode, theme, extraConfig) {
        if (!canvasEl || typeof global.Chart === 'undefined') return;
        const colors = getThemeColors(theme);
        const existing = instances[key];

        if (existing && existing.canvas === canvasEl) {
            existing.data.labels = labels;
            existing.data.datasets = datasets;

            if (instanceMeta[key].theme !== theme || instanceMeta[key].currency !== currencyCode) {
                existing.options = buildChartOptions(colors, currencyCode, stacked, key);
                instanceMeta[key].theme = theme;
                instanceMeta[key].currency = currencyCode;
            }
            if (extraConfig && extraConfig.pluginOptionName) {
                existing.options.plugins[extraConfig.pluginOptionName] = extraConfig.pluginOptionValue;
            }
            existing.update('none');
            return;
        }

        if (existing) {
            existing.destroy();
        }
        instanceMeta[key] = { currency: currencyCode, theme };
        const options = buildChartOptions(colors, currencyCode, stacked, key);
        if (extraConfig && extraConfig.pluginOptionName) {
            options.plugins[extraConfig.pluginOptionName] = extraConfig.pluginOptionValue;
        }
        instances[key] = new global.Chart(canvasEl, {
            type,
            data: { labels, datasets },
            options,
            plugins: extraConfig && extraConfig.plugins ? extraConfig.plugins : []
        });
    }

    // --- Public API ---

    function renderBalanceCurve(canvasEl, analysis, currencyCode, theme) {
        const colors = getThemeColors(theme);
        const maxYears = Math.ceil(
            Math.max(analysis.baselineSim.months, analysis.actualSim.months) /
            C.CALC_LIMITS.MONTHS_IN_YEAR
        );

        const labels = [];
        const baseBalances = [];
        const actualBalances = [];

        for (let y = 0; y <= maxYears; y++) {
            labels.push(y === 0 ? 'START' : 'R' + y);
            const idx = y * C.CALC_LIMITS.MONTHS_IN_YEAR - 1;
            if (y === 0) {
                baseBalances.push(Math.round(analysis.baselineSim.principal));
                actualBalances.push(Math.round(analysis.actualSim.principal));
            } else {
                const bRow = analysis.baselineSim.rows[idx];
                const aRow = analysis.actualSim.rows[idx];
                baseBalances.push(bRow ? Math.round(bRow.balance) : 0);
                actualBalances.push(aRow ? Math.round(aRow.balance) : 0);
            }
        }

        const datasets = [
            {
                label: 'SALDO Z NADPŁATAMI',
                data: actualBalances,
                borderColor: colors.overpayLine,
                backgroundColor: colors.overpayFill,
                fill: true,
                tension: 0.12,
                borderWidth: 2.5,
                pointRadius: 0,
                pointHoverRadius: 4
            }
        ];

        if (analysis.actualSim.totalOverpayments > 0) {
            datasets.push({
                label: 'SALDO BAZOWE (BEZ NADPŁAT)',
                data: baseBalances,
                borderColor: colors.baselineLine,
                borderDash: [5, 4],
                borderWidth: 1.8,
                fill: false,
                tension: 0.12,
                pointRadius: 0,
                pointHoverRadius: 4
            });
        }

        upsertChart('balance', canvasEl, 'line', labels, datasets, false, currencyCode, theme);
    }

    function renderBreakdownChart(canvasEl, analysis, viewMode, monthlyOffsetYears, currencyCode, theme) {
        const colors = getThemeColors(theme);
        const rows = analysis.actualSim.rows;
        const labels = [];
        const principalData = [];
        const interestData = [];
        const overpayData = [];

        if (viewMode === C.VIEW_MODES.YEARLY) {
            const byYear = {};
            for (let i = 0; i < rows.length; i++) {
                const r = rows[i];
                if (!byYear[r.year]) byYear[r.year] = { regP: 0, overP: 0, i: 0 };
                byYear[r.year].regP += r.regularPrincipal;
                byYear[r.year].overP += r.overpayment;
                byYear[r.year].i += r.interest;
            }
            const years = Object.keys(byYear).map(Number).sort(function cmp(a, b) { return a - b; });
            for (let i = 0; i < years.length; i++) {
                const y = years[i];
                labels.push('R' + y);
                principalData.push(Math.round(byYear[y].regP));
                overpayData.push(Math.round(byYear[y].overP));
                interestData.push(Math.round(byYear[y].i));
            }
        } else {
            const startIdx = Math.max(0, monthlyOffsetYears * C.CALC_LIMITS.MONTHS_IN_YEAR);
            const endIdx = Math.min(rows.length, startIdx + C.CALC_LIMITS.MAX_MONTHLY_CHART_BARS);
            for (let i = startIdx; i < endIdx; i++) {
                const r = rows[i];
                labels.push(r.dateLabel);
                principalData.push(Math.round(r.regularPrincipal));
                overpayData.push(Math.round(r.overpayment));
                interestData.push(Math.round(r.interest));
            }
        }

        const datasets = [
            {
                label: 'KAPITAŁ BAZOWY',
                data: principalData,
                backgroundColor: colors.principal,
                borderRadius: 0
            },
            {
                label: 'ODSETKI',
                data: interestData,
                backgroundColor: colors.interest,
                borderRadius: 0
            }
        ];

        if (overpayData.some(function gt0(v) { return v > 0; })) {
            datasets.splice(1, 0, {
                label: 'NADPŁATA KAPITAŁU',
                role: 'overpay',
                data: overpayData,
                backgroundColor: colors.overpay,
                borderRadius: 0
            });
        }

        upsertChart('breakdown', canvasEl, 'bar', labels, datasets, true, currencyCode, theme);
    }

    function renderRecastChart(canvasEl, analysis, currencyCode, theme) {
        const colors = getThemeColors(theme);
        const recast = analysis.recast;
        if (!recast) return;

        const datasets = [
            {
                label: 'KREDYT + OPŁATY (PO NADPŁATACH)',
                data: recast.recastSeries,
                borderColor: colors.overpayLine,
                backgroundColor: colors.overpayFill,
                fill: true,
                tension: 0,
                borderWidth: 2.5,
                pointRadius: 0,
                pointHoverRadius: 4
            },
            {
                label: 'BAZOWY KOSZT (BEZ NADPŁAT)',
                data: recast.baselineSeries,
                borderColor: colors.baselineLine,
                borderDash: [5, 4],
                borderWidth: 1.8,
                fill: false,
                tension: 0,
                pointRadius: 0
            },
            {
                label: recast.indexRentWithInflation
                    ? 'NAJEM (+' + M.formatPercent(recast.inflationPct, 1) + '/ROK)'
                    : 'OBECNY NAJEM (STAŁY)',
                data: recast.rentSeries,
                borderColor: colors.rentLine,
                borderDash: [3, 3],
                borderWidth: 2,
                fill: false,
                pointRadius: 0
            }
        ];

        upsertChart('recast', canvasEl, 'line', recast.labels, datasets, false, currencyCode, theme, {
            plugins: [recastIntersectionPlugin],
            pluginOptionName: 'recastIntersectionMarker',
            pluginOptionValue: {
                point: recast.intersection,
                colors,
                currencyCode
            }
        });
    }

    function renderInflationChart(canvasEl, analysis, currencyCode, theme) {
        const colors = getThemeColors(theme);
        const infl = analysis.inflation;
        if (!infl || !infl.labels.length) return;

        const datasets = [
            {
                label: 'REALNA WARTOŚĆ WPŁATY (DZISIEJSZE ZŁ)',
                data: infl.realSeries,
                borderColor: colors.overpayLine,
                backgroundColor: colors.overpayFill,
                fill: true,
                tension: 0.14,
                borderWidth: 2.5,
                pointRadius: 0,
                pointHoverRadius: 4
            },
            {
                label: 'WPŁATA NOMINALNA (PRZELEW DO BANKU)',
                data: infl.nominalSeries,
                borderColor: colors.baselineLine,
                borderDash: [5, 4],
                borderWidth: 1.8,
                fill: false,
                tension: 0.08,
                pointRadius: 0,
                pointHoverRadius: 4
            }
        ];

        upsertChart('inflation', canvasEl, 'line', infl.labels, datasets, false, currencyCode, theme);
    }

    function renderComparatorChart(canvasEl, evaluatedScenarios, currencyCode, theme) {
        if (!evaluatedScenarios.length) {
            if (instances.comparator) {
                instances.comparator.destroy();
                instances.comparator = null;
            }
            return;
        }

        const colors = getThemeColors(theme);
        const labels = evaluatedScenarios.map(function mapLabel(item) {
            return item.name.length > 26 ? item.name.slice(0, 25) + '…' : item.name;
        });

        const datasets = [
            {
                label: 'KAPITAŁ',
                data: evaluatedScenarios.map(function p(x) { return Math.round(x.analysis.actualSim.principal); }),
                backgroundColor: colors.principal,
                borderRadius: 0
            },
            {
                label: 'ODSETKI ŁĄCZNIE',
                data: evaluatedScenarios.map(function i(x) { return Math.round(x.analysis.actualSim.totalInterest); }),
                backgroundColor: colors.interest,
                borderRadius: 0
            },
            {
                label: 'PROWIZJA I UBEZPIECZENIA',
                data: evaluatedScenarios.map(function f(x) {
                    return Math.round(x.analysis.startup.commissionAmt + x.analysis.actualSim.totalBankInsurances);
                }),
                backgroundColor: colors.fees,
                borderRadius: 0
            }
        ];

        upsertChart('comparator', canvasEl, 'bar', labels, datasets, true, currencyCode, theme);
    }

    const PRINT_COMPACT_CHART_KEYS = Object.freeze({
        balance: true,
        comparator: true
    });

    function prepareForPrint() {
        const printDpr = Math.max(C.PRINT_CHART_CONFIG.MIN_DPR, global.devicePixelRatio || 1);
        const keys = Object.keys(instances);
        for (let i = 0; i < keys.length; i++) {
            const key = keys[i];
            const chart = instances[key];
            if (!chart || !chart.canvas) continue;
            if (chart._origResize) continue;
            const targetHeight = PRINT_COMPACT_CHART_KEYS[key]
                ? C.PRINT_CHART_CONFIG.HEIGHT_SM_PX
                : C.PRINT_CHART_CONFIG.HEIGHT_PX;
            chart.options.devicePixelRatio = printDpr;
            chart.resize(C.PRINT_CHART_CONFIG.WIDTH_PX, targetHeight);
            chart.update('none');
            // Freeze resize while print preview reflows so ResizeObserver cannot collapse auto-height canvases
            chart._origResize = chart.resize;
            chart.resize = function noopDuringPrint() {};
        }
    }

    function restoreAfterPrint() {
        const screenDpr = global.devicePixelRatio || 1;
        const keys = Object.keys(instances);
        for (let i = 0; i < keys.length; i++) {
            const key = keys[i];
            const chart = instances[key];
            if (!chart || !chart.canvas) continue;
            if (chart._origResize) {
                chart.resize = chart._origResize;
                delete chart._origResize;
            }
            chart.options.devicePixelRatio = screenDpr;
            chart.canvas.style.width = '';
            chart.canvas.style.height = '';
            chart.resize();
            chart.update('none');
        }
    }

    global.RataZeroCharts = Object.freeze({
        renderBalanceCurve,
        renderBreakdownChart,
        renderRecastChart,
        renderInflationChart,
        renderComparatorChart,
        prepareForPrint,
        restoreAfterPrint
    });
})(window);
