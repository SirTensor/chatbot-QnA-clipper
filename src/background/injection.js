// Called only after the manifest host and Chrome permission checks.
async function isContentReady(tabId) {
  try {
    const reply = await chrome.tabs.sendMessage(tabId, { action: 'ping' }, { frameId: 0 });
    const status = reply?.status;
    return reply?.pong === true && status?.contentVersion >= 10 &&
      status.extractConversationLoaded && status.messageNormalizerLoaded && status.captureCacheLoaded &&
      status.chatgptConfigLoaded && status.geminiConfigLoaded && status.claudeConfigLoaded && status.grokConfigLoaded;
  } catch {
    return false;
  }
}

async function ensureContentScriptLoaded(tabId) {
  if (await isContentReady(tabId)) return true;

  // Chrome executes the files in order. Use the same dependency list for a
  // fresh tab and for a tab with an outdated or invalidated content script.
  const definition = chrome.runtime.getManifest().content_scripts?.[0];
  if (!definition?.js?.length) return false;
  const target = { tabId, frameIds: [0] };
  try {
    if (definition.css?.length) await chrome.scripting.insertCSS({ target, files: definition.css });
    await chrome.scripting.executeScript({ target, files: definition.js });
    return await isContentReady(tabId);
  } catch {
    return false;
  }
}
