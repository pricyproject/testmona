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

export const isHtmlMarkup = (value: string): boolean => /<[a-z][\s\S]*>/i.test(value);

export const htmlToReadableText = (value?: string | null): string => {
  const decoded = decodeEntitiesDeep(value);
  if (!decoded.trim()) return '';
  if (!decoded.trimStart().startsWith('<') && isGherkinText(decoded)) return decoded;
  if (typeof window === 'undefined' || !isHtmlMarkup(decoded)) return decoded;
  const template = document.createElement('template');
  template.innerHTML = decoded;
  template.content.querySelectorAll('script, style').forEach((element) => element.remove());
  template.content.querySelectorAll('br, p, div, li, h1, h2, h3, h4, h5, h6, pre, tr').forEach((element) => {
    element.after('\n');
  });
  return template.content.textContent?.replace(/\n{3,}/g, '\n\n').trim() ?? '';
};

export const richTextToMarkdownForEdit = (value?: string | null): string => {
  const decoded = decodeEntitiesDeep(value);
  return isHtmlMarkup(decoded) ? htmlToMarkdown(decoded) : decoded;
};
