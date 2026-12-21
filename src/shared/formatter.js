// Keep rendering independent of the DOM and Chrome APIs.
const labels = {
  qa: { question: 'Question', answer: 'Answer' },
  prompt: { question: 'Prompt', answer: 'Response' },
  short: { question: 'Q', answer: 'A' },
  korean: { question: '질문', answer: '답변' },
  putonghua: { question: '问题', answer: '回答' },
  guoyu: { question: '問題', answer: '回答' },
  japanese: { question: '質問', answer: '回答' },
  vietnamese: { question: 'Câu hỏi', answer: 'Trả lời' },
  indonesian: { question: 'Pertanyaan', answer: 'Jawaban' },
  hindi: { question: 'प्रश्न', answer: 'उत्तर' },
  spanish: { question: 'Pregunta', answer: 'Respuesta' },
  portuguese: { question: 'Pergunta', answer: 'Resposta' },
  french: { question: 'Question', answer: 'Réponse' },
  german: { question: 'Frage', answer: 'Antwort' },
  italian: { question: 'Domanda', answer: 'Risposta' },
  russian: { question: 'Вопрос', answer: 'Ответ' },
  arabic: { question: 'سؤال', answer: 'جواب' },
  swahili: { question: 'Swali', answer: 'Jibu' },
  ukrainian: { question: 'Питання', answer: 'Відповідь' },
  dutch: { question: 'Vraag', answer: 'Antwoord' },
  polish: { question: 'Pytanie', answer: 'Odpowiedź' },
  turkish: { question: 'Soru', answer: 'Cevap' },
  thai: { question: 'คำถาม', answer: 'คำตอบ' },
  persian: { question: 'سوال', answer: 'جواب' },
  hebrew: { question: 'שאלה', answer: 'תשובה' },
  filipino: { question: 'Tanong', answer: 'Sagot' }
};

const numberPrefixes = {
  noSpace: '',
  space: ' ',
  dashNoSpace: '-',
  dash: '- ',
  spaceDashNoSpace: ' -',
  spaceDash: ' - ',
  colonNoSpace: ':',
  colon: ': ',
  spaceColonNoSpace: ' :',
  spaceColon: ' : '
};

const platformNames = {
  chatgpt: 'ChatGPT',
  gemini: 'Gemini',
  claude: 'Claude',
  grok: 'Grok'
};

// Markdown examples and uploaded snippets may contain their own code fences.
function fencedBlock(content, language = '', preferred = '```') {
  let width = 3;
  for (const run of content.matchAll(/`{3,}/g)) width = Math.max(width, run[0].length + 1);
  const fence = preferred.length >= width ? preferred : '`'.repeat(width);
  return `${fence}${language}\n${content}\n${fence}`;
}

const formatter = {
  formatData({ platform, conversationTurns }, settings = {}) {
    if (!conversationTurns.length) return '';
    const {
      labelStyle = 'qa', numberFormat = 'space', imageFormat = 'bracketed',
      imageLabel = '', includePlatform = false
    } = settings;
    const headerPrefix = '#'.repeat(parseInt(settings.headerLevel || '1', 10));
    const sections = [];
    if (includePlatform && platform) sections.push(`# ${platformNames[platform] || platform}\n\n`);

    let pairIndex = 0;
    conversationTurns.forEach((turn, index) => {
      if (turn.role === 'user' || turn.role === 'assistant') {
        if (Number.isInteger(turn.pairNumber) && turn.pairNumber > 0) pairIndex = turn.pairNumber;
        else if (turn.role === 'user' || pairIndex === 0) pairIndex++;
        const type = turn.role === 'user' ? 'question' : 'answer';
        const label = this.getLabelByStyle(labelStyle, type);
        const number = this.getNumberFormat(numberFormat, pairIndex);
        sections.push(`${headerPrefix} ${label}${number}\n\n`);
      } else {
        sections.push(`> [Unknown Role - Turn ${turn.turnIndex ?? index}]\n\n`);
      }

      if (turn.role !== 'assistant' && turn.textContent?.trim()) {
        sections.push(`${turn.textContent.trim()}\n\n`);
      }
      if (turn.role === 'user') {
        for (const attachment of turn.userAttachments || []) {
          sections.push(this.formatUserAttachment(attachment, imageFormat, imageLabel));
        }
      } else if (turn.contentItems?.length) {
        for (const item of turn.contentItems) {
          sections.push(this.formatContentItem(item, imageFormat, imageLabel));
        }
      } else if (turn.role === 'assistant') {
        sections.push('> (No assistant content extracted)\n\n');
      }
    });
    return sections.join('').trimEnd();
  },

  formatContentItem(item, imageFormat, imageLabel) {
    let text;
    switch (item.type) {
      case 'text':
        text = (item.content || '').trim();
        break;
      case 'code_block':
        text = fencedBlock((item.content || '').trimEnd(), item.language || '', item.fence || '```');
        break;
      case 'interactive_block': {
        const title = item.title && item.title !== '[Code]' ? item.title : 'Artifact';
        text = `> [Interactive Block: ${title}]\n> ${item.artifactType || 'Code'}`;
        if (item.code?.trim()) {
          text += '\n\n' + fencedBlock(item.code.trimEnd(), item.language || '');
        }
        break;
      }
      case 'image':
        text = this.formatImageUrl(item.src, item.alt, imageFormat, imageLabel);
        break;
      default:
        text = `> [Unsupported Content Type: ${item.type}]`;
    }
    return text.trimEnd() + '\n\n';
  },

  formatUserAttachment(attachment, imageFormat, imageLabel) {
    const { type, extractedContent, sourceUrl, isPreviewOnly, fileName, language } = attachment;
    if (type === 'image') {
      const alt = extractedContent || imageLabel;
      if (isPreviewOnly && !sourceUrl) {
        return `> [${imageLabel || alt || 'User Uploaded Image'}]\n> (Preview only)\n\n`;
      }
      return this.formatImageUrl(sourceUrl, alt, imageFormat, imageLabel) + '\n';
    }
    if (type === 'file' && fileName) {
      let text = `> [User File Attached: ${fileName}]\n`;
      if (extractedContent) {
        text += fencedBlock(extractedContent, attachment.fileType || '') + '\n';
      } else if (isPreviewOnly) {
        text += '> (Preview only)\n';
      }
      return text + '\n';
    }
    if (type === 'code_snippet') {
      const suffix = language ? ` (${language})` : '';
      let text = `> [User Code Snippet Attached${suffix}]\n`;
      if (extractedContent) text += fencedBlock(extractedContent, language || '') + '\n';
      return text + '\n';
    }
    return `> [Unsupported User Attachment: ${type || 'Unknown'}]\n\n`;
  },

  getLabelByStyle(style, type) {
    return (labels[style] || labels.qa)[type];
  },

  getNumberFormat(format, index) {
    return (numberPrefixes[format] ?? numberPrefixes.space) + index;
  },

  formatImageUrl(url, alt, format, customLabel) {
    const label = (customLabel === '' ? alt?.trim() : customLabel) || 'Image URL';
    if (format === 'markdown') return `![${label}](${url})\n`;
    if (format === 'plain') return `${url}\n`;
    return `[${label}]: ${url}\n`;
  }
};

if (typeof module !== 'undefined' && module.exports) module.exports = formatter;
else self.formatter = formatter;
