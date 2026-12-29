// Words in the reader's language. What agents read is Chinese (prompts.ts says what they write in); this is
// for what the coordinator itself says to people: on cards, to the phone and in the terminal.
export type Language = 'zh' | 'en';
export const wordsFor = (language: Language) => (en: string, zh: string): string => (language === 'en' ? en : zh);

// On a release card until the review is there, which then takes its place.
export const reviewUnderWay = (words: ReturnType<typeof wordsFor>, reviewer: string) =>
  words(`\n\n**Review by ${reviewer}:** under way, the result will be added here.`, `\n\n**交叉审查（${reviewer}）**：进行中，结论会附在这张卡上。`);

// The language of the terminal: Chinese or, for everybody else, English.
const locale = process.env.LC_ALL || process.env.LC_MESSAGES || process.env.LANG || Intl.DateTimeFormat().resolvedOptions().locale;
export const TERMINAL: Language = /^zh/i.test(locale) ? 'zh' : 'en';
export const say = wordsFor(TERMINAL);

// What went wrong, for whoever asked: the dashboard shows the one in its language, the terminal the one in its own.
export class Trouble extends Error {
  readonly en: string;
  constructor(en: string, zh: string) {
    super(zh);
    this.en = en;
  }
}
