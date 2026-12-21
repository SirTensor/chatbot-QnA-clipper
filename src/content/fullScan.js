// Only an explicit Full Scan may move the viewport.
(function() {
  const {
    findConversationRoot, findScrollContainer, isReverseScrollContainer,
    setScrollTop, getScrollMetrics
  } = window.QAClipper.viewport;
  const WAIT_MS = 320;
  const MAX_SCAN_MS = 90000;
  const EDGE_SETTLE_MS = 4000;
  const HISTORY_QUIET_MS = WAIT_MS * 8;
  const HISTORY_STALL_MS = 8000;
  const BOTTOM_THRESHOLD_PX = 120;

  // A virtual transcript can change height even when the number of messages
  // stays fixed. Remember a visible message instead of a transient pixel offset.
  const BOOKMARK_ROWS = {
    chatgpt: ['[data-chatgpt-search-message-ids]', 'data-chatgpt-search-message-ids'],
    claude: ['[aria-posinset]', 'aria-posinset'],
    gemini: ['.conversation-container[id]', 'id'],
    grok: ['[id^="response-"]', 'id']
  };

  function createBookmark(container, original, reverse, platform) {
    const bottom = original.scrollHeight - original.clientHeight;
    const atEnd = bottom > 0 && Math.abs(bottom - original.scrollTop) <= 2;
    const [selector, attribute] = BOOKMARK_ROWS[platform];
    const findRows = () => container.querySelectorAll?.(selector) || [];
    const offset = row => row.getBoundingClientRect().top -
      (container === container.ownerDocument?.scrollingElement ? 0 : container.getBoundingClientRect().top);
    const id = row => row.getAttribute(attribute);
    let target = original.scrollTop;
    let anchor;

    if (!atEnd && original.scrollTop > 0) {
      let best = 0;
      for (const row of findRows()) {
        const y = offset(row);
        const visible = Math.min(original.clientHeight, y + row.getBoundingClientRect().height) - Math.max(0, y);
        if (visible > best && id(row)) {
          anchor = { id: id(row), y };
          best = visible;
        }
      }
    }

    function track() {
      if (!anchor) return false;
      for (const row of findRows()) {
        if (id(row) === anchor.id && row.getBoundingClientRect().height > 0) {
          target = getScrollMetrics(container).scrollTop + offset(row) - anchor.y;
          return true;
        }
      }
      return false;
    }

    return {
      track,
      restore(correcting = false) {
        const current = getScrollMetrics(container);
        const found = anchor && track();
        if (atEnd) {
          // scrollHeight is rounded, scrollTop can be a fractional CSS pixel.
          const newBottom = current.scrollHeight - current.clientHeight;
          target = original.scrollTop + (newBottom - bottom);
        } else if (!found && reverse) {
          target = original.scrollTop + current.scrollHeight - original.scrollHeight;
        } else if (!found && current.scrollHeight === original.scrollHeight) {
          target = original.scrollTop;
        }
        if (correcting && Math.abs(current.scrollTop - target) <= 1) return !!found || !anchor;
        setScrollTop(container, Math.max(0, target));
        return false;
      },
      needsSettlement: !!anchor || atEnd
    };
  }

  // ChatGPT measures a newly mounted row before its answer has rendered.
  // Do not advance through blank space while the virtualizer catches up.
  function timelinePending(container) {
    const rows = container.querySelectorAll?.('[data-virtualized-turn]');
    if (!rows?.length) return false;
    const viewport = container.getBoundingClientRect();
    const middle = viewport.top + container.clientHeight / 2;
    if (rows[0].getBoundingClientRect().top > middle ||
        rows[rows.length - 1].getBoundingClientRect().bottom < middle) return true;
    for (const row of rows) {
      if (!row.querySelector('[data-chatgpt-search-unit-key$=":user"]')) continue;
      const answer = row.querySelector('[data-chatgpt-search-unit-key$=":assistant"]');
      if (!answer?.querySelector('[data-markdown-text-style="assistant-message"], [data-dil-response], img, pre, [data-chatgpt-copy-code]')) {
        return true;
      }
    }
    return false;
  }

  window.QAClipper.scanViewport = async function({ platform, isCurrent, cancelled, capture }) {
    const root = findConversationRoot(platform);
    const container = findScrollContainer(platform, root);
    const reverse = isReverseScrollContainer(container);
    const timeline = platform === 'chatgpt' && container.matches?.('[data-app-action-timeline-scroll]');
    const bookmark = createBookmark(container, getScrollMetrics(container), reverse, platform);
    const stopAt = Date.now() + MAX_SCAN_MS;
    const attached = () => isCurrent() && container?.isConnected !== false;
    const active = () => attached() && !cancelled() && Date.now() < stopAt;
    const metrics = () => getScrollMetrics(container);
    let status;

    async function sample(delay) {
      await new Promise(resolve => setTimeout(resolve, delay));
      if (!active()) return false;
      status = capture();
      bookmark.track();
      return true;
    }

    async function visit(top, delay = WAIT_MS, traversing = false) {
      if (!active()) return false;
      let height = container.scrollHeight;
      setScrollTop(container, top);
      if (!await sample(delay)) return false;
      if (timeline && traversing) {
        // Re-read after layout changes, with a limit for truly unanswered prompts.
        for (let retry = 0; retry < 3; retry++) {
          if (container.scrollHeight === height && !timelinePending(container)) break;
          height = container.scrollHeight;
          if (!await sample(WAIT_MS)) return false;
        }
      }
      return true;
    }

    function loadingHistory() {
      // Do not confuse a retry button or a progress indicator in an answer
      // with the transcript's history loader.
      return container.matches?.('[aria-busy="true"]') ||
        !!container.querySelector?.(':scope > [aria-busy="true"], :scope > [role="progressbar"]');
    }

    async function settle(atTop) {
      // Scroll anchoring can move the viewport away from zero whenever the
      // site prepends another page. Restart the quiet period for each batch.
      let stableSince = Date.now();
      let previous = '';
      while (active()) {
        const { scrollHeight, clientHeight, scrollTop } = metrics();
        const loading = atTop && loadingHistory();
        const signature = [status.capturedCount, scrollHeight, Math.round(scrollTop),
          atTop && status.firstInView, loading].join(':');
        if (signature !== previous) stableSince = Date.now();
        previous = signature;
        const confirmed = atTop ? status.hasSeenTop : status.hasSeenBottom;
        const target = atTop ? 0 : Math.max(0, scrollHeight - clientHeight);
        const reached = Math.abs(scrollTop - target) <= 2;
        const stableMs = Date.now() - stableSince;
        const missingPrefix = atTop && !status.knownStart && status.firstTurnNumber > 1;
        const quietMs = atTop && !status.knownStart ? HISTORY_QUIET_MS : timeline ? WAIT_MS * 4 : 0;
        if (confirmed && reached && !loading && !missingPrefix &&
            (!atTop || status.firstInView) && stableMs >= quietMs) return true;
        if (stableMs >= (loading || missingPrefix ? HISTORY_STALL_MS : EDGE_SETTLE_MS)) {
          // Keep the existing incomplete-copy warning for proved index gaps.
          // A blocked scroll or an active loader must never report success.
          return reached && !loading;
        }
        if (!await visit(target)) return false;
      }
      return false;
    }

    let initialHead;
    let checkHead;
    async function traverse(fraction) {
      if (!await visit(0, WAIT_MS + 200) || !await settle(true)) return false;
      initialHead = status.firstInView;
      checkHead = !status.knownStart && initialHead && container.scrollHeight > container.clientHeight;
      while (active()) {
        const { scrollTop, scrollHeight, clientHeight } = metrics();
        const bottom = Math.max(0, scrollHeight - clientHeight);
        if (bottom - scrollTop <= BOTTOM_THRESHOLD_PX) {
          if (!await visit(bottom)) return false;
          return await settle(false);
        }

        // Always overlap the previous window, including on small screens.
        const step = Math.max(1, Math.floor(clientHeight * fraction));
        if (!await visit(Math.min(scrollTop + step, bottom), WAIT_MS, true)) return false;
        const next = metrics();
        if (next.scrollTop <= scrollTop && next.scrollHeight === scrollHeight) return false;
      }
      return false;
    }

    try {
      if (!await traverse(0.75)) return false;
      // A late history response can replace the first visible row without
      // changing total height. Probe the head again on unnumbered timelines.
      if (checkHead && !status.mayBeIncomplete) {
        if (!await visit(0, WAIT_MS + 200, true)) return false;
        if (loadingHistory() || status.firstInView !== initialHead) return await traverse(0.75);
      }
      // Retry once with closer overlap, under the original deadline.
      if (status.mayBeIncomplete && !status.isEmpty && active()) return await traverse(0.5);
      return true;
    } finally {
      if (attached()) {
        bookmark.restore();
        // Some sites snap to the end again while measuring newly mounted rows.
        // Wait for two stable readings, bounded even if the anchor disappeared.
        let stable = 0;
        for (let retry = 0; bookmark.needsSettlement && active() && retry < 7; retry++) {
          await new Promise(resolve => setTimeout(resolve, WAIT_MS));
          if (!active()) break;
          stable = bookmark.restore(true) ? stable + 1 : 0;
          if (stable >= 2) break;
        }
      }
    }
  };
})();
