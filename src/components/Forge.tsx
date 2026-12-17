'use client';
import { ArrowIcon } from '@/components/ui/ArrowIcon';
import { useState, useEffect, useRef } from 'react';
import gsap from 'gsap';
import { useVaultStore, FinishType, SlabType } from '@/store/useVaultStore';
import { MagneticButton } from './ui/MagneticButton';
import { SlabFrame } from './ui/SlabFrame';
import { DEMO_NFTS } from '@/lib/utils';
import { NFT_CHAINS, type NftChainId } from '@/lib/nft/chains';
import { MAX_UPLOAD_BYTES, MIN_UPLOAD_MIN_SIDE, lowResolutionMessage, printFloorMessage } from '@/lib/artworkPolicy';
import { sounds } from '@/lib/sounds';
import { ForgePreviewCanvas } from './canvas/ForgePreview';
import { CheckoutPanel, type CheckoutArtwork } from './checkout/CheckoutPanel';
import { FormNotice } from './forms/Field';
import { Turnstile, useTurnstileToken } from './forms/Turnstile';
import { usePublicConfig } from '@/lib/usePublicConfig';
import { Select } from './picker/Select';
import { FileDrop } from './picker/FileDrop';
import {
  BASE_SUB_FINISH_LABELS,
  FINISH_DESCRIPTIONS,
  FINISH_LABELS,
  FINISH_SHADERS,
  SINGLE_PRICE_CENTS,
  SLAB_ADDON_CENTS,
  SLAB_SPECS,
  bulkTierMin,
  formatCents,
  unitPriceCents,
  type BaseSubFinishId,
} from '@/lib/pricing/catalog';
import dynamic from 'next/dynamic';

// Dynamically import to avoid SSR issues with Three
const ForgePreview = dynamic(() => Promise.resolve(ForgePreviewCanvas), { ssr: false });

// Display metadata only. Prices come from the shared price table (src/lib/pricing/catalog.ts) and the
// amount actually charged is recomputed on the server by /api/quote + /api/checkout — editing these
// labels in dev tools changes nothing.
const finishes: { id: FinishType; label: string; price: string; desc: string; shader: string }[] = [
  { id: 'base', label: FINISH_LABELS.base, price: formatCents(SINGLE_PRICE_CENTS.base), desc: FINISH_DESCRIPTIONS.base, shader: FINISH_SHADERS.base },
  { id: 'holo', label: FINISH_LABELS.holo, price: formatCents(SINGLE_PRICE_CENTS.holo), desc: FINISH_DESCRIPTIONS.holo, shader: FINISH_SHADERS.holo },
  { id: 'sparkle', label: FINISH_LABELS.sparkle, price: formatCents(SINGLE_PRICE_CENTS.sparkle), desc: FINISH_DESCRIPTIONS.sparkle, shader: FINISH_SHADERS.sparkle },
  { id: 'cracked-ice', label: FINISH_LABELS['cracked-ice'], price: formatCents(SINGLE_PRICE_CENTS['cracked-ice']), desc: FINISH_DESCRIPTIONS['cracked-ice'], shader: FINISH_SHADERS['cracked-ice'] },
  { id: 'star', label: FINISH_LABELS.star, price: formatCents(SINGLE_PRICE_CENTS.star), desc: FINISH_DESCRIPTIONS.star, shader: FINISH_SHADERS.star },
];

// Sub-finishes of Base. Same price as Base; swatches are CSS only.
const subFinishes: { id: BaseSubFinishId; label: string; shader: string; swatch: string }[] = [
  { id: 'plain', label: BASE_SUB_FINISH_LABELS.plain, shader: FINISH_SHADERS.base, swatch: 'linear-gradient(135deg,#2a2a2a,#555)' },
  { id: 'silver', label: BASE_SUB_FINISH_LABELS.silver, shader: 'Cool metallic sheen', swatch: 'linear-gradient(135deg,#8d95a3,#eef2f8 50%,#9aa3b2)' },
  { id: 'gold', label: BASE_SUB_FINISH_LABELS.gold, shader: 'Warm metallic sheen', swatch: 'linear-gradient(135deg,#9a7430,#f0d490 50%,#a98238)' },
];

const slabTypes: { id: SlabType; label: string; price: string; spec: string }[] = [
  { id: 'standard', label: SLAB_SPECS.standard.label, price: `+${formatCents(SLAB_ADDON_CENTS.standard)}`, spec: SLAB_SPECS.standard.spec },
  { id: 'premium', label: SLAB_SPECS.premium.label, price: `+${formatCents(SLAB_ADDON_CENTS.premium)}`, spec: SLAB_SPECS.premium.spec },
  { id: 'vault', label: SLAB_SPECS.vault.label, price: `+${formatCents(SLAB_ADDON_CENTS.vault)}`, spec: SLAB_SPECS.vault.spec },
];

/** Forge-side cap; the API enforces the same maximum (MAX_QUANTITY) regardless of this. */
const MAX_QTY = 500;

/** Reads the pixel dimensions of a local file via an object-URL preview (browser-side hint; the server re-measures authoritatively). */
function measureImageFile(url: string): Promise<{ width: number; height: number }> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve({ width: img.naturalWidth, height: img.naturalHeight });
    img.onerror = () => reject(new Error('We couldn\u2019t read that image. It may be corrupt or an unsupported file. Re-export it and try again.'));
    img.src = url;
  });
}

/** Read-only token metadata lookup via the server route. Throws with the server's human message on any failure. */
async function lookupNftRequest(chain: string, contract: string, tokenId: string) {
  const res = await fetch('/api/nft/lookup', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ chain, contract, tokenId }),
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    throw new Error(data?.error?.message ?? 'We couldn\u2019t find that token. Try another, or upload the art instead.');
  }
  return data as {
    chain: NftChainId;
    chainLabel: string;
    contract: string;
    tokenId: string;
    name: string;
    collection: string;
    imageUrl: string | null;
    lookedUpAt: string;
  };
}

export function Forge() {
  const finishType = useVaultStore((s) => s.finishType);
  const setFinishType = useVaultStore((s) => s.setFinishType);
  const baseSubFinish = useVaultStore((s) => s.baseSubFinish);
  const setBaseSubFinish = useVaultStore((s) => s.setBaseSubFinish);
  const slabType = useVaultStore((s) => s.slabType);
  const setSlabType = useVaultStore((s) => s.setSlabType);
  const nftData = useVaultStore((s) => s.nftData);
  const setNftData = useVaultStore((s) => s.setNftData);
  const isFetchingNFT = useVaultStore((s) => s.isFetchingNFT);
  const setIsFetchingNFT = useVaultStore((s) => s.setIsFetchingNFT);
  const setCursor = useVaultStore((s) => s.setCursor);

  // Set by /shop when someone clicks "Buy now" on a stock piece: the piece's id rides in the URL
  // (`/?item=<uuid>#forge`) and is passed to the checkout line so the server reserves the units.
  //
  // The URL is the whole hand-off. It used to be a sessionStorage key that nothing ever removed, so
  // every later visit to / in the same tab started here at step 4 with the old piece attached and
  // a custom slab was silently priced and bought as that piece. It also meant storage-disabled
  // browsers (private mode) were quoted the custom forge price for a ready-made piece, because the
  // `?item=` parameter was never read. A URL parameter is per-navigation, needs no storage, and is
  // gone the moment the buyer goes back to /.
  //
  // Read in a lazy initialiser: this component only renders after hydration (Home returns null
  // until mounted), so there is no server HTML to mismatch, and an effect would cost a second
  // render on the most expensive page on the site.
  const [pendingItemId] = useState<string | null>(() => {
    if (typeof window === "undefined") return null;
    const item = new URLSearchParams(window.location.search).get("item");
    // Anything that is not a UUID is not an inventory id; the server validates it again.
    return item && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(item) ? item : null;
  });

  /**
   * A stock purchase starts at CHECKOUT, not at step 1.
   *
   * "Buy now" on /shop sends the buyer here with `?item=<id>`; step 1 asks for artwork they do not
   * have (the piece is already printed). Starting them on step 4 skips a flow that
   * cannot be completed — they can still go Back to change finish/slab/quantity.
   */
  const [step, setStep] = useState(() => (pendingItemId ? 4 : 1));
  const [chain, setChain] = useState<NftChainId>('ethereum');
  const [contract, setContract] = useState('');
  const [tokenId, setTokenId] = useState('');
  const [uploadPreview, setUploadPreview] = useState<string | null>(null);
  const [lowResWarning, setLowResWarning] = useState<string | null>(null);
  // A ready-made piece starts at ONE unit — the shop card's price is the price of that piece, so
  // defaulting to anything else would show a total nobody was quoted.
  const [quantity, setQuantity] = useState(1);
  const [showWebGL, setShowWebGL] = useState(true);
  // The persisted artwork reference the checkout will use (private storage → artwork_assets row).
  const [artwork, setArtwork] = useState<CheckoutArtwork | null>(null);
  const [artworkBusy, setArtworkBusy] = useState(false);
  const [artworkError, setArtworkError] = useState<string | null>(null);
  // Uploads mint write access to the private bucket and registering artwork copies media into it,
  // so both are gated by Turnstile when the deployment has it configured. A token is single-use:
  // minting the signed URL spends one, and /api/artwork needs a second (see `useTurnstileToken`).
  const publicConfig = usePublicConfig();
  const turnstileSiteKey = publicConfig?.turnstileEnabled && publicConfig.turnstileSiteKey ? publicConfig.turnstileSiteKey : null;
  const turnstile = useTurnstileToken();

  /**
   * A token for ONE protected request: an unused one if the widget has already issued it, otherwise
   * a fresh challenge. Undefined when the deployment has no Turnstile — the server then decides
   * (development skips the check, production answers 503).
   */
  const nextTurnstileToken = async (): Promise<string | undefined> => {
    if (!turnstileSiteKey) return undefined;
    const token = turnstile.take() ?? (await turnstile.refresh());
    if (!token) throw new Error('The spam check didn’t finish. Give it another try.');
    return token;
  };

  // Step choreography: on every step change the newly-active panel rises in
  // and its indicator dot pulses once. Deliberately scoped to the Forge flow —
  // not blanket-applied across sections (that's the generic tell we're avoiding).
  const prevStep = useRef(step);
  useEffect(() => {
    if (prevStep.current === step) return;
    prevStep.current = step;
    const panel = document.querySelector(`[data-forge-panel="${step}"]`);
    if (panel) {
      gsap.fromTo(panel,
        { y: 28, opacity: 0.35 },
        { y: 0, opacity: 1, duration: 0.55, ease: 'power3.out', clearProps: 'transform,opacity' }
      );
      gsap.fromTo(panel,
        { borderColor: 'rgba(255,77,0,0.9)' },
        { borderColor: 'rgba(255,77,0,0.5)', duration: 0.9, ease: 'power2.out', clearProps: 'borderColor' }
      );
    }
    const dot = document.querySelector(`[data-forge-dot="${step}"]`);
    if (dot) {
      gsap.fromTo(dot, { scale: 1.35 }, { scale: 1, duration: 0.5, ease: 'back.out(2)', clearProps: 'scale' });
    }
  }, [step]);

  // Catalog figures for the on-screen estimate (cents). The authoritative total — including
  // shipping, which depends on the destination country — is fetched from /api/quote inside the
  // checkout panel.
  const slabAdd = SLAB_ADDON_CENTS[slabType];
  const tierMin = bulkTierMin(quantity);
  const unitPrice = unitPriceCents(finishType, quantity);
  const savings = tierMin ? (SINGLE_PRICE_CENTS[finishType] - unitPrice) * quantity : 0;
  const totalPrice = (unitPrice + slabAdd) * quantity;
  const totalLabel = formatCents(totalPrice);

  /** Copies the chosen artwork into permanent private storage and returns its reference. */
  const persistArtwork = async (body: Record<string, unknown>, turnstileToken?: string): Promise<(CheckoutArtwork & { lowResolution?: boolean; width?: number | null; height?: number | null }) | null> => {
    setArtworkBusy(true);
    setArtworkError(null);
    try {
      const res = await fetch('/api/artwork', {
        method: 'POST',
        body: JSON.stringify({ ...body, ...(turnstileToken ? { turnstileToken } : {}) }),
        headers: { 'content-type': 'application/json' },
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error?.message ?? 'That artwork didn’t save. Give it another shot.');
      const stored = {
        id: data.artworkId as string,
        name: data.name as string,
        collection: data.collection as string,
        tokenId: (data.tokenId ?? null) as string | null,
        contract: (data.contract ?? null) as string | null,
        sourceKind: data.sourceKind as 'upload' | 'nft',
        lowResolution: Boolean(data.lowResolution),
        width: (data.width ?? null) as number | null,
        height: (data.height ?? null) as number | null,
      };
      setArtwork(stored);
      return stored;
    } catch (e) {
      setArtworkError((e as Error).message);
      return null;
    } finally {
      setArtworkBusy(false);
    }
  };

  const applyLowResolutionWarning = (stored: { lowResolution?: boolean; width?: number | null; height?: number | null }) => {
    if (stored.lowResolution && stored.width && stored.height) {
      setLowResWarning(lowResolutionMessage({ width: stored.width, height: stored.height }));
    }
  };

  /** Shared path for FETCH and demo shortcuts: server-side lookup → preview → permanent copy. */
  const runNftLookup = async (lookupChain: NftChainId, lookupContract: string, lookupTokenId: string) => {
    setArtworkError(null);
    setLowResWarning(null);
    try {
      const lookup = await lookupNftRequest(lookupChain, lookupContract, lookupTokenId);
      if (!lookup.imageUrl) throw new Error('That token has no readable image. Try a different one, or just upload the art yourself.');
      setNftData({
        image: lookup.imageUrl,
        name: lookup.name,
        collection: lookup.collection,
        tokenId: lookup.tokenId,
        contract: lookup.contract,
        chain: lookup.chain,
        chainLabel: lookup.chainLabel,
      });
      setUploadPreview(null);
      // The server re-reads the metadata itself and downloads the media — nothing here is taken on trust.
      const stored = await persistArtwork(
        { kind: 'nft', chain: lookup.chain, contract: lookup.contract, tokenId: lookup.tokenId },
        await nextTurnstileToken()
      );
      if (!stored) return;
      applyLowResolutionWarning(stored);
      sounds.success();
      setStep(2);
    } catch (e) {
      setArtworkError((e as Error).message || 'That NFT wouldn’t load. Try another, or upload the art instead.');
      // Whatever token was spent (or half-spent) on this attempt cannot be reused.
      turnstile.clear();
      console.error(e);
    }
  };

  const handleFetch = async () => {
    if (!contract || !tokenId) return;
    setIsFetchingNFT(true);
    sounds.click();
    try {
      await runNftLookup(chain, contract, tokenId);
    } finally {
      setIsFetchingNFT(false);
    }
  };

  const handleDemo = async (d: (typeof DEMO_NFTS)[number]) => {
    setChain(d.chain as NftChainId);
    setContract(d.contract);
    setTokenId(d.tokenId);
    setIsFetchingNFT(true);
    try {
      await runNftLookup(d.chain as NftChainId, d.contract, d.tokenId);
    } finally {
      setIsFetchingNFT(false);
    }
  };

  const handleUpload = async (file: File) => {
    setArtworkError(null);
    setLowResWarning(null);

    const type = file.type.toLowerCase();
    const allowed = ['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/avif'];
    if (!allowed.includes(type)) {
      setArtworkError('Images only: PNG, JPG, WEBP, GIF or AVIF.');
      return;
    }
    if (file.size > MAX_UPLOAD_BYTES) {
      setArtworkError('That image is over 10 MB. Shrink it a little and try again.');
      return;
    }

    const url = URL.createObjectURL(file);
    let dims: { width: number; height: number };
    try {
      dims = await measureImageFile(url);
    } catch (err) {
      URL.revokeObjectURL(url);
      setArtworkError((err as Error).message);
      return;
    }
    if (Math.min(dims.width, dims.height) < MIN_UPLOAD_MIN_SIDE) {
      URL.revokeObjectURL(url);
      setArtworkError(printFloorMessage(dims));
      return;
    }

    // Preview stays local-only (progressive enhancement); the original file goes straight to storage.
    setUploadPreview(url);
    setNftData({
      image: url,
      name: file.name,
      collection: 'Custom Upload',
      tokenId: 'CUSTOM',
      contract: 'CUSTOM',
    });

    setArtworkBusy(true);
    try {
      // 1. Mint the signed upload URL (server enforces type/cap/floor again before signing, and
      //    verifies a Turnstile token before handing out write access).
      const signRes = await fetch('/api/artwork/upload-url', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          filename: file.name,
          contentType: type,
          sizeBytes: file.size,
          width: dims.width,
          height: dims.height,
          // Sent only when the widget is configured; the server decides whether it is required.
          turnstileToken: await nextTurnstileToken(),
        }),
      });
      const sign = await signRes.json().catch(() => null);
      if (!signRes.ok) throw new Error(sign?.error?.message ?? 'We couldn’t start that upload. Give it another shot.');

      // 2. Push the original bytes straight into the private bucket.
      const formData = new FormData();
      formData.append('cacheControl', '3600');
      formData.append('', file);
      const putRes = await fetch(sign.signedUrl, { method: 'PUT', body: formData });
      if (!putRes.ok) throw new Error('The upload didn’t land. Check your connection and try again.');

      // 3. The server re-verifies bytes + dimensions, keeps the original, registers the asset — and
      //    verifies a SECOND token, because the first one was spent on the signed URL.
      const stored = await persistArtwork({ kind: 'upload', path: sign.path, filename: file.name }, await nextTurnstileToken());
      if (!stored) return;
      applyLowResolutionWarning(stored);
      sounds.success();
      setStep(2);
    } catch (err) {
      setArtworkError((err as Error).message);
      // A challenge token is single-use: drop it so the retry asks for a fresh one.
      turnstile.clear();
    } finally {
      setArtworkBusy(false);
    }
  };

  return (
    <section id="forge" className="relative py-24 md:py-32 px-6 md:px-12 xl:px-24 bg-[#080808] border-y border-[#1A1A1A] overflow-hidden">
      <div className="absolute inset-0 opacity-[0.02]" style={{
        backgroundImage: `repeating-linear-gradient(0deg, transparent, transparent 40px, rgba(255,255,255,0.1) 40px, rgba(255,255,255,0.1) 41px)`,
      }} />

      <div className="max-w-[1600px] mx-auto relative z-10">
        <div className="flex flex-wrap items-end justify-between gap-8 mb-16">
          <div>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2 mb-6">
              <span className="font-mono text-[10px] tracking-[0.3em] text-[#FF4D00]">03 / FORGE • HAVE A LOOK AROUND</span>
              <div className="w-12 h-[1px] bg-[#FF4D00]" />
              <span className="font-mono text-[10px] text-[#F5F3EF]/30">LIVE FOIL • SPIN IT • 60FPS</span>
            </div>
            <h2 className="font-display font-black leading-[0.85] tracking-tighter uppercase" style={{ fontSize: 'var(--fs-h2)' }}>
              Forge<br/>
              <span className="font-light italic lowercase">Your Grail</span>
            </h2>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {[1,2,3,4].map(n => (
              <div key={n} data-forge-dot={n} className={`flex items-center gap-2 ${n <= step ? '' : 'opacity-30'}`}>
                <div className={`w-8 h-8 rounded-full grid place-items-center font-mono text-[11px] font-bold border transition-colors ${n === step ? 'bg-[#FF4D00] text-white border-[#FF4D00]' : n < step ? 'bg-[#F5F3EF] text-black border-[#F5F3EF]' : 'bg-transparent text-[#F5F3EF]/40 border-[#2A2A2A]'}`}>
                  {n < step ? '✓' : n}
                </div>
                {n < 4 && <div className={`w-8 h-[1px] ${n < step ? 'bg-[#F5F3EF]' : 'bg-[#2A2A2A]'}`} />}
              </div>
            ))}
          </div>
        </div>

        <div className="grid grid-cols-[minmax(0,1fr)] lg:grid-cols-[1.1fr_0.9fr] gap-8 md:gap-12">
          <div className="space-y-6">
            <div data-forge-panel={1} className={`border transition-colors ${step === 1 ? 'border-[#FF4D00]/50 bg-[#0f0f0f]' : 'border-[#1A1A1A] bg-[#0a0a0a]'} p-6 md:p-8`}>
              <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 mb-6">
                <h3 className="font-display font-bold text-[20px] tracking-tight uppercase">01. Show Us Your Art</h3>
                <span className="font-mono text-[10px] text-[#F5F3EF]/30">READ-ONLY • WE NEVER TOUCH YOUR WALLET</span>
              </div>

              {/* A stock buyer skips this step entirely (the piece is already printed), so leaving
                  them here with no way forward would be a trap. */}
              {pendingItemId && (
                <div className="mb-6 border border-[#00E5FF]/30 bg-[#00E5FF]/5 px-4 py-3 flex flex-wrap items-center justify-between gap-3">
                  <span className="font-mono text-[10px] uppercase tracking-widest text-[#00E5FF]">
                    Ready-made piece: no artwork needed
                  </span>
                  <button
                    type="button"
                    onClick={() => setStep(2)}
                    className="px-3 py-1.5 bg-[#00E5FF] text-[#080808] font-mono text-[10px] uppercase tracking-widest hover:brightness-110 transition"
                  >
                    Continue to finish →
                  </button>
                </div>
              )}

              {step === 1 ? (
                <>
                  <div className="grid md:grid-cols-[1.2fr_0.8fr] gap-6">
                    <div className="space-y-4">
                      <div>
                        <label htmlFor="forge-chain" className="font-mono text-[10px] tracking-widest text-[#F5F3EF]/50 mb-2 block">CHAIN</label>
                        <Select
                          id="forge-chain"
                          label="Chain"
                          value={chain}
                          onValueChange={v => setChain(v as NftChainId)}
                          options={NFT_CHAINS.map(c => ({ value: c.id, label: c.label, hint: c.short }))}
                        />
                      </div>
                      <div>
                        <label htmlFor="forge-contract" className="font-mono text-[10px] tracking-widest text-[#F5F3EF]/50 mb-2 block">CONTRACT ADDRESS</label>
                        <input
                          id="forge-contract"
                          value={contract}
                          onChange={e => setContract(e.target.value)}
                          placeholder="0xBC4CA0EdA7647A8aB7C2061c2E118A18a936f13D"
                          autoComplete="off"
                          spellCheck={false}
                          className="w-full h-12 px-4 bg-[#111] border border-[#2A2A2A] font-mono text-[12px] text-[#F5F3EF] placeholder:text-[#F5F3EF]/20 focus:border-[#FF4D00]/50 transition-colors"
                        />
                      </div>
                      <div>
                        <label className="font-mono text-[10px] tracking-widest text-[#F5F3EF]/50 mb-2 block">TOKEN ID</label>
                        <div className="flex gap-2">
                          <input
                            value={tokenId}
                            onChange={e => setTokenId(e.target.value)}
                            placeholder="1"
                            className="flex-1 min-w-0 h-12 px-4 bg-[#111] border border-[#2A2A2A] font-mono text-[12px] text-[#F5F3EF] placeholder:text-[#F5F3EF]/20 focus:border-[#FF4D00]/50 transition-colors"
                          />
                          <MagneticButton variant="orange" size="md" cursorLabel="LOOKUP" onClick={handleFetch} disabled={isFetchingNFT || artworkBusy || !contract || !tokenId}>
                            {isFetchingNFT ? 'LOOKING…' : artworkBusy ? 'SAVING…' : 'LOOK IT UP'}
                          </MagneticButton>
                        </div>
                      </div>

                      <div className="pt-4 border-t border-[#1A1A1A]">
                        <div className="font-mono text-[10px] tracking-widest text-[#F5F3EF]/40 mb-3">OR GRAB A DEMO:</div>
                        <div className="flex flex-wrap gap-2">
                          {DEMO_NFTS.map(d => (
                            <button
                              key={d.label}
                              onClick={() => handleDemo(d)}
                              className="px-3 py-1.5 bg-[#1A1A1A] border border-[#2A2A2A] font-mono text-[10px] text-[#F5F3EF]/70 hover:text-[#F5F3EF] hover:border-[#FF4D00]/30 transition-colors cursor-none"
                              onMouseEnter={() => setCursor(true, 'LOOKUP')}
                              onMouseLeave={() => setCursor(false)}
                            >
                              {d.label}
                            </button>
                          ))}
                        </div>
                      </div>
                    </div>

                    <div>
                      <div className="font-mono text-[10px] tracking-widest text-[#F5F3EF]/40 mb-3">OR UPLOAD IT YOURSELF</div>
                      <FileDrop
                        accept={['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/avif']}
                        onFile={handleUpload}
                        busy={artworkBusy}
                        title="DROP AN IMAGE, OR CLICK"
                        label="Upload your own artwork"
                        hint={artworkBusy ? 'FILING IT IN THE VAULT…' : 'PNG · JPG · WEBP · GIF · AVIF • 10MB MAX • MIN 600px'}
                      />
                      {turnstileSiteKey ? (
                        <div className="mt-4">
                          <Turnstile
                            siteKey={turnstileSiteKey}
                            onToken={turnstile.onToken}
                            onExpire={turnstile.onExpire}
                            onError={turnstile.onError}
                            resetKey={turnstile.resetKey}
                            className="min-h-[0]"
                          />
                        </div>
                      ) : null}
                    </div>
                  </div>

                  {artworkError ? (
                    <FormNotice tone="error" title="That artwork didn’t save" className="mt-6">
                      {artworkError} Nothing was charged. Give it another shot.
                    </FormNotice>
                  ) : null}
                  {lowResWarning ? (
                    <FormNotice tone="info" title="Low-resolution art" className="mt-4">
                      {lowResWarning}
                    </FormNotice>
                  ) : null}
                </>
              ) : (
                <div className="flex items-center gap-4">
                  <img src={nftData?.image || uploadPreview || ''} alt="" className="w-16 h-16 object-cover border border-[#2A2A2A]" />
                  <div>
                    <div className="font-bold text-[14px]">{nftData?.name}</div>
                    <div className="font-mono text-[10px] text-[#F5F3EF]/50">{nftData?.collection} • #{nftData?.tokenId}</div>
                  </div>
                  <button onClick={() => setStep(1)} className="ml-auto font-mono text-[10px] tracking-widest text-[#FF4D00] hover:text-white transition-colors">EDIT</button>
                </div>
              )}
            </div>

            <div data-forge-panel={2} className={`border transition-colors ${step === 2 ? 'border-[#FF4D00]/50 bg-[#0f0f0f]' : 'border-[#1A1A1A] bg-[#0a0a0a] opacity-60'} p-6 md:p-8`}>
              <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 mb-6">
                <h3 className="font-display font-bold text-[20px] tracking-tight uppercase">02. Pick Your Finish</h3>
                <span className="font-mono text-[10px] text-[#F5F3EF]/30">REAL FOIL • SWAP AWAY</span>
              </div>

              {step >= 2 && (
                <>
                  <div className="mb-8">
                    <div className="font-mono text-[10px] tracking-widest text-[#F5F3EF]/40 mb-3">WRAP IT IN: PICK A FINISH</div>
                    <div className="grid grid-cols-2 gap-2">
                      {finishes.map((f, i) => (
                        <button
                          key={f.id}
                          onClick={() => { setFinishType(f.id); sounds.foil(); }}
                          className={`text-left p-4 border transition-all group ${i === finishes.length - 1 && finishes.length % 2 === 1 ? 'col-span-2' : ''} ${finishType === f.id ? 'bg-[#F5F3EF] text-black border-[#F5F3EF]' : 'bg-[#111] text-[#F5F3EF]/70 border-[#2A2A2A] hover:border-[#F5F3EF]/20 hover:text-[#F5F3EF]'}`}
                        >
                          <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
                            <span className="font-bold text-[13px] tracking-wide uppercase">{f.label}</span>
                            <span className={`font-mono text-[11px] font-bold px-1.5 py-0.5 ${finishType === f.id ? 'bg-black text-white' : 'bg-[#FF4D00] text-white'}`}>{f.price}</span>
                          </div>
                          <div className={`font-mono text-[10px] mt-1 ${finishType === f.id ? 'text-black/60' : 'text-[#F5F3EF]/40'}`}>{f.desc}</div>
                          <div className={`font-mono text-[9px] mt-2 px-1.5 py-0.5 inline-block ${finishType === f.id ? 'bg-black/10 text-black/50' : 'bg-[#1A1A1A] text-[#F5F3EF]/30'}`}>{f.shader}</div>
                        </button>
                      ))}
                    </div>
                    {/* Base sub-finish: revealed only while Base is selected. Height animates
                        via grid rows (no measuring, no overflow); collapsed = inert. */}
                    <div
                      className={`grid transition-[grid-template-rows,opacity,margin] duration-300 ease-out ${finishType === 'base' ? 'grid-rows-[1fr] opacity-100 mt-2' : 'grid-rows-[0fr] opacity-0 mt-0 pointer-events-none'}`}
                      aria-hidden={finishType !== 'base'}
                      inert={finishType !== 'base'}
                    >
                      <div className="overflow-hidden min-w-0">
                        <div className="flex items-center gap-3 p-2 border border-[#2A2A2A] bg-[#0a0a0a]">
                          <span className="hidden min-[420px]:block font-mono text-[9px] tracking-widest text-[#F5F3EF]/40 pl-1 shrink-0">BASE FOIL</span>
                          <div role="radiogroup" aria-label="Base sub-finish" className="grid grid-cols-3 gap-1 flex-1 min-w-0">
                            {subFinishes.map(sf => (
                              <button
                                key={sf.id}
                                type="button"
                                role="radio"
                                aria-checked={baseSubFinish === sf.id}
                                onClick={() => { setBaseSubFinish(sf.id); sounds.foil(); }}
                                className={`flex items-center justify-center gap-2 min-w-0 h-9 px-2 border font-mono text-[10px] tracking-wide uppercase transition-colors ${baseSubFinish === sf.id ? 'bg-[#F5F3EF] text-black border-[#F5F3EF]' : 'bg-[#111] text-[#F5F3EF]/60 border-[#2A2A2A] hover:text-[#F5F3EF] hover:border-[#F5F3EF]/20'}`}
                              >
                                <span aria-hidden className="w-2.5 h-2.5 shrink-0 border border-black/30" style={{ background: sf.swatch }} />
                                <span className="truncate">{sf.label}</span>
                              </button>
                            ))}
                          </div>
                        </div>
                      </div>
                    </div>
                  </div>

                  <div className="mb-8">
                    <div className="font-mono text-[10px] tracking-widest text-[#F5F3EF]/40 mb-3">SLAB TYPE: THICKER, HEAVIER, YOUR CALL</div>
                    <div className="flex gap-2">
                      {slabTypes.map(s => (
                        <button
                          key={s.id}
                          onClick={() => setSlabType(s.id)}
                          className={`flex-1 p-3 border font-mono text-[11px] tracking-wide uppercase transition-colors ${slabType === s.id ? 'bg-[#1A1A1A] text-[#F5F3EF] border-[#F5F3EF]/20' : 'bg-transparent text-[#F5F3EF]/40 border-[#1A1A1A] hover:text-[#F5F3EF]/70'}`}
                        >
                          <div>{s.label}</div>
                          <div className="text-[10px] text-[#FF4D00] mt-1">{s.price}</div>
                          <div className="text-[9px] text-[#F5F3EF]/30 mt-1 normal-case">{s.spec}</div>
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="flex gap-2">
                    <MagneticButton variant="dark" size="md" cursorLabel="BACK" onClick={() => setStep(1)}><ArrowIcon direction="left" />Back</MagneticButton>
                    <MagneticButton variant="light" size="md" cursorLabel="NEXT" className="flex-1" onClick={() => { setStep(3); sounds.success(); }}>On to the Preview</MagneticButton>
                  </div>
                </>
              )}
            </div>

            <div data-forge-panel={3} className={`border transition-colors ${step === 3 ? 'border-[#FF4D00]/50 bg-[#0f0f0f]' : 'border-[#1A1A1A] bg-[#0a0a0a] opacity-60'} p-6 md:p-8`}>
              <h3 className="font-display font-bold text-[20px] tracking-tight uppercase mb-6">03. Check It & Count</h3>
              {step >= 3 && (
                <>
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-3 mb-6">
                    <span className="font-mono text-[10px] tracking-widest text-[#F5F3EF]/40">QUANTITY</span>
                    <div className="flex items-center gap-2">
                      <button onClick={() => setQuantity(Math.max(1, quantity - 1))} className="w-8 h-8 bg-[#1A1A1A] border border-[#2A2A2A] grid place-items-center hover:border-[#F5F3EF]/20 transition-colors">−</button>
                      <span className="w-12 h-8 bg-[#111] border border-[#2A2A2A] grid place-items-center font-mono text-[12px] tabular">{quantity}</span>
                      <button onClick={() => setQuantity(Math.min(MAX_QTY, quantity + 1))} className="w-8 h-8 bg-[#1A1A1A] border border-[#2A2A2A] grid place-items-center hover:border-[#F5F3EF]/20 transition-colors" aria-label="Add one card">+</button>
                    </div>
                    <span className="font-mono text-[10px] text-[#F5F3EF]/30 tabular">
                      {pendingItemId
                        ? `PER PIECE • BULK RATES DON'T APPLY TO READY-MADE STOCK • SHIPPING AT CHECKOUT`
                        : <>{formatCents(unitPrice)}/CARD{tierMin ? ` • BULK ${tierMin}+ RATE` : ''}{savings > 0 ? ` • SAVE ${formatCents(savings)}` : ''} • UP TO {MAX_QTY} • SHIPPING AT CHECKOUT</>}
                    </span>
                  </div>
                  <div className="flex gap-2">
                    <MagneticButton variant="dark" size="md" cursorLabel="BACK" onClick={() => setStep(2)}><ArrowIcon direction="left" />Back</MagneticButton>
                    <MagneticButton variant="orange" size="md" cursorLabel="PAY" className="flex-1 tabular" onClick={() => { setStep(4); sounds.slabClack(); }} disabled={!artwork && !pendingItemId}>
                      Check Out{pendingItemId ? '' : ` — ${totalLabel}`}
                    </MagneticButton>
                  </div>
                  {!artwork && pendingItemId ? (
                    <div className="mt-3 font-mono text-[9px] text-[#00E5FF]">READY-MADE PIECE FROM /SHOP: NOTHING TO UPLOAD. CARDS MAY SHIP IN A DIFFERENT FINISH THAN THE PREVIEW.</div>
                  ) : !artwork ? (
                    <div className="mt-3 font-mono text-[9px] text-[#FF4D00]">GRAB YOUR ARTWORK IN STEP 1 FIRST. WE NEED SOMETHING TO PRINT.</div>
                  ) : null}
                </>
              )}
            </div>

            {step === 4 && (
              <div data-forge-panel={4} className="border border-[#FF4D00] bg-[#0f0f0f] p-6 md:p-8">
                <CheckoutPanel
                  selection={{ finish: finishType, subFinish: baseSubFinish, slab: slabType, quantity }}
                  artwork={artwork}
                  inventoryItemId={pendingItemId}
                  // A stock buyer never saw steps 1–3, so "Back" has to land somewhere that exists
                  // for them: the finish/slab step.
                  onBack={() => setStep(artwork ? 3 : 2)}
                />
              </div>
            )}
          </div>

          <div className="lg:sticky lg:top-24 h-fit space-y-4">
            <SlabFrame label={`LIVE PREVIEW • ${finishType.toUpperCase()}${finishType === 'base' && baseSubFinish !== 'plain' ? ` ${baseSubFinish.toUpperCase()}` : ''} • ${slabType.toUpperCase()} • GLSL`} foil>
              <div className="relative">
                <div className="flex items-center justify-between p-2 bg-[#0a0a0a] border-b border-[#1A1A1A]">
                  <div className="flex gap-1">
                    <button onClick={() => setShowWebGL(true)} className={`px-2 py-1 font-mono text-[9px] tracking-widest ${showWebGL ? 'bg-[#F5F3EF] text-black' : 'bg-[#1A1A1A] text-[#F5F3EF]/50'}`}>LIVE 3D</button>
                    <button onClick={() => setShowWebGL(false)} className={`px-2 py-1 font-mono text-[9px] tracking-widest ${!showWebGL ? 'bg-[#F5F3EF] text-black' : 'bg-[#1A1A1A] text-[#F5F3EF]/50'}`}>FLAT VIEW</button>
                  </div>
                  <div className="font-mono text-[9px] text-[#FF4D00]">● FOIL, LIVE</div>
                </div>
                
                {showWebGL ? (
                  <div className="aspect-[3/4] bg-[#050505]">
                    <ForgePreview />
                  </div>
                ) : (
                  <div className="aspect-[3/4] relative bg-[#050505] overflow-hidden">
                    {(nftData?.image || uploadPreview) ? (
                      <img src={nftData?.image || uploadPreview || ''} alt="Preview" className="w-full h-full object-cover" />
                    ) : (
                      <div className="w-full h-full grid place-items-center p-12 text-center">
                        <div>
                          <div className="w-16 h-16 mx-auto border border-dashed border-[#2A2A2A] grid place-items-center mb-4">
                            <span className="font-mono text-[20px] text-[#F5F3EF]/20">+</span>
                          </div>
                          <div className="font-mono text-[10px] tracking-widest text-[#F5F3EF]/30">DROP IN SOME ART AND IT&apos;LL APPEAR HERE</div>
                        </div>
                      </div>
                    )}
                    <div className="absolute inset-0 pointer-events-none mix-blend-overlay opacity-60"
                      style={{
                        background: finishType === 'holo' ? `linear-gradient(105deg, transparent 30%, rgba(255,77,0,0.4), rgba(0,229,255,0.4), transparent 70%)` :
                                   finishType === 'cracked-ice' ? `repeating-linear-gradient(0deg, transparent, transparent 2px, rgba(255,255,255,0.05) 2px, rgba(255,255,255,0.05) 3px)` :
                                   finishType === 'star' ? `linear-gradient(180deg, rgba(255,215,0,0.3), transparent, rgba(255,215,0,0.2))` :
                                   finishType === 'sparkle' ? `radial-gradient(circle at 30% 25%, rgba(255,255,255,0.35) 0, transparent 2px), radial-gradient(circle at 70% 60%, rgba(255,138,61,0.35) 0, transparent 2px)` : 'transparent',
                      }}
                    />
                    <div className="absolute bottom-0 left-0 right-0 p-4 bg-gradient-to-t from-black to-transparent">
                      <div className="flex items-end justify-between">
                        <div>
                          <div className="font-bold text-[14px] text-white truncate max-w-[200px]">{nftData?.name || 'Your slab'}</div>
                          <div className="font-mono text-[10px] text-white/60">{nftData?.collection || '—'} • {finishType.toUpperCase()}</div>
                        </div>
                        <div className="font-mono text-[10px] px-2 py-1 bg-[#FF4D00] text-white font-bold tabular">{totalLabel}</div>
                      </div>
                    </div>
                  </div>
                )}
              </div>
            </SlabFrame>

            <div className="grid grid-cols-3 gap-2">
              {[
                { k: 'Finish', v: finishType === 'base' && baseSubFinish !== 'plain' ? `base ${baseSubFinish}` : finishType, d: finishType === 'base' ? subFinishes.find(x => x.id === baseSubFinish)?.shader : finishes.find(f => f.id === finishType)?.shader },
                { k: 'Slab', v: slabType, d: slabTypes.find(s => s.id === slabType)?.spec },
                { k: 'Qty', v: `×${quantity}`, d: `${totalLabel} + shipping` },
              ].map(s => (
                <div key={s.k} className="p-3 bg-[#0a0a0a] border border-[#1A1A1A]">
                  <div className="font-mono text-[9px] tracking-widest text-[#F5F3EF]/30">{s.k}</div>
                  <div className="font-mono text-[11px] font-bold text-[#F5F3EF] uppercase mt-1 tabular">{s.v}</div>
                  <div className="font-mono text-[8px] text-[#F5F3EF]/40 mt-1 truncate">{s.d}</div>
                </div>
              ))}
            </div>

            <div className="p-4 bg-[#FF4D00]/10 border border-[#FF4D00]/20">
              <div className="font-mono text-[10px] tracking-widest text-[#FF4D00] mb-1">A NOTE FROM THE VAULT</div>
              <div className="font-body text-[12px] leading-snug text-[#F5F3EF]/70">
                Same shader, same foil, same physics as the real thing. Drag to spin it, move your pointer and watch the light bend across it. What you see is exactly what we print.
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
