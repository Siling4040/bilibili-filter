// ==UserScript==
// @name         bilibili-filter
// @description  Hide AI-generated videos, live-stream cards, ads (feed cards and floating ad), and videos matching title keywords on the bilibili homepage and search
// @version      1.8
// @match        *://www.bilibili.com/
// @match        *://www.bilibili.com/?*
// @match        *://www.bilibili.com/index.html*
// @match        *://search.bilibili.com/*
// @run-at       document-start
// @grant        none
// ==/UserScript==

(function () {
    'use strict';

    // The homepage feed doesn't expose the label, so each video's
    // argue_info (the "含AI生成内容" declaration) is looked up via the view API.
    // Matching is a substring test, so "可能含AI生成内容" is blocked too.
    // Labels seen in argue_info.argue_msg:
    //   含AI生成内容 / 可能含AI生成内容 / 作者声明：该视频使用人工智能合成技术
    const AI_RE = /含AI生成内容|人工智能合成/;
    // Case-insensitive substring filter on video card titles.
    const TITLE_KEYWORDS = ['为什么', '从夯到拉', '锐评'];
    const TITLE_KEYWORDS_LOWER = TITLE_KEYWORDS.filter(Boolean).map((kw) => kw.toLowerCase());
    const TITLE_SEL = '.bili-video-card__info--tit, .title';
    const CARD_SEL = '.feed-card, .bili-feed-card, .bili-video-card, .bili-live-card, .floor-single-card, .recommended-card, .video-list > div';
    // Ad content cards (homepage & search). Matched via outerCard() so the
    // top-of-page adblock-detection bait outside any card container is untouched.
    const AD_SEL = 'a[href*="cm.bilibili.com"], a[data-target-url], .bili-video-card__info--ad, .bili-video-card__info--ad-creative, .bili-video-card__info--rcmd-text';
    const AD_BADGE_RE = /^(?:广告|Ad)$/i;
    // Floating side-palette ad icon/popup (FixedAdCard) and its teleported body card.
    const FLOATING_AD_SEL = '.palette-button-wrap .fixed-card, .adcard, .palette-button-adcard';
    const CACHE_KEY = 'bilibiliFilter.cache.v2';
    const CACHE_TTL = 7 * 24 * 3600 * 1000;
    const MAX_CONCURRENT = 4;
    // Live-stream cards are hidden unconditionally (except on search's own 直播 tab).
    const BLOCK_LIVE = !(location.hostname === 'search.bilibili.com' && location.pathname.startsWith('/live'));

    // Hide checked-and-flagged cards; .bilibili-filter-hidden is set on the outermost card wrapper.
    const HIDDEN_CLASS = 'bilibili-filter-hidden';
    const style = document.createElement('style');
    style.textContent = `.${HIDDEN_CLASS},${FLOATING_AD_SEL}{display:none!important}`;
    (document.head || document.documentElement).appendChild(style);

    let cache = {};
    try { cache = JSON.parse(localStorage.getItem(CACHE_KEY)) || {}; } catch (e) { cache = {}; }
    const now = Date.now();
    for (const k in cache) if (now - cache[k].t > CACHE_TTL) delete cache[k];
    let saveTimer = null;
    function saveCache() {
        clearTimeout(saveTimer);
        saveTimer = setTimeout(() => {
            try { localStorage.setItem(CACHE_KEY, JSON.stringify(cache)); } catch (e) {}
        }, 1000);
    }

    const pending = new Map(); // bvid -> Promise<boolean>
    const queue = [];
    let active = 0;

    function pump() {
        while (active < MAX_CONCURRENT && queue.length) {
            const job = queue.shift();
            active++;
            job().finally(() => { active--; pump(); });
        }
    }

    function isAI(bvid) {
        if (cache[bvid]) return Promise.resolve(cache[bvid].ai);
        if (pending.has(bvid)) return pending.get(bvid);
        const p = new Promise((resolve) => {
            queue.push(async () => {
                try {
                    const r = await fetch('https://api.bilibili.com/x/web-interface/view?bvid=' + bvid,
                        { credentials: 'include' });
                    const j = await r.json();
                    stats.api++;
                    if (j.code !== 0) { stats.apiFail++; stats.lastErr = j.code; resolve(false); return; } // don't cache failures
                    const msg = (j.data && j.data.argue_info && j.data.argue_info.argue_msg) || '';
                    const ai = AI_RE.test(msg);
                    cache[bvid] = { ai, t: Date.now() };
                    saveCache();
                    resolve(ai);
                } catch (e) {
                    stats.apiFail++; stats.lastErr = String(e);
                    resolve(false);
                } finally {
                    pending.delete(bvid);
                }
            });
            pump();
        });
        pending.set(bvid, p);
        return p;
    }

    function outerCard(el) {
        // Climb to the outermost card wrapper so no empty grid slot is left behind.
        let card = el.closest(CARD_SEL);
        if (!card) return null;
        let up;
        while (card.parentElement && (up = card.parentElement.closest(CARD_SEL))) card = up;
        return card;
    }

    function cardTitle(card) {
        const el = card.querySelector(TITLE_SEL);
        if (el) {
            const titled = el.getAttribute('title') ? el : el.querySelector('[title]');
            const t = (titled && titled.getAttribute('title')) || el.textContent || '';
            if (t.trim()) return t;
        }
        const link = card.querySelector('a[href*="/video/BV"][title]');
        if (link && link.getAttribute('title').trim()) return link.getAttribute('title');
        const img = card.querySelector('img[alt]');
        return (img && img.getAttribute('alt')) || '';
    }

    function matchTitleKeyword(title) {
        if (!title || !TITLE_KEYWORDS_LOWER.length) return false;
        const lower = title.toLowerCase();
        return TITLE_KEYWORDS_LOWER.some((kw) => lower.includes(kw));
    }

    const stats = { scans: 0, cards: 0, live: 0, ad: 0, title: 0, hidden: 0, api: 0, apiFail: 0 };
    function setHidden(card, bvid, hide) {
        if (card.dataset.bilibiliFilterKey !== bvid) return;
        card.classList.toggle(HIDDEN_CLASS, hide);
        relayout(card.parentElement);
    }

    // Bilibili styles grid items by DOM position (:nth-of-type margin-top, and
    // display:none past the Nth card). A display:none card still counts, so
    // the following cards get the wrong slot's style. Fix: give the k-th
    // *visible* item the style that the k-th DOM slot naturally has.
    const touched = new Set();
    function relayout(container) {
        if (!container) return;
        const kids = [...container.children];
        // 1. reset our overrides and measure the natural per-slot style
        const hidden = kids.map((k) => k.classList.contains(HIDDEN_CLASS));
        kids.forEach((k) => {
            if (k.dataset.bilibiliFilterSlot) {
                k.style.removeProperty('margin-top');
                k.style.removeProperty('display');
                delete k.dataset.bilibiliFilterSlot;
            }
            k.classList.remove(HIDDEN_CLASS);
        });
        const slots = kids.map((k) => {
            const cs = getComputedStyle(k);
            return { mt: cs.marginTop, display: cs.display };
        });
        kids.forEach((k, i) => { if (hidden[i]) k.classList.add(HIDDEN_CLASS); });
        if (!hidden.some(Boolean)) { touched.delete(container); return; }
        touched.add(container);
        // 2. map visible items onto slots in order
        let j = 0;
        kids.forEach((k, i) => {
            if (hidden[i]) return;
            const slot = slots[j++];
            k.dataset.bilibiliFilterSlot = '1';
            k.style.setProperty('margin-top', slot.mt, 'important');
            k.style.setProperty('display', slot.display, 'important');
        });
    }

    function scan() {
        stats.scans++;
        const seen = new Set();
        // Live-stream cards: any card linking to live.bilibili.com that isn't a video card.
        let live = 0;
        if (BLOCK_LIVE) document.querySelectorAll('a[href*="live.bilibili.com"]').forEach((a) => {
            const card = outerCard(a);
            if (!card || seen.has(card) || card.querySelector('a[href*="/video/BV"]')) return;
            seen.add(card);
            live++;
            card.dataset.bilibiliFilterKey = 'live'; // invalidates any pending video lookup for this element
            card.classList.add(HIDDEN_CLASS);
        });
        stats.live = live;
        // Ad content cards: ad links/markers or an explicit "广告"/"Ad" cover badge.
        let ad = 0;
        const markAd = (el) => {
            const card = outerCard(el);
            if (!card || seen.has(card)) return;
            seen.add(card);
            ad++;
            card.dataset.bilibiliFilterKey = 'ad'; // invalidates any pending video lookup
            card.classList.add(HIDDEN_CLASS);
        };
        document.querySelectorAll(AD_SEL).forEach(markAd);
        document.querySelectorAll('.bili-video-card__stats--text').forEach((el) => {
            if (AD_BADGE_RE.test(el.textContent.trim())) markAd(el);
        });
        stats.ad = ad;
        let title = 0;
        document.querySelectorAll('a[href*="/video/BV"]').forEach((a) => {
            const m = a.href.match(/\/video\/(BV[0-9A-Za-z]{10})/);
            if (!m) return;
            const card = outerCard(a);
            if (!card || seen.has(card)) return;
            seen.add(card);
            const bvid = m[1];
            // Title keyword filter (checked before API lookup to avoid unnecessary requests).
            if (matchTitleKeyword(cardTitle(card))) {
                title++;
                card.dataset.bilibiliFilterKey = 'title';
                card.classList.add(HIDDEN_CLASS);
                return;
            }
            // Label rendered on the card itself (re-checked every scan, since
            // the refresh button reuses card elements and swaps their content).
            if (AI_RE.test(card.textContent)) {
                card.dataset.bilibiliFilterKey = 'ai';
                card.classList.add(HIDDEN_CLASS);
                return;
            }
            card.dataset.bilibiliFilterKey = bvid;
            const c = cache[bvid];
            if (c) { card.classList.toggle(HIDDEN_CLASS, c.ai); return; }
            card.classList.remove(HIDDEN_CLASS);
            isAI(bvid).then((ai) => setHidden(card, bvid, ai));
        });
        stats.title = title;
        const containers = new Set(touched);
        seen.forEach((c) => containers.add(c.parentElement));
        containers.forEach(relayout);
        stats.cards = seen.size;
        stats.hidden = document.querySelectorAll(`.${HIDDEN_CLASS}`).length;
        document.documentElement.dataset.bilibiliFilter = JSON.stringify(stats);
    }

    let scheduled = false;
    function schedule() {
        if (scheduled) return;
        scheduled = true;
        requestAnimationFrame(() => { scheduled = false; scan(); });
    }

    new MutationObserver(schedule).observe(document.documentElement, {
        childList: true, subtree: true, attributes: true, attributeFilter: ['href', 'title', 'data-target-url'],
    });
    document.addEventListener('DOMContentLoaded', schedule);
    window.addEventListener('resize', schedule); // slot styles depend on media queries
    schedule();
})();
