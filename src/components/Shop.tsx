"use client";

import Link from "next/link";
import { useEffect, useState, type FormEvent } from "react";
import { FormNotice, Honeypot } from "@/components/forms/Field";
import { Turnstile } from "@/components/forms/Turnstile";
import { usePublicConfig } from "@/lib/usePublicConfig";
import { emailSchema } from "@/lib/validators";

export interface ShopItem {
  id: string;
  slug: string;
  sku: string;
  title: string;
  description: string | null;
  imageUrl: string | null;
  priceCents: number;
  available: number;
  soldOut: boolean;
  waitlistOpen: boolean;
  lowStock: boolean;
}

const money = (cents: number) =>
  new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(cents / 100);

/**
 * "Tell me when it's back" — the front end for `POST /api/inventory/waitlist`.
 *
 * The endpoint shipped without a caller, so `waitlist_open` and `waitlist_count` stayed dead: an
 * admin could flip the switch and no customer could ever join. This is the caller. It only renders
 * on a sold-out item whose waitlist is open; everything the API enforces (published, open, actually
 * unavailable) is enforced again server-side, because a disabled button is not a control.
 */
function WaitlistForm({ item, onJoined }: { item: ShopItem; onJoined: () => void }) {
  const config = usePublicConfig();
  const turnstileSiteKey = config?.turnstileEnabled && config.turnstileSiteKey ? config.turnstileSiteKey : null;

  const [email, setEmail] = useState("");
  const [website, setWebsite] = useState("");
  const [token, setToken] = useState("");
  const [resetKey, setResetKey] = useState(0);
  const [status, setStatus] = useState<"idle" | "submitting" | "done" | "error">("idle");
  const [message, setMessage] = useState<string | null>(null);
  const [fieldError, setFieldError] = useState<string | null>(null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (status === "submitting") return;
    const payload = { itemId: item.id, email, turnstileToken: token || undefined, website };
    // Cheap local check first; the server re-validates with the same schema.
    if (!emailSchema.safeParse(email.trim()).success) {
      setFieldError("That email doesn’t look quite right");
      setStatus("error");
      return;
    }
    setFieldError(null);
    setStatus("submitting");
    try {
      const res = await fetch("/api/inventory/waitlist", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = (await res.json().catch(() => null)) as
        | { message?: string; error?: { message?: string; fields?: Record<string, string> | null } }
        | null;
      if (!res.ok) {
        setMessage(data?.error?.fields?.email ?? data?.error?.message ?? "Couldn’t add you just now. Try again in a moment?");
        setStatus("error");
        setToken("");
        setResetKey((k) => k + 1);
        return;
      }
      setStatus("done");
      setMessage(data?.message ?? "You’re on the list.");
      setToken("");
      setResetKey((k) => k + 1);
      onJoined();
    } catch {
      setMessage("Connection blip. Try that once more?");
      setStatus("error");
    }
  };

  if (status === "done") {
    return (
      <FormNotice tone="success" title="You’re on the list">
        {message}
      </FormNotice>
    );
  }

  return (
    <form onSubmit={submit} noValidate className="space-y-3">
      <div className="flex flex-col sm:flex-row gap-2">
        <label htmlFor={`waitlist-${item.id}`} className="sr-only">
          Email address for the {item.title} waitlist
        </label>
        <input
          id={`waitlist-${item.id}`}
          type="email"
          inputMode="email"
          autoComplete="email"
          placeholder="you@address.com"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          aria-invalid={fieldError ? true : undefined}
          aria-describedby={fieldError ? `waitlist-error-${item.id}` : undefined}
          className="h-11 flex-1 min-w-0 bg-[#0A0A0A] border border-[#2A2A2A] px-4 font-mono text-[12px] text-[#F5F3EF] placeholder:text-[#F5F3EF]/25 focus:outline-none focus:border-[#FF4D00] transition-colors"
        />
        <button
          type="submit"
          disabled={status === "submitting"}
          className="h-11 px-5 bg-[#FF4D00] text-white font-mono text-[10px] uppercase tracking-widest hover:bg-[#F5F3EF] hover:text-[#0A0A0A] transition-colors disabled:opacity-50"
        >
          {status === "submitting" ? "Adding…" : "Notify me"}
        </button>
      </div>
      {fieldError && (
        <p id={`waitlist-error-${item.id}`} className="font-mono text-[10px] text-[#FF4D00]">
          {fieldError}
        </p>
      )}
      {message && status === "error" && <p className="font-mono text-[10px] text-[#FF4D00]">{message}</p>}
      <Honeypot value={website} onChange={setWebsite} />
      {turnstileSiteKey && <Turnstile siteKey={turnstileSiteKey} onToken={setToken} resetKey={resetKey} />}
    </form>
  );
}

function StockBadge({ item }: { item: ShopItem }) {
  if (item.soldOut) {
    return (
      <span className="inline-block px-2 py-0.5 border border-[#2A2A2A] font-mono text-[9px] uppercase tracking-widest text-[#F5F3EF]/45">
        Sold out
      </span>
    );
  }
  if (item.lowStock) {
    return (
      <span className="inline-block px-2 py-0.5 border border-[#FFE600]/40 bg-[#FFE600]/5 font-mono text-[9px] uppercase tracking-widest text-[#FFE600]">
        Only {item.available} left
      </span>
    );
  }
  return (
    <span className="inline-block px-2 py-0.5 border border-[#00E5FF]/40 bg-[#00E5FF]/5 font-mono text-[9px] uppercase tracking-widest text-[#00E5FF]">
      In stock
    </span>
  );
}

function ItemCard({ item }: { item: ShopItem }) {
  const [waitlistOpen, setWaitlistOpen] = useState(false);
  const [justJoined, setJustJoined] = useState(false);

  return (
    <article className="border border-[#1A1A1A] bg-[#0F0F0F] flex flex-col">
      <div className="relative aspect-square bg-[#0A0A0A] overflow-hidden border-b border-[#1A1A1A]">
        {item.imageUrl ? (
          // Storage URLs are dynamic: next/image would need a remotePatterns entry per project ref,
          // and this is one card, not a hero.
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={item.imageUrl}
            alt={item.title}
            loading="lazy"
            className={`h-full w-full object-cover ${item.soldOut ? "opacity-40 grayscale" : ""}`}
          />
        ) : (
          <div className="h-full w-full grid place-items-center font-mono text-[10px] uppercase tracking-widest text-[#F5F3EF]/20">
            No photo yet
          </div>
        )}
        <div className="absolute top-3 left-3">
          <StockBadge item={item} />
        </div>
      </div>

      <div className="p-4 flex flex-col gap-3 flex-1">
        <div className="flex items-start justify-between gap-3">
          <h3 className="font-display font-black text-[16px] uppercase tracking-tight text-[#F5F3EF]">{item.title}</h3>
          <div className="font-mono text-[12px] text-[#FF4D00] whitespace-nowrap">{money(item.priceCents)}</div>
        </div>
        {item.description && (
          <p className="font-mono text-[11px] leading-relaxed text-[#F5F3EF]/45 line-clamp-3">{item.description}</p>
        )}
        <div className="mt-auto pt-2 space-y-2">
          <div className="font-mono text-[9px] uppercase tracking-widest text-[#F5F3EF]/25">SKU {item.sku}</div>
          {item.soldOut ? (
            item.waitlistOpen ? (
              waitlistOpen || justJoined ? (
                <WaitlistForm
                  item={item}
                  onJoined={() => {
                    setJustJoined(true);
                    setWaitlistOpen(true);
                  }}
                />
              ) : (
                <button
                  type="button"
                  onClick={() => setWaitlistOpen(true)}
                  className="w-full h-11 border border-[#FF4D00]/50 font-mono text-[10px] uppercase tracking-widest text-[#FF4D00] hover:bg-[#FF4D00] hover:text-white transition-colors"
                >
                  Tell me when it’s back
                </button>
              )
            ) : (
              <div className="font-mono text-[10px] uppercase tracking-widest text-[#F5F3EF]/30">
                This run is closed
              </div>
            )
          ) : (
            <Link
              // Hand the SWATCH to the forge in the URL: the forge reads `?item=` and sends it as
              // `inventoryItemId` on the checkout line, which is what makes the server reserve stock.
              // The URL is the whole hand-off — it works with storage disabled and it cannot outlive
              // this navigation, so a later visit to / starts a normal custom order.
              href={`/?item=${encodeURIComponent(item.id)}#forge`}
              className="block w-full h-11 leading-[44px] text-center bg-[#F5F3EF] text-[#0A0A0A] font-mono text-[10px] uppercase tracking-widest hover:bg-[#FF4D00] hover:text-white transition-colors"
            >
              Buy now
            </Link>
          )}
        </div>
      </div>
    </article>
  );
}

/**
 * Shop stock, straight from `GET /api/inventory`.
 *
 * The whole inventory feature was headless: `inventory_items` had admin CRUD, an atomic reservation
 * path in checkout, and a public API — but no page read it, so a customer could never see stock,
 * never saw "sold out", and the waitlist had no entry point. This is the storefront surface.
 *
 * Data is fetched client-side (the API is the contract, cached 30s) and re-fetched when the tab
 * regains focus, which is the cheap approximation of "someone else just bought the last one".
 */
export function Shop({ initialItems = [] }: { initialItems?: ShopItem[] }) {
  const [items, setItems] = useState<ShopItem[]>(initialItems);
  const [state, setState] = useState<"idle" | "loading" | "error">(initialItems.length ? "idle" : "loading");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;

    const load = async () => {
      setState((s) => (s === "idle" ? s : "loading"));
      try {
        const res = await fetch("/api/inventory", { cache: "no-store" });
        const data = (await res.json().catch(() => null)) as { items?: ShopItem[] } | null;
        if (cancelled) return;
        if (!res.ok) throw new Error("Inventory is unavailable right now.");
        setItems(data?.items ?? []);
        setError(null);
        setState("idle");
      } catch (err) {
        if (cancelled) return;
        setError((err as Error).message);
        setState("error");
      }
    };

    void load();
    const onFocus = () => void load();
    window.addEventListener("focus", onFocus);
    return () => {
      cancelled = true;
      window.removeEventListener("focus", onFocus);
    };
  }, []);

  const inStock = items.filter((i) => !i.soldOut).length;

  return (
    <main className="min-h-screen bg-[#0A0A0A] text-[#F5F3EF]">
      <div className="max-w-[1280px] mx-auto px-5 md:px-10 py-16 md:py-24">
        <div className="flex flex-wrap items-end justify-between gap-6 mb-10">
          <div>
            <div className="font-mono text-[10px] tracking-[0.3em] uppercase text-[#FF4D00] mb-3">The Shop</div>
            <h1 className="font-display font-black text-[clamp(32px,6vw,64px)] uppercase leading-[0.9] tracking-tight">
              Ready to ship
            </h1>
            <p className="font-mono text-[11px] leading-relaxed text-[#F5F3EF]/45 mt-4 max-w-[46ch]">
              Finished pieces from the bench: graded, slabbed and hunted down one at a time. When a run
              sells out, join the waitlist and we&rsquo;ll email you the moment it&rsquo;s back.
            </p>
          </div>
          <div className="font-mono text-[10px] uppercase tracking-widest text-[#F5F3EF]/40">
            <Link href="/#forge" className="text-[#FF4D00] hover:text-white transition-colors">
              ← Build a custom slab instead
            </Link>
          </div>
        </div>

        {state === "error" && (
          <FormNotice tone="error" title="Stock unavailable">
            {error} Refresh the page, or{" "}
            <Link href="/#forge" className="underline">
              start a custom forge
            </Link>
            .
          </FormNotice>
        )}

        {state === "loading" && items.length === 0 && (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {[0, 1, 2].map((i) => (
              <div key={i} className="border border-[#1A1A1A] bg-[#0F0F0F]">
                <div className="aspect-square bg-[#141414] animate-pulse" />
                <div className="p-4 space-y-3">
                  <div className="h-4 w-2/3 bg-[#1A1A1A] animate-pulse" />
                  <div className="h-3 w-1/3 bg-[#1A1A1A] animate-pulse" />
                </div>
              </div>
            ))}
          </div>
        )}

        {state !== "loading" && items.length === 0 && state !== "error" && (
          <div className="border border-[#1A1A1A] bg-[#0F0F0F] p-12 text-center">
            <div className="font-mono text-[10px] uppercase tracking-widest text-[#F5F3EF]/35 mb-3">Zero on the shelf</div>
            <p className="font-mono text-[12px] text-[#F5F3EF]/55 max-w-[42ch] mx-auto leading-relaxed">
              The bench is empty right now. Every piece on this site is made to order:{" "}
              <Link href="/#forge" className="text-[#FF4D00] hover:text-white transition-colors underline">
                start a custom slab
              </Link>{" "}
              and we&rsquo;ll begin this week.
            </p>
          </div>
        )}

        {items.length > 0 && (
          <>
            <div className="font-mono text-[9px] uppercase tracking-widest text-[#F5F3EF]/30 mb-4">
              {items.length} piece{items.length === 1 ? "" : "s"} · {inStock} available now
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
              {items.map((item) => (
                <ItemCard key={item.id} item={item} />
              ))}
            </div>
          </>
        )}
      </div>
    </main>
  );
}
