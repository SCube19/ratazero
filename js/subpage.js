/**
 * RataZero — Shared lightweight header controller for editorial & legal subpages.
 * Keeps theme toggle and saved Comparator count badge consistent with index.html.
 */
(function initSubpageChrome(global) {
    'use strict';

    const THEME_KEY = 'ratazero_theme_v1';
    const SCENARIOS_KEY = 'ratazero_scenarios_v1';

    function loadTheme() {
        try {
            const saved = global.localStorage.getItem(THEME_KEY);
            if (saved === 'dark' || saved === 'light') return saved;
        } catch (_err) {
            // Ignore restricted storage
        }
        return global.matchMedia && global.matchMedia('(prefers-color-scheme: dark)').matches
            ? 'dark'
            : 'light';
    }

    function applyTheme(theme) {
        const next = theme === 'dark' ? 'dark' : 'light';
        document.documentElement.setAttribute('data-theme', next);
        try {
            global.localStorage.setItem(THEME_KEY, next);
        } catch (_err) {
            // Ignore
        }
        const sun = document.getElementById('themeIconSun');
        const moon = document.getElementById('themeIconMoon');
        const btn = document.getElementById('themeToggleBtn');
        if (sun && moon) {
            sun.classList.toggle('hidden', next !== 'dark');
            moon.classList.toggle('hidden', next === 'dark');
        }
        if (btn) {
            btn.setAttribute('aria-label', next === 'dark' ? 'Przełącz na tryb jasny' : 'Przełącz na tryb ciemny');
        }
    }

    function syncComparatorBadge() {
        const badge = document.getElementById('navCompareBadge');
        if (!badge) return;
        try {
            const raw = global.localStorage.getItem(SCENARIOS_KEY);
            const list = raw ? JSON.parse(raw) : [];
            const count = Array.isArray(list) ? list.length : 0;
            badge.textContent = String(count);
            badge.classList.toggle('hidden', count === 0);
        } catch (_err) {
            badge.classList.add('hidden');
        }
    }

    document.addEventListener('DOMContentLoaded', function onReady() {
        applyTheme(loadTheme());
        syncComparatorBadge();

        const btn = document.getElementById('themeToggleBtn');
        if (btn) {
            btn.addEventListener('click', function onToggle() {
                const current = document.documentElement.getAttribute('data-theme');
                applyTheme(current === 'dark' ? 'light' : 'dark');
            });
        }
    });
})(window);
