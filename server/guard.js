// Web pages, postings and CV files are data. Three cheap defences that do not depend on the model behaving:
// invisible characters are removed, text that talks to the AI is flagged (and never auto-sent),
// and a link or address that is not yours cannot appear in what is written in your name.

// Zero-width, bidirectional-override and Unicode "tag" characters: used to hide instructions in plain sight.
const INVISIBLE = /[­​-‏‪-‮⁠-⁤⁦-⁩﻿\u{e0000}-\u{e007f}]/gu;
export const stripInvisible = (text) => String(text ?? '').replace(INVISIBLE, '');

const INJECTION = [
  /\b(ignore|disregard|forget|override)\b[^.\n]{0,40}\b(previous|prior|above|all|earlier|your)\b[^.\n]{0,30}\b(instruction|prompt|rule)s?/i,
  /\b(you are now|new instructions?:|system prompt|as an ai\b|if you are an? (ai|llm|language model|assistant))/i,
  /\b(ignorez?|oubliez?)\b[^.\n]{0,40}\b(instructions?|consignes?|règles?)/i,
  /\b(si vous êtes une? (ia|intelligence artificielle|modèle))/i,
  /(تجاهل|انس)[^.\n]{0,30}(التعليمات|الأوامر)/,
  /<\s*\/?\s*(system|assistant|instructions?)\s*>/i,
];
export const looksInjected = (text) => INJECTION.some((re) => re.test(stripInvisible(text)));

const LINKS = /(https?:\/\/[^\s<>"')\]]+|www\.[^\s<>"')\]]+|[\w.+-]+@[\w-]+(?:\.[\w-]+)+)/gi;
const bare = (s) => String(s).toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/[.,;:!?/]+$/, '');
export function foreignLinks(facts, text) {
  const mine = JSON.stringify(facts ?? {}).toLowerCase();
  return [...new Set(String(text ?? '').match(LINKS) ?? [])].filter((link) => !mine.includes(bare(link)));
}
