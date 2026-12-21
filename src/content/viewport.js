(function() {
  window.QAClipper = window.QAClipper || {};
  const { getConfig, findTurnElements } = window.QAClipper.extractor;
  const TOP_EDGE_THRESHOLD_PX = 200;
  const BOTTOM_EDGE_THRESHOLD_PX = 350;

  function findConversationRoot(platform) {
    if (platform === 'chatgpt') {
      return document.querySelector('#thread') || document.querySelector('main') || document.body;
    }

    if (platform === 'gemini') {
      return document.querySelector('main') ||
        document.querySelector('chat-window') ||
        document.querySelector('bard-sidenav-container') ||
        document.body;
    }

    if (platform === 'claude') {
      // Shared transcripts can sit beside an empty presentation <main>.
      // Keep observing the page until the real conversation has mounted.
      return document.querySelector('[data-autoscroll-container="true"]') ||
        document.querySelector('[data-testid="transcript-list"]') ||
        document.querySelector('main:not([role="presentation"])') || document.body;
    }

    if (platform === 'grok') {
      return document.querySelector('[data-testid="chat-transcript-scroller"]') ||
        document.querySelector('[data-testid="share-transcript-scroller"]') ||
        document.querySelector('main') || document.body;
    }

    return document.body;
  }

  function isScrollable(element) {
    if (!element || element === document.body || element === document.documentElement) return false;
    const style = window.getComputedStyle(element);
    const overflowY = style.overflowY;
    return /(auto|scroll|overlay)/.test(overflowY) && element.scrollHeight > element.clientHeight + 8;
  }

  function findScrollableAncestor(element) {
    let current = element;
    while (current && current !== document.body) {
      if (isScrollable(current)) return current;
      current = current.parentElement;
    }
    return document.scrollingElement || document.documentElement;
  }

  function findScrollContainer(platform, root, turns) {
    if (platform === 'gemini') {
      const geminiScrollRoot = document.querySelector('infinite-scroller.chat-history') ||
        document.querySelector('.content-container:has(share-turn-viewer)');
      if (geminiScrollRoot) return geminiScrollRoot;
    }
    if (platform === 'chatgpt') {
      const chatgptScrollRoot = document.querySelector('[data-app-action-timeline-scroll]') ||
        document.querySelector('[data-scroll-root]');
      if (chatgptScrollRoot) return chatgptScrollRoot;
    }

    if (platform === 'claude') {
      const claudeScrollRoot = document.querySelector('[data-autoscroll-container="true"]');
      if (claudeScrollRoot) return claudeScrollRoot;
    }

    const firstTurn = root && (turns || findTurnElements(getConfig(platform), root))[0];
    return findScrollableAncestor(firstTurn || root || document.body);
  }

  function getScrollEventTarget(scrollContainer) {
    if (!scrollContainer || scrollContainer === document.body || scrollContainer === document.documentElement || scrollContainer === document.scrollingElement) {
      return window;
    }
    return scrollContainer;
  }

  function isReverseScrollContainer(scrollContainer) {
    return !!scrollContainer && typeof window.getComputedStyle === 'function' &&
      window.getComputedStyle(scrollContainer).flexDirection === 'column-reverse';
  }

  function getScrollTop(scrollContainer) {
    if (!scrollContainer || scrollContainer === document.body || scrollContainer === document.documentElement || scrollContainer === document.scrollingElement) {
      return window.scrollY || document.documentElement.scrollTop || document.body.scrollTop || 0;
    }
    if (isReverseScrollContainer(scrollContainer)) {
      return Math.max(0, scrollContainer.scrollHeight - scrollContainer.clientHeight + scrollContainer.scrollTop);
    }
    return scrollContainer.scrollTop;
  }

  function setScrollTop(scrollContainer, value) {
    if (!scrollContainer || scrollContainer === document.body || scrollContainer === document.documentElement || scrollContainer === document.scrollingElement) {
      window.scrollTo({ top: value, behavior: 'auto' });
      return;
    }
    scrollContainer.scrollTop = isReverseScrollContainer(scrollContainer)
      ? value - Math.max(0, scrollContainer.scrollHeight - scrollContainer.clientHeight)
      : value;
  }

  function getScrollMetrics(scrollContainer) {
    if (!scrollContainer || scrollContainer === document.body || scrollContainer === document.documentElement || scrollContainer === document.scrollingElement) {
      const scrollingElement = document.scrollingElement || document.documentElement;
      return {
        scrollTop: getScrollTop(scrollContainer),
        scrollHeight: scrollingElement.scrollHeight,
        clientHeight: window.innerHeight || scrollingElement.clientHeight
      };
    }

    return {
      scrollTop: getScrollTop(scrollContainer),
      scrollHeight: scrollContainer.scrollHeight,
      clientHeight: scrollContainer.clientHeight
    };
  }

  function computeViewportState(scrollContainer, capturedCount, lastMutationAt) {
    const metrics = getScrollMetrics(scrollContainer);
    const distanceFromBottom = metrics.scrollHeight - metrics.scrollTop - metrics.clientHeight;
    const nearTop = metrics.scrollTop <= TOP_EDGE_THRESHOLD_PX;
    const nearBottom = distanceFromBottom <= BOTTOM_EDGE_THRESHOLD_PX;

    return {
      capturedCount,
      nearTop,
      nearBottom,
      hasSeenTop: nearTop,
      hasSeenBottom: nearBottom,
      scrollTop: metrics.scrollTop,
      scrollHeight: metrics.scrollHeight,
      clientHeight: metrics.clientHeight,
      distanceFromBottom,
      lastMutationAt,
      observedAt: Date.now()
    };
  }

  function isNearViewportEdge(scrollContainer) {
    const metrics = getScrollMetrics(scrollContainer);
    const distanceFromBottom = metrics.scrollHeight - metrics.scrollTop - metrics.clientHeight;
    return metrics.scrollTop <= TOP_EDGE_THRESHOLD_PX || distanceFromBottom <= BOTTOM_EDGE_THRESHOLD_PX;
  }

  window.QAClipper.viewport = {
    findConversationRoot, findScrollContainer, getScrollEventTarget, isReverseScrollContainer,
    getScrollTop, setScrollTop, getScrollMetrics, computeViewportState, isNearViewportEdge
  };
})();
