/**
 * RataZero — Privacy-first Google Analytics 4 (GA4) / Google Tag Manager (GTM)
 * with strict RODO Consent Mode v2.
 *
 * Single place to manage analytics across all 5 pages of ratazero.pl:
 *   - Supports both direct GA4 / Google Tag IDs ('G-...', 'GT-...')
 *     and Google Tag Manager containers ('GTM-...').
 *
 * Strict EU / Polish RODO behavior:
 *   - Zero scripts or _ga cookies load until the user clicks "Akceptuj analitykę".
 *   - Equal "Tylko niezbędne" (Reject) and "Akceptuj analitykę" (Accept) choices.
 *   - Consent can be changed or revoked anytime via "Prywatność" in the footer.
 *   - Custom events NEVER transmit financial inputs (amounts, income, offer names).
 */
(function initAnalytics(global) {
    'use strict';

    // --- Configuration (supports 'GTM-...', 'G-...', or 'GT-...') ---

    const ANALYTICS_CONFIG = Object.freeze({
        enabled: true,
        tagId: 'GTM-KTDFSX5M'
    });

    const CONSENT_STORAGE_KEY = 'ratazero_analytics_consent_v1';
    const CONSENT_VALUES = Object.freeze({
        GRANTED: 'granted',
        DENIED: 'denied'
    });
    const PLACEHOLDER_IDS = Object.freeze(['G-XXXXXXXXXX', 'GTM-XXXXXXXX']);
    const VALID_TAG_ID_PATTERN = /^(G|GT|GTM)-[A-Z0-9]{4,}$/i;
    const GTM_PREFIX = 'GTM-';
    const CONSENT_WAIT_MS = 500;

    let scriptLoaded = false;

    // --- Private helpers ---

    function isGtmContainer(tagId) {
        return typeof tagId === 'string' && tagId.toUpperCase().indexOf(GTM_PREFIX) === 0;
    }

    function isConfigured() {
        const id = ANALYTICS_CONFIG.tagId;
        return Boolean(
            ANALYTICS_CONFIG.enabled &&
            id &&
            PLACEHOLDER_IDS.indexOf(id) === -1 &&
            VALID_TAG_ID_PATTERN.test(id)
        );
    }

    function readConsent() {
        try {
            const val = global.localStorage.getItem(CONSENT_STORAGE_KEY);
            if (val === CONSENT_VALUES.GRANTED || val === CONSENT_VALUES.DENIED) {
                return val;
            }
        } catch (_err) {
            // Ignore restricted storage
        }
        return null;
    }

    function writeConsent(value) {
        try {
            global.localStorage.setItem(CONSENT_STORAGE_KEY, value);
        } catch (_err) {
            // Ignore restricted storage
        }
    }

    function ensureGtagStub() {
        global.dataLayer = global.dataLayer || [];
        if (typeof global.gtag !== 'function') {
            global.gtag = function gtag() {
                global.dataLayer.push(arguments);
            };
        }
    }

    function clearGaCookies() {
        const cookieStr = document.cookie || '';
        if (!cookieStr) return;
        const host = global.location.hostname || '';
        const hostParts = host.split('.');
        const domains = ['', host];
        if (hostParts.length >= 2) {
            domains.push('.' + hostParts.slice(-2).join('.'));
        }

        const pairs = cookieStr.split(';');
        for (let i = 0; i < pairs.length; i++) {
            const name = pairs[i].split('=')[0].trim();
            if (!name || (name !== '_ga' && name.indexOf('_ga_') !== 0 && name !== '_gid')) {
                continue;
            }
            for (let d = 0; d < domains.length; d++) {
                const domainAttr = domains[d] ? '; domain=' + domains[d] : '';
                document.cookie = name + '=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/' + domainAttr + '; SameSite=Lax';
            }
        }
    }

    function loadAnalyticsScript() {
        if (scriptLoaded || !isConfigured()) return;
        scriptLoaded = true;

        const tagId = ANALYTICS_CONFIG.tagId;
        ensureGtagStub();

        global.gtag('consent', 'default', {
            ad_storage: 'denied',
            ad_user_data: 'denied',
            ad_personalization: 'denied',
            analytics_storage: 'denied',
            wait_for_update: CONSENT_WAIT_MS
        });
        global.gtag('consent', 'update', {
            analytics_storage: 'granted'
        });

        const script = document.createElement('script');
        script.async = true;

        if (isGtmContainer(tagId)) {
            global.gtag('js', new Date());
            global.dataLayer.push({ 'gtm.start': new Date().getTime(), event: 'gtm.js' });
            script.src = 'https://www.googletagmanager.com/gtm.js?id=' + encodeURIComponent(tagId);
            document.head.appendChild(script);
        } else {
            script.src = 'https://www.googletagmanager.com/gtag/js?id=' + encodeURIComponent(tagId);
            document.head.appendChild(script);
            global.gtag('js', new Date());
            global.gtag('config', tagId, {
                anonymize_ip: true,
                allow_google_signals: false,
                allow_ad_personalization_signals: false
            });
        }
    }

    function ensureBannerElement() {
        let banner = document.getElementById('consentBanner');
        if (banner) return banner;

        banner = document.createElement('div');
        banner.id = 'consentBanner';
        banner.className = 'consent-banner hidden';
        banner.setAttribute('role', 'dialog');
        banner.setAttribute('aria-live', 'polite');
        banner.setAttribute('aria-label', 'Ustawienia prywatności i analityki');
        banner.innerHTML =
            '<p class="consent-text">' +
                '<strong>Prywatność i statystyki:</strong> Twoje wyliczenia zapisują się wyłącznie lokalnie (<code>localStorage</code>) i nigdy nie trafiają na serwer. ' +
                'Za Twoją zgodą możemy zliczać anonimowe statystyki odwiedzin (Google Analytics 4), aby rozwijać kalkulator. ' +
                '<a href="polityka-prywatnosci.html">Polityka prywatności</a>.' +
            '</p>' +
            '<div class="consent-actions">' +
                '<button id="consentRejectBtn" type="button" class="btn-secondary btn-sm">Tylko niezbędne</button>' +
                '<button id="consentAcceptBtn" type="button" class="btn-primary btn-sm">Akceptuj analitykę</button>' +
            '</div>';
        document.body.appendChild(banner);
        return banner;
    }

    function applyConsentChoice(choice) {
        writeConsent(choice);
        const banner = document.getElementById('consentBanner');
        if (banner) banner.classList.add('hidden');

        if (choice === CONSENT_VALUES.GRANTED) {
            loadAnalyticsScript();
            return;
        }

        if (typeof global.gtag === 'function') {
            global.gtag('consent', 'update', {
                analytics_storage: 'denied'
            });
        }
        clearGaCookies();
    }

    function initUi() {
        const banner = ensureBannerElement();
        const acceptBtn = document.getElementById('consentAcceptBtn');
        const rejectBtn = document.getElementById('consentRejectBtn');
        const reopenBtn = document.getElementById('openConsentBtn');

        if (acceptBtn) {
            acceptBtn.addEventListener('click', function onAccept() {
                applyConsentChoice(CONSENT_VALUES.GRANTED);
            });
        }
        if (rejectBtn) {
            rejectBtn.addEventListener('click', function onReject() {
                applyConsentChoice(CONSENT_VALUES.DENIED);
            });
        }
        if (reopenBtn) {
            reopenBtn.addEventListener('click', function onReopen() {
                banner.classList.remove('hidden');
            });
        }

        if (!isConfigured()) return;

        const saved = readConsent();
        if (saved === CONSENT_VALUES.GRANTED) {
            loadAnalyticsScript();
        } else if (saved === null) {
            banner.classList.remove('hidden');
        }
    }

    // --- Public API ---

    function trackEvent(eventName, params) {
        if (!isConfigured() || !scriptLoaded || readConsent() !== CONSENT_VALUES.GRANTED) {
            return;
        }
        if (!eventName) return;
        const safeParams = params || {};
        if (isGtmContainer(ANALYTICS_CONFIG.tagId)) {
            global.dataLayer = global.dataLayer || [];
            global.dataLayer.push(Object.assign({ event: String(eventName) }, safeParams));
        } else if (typeof global.gtag === 'function') {
            global.gtag('event', String(eventName), safeParams);
        }
    }

    document.addEventListener('DOMContentLoaded', initUi);

    global.RataZeroAnalytics = Object.freeze({
        trackEvent,
        isConfigured,
        getConsent: readConsent
    });
})(window);
