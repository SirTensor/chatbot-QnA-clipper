(function() {
  const { SUPPORTED_PLATFORMS, identifyPlatform } = window.QAClipper.extractor;
  const { getScrollEventTarget, isNearViewportEdge } = window.QAClipper.viewport;
  const PASSIVE_DEBOUNCE_MS = 300;
  const SCROLL_CAPTURE_THROTTLE_MS = 100;
  const MUTATION_CAPTURE_THROTTLE_MS = 80;
  const ROUTE_CHECK_MS = 1000;
  const EDGE_SETTLE_RECHECK_FALLBACK_MS = 850;

  window.QAClipper.createPassiveCapture = function({
    state, performCapture, hasExtensionContext, handleInvalidatedContext,
    getConversationKey, resetForCurrentConversation
  }) {
    // Parse each mounted message once between mutations. Never reuse a parse
    // across detached subtrees, disabled observers or conversation changes.
    let parsed = new WeakMap();

    function resetParsed() {
      parsed = new WeakMap();
    }

    function invalidate(records = []) {
      if (records.length) state.lastMutationAt = Date.now();
      for (const record of records) {
        let node = record.target;
        while (node && node !== state.conversationRoot && !parsed.delete(node)) {
          // A gallery outside the message subtree belongs to the same
          // virtual turn. Re-read its answer when the preview finally loads.
          if (node.matches?.('[data-virtualized-turn]')) {
            const answer = node.querySelector('[data-chatgpt-search-unit-key$=":assistant"]');
            if (answer) parsed.delete(answer);
          }
          // Grok mounts uploads beside the question, sometimes after its text.
          if (node.matches?.('[data-user-message-row]')) {
            const question = node.querySelector('[data-testid="user-message"]');
            if (question) parsed.delete(question);
          }
          node = node.parentElement;
        }
        // Virtualizers can recycle a whole subtree and change it off-screen.
        if (record.removedNodes?.length && node === state.conversationRoot) {
          resetParsed();
          return;
        }
      }
    }

    function beginCapture(root, source) {
      if (root !== state.conversationRoot || !state.observer?.takeRecords) return null;
      invalidate(state.observer.takeRecords());
      // Ordinary copy always re-reads the page, including computed CSS.
      if (source === 'visible-dom') resetParsed();
      return parsed;
    }

    function onImageLoad(event) {
      if (event.target?.tagName !== 'IMG') return;
      invalidate([{ target: event.target }]);
      scheduleCapture();
    }

    function disconnectObserver() {
      state.conversationRoot?.removeEventListener?.('load', onImageLoad, true);
      resetParsed();
      if (state.observer) {
        state.observer.disconnect();
        state.observer = null;
      }
    }

    function disconnectScrollListener() {
      if (state.scrollTarget) {
        state.scrollTarget.removeEventListener('scroll', handleScroll, { passive: true });
        state.scrollTarget = null;
      }
      state.scrollContainer = null;
    }

    function stopPassiveCaptureListeners() {
      disconnectObserver();
      disconnectScrollListener();
      state.conversationRoot = null;
      clearTimeout(state.captureTimer);
      clearTimeout(state.throttleTimer);
      state.captureTimer = state.throttleTimer = null;
      state.pendingCapture = false;
    }

    function setupObservers(root, scrollContainer) {
      if (!state.passiveEnabled) return;
      if (root && root !== state.conversationRoot) {
        disconnectObserver();
        state.conversationRoot = root;
        root.addEventListener?.('load', onImageLoad, true);
        state.observer = new MutationObserver(records => {
          invalidate(records);
          captureNowThrottled(MUTATION_CAPTURE_THROTTLE_MS);
          scheduleCapture(PASSIVE_DEBOUNCE_MS);
        });
        state.observer.observe(root, {
          childList: true,
          subtree: true,
          characterData: true,
          attributeFilter: [
            'id', 'src', 'href', 'alt', 'aria-checked', 'aria-posinset', 'aria-setsize', 'aria-label',
            'checked', 'data-d-component', 'data-pill', 'data-d-truncate', 'data-markdown-copy',
            'data-testid', 'data-index', 'data-message-id', 'data-response-id', 'data-turn-id', 'data-plane-row',
            'data-user-message-row',
            'data-chatgpt-search-message-ids', 'data-chatgpt-copy-code', 'data-code-language',
            'data-math-source', 'data-language', 'data-message-author-role', 'hidden', 'aria-hidden'
          ]
        });
      }

      const target = getScrollEventTarget(scrollContainer);
      if (target !== state.scrollTarget) {
        if (state.scrollTarget) {
          state.scrollTarget.removeEventListener('scroll', handleScroll, { passive: true });
        }

        state.scrollTarget = target;
        state.scrollContainer = scrollContainer;

        if (target) {
          target.addEventListener('scroll', handleScroll, { passive: true });
        }
      }
    }

    function handleScroll() {
      if (!state.passiveEnabled || state.scan.running) return;
      if (isNearViewportEdge(state.scrollContainer)) {
        performCapture(state.lastFormatSettings, 'passive-cache');
      } else {
        captureNowThrottled(SCROLL_CAPTURE_THROTTLE_MS);
      }
      scheduleCapture(PASSIVE_DEBOUNCE_MS);
    }

    function captureNowThrottled(minInterval) {
      if (!hasExtensionContext() || !state.passiveEnabled || state.scan.running) return;

      const elapsed = Date.now() - state.lastPassiveCaptureAt;
      if (elapsed >= minInterval) {
        if (state.throttleTimer) {
          clearTimeout(state.throttleTimer);
          state.throttleTimer = null;
        }
        performCapture(state.lastFormatSettings, 'passive-cache');
        return;
      }

      if (!state.throttleTimer) {
        state.throttleTimer = setTimeout(() => {
          state.throttleTimer = null;
          performCapture(state.lastFormatSettings, 'passive-cache');
        }, Math.max(minInterval - elapsed, 0));
      }
    }

    function scheduleCapture(delay = PASSIVE_DEBOUNCE_MS) {
      if (!hasExtensionContext() || !state.passiveEnabled || state.scan.running) return;
      if (state.captureTimer) clearTimeout(state.captureTimer);
      state.captureTimer = setTimeout(() => {
        state.captureTimer = null;
        performCapture(state.lastFormatSettings, 'passive-cache');
      }, delay);
    }

    function hasPendingEdgeSettlement(status) {
      const edgeState = status && status.edgeState;
      return !!(
        edgeState &&
        (
          edgeState.top && edgeState.top.phase === 'candidate' ||
          edgeState.bottom && edgeState.bottom.phase === 'candidate'
        )
      );
    }

    function scheduleEdgeSettleCapture(status) {
      const settleMs = Number(status && status.edgeSettleMs) || EDGE_SETTLE_RECHECK_FALLBACK_MS;
      scheduleCapture(Math.max(settleMs + 50, PASSIVE_DEBOUNCE_MS));
    }

    function startRouteWatcher() {
      if (!hasExtensionContext() || state.routeTimer) return;

      state.routeTimer = setInterval(() => {
        if (!hasExtensionContext()) return;
        const platform = identifyPlatform();
        const conversationKey = SUPPORTED_PLATFORMS.has(platform) ? getConversationKey(platform) : '';

        if (window.location.href !== state.lastUrl || (conversationKey && conversationKey !== state.conversationKey)) {
          state.lastUrl = window.location.href;
          stopPassiveCaptureListeners();
          if (SUPPORTED_PLATFORMS.has(platform) && conversationKey) {
            resetForCurrentConversation(platform, conversationKey);
            scheduleCapture(250);
          } else {
            stopPassiveCaptureListeners();
          }
        }
      }, ROUTE_CHECK_MS);
    }

    function loadStoredSettings() {
      try {
        chrome.storage.local.get(['formatSettings', 'captureSettings'], data => {
          if (!hasExtensionContext()) return;
          state.lastFormatSettings = data.formatSettings || {};
          state.passiveEnabled = !data.captureSettings || data.captureSettings.passiveCaptureEnabled !== false;
          if (state.passiveEnabled && SUPPORTED_PLATFORMS.has(identifyPlatform())) {
            scheduleCapture(250);
          } else {
            stopPassiveCaptureListeners();
          }
        });
      } catch (error) {
        if (handleInvalidatedContext(error)) return;
        if (SUPPORTED_PLATFORMS.has(identifyPlatform())) {
          scheduleCapture(250);
        }
      }
    }

    function initializePassiveCapture() {
      loadStoredSettings();
      startRouteWatcher();
      chrome.storage.onChanged?.addListener((changes, area) => {
        if (area !== 'local' || !hasExtensionContext()) return;
        if (changes.captureSettings) setEnabled(changes.captureSettings.newValue?.passiveCaptureEnabled !== false);
        if (changes.formatSettings) state.lastFormatSettings = changes.formatSettings.newValue || {};
      });

      window.addEventListener('pagehide', () => {
        stopPassiveCaptureListeners();
        resetForCurrentConversation(state.platform, state.conversationKey, true);
      });

      window.addEventListener('pageshow', event => {
        if (event.persisted && SUPPORTED_PLATFORMS.has(identifyPlatform())) {
          scheduleCapture(250);
        }
      });

      document.addEventListener('visibilitychange', () => {
        if (!document.hidden && SUPPORTED_PLATFORMS.has(identifyPlatform())) {
          scheduleCapture(250);
        }
      });
    }

    function setEnabled(enabled) {
      state.passiveEnabled = enabled;
      if (enabled && SUPPORTED_PLATFORMS.has(identifyPlatform())) scheduleCapture(50);
      else stopPassiveCaptureListeners();
    }

    function dispose() {
      stopPassiveCaptureListeners();
      clearInterval(state.routeTimer);
      state.routeTimer = null;
    }

    return {
      initialize: initializePassiveCapture, observe: setupObservers, beginCapture, resetParsed,
      schedule: scheduleCapture, setEnabled, stop: stopPassiveCaptureListeners, dispose,
      settle(status) {
        if (hasPendingEdgeSettlement(status)) scheduleEdgeSettleCapture(status);
      }
    };
  };
})();
