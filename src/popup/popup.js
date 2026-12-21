const byId = id => document.getElementById(id);
const getMessage = (key, substitutions) => chrome.i18n.getMessage(key, substitutions) || key;
const formatFields = ['headerLevel', 'labelStyle', 'numberFormat', 'imageFormat',
  'imageLabel', 'includePlatform', 'excludeFileCitations'];
let savedSettings;
let saving = Promise.resolve();
let captureStatus = {};
let busy = false;
let statusTimer;

function applyI18n() {
  const lang = clipperSettings.uiLanguage().replace('_', '-');
  document.documentElement.lang = lang;
  document.documentElement.dir = ['ar', 'fa', 'he'].includes(lang.split('-')[0]) ? 'rtl' : 'ltr';
  for (const element of document.querySelectorAll('[data-i18n]')) {
    const text = getMessage(element.dataset.i18n);
    element.textContent = element.matches('label') ? text.replace(/\s*[:：]\s*$/, '') : text;
  }
  for (const element of document.querySelectorAll('[data-i18n-placeholder]')) {
    element.placeholder = getMessage(element.dataset.i18nPlaceholder);
  }
  for (const element of document.querySelectorAll('[data-i18n-tooltip]')) {
    const text = getMessage(element.dataset.i18nTooltip);
    element.dataset.tooltip = text;
    element.setAttribute('aria-label', text);
  }

  // Match the image syntax emitted by the formatter in every locale.
  const markdownImage = byId('imageFormat').querySelector('option[value="markdown"]');
  markdownImage.textContent = markdownImage.textContent.replace(/^\[/, '![');

  const select = byId('labelStyle');
  const preferred = clipperSettings.defaultLabelStyle();
  if (preferred !== 'qa') select.prepend(select.querySelector(`option[value="${preferred}"]`));
}

function setupHelpTooltips() {
  const tip = byId('tooltip');
  const hide = () => { tip.hidden = true; };
  for (const target of document.querySelectorAll('[data-tooltip]')) {
    const show = () => {
      if (target.disabled) return;
      tip.textContent = target.dataset.tooltip;
      tip.hidden = false;
      const bounds = target.getBoundingClientRect();
      const left = bounds.left + (bounds.width - tip.offsetWidth) / 2;
      const above = bounds.top - tip.offsetHeight - 6;
      tip.style.left = Math.max(8, Math.min(left, innerWidth - tip.offsetWidth - 8)) + 'px';
      tip.style.top = (above > 8 ? above : bounds.bottom + 6) + 'px';
    };
    target.addEventListener('mouseenter', show);
    target.addEventListener('focus', show);
    target.addEventListener('mouseleave', hide);
    target.addEventListener('blur', hide);
    target.addEventListener('click', target.classList.contains('help-icon') ? show : hide);
  }
  document.addEventListener('keydown', event => { if (event.key === 'Escape') hide(); });
  document.addEventListener('scroll', hide);
}

async function setupPageTestControlsSetting() {
  const group = document.getElementById('pageTestSettings');
  const toggle = document.getElementById('pageTestControlsToggle');
  const errorLabel = document.getElementById('pageTestSettingsError');
  if (!group || !toggle || !errorLabel) return;
  try {
    const self = chrome.management && await chrome.management.getSelf();
    if (!self || self.installType !== 'development') return;
    const preferences = await chrome.storage.local.get('pageTestControlsEnabled');
    toggle.checked = preferences.pageTestControlsEnabled === true;
    group.hidden = false;
    toggle.addEventListener('change', async () => {
      const enabled = toggle.checked;
      toggle.disabled = true;
      errorLabel.hidden = true;
      try {
        await chrome.storage.local.set({ pageTestControlsEnabled: enabled });
      } catch (error) {
        toggle.checked = !enabled;
        errorLabel.textContent = getMessage('pageTestSettingsSaveError');
        errorLabel.hidden = false;
      } finally {
        toggle.disabled = false;
      }
    });
  } catch (error) {
    // Keep this development-only setting hidden if installation or storage lookup fails.
  }
}

function updateStatus(message, tone = '', temporary = false) {
  const status = byId('status');
  clearTimeout(statusTimer);
  status.textContent = message || '';
  status.dataset.tone = tone;
  status.hidden = !message;
  if (temporary) statusTimer = setTimeout(() => updateStatus(''), 3500);
}

function reportError(error) {
  updateStatus(getMessage('statusError', error.message || getMessage('errorCommunication')), 'error');
}

function updatePreview() {
  const level = Number(byId('headerLevel').value);
  const style = byId('labelStyle').value;
  const question = formatter.getLabelByStyle(style, 'question');
  for (const option of byId('numberFormat').options) {
    option.title = getMessage(option.dataset.i18n);
    option.textContent = question + formatter.getNumberFormat(option.value, 1);
  }
  const number = formatter.getNumberFormat(byId('numberFormat').value, 1);
  const headings = ['question', 'answer'].map(type => {
    const item = document.createElement('span');
    item.textContent = `${'#'.repeat(level)} ${formatter.getLabelByStyle(style, type)}${number}`;
    return item;
  });
  byId('headingPreview').replaceChildren(...headings);
  byId('imageLabel').disabled = byId('imageFormat').value === 'plain';
}

function displaySettings(settings) {
  for (const id of formatFields) {
    const field = byId(id);
    if (field.type === 'checkbox') field.checked = settings[id];
    else {
      field.value = settings[id];
      if (field.tagName === 'SELECT' && field.selectedIndex < 0) field.value = clipperSettings.resolve()[id];
    }
  }
  updatePreview();
}

async function loadSettings() {
  const stored = await chrome.storage.local.get('formatSettings');
  savedSettings = clipperSettings.resolve(stored.formatSettings);
  displaySettings(savedSettings);
  byId('settings').disabled = false;
  for (const id of formatFields) {
    byId(id).addEventListener(id === 'imageLabel' ? 'input' : 'change', saveSettings);
  }
}

function saveSettings() {
  // Preserve legacy options that are no longer exposed in the popup.
  const next = { ...savedSettings };
  for (const id of formatFields) {
    const field = byId(id);
    next[id] = field.type === 'checkbox' ? field.checked : field.value;
  }
  updatePreview();
  const write = saving.then(async () => {
    await chrome.storage.local.set({ formatSettings: next });
    savedSettings = next;
  }).catch(error => {
    if (saving === write) displaySettings(savedSettings);
    reportError(error);
  });
  saving = write;
}

function updateCaptureStatusUI(status) {
  captureStatus = status;
  const panel = document.querySelector('.capture-panel');
  const supported = status.cacheSupported === true;
  const scanning = status.scanRunning === true;
  const count = Number(status.capturedCount || 0);
  panel.hidden = byId('preserveRow').hidden = !supported;
  panel.dataset.state = !count ? 'empty' : status.mayBeIncomplete ? 'partial' : 'ready';
  byId('platformName').textContent = platformNames[status.platform] || '';
  byId('capturedCount').textContent = getMessage('captureMessageCount', String(count));
  byId('copyButton').disabled = !supported || scanning || busy;
  byId('fullScanButton').hidden = !supported || status.fullScanAvailable === false || scanning;
  byId('fullScanButton').disabled = busy;
  byId('stopScanButton').hidden = !scanning;
  byId('clearCacheButton').disabled = !count || scanning || busy;
  byId('preserveToggle').checked = status.passiveEnabled !== false;
  byId('preserveToggle').disabled = scanning || busy;
}

async function refreshCaptureStatus(snapshotOnly = false) {
  try {
    const response = await chrome.runtime.sendMessage({ action: 'get-capture-status', snapshotOnly });
    if (response?.status) updateCaptureStatusUI(response.status);
    if (!response?.success && !snapshotOnly) updateStatus(response?.error || getMessage('errorCommunication'), 'error');
  } catch (error) {
    reportError(error);
  }
}

function displayResult(result) {
  if (result.status) updateCaptureStatusUI(result.status);
  if (!byId('manualCopyUI').hidden) return;
  const warning = result.success && result.status?.mayBeIncomplete;
  const tone = warning ? 'warning' : result.success ? 'success' : result.stopped ? '' : 'error';
  const message = result.busy ? getMessage('statusWaitDebounce') : result.message || result.error;
  updateStatus(message, tone, result.success && !warning);
}

async function startCopy(scan) {
  if (busy) return;
  busy = true;
  updateCaptureStatusUI({ ...captureStatus, scanRunning: scan });
  try {
    // A failed save has already restored the last known settings.
    await saving;
    updateStatus(getMessage(scan ? 'statusFullScanRunning' : 'statusExtracting'));
    const action = scan ? 'start-full-scan' : 'start-extraction';
    const result = await chrome.runtime.sendMessage({ action });
    displayResult(result || { error: getMessage('statusStartError') });
  } catch (error) {
    reportError(error);
  } finally {
    busy = false;
    byId('stopScanButton').disabled = false;
    updateCaptureStatusUI({ ...captureStatus, scanRunning: false });
  }
}

async function changeCapture(request, successKey) {
  try {
    const result = await chrome.runtime.sendMessage(request);
    if (result?.status) updateCaptureStatusUI(result.status);
    if (!result?.success) {
      updateCaptureStatusUI(captureStatus);
      updateStatus(result?.error || getMessage('errorCommunication'), 'error');
    } else if (successKey) {
      updateStatus(getMessage(successKey), '', true);
    }
  } catch (error) {
    updateCaptureStatusUI(captureStatus);
    reportError(error);
  }
}

function showManualCopy(text) {
  byId('normalUI').hidden = !!text;
  byId('manualCopyUI').hidden = !text;
  byId('extractedTextArea').value = text || '';
  if (text) {
    updateStatus('');
    byId('extractedTextArea').select();
  }
}

document.addEventListener('DOMContentLoaded', () => {
  applyI18n();
  setupHelpTooltips();
  setupPageTestControlsSetting();
  loadSettings().catch(reportError);
  refreshCaptureStatus();
  // Poll only cached metadata. Reopening the popup or pressing Copy refreshes the DOM.
  setInterval(() => {
    if (!document.hidden && byId('manualCopyUI').hidden && captureStatus.cacheSupported) refreshCaptureStatus(true);
  }, 1500);

  chrome.commands.getAll(commands => {
    const shortcut = commands.find(command => command.name === 'trigger-extraction')?.shortcut;
    byId('currentShortcut').textContent = shortcut || getMessage('shortcutNotSet');
    if (shortcut) byId('shortcutConfigLink').setAttribute('aria-label', `${getMessage('shortcutConfigLink')} (${shortcut})`);
  });
  byId('shortcutConfigLink').addEventListener('click', () => {
    chrome.tabs.create({ url: 'chrome://extensions/shortcuts' });
  });

  byId('preserveToggle').addEventListener('change', event => {
    changeCapture({ action: 'set-passive-capture-enabled', enabled: event.target.checked });
  });
  byId('clearCacheButton').addEventListener('click', () => {
    changeCapture({ action: 'clear-capture-cache' }, 'statusCapturedCleared');
  });
  byId('copyButton').addEventListener('click', () => startCopy(false));
  byId('fullScanButton').addEventListener('click', () => startCopy(true));
  byId('stopScanButton').addEventListener('click', async () => {
    byId('stopScanButton').disabled = true;
    updateStatus(getMessage('statusStoppingFullScan'));
    await changeCapture({ action: 'stop-full-scan' }, 'statusFullScanStopped');
    byId('stopScanButton').disabled = false;
  });
  byId('manualCopyButton').addEventListener('click', () => {
    byId('extractedTextArea').select();
    if (!document.execCommand('copy')) {
      updateStatus(getMessage('toastClipboardFailed'), 'error');
      return;
    }
    showManualCopy('');
    updateStatus(getMessage('statusCopied'), 'success', true);
  });
  byId('backButton').addEventListener('click', () => {
    showManualCopy('');
    updateStatus('');
  });
});

chrome.runtime.onMessage.addListener((request, sender, respond) => {
  if (request.action === 'clipboard-failed' && request.text) {
    showManualCopy(request.text);
  } else if (request.action === 'extraction-complete' || request.action === 'full-scan-complete') {
    // A popup that started the operation receives the result directly.
    if (!busy) displayResult(request);
  } else {
    return false;
  }
  respond({ received: true });
  return false;
});
