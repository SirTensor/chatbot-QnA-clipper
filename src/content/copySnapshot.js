(function() {
  window.QAClipper = window.QAClipper || {};
  // Keep only identifiers and hashes. The snapshot becomes active after the
  // service worker confirms a complete copy actually reached the clipboard.
  window.QAClipper.createCopyTracker = function() {
    let pending = null;
    let lastCopy = null;

    function getCopyMessageToken(message, index) {
      if (!message) return `missing:${index}`;
      return message.stableId || message.messageKey || [
        message.platform,
        message.conversationKey,
        message.role,
        message.contentHash,
        getCopyMessageOrder(message, index)
      ].join('|');
    }

    function getCopyMessageOrder(message, index) {
      if (!message) return index;
      if (Number.isFinite(message.orderHint)) return message.orderHint;
      if (Number.isFinite(message.orderKey)) return message.orderKey;
      if (Number.isFinite(message.sequenceHint)) return message.sequenceHint;
      return index;
    }

    function createCopySnapshot(messages, status) {
      if (!Array.isArray(messages) || messages.length === 0 || !status) return null;

      const entries = messages.map((message, index) => {
        const token = getCopyMessageToken(message, index);
        return {
          token,
          order: getCopyMessageOrder(message, index),
          contentHash: message.contentHash || null
        };
      });
      const lastEntry = entries[entries.length - 1];

      return {
        conversationKey: status.conversationKey,
        lastOrder: lastEntry ? lastEntry.order : null,
        contentHashByToken: new Map(entries.map(entry => [entry.token, entry.contentHash])),
        bottomConfirmed: status.hasSeenBottom === true
      };
    }

    function clearCopySnapshots() {
      pending = null;
      lastCopy = null;
    }

    function findPostCopyStaleMessage(currentMessages) {
      const snapshot = lastCopy;
      if (!snapshot || !Array.isArray(currentMessages) || currentMessages.length === 0) return null;

      for (let index = 0; index < currentMessages.length; index++) {
        const message = currentMessages[index];
        const token = getCopyMessageToken(message, index);
        const previousContentHash = snapshot.contentHashByToken.get(token);

        if (snapshot.contentHashByToken.has(token)) {
          if (previousContentHash && message.contentHash && previousContentHash !== message.contentHash) {
            return { reason: 'copied-message-updated', token };
          }
          continue;
        }

        const order = getCopyMessageOrder(message, index);
        const isAfterCopiedBottom = snapshot.bottomConfirmed &&
          Number.isFinite(order) &&
          Number.isFinite(snapshot.lastOrder) &&
          order > snapshot.lastOrder;

        if (!isAfterCopiedBottom) {
          return { reason: 'missing-message-found', token };
        }
      }

      return null;
    }

    function check(cache) {
      if (!lastCopy || !cache) return;
      const stale = findPostCopyStaleMessage(cache.getMessages());
      if (!stale) return;
      lastCopy = null;
      try {
        chrome.runtime.sendMessage({
          action: 'show-post-copy-cache-warning', reason: stale.reason
        })?.catch(() => {});
      } catch {
        // An invalidated extension cannot deliver a best-effort warning.
      }
    }

    function record(status, cache) {
      if (!pending || status?.cacheSupported === false || status?.mayBeIncomplete !== false ||
          pending.conversationKey !== status.conversationKey) {
        clearCopySnapshots();
        return false;
      }
      lastCopy = pending;
      pending = null;
      check(cache);
      return true;
    }

    return {
      prepare(messages, status) { pending = createCopySnapshot(messages, status); },
      record, check, clear: clearCopySnapshots
    };
  };
})();
