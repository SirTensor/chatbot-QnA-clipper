// The popup and service worker must agree even with partially saved options.
const clipperSettings = (() => {
  const labelStyles = {
    ar: 'arabic',
    de: 'german',
    es: 'spanish',
    fa: 'persian',
    fil: 'filipino',
    fr: 'french',
    he: 'hebrew',
    hi: 'hindi',
    id: 'indonesian',
    it: 'italian',
    ja: 'japanese',
    ko: 'korean',
    nl: 'dutch',
    pl: 'polish',
    pt: 'portuguese',
    ru: 'russian',
    sw: 'swahili',
    th: 'thai',
    tr: 'turkish',
    uk: 'ukrainian',
    vi: 'vietnamese'
  };

  function uiLanguage() {
    return chrome.i18n.getUILanguage?.() || navigator.language || 'en';
  }

  function defaultLabelStyle(language = uiLanguage()) {
    const [base, region] = language.toLowerCase().split(/[-_]/);
    if (base === 'zh') return ['tw', 'hk', 'mo', 'hant'].includes(region) ? 'guoyu' : 'putonghua';
    return labelStyles[base] || 'qa';
  }

  function resolve(saved = {}) {
    const settings = {
      headerLevel: '1',
      labelStyle: defaultLabelStyle(),
      numberFormat: 'space',
      imageFormat: 'bracketed',
      imageLabel: '',
      includePlatform: true,
      excludeFileCitations: true,
      includePseudoQuotes: false,
      ...saved
    };
    settings.headerLevel = /^[1-5]$/.test(settings.headerLevel) ? String(settings.headerLevel) : '1';
    if (!settings.labelStyle) settings.labelStyle = defaultLabelStyle();
    if (typeof settings.imageLabel !== 'string') settings.imageLabel = '';
    settings.includePlatform = settings.includePlatform !== false;
    settings.excludeFileCitations = settings.excludeFileCitations !== false;
    settings.includePseudoQuotes = settings.includePseudoQuotes === true;
    return settings;
  }

  return { uiLanguage, defaultLabelStyle, resolve };
})();
