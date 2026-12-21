// Serialize writes and cleanup so a previous copy cannot close the document
// between registration of the next nonce and its matching clipboard write.
let clipboardQueue = Promise.resolve();
let clipboardCleanupTimer;

function createClipboardNonce() {
  if (crypto.randomUUID) {
    return crypto.randomUUID();
  }

  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
}

function sendOffscreenClipboardMessage(message) {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage(message, (response) => {
      if (chrome.runtime.lastError) {
        console.error('Error sending offscreen clipboard message:', chrome.runtime.lastError);
        resolve(null);
        return;
      }

      resolve(response);
    });
  });
}

async function writeClipboardText(text) {
  if (!chrome.offscreen) return false;
  try {
    if (!await chrome.offscreen.hasDocument()) {
      await chrome.offscreen.createDocument({
        url: 'src/offscreen/offscreen.html',
        reasons: ['CLIPBOARD'],
        justification: 'Write to the clipboard'
      });
    }
    const nonce = createClipboardNonce();
    const registered = await sendOffscreenClipboardMessage({ action: 'register-clipboard-nonce', nonce });
    if (registered?.success !== true) return false;
    const result = await sendOffscreenClipboardMessage({ action: 'copy-to-clipboard', nonce, text });
    return result?.success === true;
  } catch {
    return false;
  }
}

function copyToClipboard(text) {
  clearTimeout(clipboardCleanupTimer);
  const write = clipboardQueue.then(() => writeClipboardText(text));
  clipboardQueue = write;
  return write.finally(() => {
    if (clipboardQueue !== write) return;
    clipboardCleanupTimer = setTimeout(() => {
      if (clipboardQueue !== write || !chrome.offscreen) return;
      clipboardQueue = write.then(async () => {
        if (await chrome.offscreen.hasDocument()) await chrome.offscreen.closeDocument();
      }).catch(() => {});
    }, 500);
  });
}
