/**
 * Utility functions for the Chatbot Q&A Clipper extension
 * Using module pattern to avoid global namespace pollution
 */

// Create a self-contained module using IIFE
(function() {
  // Create the utilities object with all functions
  const Utils = {
    imageUrl(src) {
      if (!src?.trim()) return null;
      try {
        const url = new URL(src, window.location.origin);
        return ['http:', 'https:', 'blob:'].includes(url.protocol) ? url.href : null;
      } catch {
        return null;
      }
    },

    // Generated images sometimes carry a temporary placeholder before decoding.
    renderedImageUrl(image) {
      const src = this.imageUrl(image?.getAttribute('src'));
      if (src?.startsWith('blob:') && !image.naturalWidth) return null;
      return src;
    },

    codeFence(text) {
      const runs = text.match(/`{3,}/g) || [];
      const width = runs.reduce((length, run) => Math.max(length, run.length + 1), 3);
      return '`'.repeat(width);
    },

    /**
     * Converts HTML to Markdown
     * @param {HTMLElement} element - HTML element to convert
     * @param {Object} options - Optional configuration options
     * @param {Function} options.skipElementCheck - Optional callback function that takes an element and returns 
     *                                              true if it should be skipped, false otherwise
     * @returns {String} - Markdown text
     */
    htmlToMarkdown(element, options = {}) {
      if (!element?.childNodes || options.skipElementCheck?.(element)) return '';
      let markdown = '';
      for (const child of element.childNodes) {
        if (child.nodeType === Node.TEXT_NODE) {
          const text = child.textContent.replace(/\u00A0/g, ' ');
          markdown += options.preserveWhitespace ? text : text.replace(/[\n\t]+/g, ' ');
          continue;
        }
        if (child.nodeType !== Node.ELEMENT_NODE || options.skipElementCheck?.(child)) continue;
        const tag = child.tagName.toLowerCase();
        if (options.ignoreTags?.includes(tag)) continue;
        if (tag === 'div' && child.classList.contains('math-block')) continue;
        if (tag === 'span' && child.matches('.math-inline, .katex, .math-display, .katex-display')) {
          const latex = child.querySelector('.katex-mathml annotation[encoding="application/x-tex"]')?.textContent.trim();
          if (latex) {
            const delimiter = child.matches('.math-display, .katex-display') ? '$$' : '$';
            markdown += delimiter + latex + delimiter;
            continue;
          }
        }
        if (tag === 'table') {
          markdown += this.tableToMarkdown(child) + '\n\n';
          continue;
        }
        if (tag === 'ul' || tag === 'ol') {
          // A nested item belongs to its own list, never both lists.
          if (markdown && !markdown.endsWith('\n')) markdown += '\n';
          let index = child.start ?? 1;
          for (const li of child.querySelectorAll(':scope > li')) {
            const marker = tag === 'ul' ? '-' : `${index++}.`;
            const indent = ' '.repeat(marker.length + 1);
            const body = this.htmlToMarkdown(li, options).trim().replace(/\n(?=.)/g, '\n' + indent);
            markdown += `${marker} ${body}\n`;
          }
          continue;
        }

        if (tag === 'pre') {
          const code = child.querySelector('code') || child;
          const fence = this.codeFence(code.textContent);
          markdown += `${fence}\n${code.textContent.trimEnd()}\n${fence}\n`;
          continue;
        }
        const content = this.htmlToMarkdown(child, options);
        if (tag === 'strong' || tag === 'b') markdown += `**${content}**`;
        else if (tag === 'del' || tag === 's' || tag === 'strike') markdown += `~~${content}~~`;
        else if (tag === 'em' || tag === 'i') markdown += `*${content}*`;
        else if (tag === 'p') markdown += content + '\n\n';
        else if (tag === 'br') markdown += '\n';
        else if (tag === 'hr') markdown += '---\n\n';
        else if (tag === 'code' && !child.closest('code-block')) markdown += '`' + content + '`';
        else if (/^h[1-6]$/.test(tag)) markdown += '#'.repeat(Number(tag[1])) + ' ' + content + '\n\n';
        else if (tag === 'a' && child.getAttribute('href')) markdown += `[${content}](${child.getAttribute('href')})`;
        else markdown += content;
      }
      return markdown;
    },

    /**
     * Adds a text item to the items array, merging consecutive text items with paragraph separator
     * @param {Array} items - Array of content items to append to
     * @param {String} text - Text content to add
     */
    addTextItem: function(items, text) {
      const trimmedText = text?.trim();
      if (!trimmedText) return;
      const lastItem = items.at(-1);
      if (lastItem?.type === 'text') {
          // Append with paragraph separation if adding to existing text
          lastItem.content += `\n\n${trimmedText}`;
      } else {
          items.push({ type: 'text', content: trimmedText });
      }
    },

    /**
     * Converts a table element to Markdown format
     * @param {HTMLTableElement} table - Table element to convert
     * @returns {String} - Markdown table
     */
    tableToMarkdown: function(table) {
      const lines = [];
      for (const row of table.rows) {
        const cells = Array.from(row.cells, cell => cell.textContent.trim()
          .replace(/\|/g, '\\|').replace(/\n+/g, '<br>'));
        if (!cells.length) continue;
        lines.push(`| ${cells.join(' | ')} |`);
        // Some renderers put the header in the first row of tbody.
        if (lines.length === 1) lines.push(`| ${cells.map(() => '---').join(' | ')} |`);
      }
      return lines.join('\n');
    },

    /**
     * Parses an HTML string into DOM elements
     * @param {String} htmlString - HTML string to parse
     * @returns {HTMLElement} - Parsed DOM element
     */
    parseHTML: function(htmlString) {
      const parser = new DOMParser();
      const doc = parser.parseFromString(htmlString, 'text/html');
      return doc.body;
    }
  };

  // Set up the QAClipper namespace in the appropriate context
  if (typeof window !== 'undefined') {
    // For content scripts (browser context)
    if (!window.QAClipper) {
      window.QAClipper = {};
    }
    window.QAClipper.Utils = Utils;
  } else if (typeof self !== 'undefined') {
    // For ServiceWorker context (background.js)
    if (!self.QAClipper) {
      self.QAClipper = {};
    }
    self.QAClipper.Utils = Utils;
  } else if (typeof module !== 'undefined' && module.exports) {
    // For CommonJS (if needed)
    module.exports = { Utils: Utils };
  }
})();
