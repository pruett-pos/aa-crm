// Roofus daily welcome: pure logic. The "day" is the company-time (America/Chicago) date, never the browser's or the server's.
import { localDate } from "../commission/periods.ts";
import { quoteByline, quoteForDate, type RoofusQuote } from "./quotes.ts";
import { en } from "../../i18n/en.ts";

export type Greeting = {
  /** Show the card: the person has not closed today's card yet. */
  show: boolean;
  /** Company-time date, YYYY-MM-DD. */
  date: string;
  /** Long date for the card, e.g. "Friday, December 4". */
  dateLabel: string;
  title: string;
  quote: RoofusQuote;
  byline: string;
  /** Everything the browser voice reads, in one piece. */
  speech: string;
  /** The person's voice setting (on by default). */
  voice: boolean;
};

export function firstName(fullName: string): string {
  return fullName.trim().split(/\s+/)[0] || fullName.trim();
}

/** "Friday, December 4" for a company-time date string. */
export function longDate(isoDate: string): string {
  return new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "long", month: "long", day: "numeric" }).format(new Date(`${isoDate}T00:00:00Z`));
}

export function greetingFor(a: { fullName: string; now: Date; seenOn: string | null; voice: boolean }): Greeting {
  const date = localDate(a.now);
  const quote = quoteForDate(date);
  const title = en.roofus.goodMorning(firstName(a.fullName));
  const dateLabel = longDate(date);
  const byline = quoteByline(quote);
  return {
    show: a.seenOn !== date,
    date,
    dateLabel,
    title,
    quote,
    byline,
    speech: `${title} Today is ${dateLabel}. ${quote.text}${quote.author === "Roofus" ? "" : ` ${quote.author}.`}`, // Roofus does not sign his own lines out loud
    voice: a.voice,
  };
}
