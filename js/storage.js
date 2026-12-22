/**
 * RataZero — Client-side persistence (localStorage).
 * No server or external database required; all user data stays locally in the browser.
 */
(function initStorage(global) {
    'use strict';

    const C = global.RataZeroConstants;

    // --- Private helpers ---

    function safeGetJson(key, fallback) {
        try {
            const raw = global.localStorage.getItem(key);
            if (!raw) return fallback;
            return JSON.parse(raw);
        } catch (_err) {
            return fallback;
        }
    }

    function safeSetJson(key, value) {
        try {
            global.localStorage.setItem(key, JSON.stringify(value));
            return true;
        } catch (_err) {
            return false;
        }
    }

    // --- Public API ---

    function loadScenarios() {
        const list = safeGetJson(C.STORAGE_KEYS.SCENARIOS, []);
        return Array.isArray(list) ? list : [];
    }

    function saveScenarios(scenarios) {
        return safeSetJson(C.STORAGE_KEYS.SCENARIOS, scenarios.slice(0, C.MAX_SAVED_SCENARIOS));
    }

    function loadLastInputs() {
        return safeGetJson(C.STORAGE_KEYS.LAST_INPUTS, null);
    }

    function saveLastInputs(inputs) {
        return safeSetJson(C.STORAGE_KEYS.LAST_INPUTS, inputs);
    }

    function loadTheme() {
        try {
            const saved = global.localStorage.getItem(C.STORAGE_KEYS.THEME);
            if (saved === 'light' || saved === 'dark') return saved;
        } catch (_err) {
            // Fallback to OS preference
        }
        return global.matchMedia && global.matchMedia('(prefers-color-scheme: dark)').matches
            ? 'dark'
            : 'light';
    }

    function saveTheme(theme) {
        try {
            global.localStorage.setItem(C.STORAGE_KEYS.THEME, theme);
        } catch (_err) {
            // Ignore restricted storage
        }
    }

    function isConsentNoticeDismissed() {
        try {
            return global.localStorage.getItem(C.STORAGE_KEYS.CONSENT_NOTICE) === 'accepted';
        } catch (_err) {
            return false;
        }
    }

    function dismissConsentNotice() {
        try {
            global.localStorage.setItem(C.STORAGE_KEYS.CONSENT_NOTICE, 'accepted');
        } catch (_err) {
            // Ignore restricted storage
        }
    }

    global.RataZeroStorage = Object.freeze({
        loadScenarios,
        saveScenarios,
        loadLastInputs,
        saveLastInputs,
        loadTheme,
        saveTheme,
        isConsentNoticeDismissed,
        dismissConsentNotice
    });
})(window);
