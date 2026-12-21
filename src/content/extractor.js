// Shared extraction for direct exports and viewport capture.
(function() {
  window.QAClipper = window.QAClipper || {};
  const SUPPORTED_PLATFORMS = new Set(['chatgpt', 'gemini', 'claude', 'grok']);

  function identifyPlatform() {
    const host = window.location.hostname;
    if (host === 'chatgpt.com' || host === 'chat.openai.com' || host.endsWith('.chatgpt.com')) return 'chatgpt';
    if (host === 'gemini.google.com') return 'gemini';
    if (host === 'claude.ai') return 'claude';
    if (host === 'grok.com') return 'grok';
    return null;
  }

  function getConfig(platform) {
    if (!platform) return null;
    return window[`${platform}Config`] || null;
  }

  function queryAllSafe(root, selector) {
    if (!root || !selector) return [];
    try {
      const elements = [];
      if (root.matches && root.matches(selector)) elements.push(root);
      root.querySelectorAll(selector).forEach(element => elements.push(element));
      return elements;
    } catch (error) {
      console.warn('Chatbot Clipper: invalid selector during capture:', selector, error);
      return [];
    }
  }

  function findTurnElements(config, root = document) {
    if (!config?.selectors) return [];
    const { turnContainer, turnContainerFallback } = config.selectors;
    let turns = queryAllSafe(root, turnContainer);
    if (!turns.length && turnContainerFallback) turns = queryAllSafe(root, turnContainerFallback);

    // Some layouts match both a new outer wrapper and its legacy inner wrapper.
    const candidates = new Set(turns);
    return [...candidates].filter(turn => {
      for (let parent = turn.parentElement; parent; parent = parent.parentElement) {
        if (candidates.has(parent)) return false;
      }
      return true;
    });
  }

  function getChatGPTTurnNumber(turnElement) {
    if (!turnElement || !turnElement.getAttribute) return null;

    const testId = turnElement.getAttribute('data-testid');
    const match = testId && String(testId).match(/^conversation-turn-(\d+)$/);
    return match ? Number(match[1]) : null;
  }

  function extractTurnData(platform, config, turnElement, turnIndex, settings, forCache = false) {
    if (!config || !turnElement) return null;
    config.settings = settings || {};

    // Tool, status and loading rows can share the outer turn wrapper.
    const role = config.getRole(turnElement);
    if (role !== 'user' && role !== 'assistant') return null;
    const turnData = {
      turnIndex,
      role,
      textContent: null,
      userAttachments: null,
      contentItems: null
    };
    if (platform === 'chatgpt') {
      turnData.sourceTurnNumber = getChatGPTTurnNumber(turnElement);
    }

    if (role === 'user') {
      turnData.textContent = config.extractUserText(turnElement);
      const images = typeof config.extractUserUploadedImages === 'function' ? config.extractUserUploadedImages(turnElement) || [] : [];
      const files = typeof config.extractUserUploadedFiles === 'function' ? config.extractUserUploadedFiles(turnElement) || [] : [];
      turnData.userAttachments = [...images, ...files];
    } else if (role === 'assistant') {
      if (forCache && typeof config.extractAssistantContentForCapture === 'function') {
        Object.assign(turnData, config.extractAssistantContentForCapture(turnElement));
      } else {
        turnData.contentItems = typeof config.extractAssistantContent === 'function' ? config.extractAssistantContent(turnElement) || [] : [];
      }
    }

    if (!turnData.textContent && !turnData.userAttachments?.length && !turnData.contentItems?.length) return null;
    return turnData;
  }

  async function extractConversation(settings = {}) {
    const platform = identifyPlatform();
    const config = getConfig(platform);
    if (!config) throw new Error('No extractor is available for this page.');
    const conversationTurns = [];
    for (const turn of findTurnElements(config)) {
      const data = extractTurnData(platform, config, turn, conversationTurns.length, settings);
      if (data) conversationTurns.push(data);
    }
    return { platform, conversationTurns };
  }

  window.QAClipper.extractor = {
    SUPPORTED_PLATFORMS, identifyPlatform, getConfig, findTurnElements, extractTurnData
  };
  window.extractConversation = extractConversation;
  window.qaClipperIdentifyPlatform = identifyPlatform;
})();
