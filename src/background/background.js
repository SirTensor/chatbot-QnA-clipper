// Service worker for commands, popup actions and development controls.
importScripts('../shared/settings.js', '../shared/formatter.js', 'clipboard.js', 'injection.js');

let lastTriggerTime = 0;
const pageTestOperations = new Map();

function getMessage(messageName, substitutions) {
  return chrome.i18n.getMessage(messageName, substitutions) || messageName;
}

function sendMessageToPopup(message) {
  chrome.runtime.sendMessage(message, () => {
    // The popup normally closes before a long scan finishes.
    void chrome.runtime.lastError;
  });
}

chrome.runtime.onInstalled.addListener(async () => {
  const formatSettings = await getStoredFormatSettings();
  await chrome.storage.local.set({ formatSettings });
});

function acceptTrigger() {
  const now = Date.now();
  if (now - lastTriggerTime < 1000) return false;
  lastTriggerTime = now;
  return true;
}

chrome.commands.onCommand.addListener(command => {
  if (command === 'trigger-extraction' && acceptTrigger()) extractQA();
});

// Listen for messages from popup or content scripts
chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (request.action === 'get-page-test-support' || request.action === 'page-test-extraction') {
    handlePageTestRequest(request, sender)
      .then(sendResponse)
      .catch(() => sendResponse({ success: false, enabled: false, error: 'Page test request failed' }));
    return true;
  }

  if (request.action === 'show-post-copy-cache-warning') {
    (async () => {
      const tabId = sender && sender.tab && sender.tab.id;
      if (!tabId) {
        sendResponse({ success: false });
        return;
      }

      await showToast(tabId, getPostCopyCacheWarningMessage(), 5000, 'danger');
      sendResponse({ success: true });
    })();
    return true;
  }

  if (request.action === 'start-extraction' || request.action === 'start-full-scan') {
    const scan = request.action === 'start-full-scan';
    if (!scan && !acceptTrigger()) {
      sendResponse({ success: false, busy: true });
      return false;
    }
    extractQA(undefined, scan).then(sendResponse);
    return true;
  }

  if (request.action === 'get-capture-status') {
    (async () => {
      try {
        const { response } = await sendContentRequestToActiveTab({
          action: 'getCaptureStatusV3', snapshotOnly: request.snapshotOnly === true
        });
        sendResponse(response || { success: false, error: 'No status response' });
      } catch (error) {
        sendResponse({
          success: false,
          error: error.message || 'Unable to get capture status',
          status: {
            platform: 'unknown',
            capturedCount: 0,
            passiveEnabled: true,
            fullScanAvailable: false,
            scanRunning: false
          }
        });
      }
    })();
    return true;
  }

  if (request.action === 'set-passive-capture-enabled') {
    (async () => {
      try {
        const enabled = request.enabled !== false;
        await savePassiveCaptureEnabled(enabled);
        const { response } = await sendContentRequestToActiveTab({
          action: 'setPassiveCaptureEnabledV3',
          enabled
        });
        sendResponse(response || { success: true });
      } catch (error) {
        sendResponse({ success: false, error: error.message || 'Unable to update capture setting' });
      }
    })();
    return true;
  }

  if (request.action === 'clear-capture-cache') {
    (async () => {
      try {
        const { response } = await sendContentRequestToActiveTab({ action: 'clearCaptureCacheV3' });
        sendResponse(response || { success: true });
      } catch (error) {
        sendResponse({ success: false, error: error.message || getMessage('statusClearCapturedError') });
      }
    })();
    return true;
  }

  if (request.action === 'stop-full-scan') {
    (async () => {
      try {
        const { response } = await sendContentRequestToActiveTab({ action: 'stopChatGPTFullScanV3' });
        sendResponse(response || { success: true });
      } catch (error) {
        sendResponse({ success: false, error: error.message || getMessage('statusStopFullScanError') });
      }
    })();
    return true;
  }

  return false;
});

async function showToast(tabId, message, duration = 2000, variant = 'default') {
  if (!tabId) return;
  try {
    const tab = await chrome.tabs.get(tabId);
    await ensureTabHasSupportedHostPermission(tab);
    await chrome.scripting.executeScript({
      target: { tabId, frameIds: [0] },
      func: (text, delay, style) => {
        if (!document.body) return;
        let container = document.querySelector('.qa-clipper-toast-container');
        if (!container) {
          container = document.createElement('div');
          container.className = 'qa-clipper-toast-container';
          document.body.appendChild(container);
        }
        const toast = document.createElement('div');
        toast.className = 'qa-clipper-toast';
        if (style === 'danger') toast.classList.add('qa-clipper-toast-danger');
        toast.setAttribute('role', style === 'danger' ? 'alert' : 'status');
        toast.textContent = text;
        container.appendChild(toast);
        setTimeout(() => { toast.style.opacity = '1'; }, 10);
        setTimeout(() => {
          toast.style.opacity = '0';
          setTimeout(() => {
            toast.remove();
            if (!container.childElementCount) container.remove();
          }, 300);
        }, delay);
      },
      args: [message, duration, variant]
    });
  } catch {
    // A closed tab must not change the result of a completed clipboard write.
  }
}

async function getStoredFormatSettings() {
  const data = await chrome.storage.local.get('formatSettings');
  return clipperSettings.resolve(data.formatSettings);
}

async function getActiveWebTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab || !tab.id) {
    throw new Error(getMessage('errorNoActiveTab'));
  }

  if (!tab.url) throw new Error(getMessage('errorMissingUrl'));
  if (!tab.url.startsWith('http:') && !tab.url.startsWith('https:')) {
    throw createUnsupportedPageError(tab);
  }

  return tab;
}

function createUnsupportedPageError(tab) {
  const error = new Error(getMessage('errorUnsupportedPage'));
  error.unsupportedPage = true;
  error.tab = tab;
  return error;
}

function getSupportedHostPatterns() {
  const manifest = chrome.runtime.getManifest();
  const hostPermissions = manifest.host_permissions || [];
  const contentScriptMatches = (manifest.content_scripts || []).reduce((matches, contentScript) => {
    return matches.concat(contentScript.matches || []);
  }, []);

  return Array.from(new Set(hostPermissions.concat(contentScriptMatches)));
}

function escapeRegexPattern(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function matchesPathPattern(pathPattern, tabPath) {
  const regex = '^' + pathPattern.split('*').map(escapeRegexPattern).join('.*') + '$';
  return new RegExp(regex).test(tabPath);
}

function matchesExtensionHostPattern(pattern, urlObject) {
  if (pattern === '<all_urls>') {
    return urlObject.protocol === 'http:' || urlObject.protocol === 'https:';
  }

  const patternMatch = pattern.match(/^(\*|http|https):\/\/([^/]+)(\/.*)$/);
  if (!patternMatch) {
    return false;
  }

  const schemePattern = patternMatch[1];
  const hostPattern = patternMatch[2];
  const pathPattern = patternMatch[3];
  const tabScheme = urlObject.protocol.slice(0, -1);
  if (schemePattern === '*') {
    if (tabScheme !== 'http' && tabScheme !== 'https') {
      return false;
    }
  } else if (schemePattern !== tabScheme) {
    return false;
  }

  const tabHost = urlObject.hostname;
  let hostMatches = false;
  if (hostPattern === '*') {
    hostMatches = true;
  } else if (hostPattern.startsWith('*.')) {
    const suffix = hostPattern.slice(2);
    hostMatches = tabHost === suffix || tabHost.endsWith('.' + suffix);
  } else {
    hostMatches = tabHost === hostPattern;
  }

  if (!hostMatches) {
    return false;
  }

  return matchesPathPattern(pathPattern, urlObject.pathname + urlObject.search + urlObject.hash);
}

function isSupportedTabUrl(tabUrl) {
  let urlObject;
  try {
    urlObject = new URL(tabUrl);
  } catch {
    // A tab may not expose its URL yet.
    return false;
  }
  try {
    return getSupportedHostPatterns().some((pattern) => matchesExtensionHostPattern(pattern, urlObject));
  } catch (error) {
    console.error("Error checking supported URL pattern:", error);
    return false;
  }
}

async function hasSupportedHostPermission(tabUrl) {
  if (!isSupportedTabUrl(tabUrl)) {
    return false;
  }

  try {
    const urlOrigin = new URL(tabUrl).origin;
    return await new Promise((resolve) => {
      chrome.permissions.contains({ origins: [urlOrigin + '/*'] }, (granted) => {
        if (chrome.runtime.lastError) {
          console.error("Error checking permissions:", chrome.runtime.lastError);
          resolve(false);
        } else {
          resolve(granted);
        }
      });
    });
  } catch (error) {
    console.error("Error checking permissions (URL parsing):", error);
    return false;
  }
}

async function ensureTabHasSupportedHostPermission(tab) {
  const hasPermission = await hasSupportedHostPermission(tab.url);
  if (!hasPermission) {
    throw createUnsupportedPageError(tab);
  }
}

async function sendContentRequestToActiveTab(message, targetTabId) {
  const tab = targetTabId === undefined ? await getActiveWebTab() : await chrome.tabs.get(targetTabId);
  await ensureTabHasSupportedHostPermission(tab);
  const scriptsLoaded = await ensureContentScriptLoaded(tab.id);
  if (!scriptsLoaded) {
    throw new Error(getMessage('errorScriptsNotLoaded'));
  }

  const response = await new Promise((resolve, reject) => {
    const timeout = message.action === 'startChatGPTFullScanV3' ? 100000 : 30000;
    const timer = setTimeout(() => reject(new Error(getMessage('errorTimeout'))), timeout);
    chrome.tabs.sendMessage(tab.id, message, { frameId: 0 }, result => {
      clearTimeout(timer);
      if (chrome.runtime.lastError) {
        const closed = /channel closed|port closed/i.test(chrome.runtime.lastError.message);
        reject(new Error(getMessage(closed ? 'errorConnectionLost' : 'errorCommunication')));
      } else {
        resolve(result);
      }
    });
  });

  return { tab, response };
}

function sanitizePageTestResult(result) {
  const safe = { success: !!(result && result.success === true) };
  if (!result) {
    safe.error = getMessage('errorInvalidData');
    return safe;
  }
  for (const key of ['message', 'error']) {
    if (typeof result[key] === 'string') safe[key] = result[key].slice(0, 300);
  }
  for (const key of ['stopped', 'busy']) {
    if (typeof result[key] === 'boolean') safe[key] = result[key];
  }
  if (result.status && typeof result.status === 'object') {
    const status = {};
    if (['chatgpt', 'claude', 'gemini', 'grok', 'unknown'].includes(result.status.platform)) {
      status.platform = result.status.platform;
    }
    for (const key of ['capturedCount', 'copiedCount']) {
      if (Number.isFinite(result.status[key]) && result.status[key] >= 0) status[key] = result.status[key];
    }
    for (const key of ['hasSeenTop', 'hasSeenBottom', 'mayBeIncomplete', 'isEmpty', 'passiveEnabled', 'cacheSupported', 'fullScanAvailable', 'scanRunning']) {
      if (typeof result.status[key] === 'boolean') status[key] = result.status[key];
    }
    safe.status = status;
  }
  return safe;
}

async function getPageTestTarget(sender) {
  if (!sender || sender.id !== chrome.runtime.id || sender.frameId !== 0 ||
      !sender.tab || !Number.isInteger(sender.tab.id) || sender.tab.id < 0) {
    throw new Error('Page test controls require a supported top-level extension content script');
  }
  // getSelf requires no management permission. Store builds and lookup failures stay disabled.
  const self = chrome.management && await chrome.management.getSelf();
  if (!self || self.installType !== 'development') throw new Error('Page test controls are available only in the unpacked development extension');
  const preferences = await chrome.storage.local.get('pageTestControlsEnabled');
  if (preferences.pageTestControlsEnabled !== true) throw new Error('Page test controls are disabled in extension settings');
  const tab = await chrome.tabs.get(sender.tab.id);
  if (!tab || !isSupportedTabUrl(tab.url) || !isSupportedTabUrl(sender.url) ||
      new URL(tab.url).origin !== new URL(sender.url).origin) {
    throw new Error(getMessage('errorUnsupportedPage'));
  }
  await ensureTabHasSupportedHostPermission(tab);
  return tab;
}

async function handlePageTestRequest(request, sender) {
  let tab;
  try {
    tab = await getPageTestTarget(sender);
  } catch (error) {
    if (request.action === 'get-page-test-support') return { enabled: false };
    return { success: false, error: error.message || 'Page test controls are unavailable' };
  }

  const fullScanAvailable = ['chatgpt.com', 'chat.openai.com', 'claude.ai', 'gemini.google.com', 'grok.com'].includes(new URL(tab.url).hostname);
  if (request.action === 'get-page-test-support') {
    return { enabled: true, version: chrome.runtime.getManifest().version, fullScanAvailable };
  }
  if (!['copy', 'full-scan', 'stop', 'reload'].includes(request.mode)) {
    return { success: false, error: 'Unknown page test extraction mode' };
  }
  if (['full-scan', 'stop'].includes(request.mode) && !fullScanAvailable) {
    return { success: false, error: 'Full scan is unavailable on this platform' };
  }

  const previous = pageTestOperations.get(tab.id);
  if (request.mode !== 'stop' && previous && (previous.busy || Date.now() - previous.finishedAt < 500)) {
    return { success: false, busy: true, error: 'Extraction is already running or was just completed' };
  }
  if (request.mode !== 'stop') pageTestOperations.set(tab.id, { busy: true });
  try {
    if (request.mode === 'reload') {
      // Reply before unloading the worker so the page can show the reload instruction.
      setTimeout(() => chrome.runtime.reload(), 500);
      return { success: true, message: getMessage('pageTestReloaded') };
    }
    if (request.mode === 'stop') {
      const { response } = await sendContentRequestToActiveTab({ action: 'stopChatGPTFullScanV3' }, tab.id);
      return sanitizePageTestResult(response || { success: false, error: 'No stop response' });
    }
    return sanitizePageTestResult(await extractQA(tab.id, request.mode === 'full-scan'));
  } catch (error) {
    return sanitizePageTestResult({ success: false, error: error.message || 'Page test extraction failed' });
  } finally {
    if (request.mode !== 'stop') pageTestOperations.set(tab.id, { busy: false, finishedAt: Date.now() });
  }
}

async function savePassiveCaptureEnabled(enabled) {
  const data = await chrome.storage.local.get('captureSettings');
  const captureSettings = {
    ...(data.captureSettings || {}),
    passiveCaptureEnabled: enabled !== false
  };
  await chrome.storage.local.set({ captureSettings });
  return captureSettings;
}

function getIncompleteMessage(platform) {
  return platform === 'chatgpt'
    ? getMessage('warningCachedIncompleteChatgpt')
    : getMessage('warningCachedIncompleteManualScroll');
}

function getPostCopyCacheWarningMessage() {
  const key = 'warningCopiedCacheChanged';
  const message = getMessage(key);
  return message === key
    ? 'Not all messages were copied. Copy again to include them.'
    : message;
}

function sendContentCopySnapshotMessage(tabId, response, copiedCleanly) {
  if (!tabId || !response || !response.status || response.status.cacheSupported === false) return;

  const action = copiedCleanly ? 'recordSuccessfulCopySnapshotV3' : 'clearCopySnapshotV3';
  try {
    chrome.tabs.sendMessage(tabId, {
      action,
      status: response.status
    }, () => {
      // The content script can be unavailable during navigation; the snapshot is best-effort.
      if (chrome.runtime.lastError) return;
    });
  } catch (error) {
    // Best-effort only.
  }
}

async function copyExtractionResponse(tabId, response, settings) {
  const status = response?.status;
  if (response?.stopped) {
    return { success: false, stopped: true, error: getMessage('statusFullScanStopped'), status };
  }
  if (response?.error || response?.success === false) {
    const error = response.error || getMessage('errorInvalidData');
    return { success: false, error, status };
  }

  const data = response?.data;
  if (!data?.platform || !Array.isArray(data.conversationTurns)) {
    return { success: false, error: getMessage('errorInvalidData'), status };
  }
  // In particular, a platform heading by itself must not replace the clipboard.
  if (!data.conversationTurns.length) {
    return { success: false, error: getMessage('toastNoConversationYet'), status };
  }

  const text = formatter.formatData(data, settings);
  if (!text.trim()) return { success: false, error: getMessage('toastNoConversationYet'), status };
  const copied = await copyToClipboard(text);
  sendContentCopySnapshotMessage(tabId, response, copied && !status?.mayBeIncomplete);
  if (!copied) {
    sendMessageToPopup({ action: 'clipboard-failed', text });
    return { success: false, error: getMessage('errorClipboardManual'), status };
  }
  const message = status?.mayBeIncomplete ? getIncompleteMessage(data.platform) : getMessage('toastCopied');
  return { success: true, message, status };
}

async function extractQA(targetTabId, scan = false) {
  let tabId = targetTabId;
  let result;
  try {
    if (tabId === undefined) tabId = (await getActiveWebTab()).id;
    const settings = await getStoredFormatSettings();
    const action = scan ? 'startChatGPTFullScanV3' : 'extractCachedConversationV3';
    const { response } = await sendContentRequestToActiveTab({ action, settings }, tabId);
    result = await copyExtractionResponse(tabId, response, settings);
  } catch (error) {
    result = { success: false, error: error.message || getMessage(scan ? 'statusFullScanFailed' : 'errorInvalidData') };
  }

  const message = result.message || result.error;
  const toast = result.error === getMessage('errorClipboardManual') ? getMessage('toastClipboardFailed') : message;
  const duration = !result.success || result.status?.mayBeIncomplete ? 5000 : 2000;
  if (!result.stopped) await showToast(tabId, toast, duration);
  sendMessageToPopup({
    action: scan ? 'full-scan-complete' : 'extraction-complete',
    success: result.success, message, status: result.status
  });
  return result;
}
