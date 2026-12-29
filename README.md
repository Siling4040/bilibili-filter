# bilibili-filter

Userscript that filters the bilibili homepage and search results (`search.bilibili.com`):

- **AI-generated videos**: hides videos labeled **含AI生成内容** (including 可能含AI生成内容) or **作者声明：该视频使用人工智能合成技术**. Since the homepage feed doesn't carry the label, each card's video is checked via `api.bilibili.com/x/web-interface/view` (`argue_info.argue_msg`), max 4 requests in parallel, cached in `localStorage` for 7 days.
- **Live-stream cards (直播)**: hides any card linking to `live.bilibili.com` that has no video link. Not applied on search's own 直播 tab (`search.bilibili.com/live`).
- **Ads**: hides ad content cards in homepage and search feeds (normal ads, game mini-program ads, promoted video ads) and the floating side-palette ad (`FixedAdCard` / popup banner) without touching bilibili's adblock-detection bait.
- **Title keywords**: hides video cards whose title contains any configured keyword (case-insensitive substring match; default: `为什么`, `从夯到拉`, `锐评`), checked before the API lookup.

Also:
- Works with the 换一换 refresh button, infinite scroll and search paging.
- Keeps the grid aligned: bilibili styles cards by `:nth-of-type`, so remaining
  cards are given the margin/display of the slot they actually occupy.

## Install

Install a userscript manager (Userscripts for Safari, Tampermonkey, Violentmonkey)
and add `bilibili-filter.user.js`.

Matched AI labels are set by `AI_RE` and title keywords by `TITLE_KEYWORDS` in the script.
