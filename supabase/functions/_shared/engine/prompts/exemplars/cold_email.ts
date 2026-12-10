/**
 * Cold emails the drafter studies before it writes one (docs/04 Section 9 and Section 11): originals from other
 * trades, every business and every name made up. Each opens on the reader, says what he gets second, asks one easy
 * yes and is signed with a first name; none says who the sender is before the sign-off and none quotes anyone. Each
 * passes every hard gate of the cold email format (tests/copy_cold_email_exemplars.test.ts). Studied, never reused.
 */
import type { FormatExemplar } from "./index.ts";

export const COLD_EMAIL_EXEMPLARS: readonly FormatExemplar[] = [
  {
    move: "Line one is the fact that puts him on the list, as the user gave it, said as true of him now. What it costs is a fact about his whole trade, never his own loss. The sender's work is said as what the reader gets. One easy yes, and the first name signs. The follow-up is its own short email and brings one new thing from the reader's side.",
    text: `Subject: phone orders

Hi,

Your restaurant takes orders by phone only.

On a Friday night a restaurant's phone is busy, and the people who get a busy signal order somewhere else. I build your order page in two days. Orders come in on a tablet by your register, already paid, and the phone stays free for the regulars who like to call.

Should I send a sample page with your menu on it?

Maya

Follow-up:

Your order page can carry Friday's specials too, and you change them from your phone in a minute. Reply yes and I'll send the sample.

Maya`,
  },
  {
    move: "Line one is the same kind of fact, said as what the sender found when he looked for the reader's building, in one sentence, with nothing added to it. A fact of the trade carries the cost. Every sentence about the sender's work has the reader in it.",
    text: `Subject: your boiler

Hi,

I looked up your building, and it still heats with a boiler.

A boiler that quits in January gave a warning in October, a slow leak or a pilot that took two tries. I check yours in the fall and replace the parts that are about to go. Then you have my cell number all winter, and I come the same day you call.

Want the list of what the fall check covers?

Theo`,
  },
  {
    move: "No fact about this reader is on file, so line one is a plain fact of his trade with no number in it, and the one question asks about his own situation in a way he answers in a word.",
    text: `Subject: after five

Hi,

People who need a dentist call after work, when the front desk has gone home.

They get the machine, and they call the next dentist. My team answers your line from five to nine, books the visit into your own calendar and texts you the name. The new bookings are on your screen when you come in.

Is your line answered after five today?

Nora`,
  },
];
