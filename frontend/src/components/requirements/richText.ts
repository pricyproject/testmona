import { htmlToMarkdown } from '@/components/ui/content-editor';
import { isGherkinText } from './gherkin';

export const decodeHtmlEntities = (value?: string | null): string => {
  if (!value) return '';
  if (typeof window === 'undefined') return value;
  const decoder = document.createElement('textarea');
  decoder.innerHTML = value;
  return decoder.value;
};

export const decodeEntitiesDeep = (value?: string | null): string => {
  if (!value || isHtmlMarkup(value)) return value || '';
  let decoded = decodeHtmlEntities(value);
  if (!isHtmlMarkup(decoded) && /&(lt|gt|amp|quot|#\d+);/i.test(decoded)) {
    decoded = decodeHtmlEntities(decoded);
  }
  return decoded;
};

// Treat only real HTML elements as markup. A bare placeholder like "<TBD>"
// must stay visible text rather than being parsed away by the HTML pipeline.
export const isHtmlMarkup = (value: string): boolean =>
  /<\/?(?:a|abbr|audio|b|blockquote|body|br|caption|code|col|colgroup|dd|del|details|div|dl|dt|em|figcaption|figure|font|h[1-6]|head|hr|html|i|iframe|img|input|ins|kbd|li|mark|meta|ol|p|pre|s|samp|script|section|small|source|span|strong|style|sub|summary|sup|table|tbody|td|tfoot|th|thead|title|tr|tt|u|ul|var|video)\b[^>]*>/i.test(value);

export const htmlToReadableText = (value?: string | null): string => {
  const decoded = decodeEntitiesDeep(value);
  if (!decoded.trim()) return '';
  if (!decoded.trimStart().startsWith('<') && isGherkinText(decoded)) return decoded;
  if (typeof window === 'undefined' || !isHtmlMarkup(decoded)) return decoded;
  const template = document.createElement('template');
  template.innerHTML = decoded;
  template.content.querySelectorAll('script, style').forEach((element) => element.remove());
  template.content.querySelectorAll('br, p, div, li, h1, h2, h3, h4, h5, h6, pre, tr, td, th, dt, dd, blockquote, section, figcaption').forEach((element) => {
    element.after('\n');
  });
  return template.content.textContent?.replace(/\n{3,}/g, '\n\n').trim() ?? '';
};

export const richTextToMarkdownForEdit = (value?: string | null): string => {
  const decoded = decodeEntitiesDeep(value);
  return isHtmlMarkup(decoded) ? htmlToMarkdown(decoded) : decoded;
};
