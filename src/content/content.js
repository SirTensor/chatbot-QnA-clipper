// --- START OF FILE content.js ---

(function() {
  const CONTENT_VERSION = 10;
  if (window.qaClipperContentVersion >= CONTENT_VERSION) return;
  window.qaClipperContentVersion = CONTENT_VERSION;
  window.qaClipperInitialized = true;

  const { SUPPORTED_PLATFORMS, identifyPlatform, getConfig, findTurnElements, extractTurnData } = window.QAClipper.extractor;
  const { findConversationRoot, findScrollContainer, getScrollTop, computeViewportState } = window.QAClipper.viewport;
  const OPTIMISTIC_COPY_RECHECK_MS = 150;

  const state = {
    contextInvalidated: false,
    cache: null,
    platform: null,
    conversationKey: null,
    conversationRoot: null,
    scrollContainer: null,
    scrollTarget: null,
    observer: null,
    captureTimer: null,
    throttleTimer: null,
    lastPassiveCaptureAt: 0,
    initialBottomCapturePending: true,
    captureInProgress: false,
    pendingCapture: false,
    routeTimer: null,
    passiveEnabled: true,
    lastFormatSettings: {},
    lastUrl: window.location.href,
    lastMutationAt: 0,
    identity: createMessageIdentity(),
    scan: {
      running: false,
      cancelRequested: false
    }
  };

  const copies = window.QAClipper.createCopyTracker();
  const passive = window.QAClipper.createPassiveCapture({
    state, performCapture, hasExtensionContext, handleInvalidatedContext,
    getConversationKey, resetForCurrentConversation
  });

  function stopInvalidatedContext() {
    if (state.contextInvalidated) return;
    state.contextInvalidated = true;
    state.scan.cancelRequested = true;
    passive.dispose();
  }

  function hasExtensionContext() {
    if (state.contextInvalidated) return false;
    try {
      if (chrome.runtime?.id) return true;
    } catch (error) {
      // Accessing the runtime can throw after the extension is reloaded.
    }
    stopInvalidatedContext();
    return false;
  }

  function handleInvalidatedContext(error) {
    if (/Extension context invalidated/i.test(error?.message || '')) {
      stopInvalidatedContext();
      return true;
    }
    return false;
  }

  function getNormalizer() {
    return window.QAClipper && window.QAClipper.messageNormalizer;
  }

  function getMessage(messageName, substitutions) {
    try {
      return chrome.i18n.getMessage(messageName, substitutions) || messageName;
    } catch (error) {
      return messageName;
    }
  }

  function getCache() {
    if (!state.cache && window.QAClipper && typeof window.QAClipper.createCaptureCache === 'function') {
      state.cache = window.QAClipper.createCaptureCache();
    }
    return state.cache;
  }

  function getConversationKey(platform) {
    try {
      const url = new URL(window.location.href);
      const normalizedPath = url.pathname.replace(/\/+$/, '') || '/';

      if (platform === 'chatgpt') {
        const chatMatch = normalizedPath.match(/\/c\/([^/]+)/);
        const shareMatch = normalizedPath.match(/\/share\/([^/]+)/);
        if (chatMatch) return `chatgpt:c:${chatMatch[1]}`;
        if (shareMatch) return `chatgpt:share:${shareMatch[1]}`;
      }

      if (platform === 'claude') {
        const chatMatch = normalizedPath.match(/\/chat\/([^/]+)/);
        const shareMatch = normalizedPath.match(/\/share\/([^/]+)/);
        if (chatMatch) return `claude:chat:${chatMatch[1]}`;
        if (shareMatch) return `claude:share:${shareMatch[1]}`;
      }

      return `${platform || 'unknown'}:${url.origin}${normalizedPath}`;
    } catch (error) {
      return `${platform || 'unknown'}:${window.location.href.split(/[?#]/)[0]}`;
    }
  }

  function resetForCurrentConversation(platform, conversationKey, force = false) {
    const cache = getCache();
    if (!cache) return;

    if (force || state.platform !== platform || state.conversationKey !== conversationKey) {
      if (state.scan.running) state.scan.cancelRequested = true;
      cache.clear({ platform, conversationKey });
      state.platform = platform;
      state.conversationKey = conversationKey;
      state.initialBottomCapturePending = true;
      state.identity = createMessageIdentity();
      passive.resetParsed();
      copies.clear();
    }
  }

  function getClaudeTurnPosition(turnElement) {
    if (!turnElement || typeof turnElement.closest !== 'function') return null;

    // Claude virtualizes turns as [data-index] wrappers holding
    // [role="article"][aria-posinset][aria-setsize] elements.
    const article = turnElement.closest('[aria-posinset]');
    const posInSet = article ? Number(article.getAttribute('aria-posinset')) : NaN;
    if (Number.isInteger(posInSet) && posInSet >= 1) {
      const setSize = Number(article.getAttribute('aria-setsize'));
      return {
        index: posInSet - 1,
        setSize: Number.isInteger(setSize) && setSize > 0 ? setSize : null
      };
    }

    const wrapper = turnElement.closest('[data-index]');
    const dataIndex = wrapper ? Number(wrapper.getAttribute('data-index')) : NaN;
    if (Number.isInteger(dataIndex) && dataIndex >= 0) {
      return { index: dataIndex, setSize: null };
    }

    return null;
  }

  function isKnownFirstClaudeTurn(platform, turnElement) {
    if (platform !== 'claude') return false;
    const position = getClaudeTurnPosition(turnElement);
    return !!position && position.index === 0;
  }

  function isKnownLastClaudeTurn(platform, turnElement) {
    if (platform !== 'claude') return false;
    const position = getClaudeTurnPosition(turnElement);
    return !!position && position.setSize !== null && position.index === position.setSize - 1;
  }

  function attachmentToText(attachment) {
    if (!attachment) return '';
    if (attachment.type === 'image') {
      return [attachment.extractedContent, attachment.sourceUrl || attachment.src].filter(Boolean).join(' ');
    }
    if (attachment.type === 'file') {
      return [attachment.fileName, attachment.fileType, attachment.extractedContent].filter(Boolean).join(' ');
    }
    return [attachment.type, attachment.extractedContent].filter(Boolean).join(' ');
  }

  function contentItemToText(item) {
    if (!item) return '';
    if (item.type === 'text') return item.content || '';
    if (item.type === 'code_block') return item.content || '';
    if (item.type === 'interactive_block') return [item.title, item.artifactType, item.code].filter(Boolean).join('\n');
    if (item.type === 'image') return [item.alt, item.extractedContent, item.src].filter(Boolean).join(' ');
    return item.content || item.text || '';
  }

  function turnToPlainText(turnData) {
    if (!turnData) return '';

    if (turnData.role === 'user') {
      return [
        turnData.textContent || '',
        ...(turnData.userAttachments || []).map(attachmentToText)
      ].filter(Boolean).join('\n\n').trim();
    }

    if (turnData.role === 'assistant') {
      return (turnData.contentItems || []).map(contentItemToText).filter(Boolean).join('\n\n').trim();
    }

    return turnData.textContent || '';
  }

  function createMessageIdentity() {
    const elementIds = new WeakMap();
    const resolvedIds = new Map();
    let nextId = 0;
    let pending = null;

    function elementId(element, platform, role) {
      if (!elementIds.has(element)) elementIds.set(element, ++nextId);
      return `${platform}:element-${elementIds.get(element)}:${role}`;
    }

    function gemini(pair, role, text, previous) {
      // Gemini first mounts a question without an ID. When the answer starts,
      // the pair gets a permanent ID and the question may be remounted.
      const id = pair.id && `gemini:${pair.id}:${role}`;
      if (id && resolvedIds.has(id)) return resolvedIds.get(id);
      if (role === 'user' && pair.matches('.conversation-container')) {
        const anchor = previous?.stableId || null;
        const samePending = pending && pending.anchor === anchor && pending.text === text;
        if (!id) {
          if (!samePending) pending = { anchor, text, token: elementId(pair, 'gemini', role) };
          return pending.token;
        }
        if (samePending) {
          resolvedIds.set(id, pending.token);
          pending = null;
          return resolvedIds.get(id);
        }
      }
      return id || elementId(pair, 'gemini', role);
    }

    let pendingGrok = null;

    function grok(messages, container) {
      // A newly sent question can get a new response ID when Grok accepts it.
      // Its virtual row may also be replaced. Only follow a pending question
      // in the same slot, never deduplicate by question text alone.
      let trailing = null;
      for (let index = 0; index < messages.length; index++) {
        const message = messages[index];
        if (!message.grokRow || message.role !== 'user') continue;
        const id = message.stableId;
        const row = message.grokRow;
        const previous = messages[index - 1];
        const anchor = previous?.role === 'assistant' ? previous.stableId
          : !previous && getScrollTop(container) <= 2 ? 'start' : null;
        const replacesPending = anchor && pendingGrok?.anchor === anchor &&
          pendingGrok.text === message.normalizedText;
        const token = resolvedIds.get(id) || resolvedIds.get(row) ||
          (replacesPending ? pendingGrok.token : id);
        resolvedIds.set(id, token);
        resolvedIds.set(row, token);
        message.stableId = token;
        if (index === messages.length - 1 && anchor) {
          trailing = { anchor, token, text: message.normalizedText };
        }
      }
      if (messages.length) pendingGrok = trailing;
    }

    return { elementId, gemini, grok };
  }

  function getStableMessageId(platform, turnElement, role, text, previous) {
    if (platform === 'gemini' || platform === 'grok') {
      if (platform === 'gemini') {
        const pair = turnElement.closest('.conversation-container, share-turn-viewer[id]');
        if (pair) return state.identity.gemini(pair, role, text, previous);
      }
      const response = platform === 'grok' && turnElement.closest?.('[id^="response-"]');
      const id = turnElement.getAttribute('data-message-id') ||
        turnElement.getAttribute('data-response-id') ||
        turnElement.getAttribute('data-turn-id') ||
        response?.id ||
        (platform === 'grok' && /^response-/.test(turnElement.id || '') ? turnElement.id : null);
      if (id) return `${platform}:${id}:${role}`;
      return state.identity.elementId(turnElement, platform, role);
    }

    if (platform === 'chatgpt') {
      // Search-unit positions may change when history loads; message UUIDs do not.
      const searchMessageIds = turnElement.getAttribute('data-chatgpt-search-message-ids');
      if (searchMessageIds && searchMessageIds.trim()) {
        const messageIds = [...new Set(searchMessageIds.trim().split(/\s+/))];
        return `chatgpt:message:${messageIds.join(':')}:${role}`;
      }

      const turnId = turnElement.getAttribute('data-turn-id') ||
        turnElement.getAttribute('data-turn-id-container') ||
        turnElement.closest('[data-turn-id-container]')?.getAttribute('data-turn-id-container') ||
        turnElement.getAttribute('data-testid');

      if (turnId) return `chatgpt:${turnId}`;

      const messageElement = turnElement.matches('[data-message-id]')
        ? turnElement
        : turnElement.querySelector('[data-message-id]');
      const messageId = messageElement && messageElement.getAttribute('data-message-id');
      return messageId ? `chatgpt:${messageId}` : null;
    }

    if (platform === 'claude') {
      // Claude's own testids are role labels (e.g. "user-message") that repeat across
      // turns, so the virtualized turn index is the only safe per-message identity.
      const position = getClaudeTurnPosition(turnElement);
      return position ? `claude:turn-${position.index}` : null;
    }

    const stableAttribute = ['data-message-id', 'data-response-id', 'data-turn-id', 'data-testid', 'id']
      .map(attribute => turnElement.getAttribute(attribute))
      .find(Boolean);

    return stableAttribute ? `${platform}:${stableAttribute}` : null;
  }

  function getOrderHint(platform, turnElement, scrollContainer, index) {
    const normalizer = getNormalizer();
    const testId = turnElement && turnElement.getAttribute && turnElement.getAttribute('data-testid');
    const stableOrderHint = normalizer && normalizer.getStableTurnOrderHint({ platform, testId });

    if (typeof stableOrderHint === 'number') {
      return stableOrderHint + (index / 1000);
    }

    if (platform === 'claude') {
      const position = getClaudeTurnPosition(turnElement);
      if (position) {
        return (position.index * 100000) + (index / 1000);
      }
    }

    if (!turnElement || typeof turnElement.getBoundingClientRect !== 'function') {
      return index;
    }

    const elementRect = turnElement.getBoundingClientRect();

    if (!scrollContainer || scrollContainer === document.body || scrollContainer === document.documentElement || scrollContainer === document.scrollingElement) {
      return getScrollTop(scrollContainer) + elementRect.top + (index / 1000);
    }

    const containerRect = scrollContainer.getBoundingClientRect();
    return getScrollTop(scrollContainer) + elementRect.top - containerRect.top + (index / 1000);
  }

  function buildCapturedMessages(settings, source) {
    const platform = identifyPlatform();
    if (!SUPPORTED_PLATFORMS.has(platform)) {
      return { platform: platform || 'unknown', conversationKey: '', messages: [], knownTopReached: false };
    }

    const config = getConfig(platform);
    const normalizer = getNormalizer();
    if (!config || !normalizer || !getCache()) {
      return { platform, conversationKey: getConversationKey(platform), messages: [], knownTopReached: false };
    }

    const conversationKey = getConversationKey(platform);
    resetForCurrentConversation(platform, conversationKey);

    const root = findConversationRoot(platform);
    const turnElements = findTurnElements(config, root);
    const scrollContainer = findScrollContainer(platform, root, turnElements);
    if (root && scrollContainer) passive.observe(root, scrollContainer);
    const parsed = passive.beginCapture(root, source);
    // Claude share pages render every turn at once without the virtualizer; there,
    // document order is the stable identity, while pixel offsets shift as media
    // loads and would register the same turn again under a new order bucket.
    const claudeStaticTurns = platform === 'claude' &&
      turnElements.length > 0 &&
      !turnElements.some(turnElement =>
        turnElement.closest && turnElement.closest('[data-index], [aria-posinset]'));
    const messages = [];
    let knownTopReached = false;
    let knownBottomReached = false;

    turnElements.forEach((turnElement, index) => {
      if (state.contextInvalidated) return;
      try {
        let content = parsed?.get(turnElement);
        if (!content) {
          const turnData = extractTurnData(platform, config, turnElement, index, settings, true);
          if (!turnData) return;
          const plainText = turnToPlainText(turnData);
          const normalizedText = normalizer.normalizeText(plainText);
          if (!normalizedText) return;
          content = {
            turnData, plainText, normalizedText,
            contentHash: normalizer.hashText(normalizedText),
            prefixHash: normalizer.hashText(normalizedText.slice(0, 120))
          };
          parsed?.set(turnElement, content);
        }
        // Always recompute identity and order. Virtual lists move existing nodes.
        const { turnData, plainText, normalizedText } = content;
        if (platform === 'claude') {
          const position = getClaudeTurnPosition(turnElement);
          if (position) turnData.sourceTurnNumber = position.index + 1;
        }
        if ((turnData.role === 'user' && turnData.sourceTurnNumber === 1) ||
            isKnownFirstClaudeTurn(platform, turnElement) ||
            (claudeStaticTurns && index === 0)) {
          knownTopReached = true;
        }
        if (isKnownLastClaudeTurn(platform, turnElement) ||
            (claudeStaticTurns && index === turnElements.length - 1)) {
          knownBottomReached = true;
        }

        messages.push({
          ...content,
          platform,
          conversationKey,
          role: turnData.role,
          stableId: getStableMessageId(platform, turnElement, turnData.role, normalizedText, messages.at(-1)) ||
            (claudeStaticTurns ? `claude:static-turn-${index}` : null),
          orderHint: claudeStaticTurns
            ? index * 100000
            : getOrderHint(platform, turnElement, scrollContainer, index),
          markdown: plainText,
          source
        });
        if (platform === 'grok' && turnData.role === 'user') {
          const row = turnElement.closest?.('[data-plane-row]')?.getAttribute?.('data-plane-row');
          if (row?.startsWith('gateway:')) messages.at(-1).grokRow = row;
        }
      } catch (error) {
        if (handleInvalidatedContext(error)) return;
        console.error('Chatbot Clipper: failed to capture a visible turn:', error);
      }
    });

    if (platform === 'grok') state.identity.grok(messages, scrollContainer);
    return { platform, conversationKey, scrollContainer, messages, knownTopReached, knownBottomReached };
  }

  function messageToTurnData(message, turnIndex, settings) {
    if (message.turnData) {
      const turnData = { ...message.turnData, turnIndex };
      const config = getConfig(message.platform);
      if (turnData.contentItemsBySettings && typeof config?.getContentVariantKey === 'function') {
        turnData.contentItems = turnData.contentItemsBySettings[config.getContentVariantKey(settings)] || turnData.contentItems;
      }
      delete turnData.contentItemsBySettings;
      return turnData;
    }

    if (message.role === 'assistant') {
      return {
        turnIndex,
        role: 'assistant',
        textContent: null,
        userAttachments: null,
        contentItems: [{ type: 'text', content: message.markdown || message.plainText }]
      };
    }

    return {
      turnIndex,
      role: message.role || 'user',
      textContent: message.markdown || message.plainText,
      userAttachments: null,
      contentItems: null
    };
  }

  function preserveIndexedPairs(turns) {
    // A partial Claude viewport can contain both the first exchange and a
    // distant answer. Do not label that orphan as an answer to the first prompt.
    const consistent = turns.every(turn =>
      Number.isInteger(turn.sourceTurnNumber) && turn.sourceTurnNumber > 0 &&
      (turn.sourceTurnNumber % 2 === 1) === (turn.role === 'user'));
    if (!consistent) return;
    for (const turn of turns) turn.pairNumber = Math.ceil(turn.sourceTurnNumber / 2);
  }

  function composeCachedConversation(settings, options = {}) {
    if (!options.skipFinalCapture) {
      performCapture(settings, 'visible-dom');
    }

    const cache = getCache();
    const platform = state.platform || identifyPlatform() || 'unknown';
    const conversationKey = state.conversationKey || getConversationKey(platform);
    const cachedMessages = cache ? cache.getMessages() : [];
    const conversationTurns = cachedMessages.map((message, index) => messageToTurnData(message, index, settings));
    const status = cache ? applyCacheCompleteness(platform, cache.getStatus(), cache) : getStatusSnapshot();
    if (platform === 'claude' && status.mayBeIncomplete) preserveIndexedPairs(conversationTurns);
    const responseStatus = {
      ...status,
      platform,
      conversationKey,
      copiedCount: conversationTurns.length,
      cacheSupported: true,
      fullScanAvailable: SUPPORTED_PLATFORMS.has(platform),
      scanRunning: state.scan.running,
      passiveEnabled: state.passiveEnabled
    };

    copies.prepare(cachedMessages, responseStatus);

    return {
      data: {
        platform,
        conversationKey,
        conversationTurns
      },
      status: responseStatus
    };
  }

  async function composeLiveConversation(settings) {
    copies.clear();

    const platform = identifyPlatform() || 'unknown';
    const conversationKey = SUPPORTED_PLATFORMS.has(platform) ? getConversationKey(platform) : '';

    if (typeof window.extractConversation !== 'function') {
      throw new Error('Core extraction script is not loaded.');
    }

    const extractedData = await window.extractConversation(settings || {});
    const conversationTurns = Array.isArray(extractedData?.conversationTurns)
      ? extractedData.conversationTurns
      : [];
    const resolvedPlatform = extractedData?.platform || platform;

    return {
      data: {
        ...(extractedData || {}),
        platform: resolvedPlatform,
        conversationKey,
        conversationTurns
      },
      status: {
        platform: resolvedPlatform,
        conversationKey,
        copiedCount: conversationTurns.length,
        capturedCount: 0,
        hasSeenTop: false,
        hasSeenBottom: false,
        mayBeIncomplete: false,
        isEmpty: conversationTurns.length === 0,
        lastCaptureAt: null,
        passiveEnabled: false,
        cacheSupported: false,
        fullScanAvailable: false,
        scanRunning: false
      }
    };
  }

  async function composeConversationForCopy(settings, options = {}) {
    const platform = identifyPlatform();
    if (!SUPPORTED_PLATFORMS.has(platform)) {
      passive.stop();
      return composeLiveConversation(settings);
    }

    return composeCachedConversation(settings, options);
  }

  function hasOptimisticTop(status) {
    const top = status && status.edgeState && status.edgeState.top;
    return !!(top && top.phase === 'confirmed' && top.source === 'optimistic');
  }

  async function recheckOptimisticTopBeforeCopy(result, settings) {
    if (!hasOptimisticTop(result && result.status)) return result;

    await wait(OPTIMISTIC_COPY_RECHECK_MS);
    if (!hasExtensionContext() || result.status.conversationKey !== getConversationKey(identifyPlatform())) {
      // Navigation cancels the pending copy. Never return the previous chat.
      return null;
    }
    return composeConversationForCopy(settings);
  }

  function performCapture(settings = state.lastFormatSettings, source = 'passive-cache') {
    if (!hasExtensionContext()) return getStatusSnapshot();
    const currentPlatform = identifyPlatform();
    if (!SUPPORTED_PLATFORMS.has(currentPlatform)) {
      if (source === 'passive-cache') {
        passive.stop();
      }
      return getStatusSnapshot();
    }

    if (source === 'passive-cache' && (!state.passiveEnabled || state.scan.running)) {
      return getStatusSnapshot();
    }

    if (source === 'passive-cache' && state.captureInProgress) {
      state.pendingCapture = true;
      return getStatusSnapshot();
    }

    if (source === 'passive-cache') {
      state.captureInProgress = true;
    }

    state.lastFormatSettings = settings || state.lastFormatSettings || {};

    try {
      const result = buildCapturedMessages(state.lastFormatSettings, source);
      if (!hasExtensionContext()) return getStatusSnapshot();
      const cache = getCache();

      if (cache && result.messages.length > 0) {
        cache.captureMessages(result.messages);
        const viewportState = computeViewportState(result.scrollContainer, result.messages.length, state.lastMutationAt);
        if (result.knownTopReached) {
          viewportState.knownTopReached = true;
        } else if (viewportState.nearTop) {
          viewportState.optimisticTopReached = true;
        }
        if (result.knownBottomReached || (state.initialBottomCapturePending && viewportState.nearBottom)) {
          viewportState.knownBottomReached = true;
        }
        state.initialBottomCapturePending = false;
        cache.markViewportState(viewportState);
        copies.check(cache);
        if (source === 'passive-cache') passive.settle(cache.getStatus());
      }

      if (source === 'passive-cache') {
        state.lastPassiveCaptureAt = Date.now();
      }

      const status = getStatusSnapshot();
      if (source === 'full-scan') {
        // A previously cached top is not proof that this viewport reached it.
        const first = result.messages[0];
        status.firstInView = first?.stableId || first?.contentHash;
        status.firstTurnNumber = first?.turnData?.sourceTurnNumber;
        status.knownStart = result.knownTopReached;
      }
      return status;
    } catch (error) {
      if (!handleInvalidatedContext(error)) throw error;
      return getStatusSnapshot();
    } finally {
      if (source === 'passive-cache') {
        state.captureInProgress = false;
        if (state.pendingCapture) {
          state.pendingCapture = false;
          passive.schedule(0);
        }
      }
    }
  }

  function applyCacheCompleteness(platform, status, cache) {
    if (!cache || !status || status.mayBeIncomplete !== false || !(status.capturedCount > 0)) {
      return status;
    }

    if (platform === 'chatgpt') {
      const messages = cache.getMessages();
      // Virtual search units mount a question before its answer. If the next
      // question is already present, connected DOM windows can still hide a gap.
      const missingAnswer = messages.some((message, index) =>
        message.role === 'user' && message.stableId?.startsWith('chatgpt:message:') &&
        messages[index + 1]?.role === 'user' &&
        messages[index + 1].stableId?.startsWith('chatgpt:message:'));
      if (missingAnswer) return { ...status, mayBeIncomplete: true };
      const turnNumbers = messages.map(message => message.turnData && message.turnData.sourceTurnNumber);
      // A viewport can briefly look like both edges while ChatGPT is restoring its
      // virtualized scroll position. Numeric turn IDs still prove a missing prefix
      // or middle, even if those viewport edges were already marked complete.
      // ID-less fallback messages have no reliable position; do not infer one from
      // their UUID or pixel order. Accept both zero- and one-based turn numbering.
      if (!turnNumbers.every(number => Number.isInteger(number) && number >= 0)) return status;
      const uniqueNumbers = new Set(turnNumbers);
      const minNumber = Math.min(...turnNumbers);
      const maxNumber = Math.max(...turnNumbers);
      const hasIndexGap = minNumber > 1 || (maxNumber - minNumber + 1) > uniqueNumbers.size;
      return hasIndexGap ? { ...status, mayBeIncomplete: true } : status;
    }

    if (platform !== 'claude') return status;

    // Claude turn indexes are dense integers, so a hole between the confirmed edges
    // means the user jumped across the virtualized list and middle turns never rendered.
    const indexes = [];
    cache.getMessages().forEach(message => {
      const match = message.stableId && String(message.stableId).match(/^claude:turn-(\d+)$/);
      if (match) indexes.push(Number(match[1]));
    });

    if (indexes.length === 0) return status;

    const minIndex = Math.min(...indexes);
    const maxIndex = Math.max(...indexes);
    const hasIndexGap = minIndex > 0 || (maxIndex - minIndex + 1) > indexes.length;

    return hasIndexGap ? { ...status, mayBeIncomplete: true } : status;
  }

  function getStatusSnapshot() {
    const platform = identifyPlatform() || state.platform || 'unknown';
    const conversationKey = SUPPORTED_PLATFORMS.has(platform) ? getConversationKey(platform) : (state.conversationKey || '');
    const cacheSupported = SUPPORTED_PLATFORMS.has(platform);
    const cache = cacheSupported ? getCache() : null;

    if (cacheSupported) {
      resetForCurrentConversation(platform, conversationKey);
    }

    const cacheStatus = cache ? applyCacheCompleteness(platform, cache.getStatus(), cache) : {
      platform,
      conversationKey,
      capturedCount: 0,
      hasSeenTop: false,
      hasSeenBottom: false,
      mayBeIncomplete: false,
      isEmpty: true,
      lastCaptureAt: null
    };

    return {
      ...cacheStatus,
      platform,
      conversationKey,
      passiveEnabled: cacheSupported && state.passiveEnabled,
      cacheSupported,
      fullScanAvailable: cacheSupported,
      scanRunning: state.scan.running
    };
  }

  function wait(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
  }

  async function runFullScan(settings = state.lastFormatSettings) {
    const status = getStatusSnapshot();
    if (!status.fullScanAvailable || state.scan.running) {
      const key = state.scan.running ? 'statusFullScanRunning' : 'statusFullScanFailed';
      return { success: false, error: getMessage(key), status };
    }

    const { platform, conversationKey } = status;
    const isCurrent = () => hasExtensionContext() && identifyPlatform() === platform &&
      getConversationKey(platform) === conversationKey;
    state.scan.running = true;
    state.scan.cancelRequested = false;
    let finished;
    let stopped;
    try {
      finished = await window.QAClipper.scanViewport({
        platform, isCurrent, cancelled: () => state.scan.cancelRequested,
        capture: () => performCapture(settings, 'full-scan')
      });
    } finally {
      // A stop can arrive during the final scroll restoration.
      stopped = state.scan.cancelRequested || !isCurrent();
      state.scan.running = false;
      state.scan.cancelRequested = false;
      passive.schedule();
    }
    if (stopped) return { success: false, stopped: true, status: getStatusSnapshot() };
    if (!finished) {
      return { success: false, error: getMessage('statusFullScanFailed'), status: getStatusSnapshot() };
    }
    const result = composeCachedConversation(settings, { skipFinalCapture: true });
    if (!result.data.conversationTurns.length) {
      return { success: false, error: getMessage('toastNoConversationYet'), status: result.status };
    }
    return { success: true, ...result };
  }

  function stopFullScan() {
    if (state.scan.running) {
      state.scan.cancelRequested = true;
      return { success: true, status: getStatusSnapshot() };
    }

    return { success: false, error: getMessage('statusStopFullScanError'), status: getStatusSnapshot() };
  }

  chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
    if (!hasExtensionContext()) return false;
    if (request.action === 'extractRawData' || request.action === 'extractCachedConversation' || request.action === 'extractCachedConversationV3') {
      (async () => {
        try {
          const settings = request.settings || state.lastFormatSettings || {};
          let result = await composeConversationForCopy(settings);
          result = await recheckOptimisticTopBeforeCopy(result, settings);
          if (!hasExtensionContext()) return;
          if (!result || !result.data.conversationTurns.length) {
            sendResponse({ error: getMessage('toastNoConversationYet'), status: result?.status || getStatusSnapshot() });
            return;
          }
          sendResponse(result);
        } catch (error) {
          if (handleInvalidatedContext(error) || !hasExtensionContext()) return;
          console.error('Chatbot Clipper: extraction failed:', error);
          sendResponse({ error: error.message || 'Extraction failed', status: getStatusSnapshot() });
        }
      })();
      return true;
    }

    if (request.action === 'getCaptureStatus' || request.action === 'getCaptureStatusV3') {
      if (state.passiveEnabled && !request.snapshotOnly) performCapture(state.lastFormatSettings, 'passive-cache');
      sendResponse({ success: true, status: getStatusSnapshot() });
      return true;
    }

    if (request.action === 'setPassiveCaptureEnabled' || request.action === 'setPassiveCaptureEnabledV3') {
      passive.setEnabled(request.enabled !== false);
      sendResponse({ success: true, status: getStatusSnapshot() });
      return true;
    }

    if (request.action === 'clearCaptureCache' || request.action === 'clearCaptureCacheV3') {
      const platform = identifyPlatform() || state.platform || 'unknown';
      const conversationKey = SUPPORTED_PLATFORMS.has(platform) ? getConversationKey(platform) : (state.conversationKey || '');
      resetForCurrentConversation(platform, conversationKey, true);
      sendResponse({ success: true, status: getStatusSnapshot() });
      return true;
    }

    if (request.action === 'recordSuccessfulCopySnapshotV3') {
      sendResponse({ success: copies.record(request.status, getCache()) });
      return true;
    }

    if (request.action === 'clearCopySnapshotV3') {
      copies.clear();
      sendResponse({ success: true });
      return true;
    }

    if (request.action === 'startChatGPTFullScan' || request.action === 'startChatGPTFullScanV3') {
      runFullScan(request.settings || state.lastFormatSettings || {})
        .then(result => { if (hasExtensionContext()) sendResponse(result); })
        .catch(error => {
          if (handleInvalidatedContext(error) || !hasExtensionContext()) return;
          console.error('Chatbot Clipper: Full Scan failed:', error);
          sendResponse({ success: false, error: error.message || getMessage('statusFullScanFailed'), status: getStatusSnapshot() });
        });
      return true;
    }

    if (request.action === 'stopChatGPTFullScan' || request.action === 'stopChatGPTFullScanV3') {
      sendResponse(stopFullScan());
      return true;
    }

    if (request.action === 'getDebugInfo') {
      sendResponse({
        debugInfo: {
          initialized: window.qaClipperInitialized,
          url: window.location.href,
          hostname: window.location.hostname,
          claudeConfigLoaded: !!window.claudeConfig,
          chatgptConfigLoaded: !!window.chatgptConfig,
          geminiConfigLoaded: !!window.geminiConfig,
          grokConfigLoaded: !!window.grokConfig,
          extractConversationLoaded: !!window.extractConversation,
          messageNormalizerLoaded: !!getNormalizer(),
          captureCacheLoaded: !!getCache(),
          contentVersion: window.qaClipperContentVersion,
          captureStatus: getStatusSnapshot(),
          documentReady: document.readyState === 'complete',
          iframesCount: document.querySelectorAll('iframe').length,
          mainContentPresent: !!document.querySelector('main')
        }
      });
      return true;
    }

    if (request.action === 'ping') {
      sendResponse({
        pong: true,
        url: window.location.href,
        hostname: window.location.hostname,
        status: {
          claudeConfigLoaded: !!window.claudeConfig,
          chatgptConfigLoaded: !!window.chatgptConfig,
          geminiConfigLoaded: !!window.geminiConfig,
          grokConfigLoaded: !!window.grokConfig,
          extractConversationLoaded: !!window.extractConversation,
          messageNormalizerLoaded: !!getNormalizer(),
          captureCacheLoaded: !!getCache(),
          contentVersion: window.qaClipperContentVersion
        }
      });
      return true;
    }

    if (request.action === 'scripts-injected') {
      passive.schedule(100);
      sendResponse({ success: true });
      return true;
    }

    return false;
  });

  passive.initialize();
})();

// --- END OF FILE content.js ---
