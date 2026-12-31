// The kinds of work a one-shot agent can be given. Whoever gives it says which kind it is, never which vendor
// should do it: that follows from the order of the subscriptions and from what each of them can do (routing.ts).
export const KINDS = ['code', 'review', 'research', 'search', 'image'] as const;
export type Kind = (typeof KINDS)[number];

// What a subscription can do; a kind that is missing is not known.
export type Can = Partial<Record<Kind, boolean>>;

// Every coding agent reads, reviews and writes code. Whether it can go online or draw has to be found out.
export const EVERYBODY: readonly Kind[] = ['code', 'review', 'research'];
