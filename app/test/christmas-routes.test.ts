import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import express from "express";
import { FEATURES } from "../src/lib/features.js";
import { PersonaDirectory } from "../src/lib/persona.js";
import { secretSantaRepo } from "../src/lib/secret-santa-repo.js";
import type { PersonDoc, SecretSantaDoc, UserDoc, WishItem } from "../src/lib/types.js";
import { christmasRouter } from "../src/routes/christmas.js";

const at = new Date(2026, 9, 1);
function person(id: string, name: string, circle: PersonDoc["circle"] = "family"): PersonDoc {
  return {
    id, name, circle, email: `${id}@example.com`, blurb: null, birthMonth: null, birthDay: null,
    birthYear: null, color: null, parentIds: [], connectionIds: [], createdAt: at, updatedAt: at,
  };
}
function user(id: string, role: UserDoc["role"], optIns: UserDoc["optIns"] = []): UserDoc {
  return { email: `${id}@example.com`, role, optIns, createdAt: at, updatedAt: at };
}

// Admin runs it and takes part; Rae is a friend in it (Christmas not
// switched on — she's in by taking part). Mo is family but not in it. Nan
// is family with no account; Kit is a friend without Christmas, Lou one with.
const directory = new PersonaDirectory(
  [
    person("ada", "Ada Admin"), person("bea", "Bea Bloom"), person("cal", "Cal Crane"),
    person("rae", "Rae Friend", "friend"), person("mo", "Mo Outside"), person("nan", "Nan Nomail"),
    person("kit", "Kit Notin", "friend"), person("lou", "Lou Optedin", "friend"),
  ],
  [
    user("ada", "admin"), user("bea", "member"), user("cal", "member"), user("rae", "friend"),
    user("mo", "member"), user("kit", "friend"), user("lou", "friend", ["christmas"]),
  ],
);

const exchange: SecretSantaDoc = {
  year: 2026, budget: 40, exchangeDate: "2026-12-24",
  participantIds: ["ada", "bea", "cal", "rae"],
  assignments: { ada: "bea", bea: "cal", cal: "rae", rae: "ada" },
  drawnAt: at, createdBy: "ada@example.com", createdAt: at, updatedAt: at,
};

async function request(as: string, path: string, form?: Record<string, string>): Promise<{ status: number; html: string }> {
  const app = express();
  app.use(express.urlencoded({ extended: false }));
  app.use((req, _res, next) => {
    const account = directory.byId(as)!;
    req.user = { email: account.email! };
    req.appUser = user(as, account.role!);
    req.personas = directory;
    req.persona = account;
    req.features = FEATURES;
    next();
  });
  app.use(christmasRouter);
  const server = app.listen(0);
  try {
    const { port } = server.address() as AddressInfo;
    const res = await fetch(`http://127.0.0.1:${port}${path}`, {
      redirect: "manual",
      ...(form ? { method: "POST", body: new URLSearchParams(form) } : {}),
    });
    return { status: res.status, html: await res.text() };
  } finally {
    server.close();
  }
}

const get = (as: string, path: string) => request(as, path);

const lists: Record<string, WishItem[]> = {
  cal: [{ text: "Hiking boots", link: "https://shop.example/boots" }],
  rae: [{ text: "Rae's secret wish", link: null }],
  bea: [{ text: "Bea's own idea", link: null }],
};

function stubRepo(t: { mock: { method: Function } }) {
  t.mock.method(secretSantaRepo, "getExchange", async (year: number) => (year === 2026 ? exchange : null));
  t.mock.method(secretSantaRepo, "listExchanges", async () => [exchange]);
  t.mock.method(secretSantaRepo, "getWishlist", async (_year: number, id: string) => lists[id] ?? []);
  // Cal buys for Rae and has asked her something; Rae answered.
  t.mock.method(secretSantaRepo, "getThread", async (_year: number, giver: string, receiver: string) =>
    giver === "cal" && receiver === "rae"
      ? [
          { from: "santa", text: "What size are you?", at: at },
          { from: "recipient", text: "Medium, thanks!", at: at },
        ]
      : [],
  );
  return {
    saved: t.mock.method(secretSantaRepo, "setWishlist", async () => {}),
    sent: t.mock.method(secretSantaRepo, "addMessage", async () => {}),
  };
}

/** Names of people the viewer is *not* buying for, as they'd appear in the reveal. */
function revealName(html: string): string | null {
  return html.match(/<strong class="santa-name">([^<]*)<\/strong>/)?.[1] ?? null;
}

test("a participant sees who they're buying for and no other pair", async (t) => {
  stubRepo(t);
  const { status, html } = await get("bea", "/christmas/secret-santa/2026");
  assert.equal(status, 200);
  assert.equal(revealName(html), "Cal Crane");
  assert.doesNotMatch(html, /class="santa-table"|name="to:|Show all assignments/);
});

test("a friend taking part sees their own pair", async (t) => {
  stubRepo(t);
  const { html } = await get("rae", "/christmas/secret-santa/2026");
  assert.equal(revealName(html), "Ada Admin");
});

test("asking for the full list as a non-admin shows nothing more", async (t) => {
  stubRepo(t);
  const { html } = await get("bea", "/christmas/secret-santa/2026?all=1");
  assert.doesNotMatch(html, /class="santa-table"|name="to:/);
});

test("an admin sees only their own pair until they open the full list", async (t) => {
  stubRepo(t);
  const closed = await get("ada", "/christmas/secret-santa/2026");
  assert.equal(revealName(closed.html), "Bea Bloom");
  assert.doesNotMatch(closed.html, /<select name="to:/);
  assert.match(closed.html, /Show all assignments/);

  const open = await get("ada", "/christmas/secret-santa/2026?all=1");
  assert.match(open.html, /<select name="to:cal"/);
  assert.match(open.html, /<option value="rae" selected>/);
});

test("someone not taking part gets a 404, not a hint that it exists", async (t) => {
  stubRepo(t);
  assert.equal((await get("mo", "/christmas/secret-santa/2026")).status, 404);
  assert.equal((await get("bea", "/christmas/secret-santa/2025")).status, 404);
  assert.equal((await get("bea", "/christmas/secret-santa/abcd")).status, 404);
});

test("the hub lists only exchanges the viewer is in, with their own pair", async (t) => {
  stubRepo(t);
  const bea = await get("bea", "/christmas");
  assert.match(bea.html, /Secret Santa 2026/);
  assert.match(bea.html, /Cal Crane/);
  assert.doesNotMatch(bea.html, /Rae Friend|Ada Admin<\/span>/);
  const mo = await get("mo", "/christmas");
  assert.doesNotMatch(mo.html, /href="\/christmas\/secret-santa\/2026"/);
});

test("a participant reads their recipient's wish list and edits their own — no one else's", async (t) => {
  stubRepo(t);
  const { html } = await get("bea", "/christmas/secret-santa/2026");
  assert.match(html, /Hiking boots/);
  assert.match(html, /href="https:\/\/shop.example\/boots"[^>]*rel="noopener noreferrer nofollow"/);
  assert.match(html, /<textarea name="wishlist"[^>]*>Bea&#39;s own idea<\/textarea>/);
  assert.doesNotMatch(html, /Rae&#39;s secret wish/);
});

test("the full assignment list doesn't come with everybody's wish lists", async (t) => {
  stubRepo(t);
  const { html } = await get("ada", "/christmas/secret-santa/2026?all=1");
  assert.doesNotMatch(html, /Hiking boots|Rae&#39;s secret wish/);
});

test("saving a wish list writes the viewer's own, whatever else is posted", async (t) => {
  const { saved } = stubRepo(t);
  const res = await request("bea", "/christmas/secret-santa/2026/wishlist", {
    wishlist: "Socks\nA kite https://kites.example",
    personId: "cal",
  });
  assert.equal(res.status, 302);
  assert.equal(saved.mock.callCount(), 1);
  const [year, personId, items] = saved.mock.calls[0]!.arguments;
  assert.equal(year, 2026);
  assert.equal(personId, "bea");
  assert.deepEqual(items, [
    { text: "Socks", link: null },
    { text: "A kite", link: "https://kites.example/" },
  ]);
});

test("someone not taking part can't save a wish list", async (t) => {
  const { saved } = stubRepo(t);
  assert.equal((await request("mo", "/christmas/secret-santa/2026/wishlist", { wishlist: "x" })).status, 404);
  // An admin running it without taking part has no list either.
  const outside = { ...exchange, participantIds: ["bea", "cal", "rae"], assignments: {} };
  t.mock.method(secretSantaRepo, "getExchange", async () => outside);
  assert.equal((await request("ada", "/christmas/secret-santa/2026/wishlist", { wishlist: "x" })).status, 404);
  assert.equal(saved.mock.callCount(), 0);
});

test("a rejected wish list comes back with what was typed", async (t) => {
  const { saved } = stubRepo(t);
  const res = await request("bea", "/christmas/secret-santa/2026/wishlist", { wishlist: "Bad javascript:alert(1) https://ok.example\n" + "x".repeat(300) });
  assert.equal(res.status, 400);
  assert.match(res.html, /Keep each idea to 200 characters/);
  assert.match(res.html, /javascript:alert\(1\)/);
  assert.equal(saved.mock.callCount(), 0);
});

/* ------------------------- anonymous notes ------------------------- */

const santaOfEach: Record<string, string> = { bea: "Ada Admin", cal: "Bea Bloom", rae: "Cal Crane" };

test("no participant's page names their Santa, anywhere in it", async (t) => {
  stubRepo(t);
  for (const [viewer, santaName] of Object.entries(santaOfEach)) {
    const { html } = await get(viewer, "/christmas/secret-santa/2026");
    assert.ok(!html.includes(santaName), `${viewer}'s page mentions ${santaName}`);
  }
});

test("nor when somebody in it can't sign in", async (t) => {
  stubRepo(t);
  // Same sweep over the offline arrangement (see withOffline below): an
  // offline person is named on their Santa's page as the recipient, which
  // is exactly where a careless "they can't sign in" note could leak them
  // onto their own Santa's page instead.
  t.mock.method(secretSantaRepo, "getExchange", async (year: number) => (year === 2026 ? withOffline : null));
  // Non-admins only, as above: an admin's page lists the whole roster.
  for (const [viewer, santaName] of Object.entries({ bea: "Ada Admin", cal: "Nan Nomail" })) {
    const { html } = await get(viewer, "/christmas/secret-santa/2026");
    assert.ok(!html.includes(santaName), `${viewer}'s page mentions ${santaName}`);
  }
});

test("the recipient sees their Santa's notes as from 'Your Secret Santa'", async (t) => {
  stubRepo(t);
  const { html } = await get("rae", "/christmas/secret-santa/2026");
  assert.match(html, /<span class="santa-who">Your Secret Santa &middot;[^<]*<\/span>\s*<p>What size are you\?<\/p>/);
  assert.match(html, /<span class="santa-who">You &middot;[^<]*<\/span>\s*<p>Medium, thanks!<\/p>/);
  assert.match(html, /action="\/christmas\/secret-santa\/2026\/reply-santa"/);
});

test("the Santa sees the same conversation under their recipient's name", async (t) => {
  stubRepo(t);
  const { html } = await get("cal", "/christmas/secret-santa/2026");
  assert.match(html, /<h2 id="ask">Ask Rae Friend<\/h2>/);
  assert.match(html, /<span class="santa-who">You &middot;[^<]*<\/span>\s*<p>What size are you\?<\/p>/);
  assert.match(html, /<span class="santa-who">Rae Friend &middot;[^<]*<\/span>\s*<p>Medium, thanks!<\/p>/);
});

test("a note goes to the viewer's own pair, whatever ids are posted", async (t) => {
  const { sent } = stubRepo(t);
  await request("rae", "/christmas/secret-santa/2026/reply-santa", { text: "A hint!", giverId: "bea" });
  await request("rae", "/christmas/secret-santa/2026/ask-recipient", { text: "Hi Ada", receiverId: "cal" });
  assert.deepEqual(sent.mock.calls.map((c) => c.arguments), [
    [2026, "cal", "rae", "recipient", "A hint!"],
    [2026, "rae", "ada", "santa", "Hi Ada"],
  ]);
});

test("before names are drawn there's nobody to write to", async (t) => {
  const { sent } = stubRepo(t);
  t.mock.method(secretSantaRepo, "getExchange", async () => ({ ...exchange, assignments: {} }));
  const page = await get("bea", "/christmas/secret-santa/2026");
  assert.doesNotMatch(page.html, /ask-recipient|reply-santa/);
  assert.equal((await request("bea", "/christmas/secret-santa/2026/ask-recipient", { text: "x" })).status, 404);
  assert.equal(sent.mock.callCount(), 0);
});

test("an empty note is refused", async (t) => {
  const { sent } = stubRepo(t);
  const res = await request("bea", "/christmas/secret-santa/2026/ask-recipient", { text: "   " });
  assert.equal(res.status, 400);
  assert.equal(sent.mock.callCount(), 0);
});

/* ------------------------ problems in the table --------------------- */

/** Ada and Cal both buy for Bea; nobody buys for Rae; Rae buys for nobody. */
const tangled: SecretSantaDoc = {
  ...exchange,
  assignments: { ada: "bea", bea: "cal", cal: "bea" },
};

/**
 * Just the rendered warning box. Both `.santa-issues` and the sentences
 * the live script builds appear elsewhere in every page — in the
 * stylesheet and in that script's own source — so a bare `match` on the
 * whole page proves nothing. Same trap as `santa-table`.
 */
function issuesBlock(html: string): string {
  return html.match(/<div class="santa-issues"[\s\S]*?<\/div>/)?.[0] ?? "";
}

test("the open table names every duplicate and everyone left out", async (t) => {
  stubRepo(t);
  t.mock.method(secretSantaRepo, "getExchange", async (year: number) => (year === 2026 ? tangled : null));
  const block = issuesBlock((await get("ada", "/christmas/secret-santa/2026?all=1")).html);

  assert.match(block, /Ada Admin and Cal Crane are both buying for Bea Bloom\./);
  assert.match(block, /Nobody is buying for Rae Friend\./);
  assert.match(block, /Rae Friend hasn&#39;t got anybody to buy for\./);
  assert.match(block, /4 things to fix/);
});

test("a table that is a whole draw says nothing", async (t) => {
  stubRepo(t);
  const block = issuesBlock((await get("ada", "/christmas/secret-santa/2026?all=1")).html);
  assert.match(block, /\shidden/);
  assert.doesNotMatch(block, /<li>/);
});

test("an untouched table says so once, not twice per person", async (t) => {
  stubRepo(t);
  t.mock.method(secretSantaRepo, "getExchange", async () => ({ ...exchange, assignments: {} }));
  const block = issuesBlock((await get("ada", "/christmas/secret-santa/2026?all=1")).html);
  assert.match(block, /1 thing to fix/);
  assert.equal(block.match(/<li>/g)?.length, 1);
  assert.match(block, /Nobody&#39;s been given anybody to buy for yet\./);
});

test("a rejected save comes back listing every problem, not just the first", async (t) => {
  const { saved } = stubRepo(t);
  const res = await request("ada", "/christmas/secret-santa/2026/assignments", {
    "to:ada": "bea", "to:bea": "cal", "to:cal": "bea", "to:rae": "",
  });
  assert.equal(res.status, 400);
  assert.equal(saved.mock.callCount(), 0);
  const block = issuesBlock(res.html);
  assert.match(block, /Ada Admin and Cal Crane are both buying for Bea Bloom\./);
  assert.match(block, /Nobody is buying for Rae Friend\./);
});

test("the live re-check script parses, and uses the same wording as the server", async (t) => {
  stubRepo(t);
  t.mock.method(secretSantaRepo, "getExchange", async (year: number) => (year === 2026 ? tangled : null));
  const { html } = await get("ada", "/christmas/secret-santa/2026?all=1");
  const script = html.match(/<script>([\s\S]*?)<\/script>/g)?.find((s) => s.includes("santa-issues")) ?? "";
  assert.ok(script, "the table should carry its re-check script");

  // Compiled, never run: a typo here would otherwise break the whole
  // script silently, in a page no test opens in a browser.
  assert.doesNotThrow(() => new Function(script.replace(/<\/?script>/g, "")));

  // The sentences are built twice — here and in assignmentIssues() — so
  // this fails if one side is reworded and the other isn't.
  for (const phrase of ["Nobody is buying for ", " hasn't got anybody to buy for.", "Nobody's been given anybody to buy for yet.", " buying for "]) {
    assert.ok(script.includes(phrase), `the script should say ${JSON.stringify(phrase)}`);
  }
});

test("the problems are admin-only, like the rest of the open table", async (t) => {
  stubRepo(t);
  t.mock.method(secretSantaRepo, "getExchange", async (year: number) => (year === 2026 ? tangled : null));
  const { html } = await get("bea", "/christmas/secret-santa/2026?all=1");
  assert.equal(issuesBlock(html), "");
  assert.doesNotMatch(html, /name="to:/);
});

/* --------------------------- who can join --------------------------- */

function offered(html: string): string[] {
  return [...html.matchAll(/name="participantIds"\s+value="([^"]+)"/g)].map((m) => m[1]!).sort();
}

test("the participant picker offers all family, and friends with Christmas on", async (t) => {
  stubRepo(t);
  const { html } = await get("ada", "/christmas/secret-santa/2026");
  // Nan has no account and is still offered: family needs no sign-in.
  // Rae isn't opted in, but she's already in it, so she stays offered.
  assert.deepEqual(offered(html), ["ada", "bea", "cal", "lou", "mo", "nan", "rae"]);
  // Kit is a friend without Christmas switched on, and isn't in it.
  assert.ok(!offered(html).includes("kit"));
});

test("saving participants takes family without an account, and refuses an un-opted friend", async (t) => {
  stubRepo(t);
  const saved = t.mock.method(secretSantaRepo, "setParticipants", async () => {});

  const refused = await request("ada", "/christmas/secret-santa/2026/participants", { participantIds: "kit" });
  assert.equal(refused.status, 400);
  assert.equal(saved.mock.callCount(), 0);

  const ok = await request("ada", "/christmas/secret-santa/2026/participants", { participantIds: "nan" });
  assert.equal(ok.status, 302);
  assert.deepEqual(saved.mock.calls[0]!.arguments, [2026, ["nan"]]);
});

/* ------------------------ taking part offline ----------------------- */

/**
 * Nan has no account. Bea buys for Nan (an offline recipient), and Nan
 * buys for Cal (an offline Santa) — deliberately not a mutual pair, so
 * "Nan's name is on this page" can only mean one of the two.
 */
const withOffline: SecretSantaDoc = {
  ...exchange,
  participantIds: ["ada", "bea", "cal", "nan"],
  assignments: { ada: "bea", bea: "nan", cal: "ada", nan: "cal" },
};

function stubOffline(t: { mock: { method: Function } }) {
  const stubs = stubRepo(t);
  t.mock.method(secretSantaRepo, "getExchange", async (year: number) => (year === 2026 ? withOffline : null));
  return stubs;
}

test("buying for someone who can't sign in says so instead of offering a dead end", async (t) => {
  stubOffline(t);
  const { html } = await get("bea", "/christmas/secret-santa/2026");
  assert.match(html, /Nan Nomail/);
  assert.match(html, /can't sign in/);
  // No wish list to read and nowhere to write: the form is gone, not empty.
  assert.doesNotMatch(html, /ask-recipient/);
});

test("a note to someone who can't sign in is refused even if hand-posted", async (t) => {
  const { sent } = stubOffline(t);
  const res = await request("bea", "/christmas/secret-santa/2026/ask-recipient", { text: "What size?" });
  assert.equal(res.status, 404);
  assert.equal(sent.mock.callCount(), 0);
});

test("whoever an offline person is buying for gets no reply box for them", async (t) => {
  const { sent } = stubOffline(t);
  // Nan is Cal's Santa and can never write, so Cal has no recipient side.
  const { html } = await get("cal", "/christmas/secret-santa/2026");
  assert.doesNotMatch(html, /reply-santa/);
  assert.equal((await request("cal", "/christmas/secret-santa/2026/reply-santa", { text: "hi" })).status, 404);
  assert.equal(sent.mock.callCount(), 0);
});


test("the admin is reminded to pass on an offline participant's assignment", async (t) => {
  stubOffline(t);
  const { html } = await get("ada", "/christmas/secret-santa/2026");
  assert.match(html, /Nan Nomail[\s\S]*?can't sign in, so they won't see who they're buying for/);
});
