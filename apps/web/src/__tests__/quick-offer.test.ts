import { describe, expect, it } from "vitest";
import {
  QUICK_MAX_URLS,
  QUICK_NEUTRAL_NAME,
  QUICK_SENTENCE_MAX,
  quickAddressCount,
  quickAddressLabel,
  quickInputReady,
  quickLooksLikeRequest,
  quickOfferName,
  quickProductSentence,
  quickSetupSentence,
  splitQuickInput,
} from "@/lib/quick-offer";

const urls = (raw: string) => splitQuickInput(raw).urls;
const text = (raw: string) => splitQuickInput(raw).description;
/** What the box finds in text that holds no address of any kind. */
const NO_ADDRESS = { urls: [], mentioned: [], near: [], site: null };

describe("splitQuickInput: addresses", () => {
  it("pulls a full address and leaves the words", () => {
    expect(splitQuickInput("A booking page for dog groomers https://clipboard.example.com/groomers")).toEqual({
      urls: ["https://clipboard.example.com/groomers"],
      description: "A booking page for dog groomers",
      mentioned: [],
      near: [],
      site: "https://clipboard.example.com/groomers",
    });
  });

  it("keeps http as typed and gives a bare domain https", () => {
    expect(urls("http://old.example.com/page and example.org")).toEqual(["http://old.example.com/page", "https://example.org"]);
  });

  it("reads the bare domains the task names", () => {
    expect(urls("www.example.com/page")).toEqual(["https://www.example.com/page"]);
    expect(urls("example.com")).toEqual(["https://example.com"]);
    expect(urls("example.co.uk/x")).toEqual(["https://example.co.uk/x"]);
  });

  it("lowercases the host, keeps the path as typed and drops a lone trailing slash", () => {
    expect(urls("HTTPS://Example.COM/Offer?Ref=A1")).toEqual(["https://example.com/Offer?Ref=A1"]);
    expect(urls("https://example.com/")).toEqual(["https://example.com"]);
    expect(urls("Example.com")).toEqual(["https://example.com"]);
    expect(urls("EXAMPLE.COM")).toEqual(["https://example.com"]);
  });

  it("strips the punctuation of the sentence around an address", () => {
    expect(urls("See https://example.com/offer.")).toEqual(["https://example.com/offer"]);
    expect(urls("See https://example.com/offer, then decide")).toEqual(["https://example.com/offer"]);
    expect(urls("(https://example.com/offer)")).toEqual(["https://example.com/offer"]);
    expect(urls("<https://example.com/offer>")).toEqual(["https://example.com/offer"]);
    expect(urls('"example.com".')).toEqual(["https://example.com"]);
    expect(urls("Is it example.com?")).toEqual(["https://example.com"]);
    expect(urls("my site (example.com/pricing).")).toEqual(["https://example.com/pricing"]);
    expect(urls("[the page](https://example.com/a)")).toEqual(["https://example.com/a"]);
  });

  it("keeps brackets that belong to the address", () => {
    expect(urls("https://en.wikipedia.org/wiki/Copy_(writing)")).toEqual(["https://en.wikipedia.org/wiki/Copy_(writing)"]);
  });

  it("never takes an email address for a site", () => {
    expect(splitQuickInput("Write to dana@example.com about the course")).toEqual({ ...NO_ADDRESS, description: "Write to dana@example.com about the course" });
    expect(urls("mailto:dana@example.com")).toEqual([]);
  });

  it("never takes a decimal, a version, an abbreviation or a time for a site", () => {
    for (const s of ["It costs 3.5 times less", "We are on v2.0 now", "Tools, e.g. a planner", "The plan, i.e. the monthly one", "Open 9.30am to 5.00pm", "Made in the U.S.A. by hand", "Ask for the Ph.D. discount", "$1.5m in sales", "Version 10.2.1 ships today"]) {
      expect(splitQuickInput(s), s).toEqual({ ...NO_ADDRESS, description: s });
    }
  });

  it("never takes a file name for a site", () => {
    for (const s of ["The offer is in brief.pdf", "See notes.docx and plan.txt", "README.md has the rest", "open index.html", "the deck is pitch.final.pptx", "photo.jpg"]) {
      expect(urls(s), s).toEqual([]);
    }
  });

  it("never takes a product or language name for a site", () => {
    for (const s of ["A course on Node.js for beginners", "We build on ASP.NET and Vue.js", "An asp.net hosting plan", "Next.js templates for agencies", "VB.NET training"]) {
      expect(urls(s), s).toEqual([]);
      expect(text(s), s).toBe(s);
    }
  });

  it("does not read two sentences with a missing space as a site, and does not offer them as one", () => {
    for (const s of ["I love the product.It works every time", "That was the end.The rest is easy", "We tried it.so we kept it", "Customers ask for this.no one else has it", "Read more.info is below", "We sell hats.shop owners love them"]) {
      expect(splitQuickInput(s), s).toEqual({ ...NO_ADDRESS, description: s });
    }
  });

  it("takes a word-like ending inside a line only with a path or a www. in front", () => {
    expect(urls("candles from my.shop today")).toEqual([]);
    expect(urls("candles from my.shop/candles today")).toEqual(["https://my.shop/candles"]);
    expect(urls("candles from www.my.shop today")).toEqual(["https://www.my.shop"]);
    expect(urls("t.me/dogsalon")).toEqual(["https://t.me/dogsalon"]);
    expect(urls("more on groomers.info today")).toEqual([]);
    expect(urls("more on www.groomers.info today")).toEqual(["https://www.groomers.info"]);
    expect(urls("more on https://groomers.info today")).toEqual(["https://groomers.info"]);
    expect(urls("bit.ly/3abc")).toEqual(["https://bit.ly/3abc"]);
    expect(urls("x.com/clipboard")).toEqual(["https://x.com/clipboard"]);
  });

  it("takes any ending when the address is the only thing on its line", () => {
    // a line of one word cannot be two sentences with a missing space, so the pasted address is a link
    for (const host of ["greatsoap.shop", "acme.us", "mybrand.in", "dana.me", "roofpros.services", "getleads.online", "brightsmile.clinic", "my.shop", "groomers.info"]) {
      expect(splitQuickInput(host), host).toEqual({ urls: [`https://${host}`], description: "", mentioned: [], near: [], site: `https://${host}` });
      expect(quickInputReady(splitQuickInput(host)), host).toBe(true);
    }
    expect(urls("  GreatSoap.Shop  ")).toEqual(["https://greatsoap.shop"]);
    expect(urls("- greatsoap.shop")).toEqual(["https://greatsoap.shop"]);
    expect(splitQuickInput("greatsoap.shop\nHandmade soap for new moms")).toMatchObject({ urls: ["https://greatsoap.shop"], description: "Handmade soap for new moms" });
    expect(quickSetupSentence(text("greatsoap.shop\nHandmade soap for new moms"))).toBe("Handmade soap for new moms");
    // a file, or a name that only looks like a site, is still not one
    expect(urls("photo.jpg")).toEqual([]);
    expect(urls("asp.net")).toEqual([]);
    expect(urls("dana@greatsoap.shop")).toEqual([]);
  });

  it("names a word that could be an address inside a line, and does not read it", () => {
    expect(splitQuickInput("my site is greatsoap.shop")).toEqual({ urls: [], description: "my site is greatsoap.shop", mentioned: [], near: ["greatsoap.shop"], site: null });
    expect(splitQuickInput("my site is greatsoap.shop and it sells soap").near).toEqual(["greatsoap.shop"]);
    expect(splitQuickInput("Handmade soap for new moms, greatsoap.shop").near).toEqual(["greatsoap.shop"]);
    expect(splitQuickInput("greatsoap.shop. Handmade soap for new moms").near).toEqual(["greatsoap.shop"]);
    // once it is given as a link it is read, and no longer only named
    expect(splitQuickInput("my site is https://greatsoap.shop")).toMatchObject({ urls: ["https://greatsoap.shop"], near: [] });
  });

  it("refuses an address with a password in it and leaves it in the text", () => {
    expect(splitQuickInput("https://user:secret@example.com/a")).toEqual({ ...NO_ADDRESS, description: "https://user:secret@example.com/a" });
  });

  it("leaves a host with no dot alone", () => {
    expect(urls("http://localhost:3000/offer")).toEqual([]);
  });

  it("drops repeats: scheme, www. and a trailing slash aside", () => {
    expect(urls("https://example.com/ example.com http://www.example.com https://example.com/pricing")).toEqual(["https://example.com", "https://example.com/pricing"]);
  });

  it("reads five addresses at most and says how many it found", () => {
    const raw = ["a", "b", "c", "d", "e", "f", "g"].map((h) => `https://${h}.example.com`).join("\n");
    expect(urls(raw)).toHaveLength(QUICK_MAX_URLS);
    expect(urls(raw)[0]).toBe("https://a.example.com");
    expect(urls(raw)[4]).toBe("https://e.example.com");
    expect(quickAddressCount(raw)).toBe(7);
  });

  it("splits addresses joined by a comma", () => {
    expect(urls("https://a.example.com,https://b.example.com")).toEqual(["https://a.example.com", "https://b.example.com"]);
  });

  it("survives empty and odd input", () => {
    expect(splitQuickInput("")).toEqual({ ...NO_ADDRESS, description: "" });
    expect(splitQuickInput("   \n\n  ")).toEqual({ ...NO_ADDRESS, description: "" });
    expect(splitQuickInput(undefined as unknown as string)).toEqual({ ...NO_ADDRESS, description: "" });
    expect(splitQuickInput("https://")).toEqual({ ...NO_ADDRESS, description: "https://" });
    expect(splitQuickInput("...")).toEqual({ ...NO_ADDRESS, description: "..." });
  });
});

describe("splitQuickInput: a site named inside a sentence", () => {
  /** What was typed, and the sites it names in passing. None of them is the user's link. */
  const NAMED: [string, string[]][] = [
    ["A CRM for roofers that integrates with QuickBooks.com and Google.com calendars", ["https://quickbooks.com", "https://google.com"]],
    ["Legiit.com is a freelance marketplace for SEO agencies", ["https://legiit.com"]],
    ["I sell SEO services on Legiit.com to local businesses", ["https://legiit.com"]],
    ["Works with Salesforce.com, HubSpot and Monday.com", ["https://salesforce.com", "https://monday.com"]],
    ["An alternative to Fiverr.com for SEO services", ["https://fiverr.com"]],
    ["Cheaper than Upwork.com, faster than Fiverr.com", ["https://upwork.com", "https://fiverr.com"]],
    ["Booking.com for dog groomers", ["https://booking.com"]],
    ["We help Amazon.com sellers get reviews", ["https://amazon.com"]],
    ["Like Calendly.com but it answers the phone", ["https://calendly.com"]],
    ["A booking page for dog groomers. Like Calendly.com but it answers the phone.", ["https://calendly.com"]],
    ["A course that teaches hosts to rank higher on Booking.com", ["https://booking.com"]],
    ["A Shopify.com app that recovers abandoned carts for candle shops", ["https://shopify.com"]],
    ["Bakermail.io is an email tool for bakers.", ["https://bakermail.io"]],
    ["I sell handmade soap on Etsy.com and Amazon.com to new moms", ["https://etsy.com", "https://amazon.com"]],
    ["We migrate stores from Shopify.com to WooCommerce", ["https://shopify.com"]],
    ["Bookkeeping for Etsy.com and Amazon.com sellers", ["https://etsy.com", "https://amazon.com"]],
    ["It is on example.com's pricing page", ["https://example.com"]],
    ["Integrates with: salesforce.com", ["https://salesforce.com"]],
    ["Slack, Notion, monday.com", ["https://monday.com"]],
    ["mailchimp.com alternative for bakers", ["https://mailchimp.com"]],
    // tacked on with no mark to set it apart: offered, never assumed
    ["Handmade soap for new moms greatsoap.com", ["https://greatsoap.com"]],
  ];

  it("leaves the sentence exactly as typed and reads nothing", () => {
    for (const [typed, mentioned] of NAMED) {
      expect(splitQuickInput(typed), typed).toEqual({ urls: [], description: typed, mentioned, near: [], site: null });
    }
  });

  it("reads the site when the user asks for it, and still leaves his sentence as typed", () => {
    for (const [typed, mentioned] of NAMED) {
      const asked = splitQuickInput(typed, { include: mentioned });
      expect(asked, typed).toEqual({ urls: mentioned, description: typed, mentioned, near: [], site: null });
      expect(quickAddressCount(typed, { include: mentioned }), typed).toBe(mentioned.length);
      // one of two, by any spelling of it
      const one = splitQuickInput(typed, { include: [mentioned[0].replace("https://", "http://www.")] });
      expect(one.urls, typed).toEqual([mentioned[0]]);
    }
  });

  it("ignores a request to read a site the words do not name", () => {
    expect(urls("A booking page for dog groomers")).toEqual([]);
    expect(splitQuickInput("A booking page for dog groomers", { include: ["https://fiverr.com"] }).urls).toEqual([]);
  });

  it("still reads the link that stands apart from the words, and only that one", () => {
    expect(splitQuickInput("We beat mailchimp.com on price. Email tool for bakers, see bakermail.io")).toEqual({
      urls: ["https://bakermail.io"],
      description: "We beat mailchimp.com on price. Email tool for bakers",
      mentioned: ["https://mailchimp.com"],
      near: [],
      site: "https://bakermail.io",
    });
    expect(splitQuickInput("I sell backlinks on Legiit.com and Fiverr.com. Mine is at rankhelp.io")).toEqual({
      urls: ["https://rankhelp.io"],
      description: "I sell backlinks on Legiit.com and Fiverr.com.",
      mentioned: ["https://legiit.com", "https://fiverr.com"],
      near: [],
      site: "https://rankhelp.io",
    });
    expect(splitQuickInput("A course that teaches hosts to rank higher on Booking.com.\nairbnbcourse.com")).toMatchObject({
      urls: ["https://airbnbcourse.com"],
      description: "A course that teaches hosts to rank higher on Booking.com.",
      mentioned: ["https://booking.com"],
    });
  });

  it("takes a bare domain for the user's link when it stands apart from his words", () => {
    const APART: [string, string][] = [
      ["A booking page for groomers\nclipboard.io", "A booking page for groomers"],
      ["A booking page for groomers. clipboard.io", "A booking page for groomers."],
      ["A booking page for groomers (clipboard.io)", "A booking page for groomers"],
      ["A booking page for groomers: clipboard.io", "A booking page for groomers"],
      ["A booking page for groomers - clipboard.io", "A booking page for groomers"],
      ["A booking page for groomers | clipboard.io", "A booking page for groomers"],
      ["A booking page for groomers; clipboard.io", "A booking page for groomers"],
      ["A booking page for groomers. See clipboard.io.", "A booking page for groomers."],
      ["A booking page for groomers, more at clipboard.io", "A booking page for groomers"],
      ["A booking page for groomers. My site is clipboard.io", "A booking page for groomers."],
      ["A booking page for groomers (see clipboard.io)", "A booking page for groomers"],
      ["clipboard.io - a booking page for groomers", "a booking page for groomers"],
      ["clipboard.io: a booking page for groomers", "a booking page for groomers"],
      ["My site is clipboard.io. It is a booking page for groomers.", "It is a booking page for groomers."],
      ["My site: clipboard.io. It is a booking page for groomers.", "It is a booking page for groomers."],
      ["I sell a booking page for groomers. More info: clipboard.io.", "I sell a booking page for groomers."],
      ["write a cold email for clipboard.io", ""],
      ["clipboard.io is my site", ""],
    ];
    for (const [typed, description] of APART) {
      expect(splitQuickInput(typed), typed).toEqual({ urls: ["https://clipboard.io"], description, mentioned: [], near: [], site: "https://clipboard.io" });
    }
  });

  it("keeps the links he gave ahead of the sites he asked for, inside the limit", () => {
    const links = ["a", "b", "c", "d", "e"].map((h) => `https://${h}.example.com`);
    const typed = `An alternative to Fiverr.com for SEO services\n${links.join("\n")}`;
    const asked = splitQuickInput(typed, { include: ["https://fiverr.com"] });
    expect(asked.urls).toEqual(links);
    expect(asked.site).toBe(links[0]);
    expect(quickAddressCount(typed, { include: ["https://fiverr.com"] })).toBe(6);
  });

  it("does not list a site as only named when it is also given as a link", () => {
    expect(splitQuickInput("Legiit.com is a marketplace for SEO agencies.\nhttps://legiit.com")).toMatchObject({ urls: ["https://legiit.com"], mentioned: [], site: "https://legiit.com" });
  });
});

describe("splitQuickInput: the description", () => {
  it("is the text with the addresses taken out, tidied", () => {
    expect(text("Check out my site at www.example.com/page, it is a course for plumbers")).toBe("it is a course for plumbers");
    expect(text("A course for plumbers at www.example.com/page with ten lessons")).toBe("A course for plumbers with ten lessons");
    expect(text("example.com - booking software for dog groomers")).toBe("booking software for dog groomers");
    expect(text("Booking software for dog groomers: https://example.com")).toBe("Booking software for dog groomers");
    expect(text("Booking software for dog groomers (https://example.com).")).toBe("Booking software for dog groomers.");
    expect(text("I sell a course. example.com")).toBe("I sell a course.");
  });

  it("is empty when only an address was given", () => {
    expect(text("https://example.com")).toBe("");
    expect(text("  www.example.com/page  ")).toBe("");
    expect(text("https://a.example.com and https://b.example.com")).toBe("");
    expect(text("https://a.example.com, https://b.example.com")).toBe("");
  });

  it("is empty when the words only point at the link", () => {
    for (const s of ["Here's my link: https://example.com", "here is the site https://example.com", "My website: example.com", "see https://example.com", "Here’s my sales page: https://example.com/offer", "I sell this: example.com/offer", "Site - example.com", "1. example.com\n2. example.org"]) {
      expect(text(s), s).toBe("");
    }
  });

  it("never leaves the stump of a sentence that only led up to the link", () => {
    expect(text("My site is legiit.com. It is a marketplace for freelancers.")).toBe("It is a marketplace for freelancers.");
    expect(text("My site: https://example.com. It sells soap to new moms.")).toBe("It sells soap to new moms.");
    expect(text("Soap for new moms. Here is the link: https://example.com. Made by hand.")).toBe("Soap for new moms. Made by hand.");
    expect(text("Soap for new moms, see https://example.com. Made by hand.")).toBe("Soap for new moms. Made by hand.");
  });

  it("keeps the lines typed around a link line", () => {
    expect(text("Clipboard\nhttps://example.com\nA booking page for dog groomers that answers the phone.")).toBe("Clipboard\nA booking page for dog groomers that answers the phone.");
  });

  it("leaves his own lines as typed when they hold no address", () => {
    const raw = "What you get:\n- a booking page\n- a deposit taken up front\n\nFor groomers with one shop.";
    expect(text(raw)).toBe(raw);
    expect(text("Bonjour !   Un  outil pour les toiletteurs")).toBe("Bonjour ! Un outil pour les toiletteurs");
  });
});

describe("quickInputReady", () => {
  it("needs an address or a description of a few words", () => {
    expect(quickInputReady(splitQuickInput(""))).toBe(false);
    expect(quickInputReady(splitQuickInput("course"))).toBe(false);
    expect(quickInputReady(splitQuickInput("dog grooming"))).toBe(false);
    expect(quickInputReady(splitQuickInput("booking software for groomers"))).toBe(true);
    expect(quickInputReady(splitQuickInput("example.com"))).toBe(true);
    expect(quickInputReady(splitQuickInput("here is the link"))).toBe(true);
  });
});

describe("quickOfferName", () => {
  const name = (raw: string) => quickOfferName(splitQuickInput(raw));

  it("is the first words of the description, about six", () => {
    expect(name("A booking page for dog groomers that answers the phone and takes the deposit")).toBe("A booking page for dog groomers");
    expect(name("Booking software for groomers. It answers the phone.")).toBe("Booking software for groomers");
    expect(name("dog grooming software")).toBe("dog grooming software");
  });

  it("does not end on a joining word", () => {
    expect(name("A booking page built for the busiest dog groomers in town")).toBe("A booking page built");
  });

  it("names the offer after what is sold, not after the owner saying he sells it", () => {
    expect(name("I sell a booking page for the busiest dog groomers in town")).toBe("A booking page for the busiest");
    expect(name("We're a marketplace where agencies buy SEO work")).toBe("A marketplace where agencies buy SEO");
    expect(name("We sell Clipboard: a booking page for groomers")).toBe("Clipboard");
    expect(name("Our agency builds Shopify stores for coffee roasters")).toBe("Shopify stores for coffee roasters");
  });

  it("names the offer after what is sold whatever letter it starts with", () => {
    expect(name("I sell handmade soy candles to brides planning rustic weddings")).toBe("Handmade soy candles to brides planning");
    expect(name("We sell backlinks to SEO agencies")).toBe("Backlinks to SEO agencies");
    expect(name("We offer bookkeeping for dentists")).toBe("Bookkeeping for dentists");
    expect(name("My company sells backlinks to SEO agencies")).toBe("Backlinks to SEO agencies");
    expect(name("I sell soap")).toBe("Soap");
    expect(name("We sell 3D printers to schools")).toBe("3D printers to schools");
  });

  it("is never the owner talking about himself, with a site or without one", () => {
    expect(name("I'm Dana and I run a dog grooming shop in Austin. I sell a booking page for groomers.")).toBe("A booking page for groomers");
    expect(name("My name is Chris and I own Legiit, a marketplace where agencies buy SEO work.")).toBe("Legiit");
    expect(name("I'm Dana and I run a grooming van in Austin")).toBe("A grooming van in Austin");
    expect(name("I'm Dana. Booking software for groomers.")).toBe("Booking software for groomers");
    // nothing he says names what he sells: a neutral name, which he can change on the offer page
    for (const s of [
      "We help agencies get more clients with done for you outreach.",
      "We make it easy for groomers to take bookings",
      "We offer free shipping on orders over $50",
      "We sell direct to consumers",
      "I sell on Etsy",
      "We sell it online",
      "We made 4,000 sales",
      "We sell our own candles to brides",
      "I'm Dana and I love dogs. It is fun.",
    ]) {
      expect(name(s), s).toBe(QUICK_NEUTRAL_NAME);
    }
    expect(QUICK_NEUTRAL_NAME).not.toMatch(/\b(?:i|we|my|our)\b/i);
  });

  it("prefers the site's name to a line about the owner", () => {
    expect(name("I'm Dana and I run a grooming van in Austin. clipboard.example.com")).toBe("clipboard.example.com");
    expect(name("We help agencies get more clients.\nhttps://outreach.example.com")).toBe("outreach.example.com");
    expect(name("My site is legiit.com. It is a marketplace for freelancers.")).toBe("legiit.com");
  });

  it("is never taken from a site that was only named in a sentence", () => {
    expect(name("I sell handmade soap on Etsy.com and Amazon.com to new moms")).toBe("Handmade soap on Etsy.com and Amazon.com");
    expect(name("We migrate stores from Shopify.com to WooCommerce")).toBe(QUICK_NEUTRAL_NAME);
    expect(quickOfferName(splitQuickInput("We migrate stores from Shopify.com to WooCommerce", { include: ["https://shopify.com"] }))).toBe(QUICK_NEUTRAL_NAME);
    expect(name("We beat mailchimp.com on price. Email tool for bakers, see bakermail.io")).toBe("bakermail.io");
    expect(name("An alternative to Fiverr.com for SEO services")).toBe("An alternative to Fiverr.com for SEO");
  });

  it("names it as he does when he calls it by its address", () => {
    expect(name("Legiit.com is a freelance marketplace for SEO agencies")).toBe("Legiit.com");
    expect(name("Bakermail.io is an email tool for bakers.")).toBe("Bakermail.io");
    expect(name("clipboard.io, a booking page for groomers")).toBe("clipboard.io");
  });

  it("takes a name given in front of a colon or a dash", () => {
    expect(name("Clipboard: a booking page for dog groomers")).toBe("Clipboard");
    expect(name("Retainer Launchpad - a six week course for freelance designers")).toBe("Retainer Launchpad");
  });

  it("drops a label in front of a colon and names the offer from what follows", () => {
    expect(name("Offer: a booking page for dog groomers who miss calls")).toBe("a booking page for dog groomers");
    expect(name("Product: Clipboard: a booking page for dog groomers")).toBe("Clipboard");
    expect(name("Website: example.com")).toBe("example.com");
  });

  it("does not stop at a title", () => {
    expect(name("Dr. Reyes runs a mobile clinic for horses")).toBe("Dr. Reyes runs a mobile clinic");
  });

  it("is the first address's host when there are no words", () => {
    expect(name("https://www.example.com/offer")).toBe("example.com");
    expect(name("here it is: shop.example.co.uk/x and example.com")).toBe("shop.example.co.uk");
  });

  it("prefers the words over the host when both are given", () => {
    expect(name("Booking software for groomers https://example.com")).toBe("Booking software for groomers");
  });

  it("is the host when the words ask for a piece", () => {
    expect(name("write a cold email for https://example.com")).toBe("example.com");
    expect(name("write a cold email for my SEO agency that helps plumbers\nhttps://example.com")).toBe("example.com");
  });

  it("names a request with no site after what the piece is for, never after the request", () => {
    expect(name("write me a cold email for my SEO agency that helps plumbers")).toBe("SEO agency that helps plumbers");
    expect(name("I need a cold email for my link building service")).toBe("link building service");
    expect(name("write a sales page for Retainer Launchpad, a six week course for freelance designers")).toBe("Retainer Launchpad");
    for (const s of ["Can you write 3 Facebook ads for this", "write a cold email for it and make it short", "Write me a cold email for my course", "We need copy for our launch"]) {
      expect(name(s), s).toBe(QUICK_NEUTRAL_NAME);
    }
  });

  it("drops the mark of a list item in front of the name", () => {
    expect(name("- example.com\n- a booking page for groomers")).toBe("a booking page for groomers");
  });

  it("is empty when there is nothing", () => {
    expect(name("")).toBe("");
  });

  it("is never longer than a name can be", () => {
    expect(name(`${"Supercalifragilistic".repeat(3)} ${"expialidocious".repeat(4)} tools for people`).length).toBeLessThanOrEqual(80);
  });
});

describe("quickProductSentence", () => {
  it("is the description when it fits", () => {
    expect(quickProductSentence("A booking page for dog groomers.")).toBe("A booking page for dog groomers.");
    expect(quickProductSentence("  A booking page\n for dog   groomers.  ")).toBe("A booking page for dog groomers.");
    const exact = "x".repeat(QUICK_SENTENCE_MAX);
    expect(quickProductSentence(exact)).toBe(exact);
  });

  it("is the leading sentences that fit when it is long", () => {
    const first = "A booking page for dog groomers that answers the phone and takes the deposit.";
    const second = "It works for shops with one groomer, e.g. a salon run from a van, and it sends the reminder texts for you.";
    const filler = "The rest of this description goes on about the history of the company and why it was started. ".repeat(6);
    const out = quickProductSentence(`${first} ${second} ${filler}`);
    expect(out.length).toBeLessThanOrEqual(QUICK_SENTENCE_MAX);
    expect(out.startsWith(`${first} ${second}`)).toBe(true);
    expect(out.endsWith(".")).toBe(true);
    // never cut at the "e.g."
    expect(out.endsWith("e.g.")).toBe(false);
  });

  it("is cut at a word when no sentence ends in time", () => {
    const long = Array.from({ length: 200 }, (_, i) => `word${i}`).join(" ");
    const out = quickProductSentence(long);
    expect(out.length).toBeLessThanOrEqual(QUICK_SENTENCE_MAX);
    expect(long.startsWith(out)).toBe(true);
    expect(long[out.length]).toBe(" ");
  });

  it("is cut hard when there is no space at all", () => {
    expect(quickProductSentence("x".repeat(900))).toHaveLength(QUICK_SENTENCE_MAX);
  });
});

describe("quickSetupSentence", () => {
  it("is the product sentence when the words say what is sold", () => {
    expect(quickSetupSentence("A booking page for dog groomers")).toBe("A booking page for dog groomers");
  });

  it("is empty for a word or two", () => {
    expect(quickSetupSentence("")).toBe("");
    expect(quickSetupSentence("dog grooming")).toBe("");
  });

  it("is empty when the words ask for a piece instead", () => {
    expect(quickSetupSentence("write a cold email for my booking page")).toBe("");
    expect(quickSetupSentence("I need a sales page for my course")).toBe("");
  });

  it("drops the owner saying he sells it and keeps what is sold", () => {
    expect(quickSetupSentence("I sell a booking page for dog groomers who miss calls.")).toBe("A booking page for dog groomers who miss calls.");
    expect(quickSetupSentence("i sell a booking page for dog groomers")).toBe("A booking page for dog groomers");
    expect(quickSetupSentence("We're selling the first booking page that takes the deposit")).toBe("The first booking page that takes the deposit");
    expect(quickSetupSentence("I\u2019ve built an app that answers the phone for groomers")).toBe("An app that answers the phone for groomers");
    expect(quickSetupSentence("We are a marketplace where agencies buy SEO work")).toBe("A marketplace where agencies buy SEO work");
    expect(quickSetupSentence("We sell SEO services to agencies")).toBe("SEO services to agencies");
    expect(quickSetupSentence("My product is a booking page for groomers")).toBe("A booking page for groomers");
    expect(quickSetupSentence("Our agency builds Shopify stores for coffee roasters")).toBe("Shopify stores for coffee roasters");
    expect(quickSetupSentence("I have built a tool that answers the phone for groomers")).toBe("A tool that answers the phone for groomers");
    expect(quickSetupSentence("I run a mobile dog grooming van in Austin. Book online in a minute.")).toBe("A mobile dog grooming van in Austin. Book online in a minute.");
  });

  it("keeps what is sold whatever letter it starts with", () => {
    expect(quickSetupSentence("I sell handmade soy candles to brides planning rustic weddings")).toBe("Handmade soy candles to brides planning rustic weddings");
    expect(quickSetupSentence("We sell backlinks to SEO agencies")).toBe("Backlinks to SEO agencies");
    expect(quickSetupSentence("We offer bookkeeping for dentists")).toBe("Bookkeeping for dentists");
    expect(quickSetupSentence("My company sells backlinks to SEO agencies")).toBe("Backlinks to SEO agencies");
    expect(quickSetupSentence("I sell soap to people with dry skin")).toBe("Soap to people with dry skin");
    expect(quickSetupSentence("We sell 3D printers to schools")).toBe("3D printers to schools");
    expect(quickSetupSentence("We provide 24/7 phone answering for plumbers")).toBe("24/7 phone answering for plumbers");
  });

  it("does not take where he sells, to whom, how much or a perk for the product", () => {
    for (const s of [
      "We offer free shipping on orders over $50",
      "We sell direct to consumers and to shops",
      "I sell on Etsy and at markets",
      "We sell it online and in stores",
      "We sell to agencies in the US",
      "We sell 500 candles a month",
      "We sell $2m of candles a year",
      "We offer 20% off for new customers",
      "We sell hundreds of candles a week",
      "We sell everything a groomer needs",
      "We sell our own candles to brides",
    ]) {
      expect(quickSetupSentence(s), s).toBe("");
    }
  });

  it("keeps a site named in the sentence where it stands", () => {
    for (const s of ["Legiit.com is a freelance marketplace for SEO agencies", "An alternative to Fiverr.com for SEO services", "Cheaper than Upwork.com, faster than Fiverr.com", "A booking page for dog groomers. Like Calendly.com but it answers the phone."]) {
      expect(quickSetupSentence(text(s)), s).toBe(s);
    }
    expect(quickSetupSentence(text("I sell SEO services on Legiit.com to local businesses"))).toBe("SEO services on Legiit.com to local businesses");
  });

  it("stops at the first sentence in which the owner talks about himself", () => {
    expect(quickSetupSentence("A booking page for dog groomers. We have 200 shops and I answer every call myself. It takes the deposit.")).toBe("A booking page for dog groomers.");
    expect(quickSetupSentence("We sell SEO services to agencies. Our team reviews every order.")).toBe("SEO services to agencies.");
    expect(quickSetupSentence("A booking page for groomers. Call us any time.")).toBe("A booking page for groomers.");
    expect(quickSetupSentence("A booking page for groomers. It saved me ten hours a week.")).toBe("A booking page for groomers.");
  });

  it("gives none when the description opens with the owner and no product can be lifted out of it", () => {
    for (const s of [
      "I'm Dana and I run Clipboard, a booking page for groomers",
      "I am Dana, a groomer for twenty years, and this is the booking page I built",
      "We make it easy for groomers to take bookings",
      "I help dog groomers get more bookings",
      "My name is Dana and my shop is in Austin",
      "We have 200 customers and a booking page for groomers",
      "We made 4,000 sales last year with a booking page",
      "I have a course on cold email for coaches",
      "I run 3 grooming vans in Austin for busy owners",
      "We built Clipboard because we were tired of missing calls",
      "A booking page for dog groomers that I built after ten years in my own shop",
      "Booking page. We built it for groomers who miss calls.",
    ]) {
      expect(quickSetupSentence(s), s).toBe("");
    }
  });

  it("never holds a first person word", () => {
    for (const s of [
      "I sell a booking page for dog groomers who miss calls. I built it myself.",
      "We're a marketplace where agencies buy SEO work, and our sellers are vetted.",
      "We provide the booking page; we also answer the phone for you.",
      "Our company sells a booking page for groomers and we love dogs.",
      "I have built a tool that helps me and my team take bookings.",
    ]) {
      expect(quickSetupSentence(s), s).not.toMatch(/(?:^|[^a-z])(?:i|we|my|our|me|us|myself|ourselves)(?![a-z])/i);
    }
  });

  it("does not take a place, an abbreviation or part of a word for the owner", () => {
    expect(quickSetupSentence("A booking page for dog groomers in the US and in Portland, ME")).toBe("A booking page for dog groomers in the US and in Portland, ME");
    expect(quickSetupSentence("A booking page for trades, i.e. plumbers and electricians")).toBe("A booking page for trades, i.e. plumbers and electricians");
    expect(quickSetupSentence("Mylar balloons for hourly party hire, delivered by weekend")).toBe("Mylar balloons for hourly party hire, delivered by weekend");
    expect(quickSetupSentence("An iPhone repair course for menders")).toBe("An iPhone repair course for menders");
    expect(quickSetupSentence("An I-9 compliance tool for HR teams")).toBe("An I-9 compliance tool for HR teams");
    expect(quickSetupSentence("An I/O monitor for plant engineers")).toBe("An I/O monitor for plant engineers");
  });

  it("leaves a description that is not in the first person exactly as typed", () => {
    const typed = "A booking page that answers the phone and takes the deposit, for dog groomers with one shop. It works with any calendar. Set up takes ten minutes.";
    expect(quickSetupSentence(typed)).toBe(typed);
  });
});

describe("quickLooksLikeRequest", () => {
  it("spots a request for a piece", () => {
    for (const s of ["write a cold email for", "Write me a cold email for my course", "I need a sales page for my course", "Can you write 3 Facebook ads for this", "please create a landing page", "We need copy for our launch", "I'd like a welcome email sequence", "Give me a VSL script"]) {
      expect(quickLooksLikeRequest(s), s).toBe(true);
    }
  });

  it("leaves a description alone", () => {
    for (const s of [
      "A booking page for dog groomers that answers the phone",
      "I sell email marketing software to dentists",
      "We write sales pages for coaches",
      "Create stunning websites in minutes, a site builder for restaurants",
      "An ad platform for local shops",
      "I need a plumber fast is the app homeowners open",
      "Make your own candle kit for beginners",
    ]) {
      expect(quickLooksLikeRequest(s), s).toBe(false);
    }
  });
});

describe("quickAddressLabel", () => {
  it("names an address by host and path", () => {
    expect(quickAddressLabel("https://www.example.com/offer/")).toBe("example.com/offer");
    expect(quickAddressLabel("https://example.com")).toBe("example.com");
    expect(quickAddressLabel(`https://example.com/${"a".repeat(80)}`).length).toBeLessThanOrEqual(48);
  });
});
