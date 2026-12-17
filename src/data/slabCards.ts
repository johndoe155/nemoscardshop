import type { FinishName, SubFinishName } from '@/components/canvas/HoloMaterial';

export interface SlabCard {
  id: string;
  /** art panel only - the card furniture is drawn in code */
  art: string;
  /** two-line label title */
  title: string;
  collection: string;
  style: FinishName;
  /**
   * Sub-finish of the 'base' finish: plain ink, or a clean silver / gold metal foil (the Forge's
   * Base > Silver / Gold). Omitted = plain. Ignored for every other finish.
   */
  subFinish?: SubFinishName;
  type: '1/1' | 'batch';
  grade: string;
  serial: string;
  handle: string;
  /** label + card body tint */
  color: string;
  color2: string;
  price: string;
  year: string;
  /** card frame variant */
  frame: 'dark' | 'light';
  /** which branded card back shows when the card is flipped */
  back: BackStyle;
}

/* ------------------------------------------------------------------ *
 * Vault finish plan
 *
 * Every finish the Forge can print has to be on the vault floor, or visitors can order a finish they
 * have never seen: the vault used to deal only base / holo / cracked-ice / star, so Sparkle and the
 * Base > Silver / Gold sub-finishes (all live in the Forge preview) were missing. Finishes are now dealt
 * from this one cycle, by position in the deck, so a new Forge finish is one line here. The list is
 * ordered so neighbours in the hall never share a finish, and a deck of any length stays balanced
 * (42 slabs = 6 of each). Prices are the Forge's single-slab prices for the same finish.
 * ------------------------------------------------------------------ */

export interface VaultFinish {
  style: FinishName;
  subFinish: SubFinishName;
  /** the Forge's single-slab price for this finish */
  price: string;
}

export const VAULT_FINISH_CYCLE: readonly VaultFinish[] = [
  { style: 'base', subFinish: 'plain', price: '$25' },
  { style: 'holo', subFinish: 'plain', price: '$25' },
  { style: 'cracked-ice', subFinish: 'plain', price: '$30' },
  { style: 'star', subFinish: 'plain', price: '$40' },
  { style: 'sparkle', subFinish: 'plain', price: '$25' },
  { style: 'base', subFinish: 'silver', price: '$25' },
  { style: 'base', subFinish: 'gold', price: '$25' },
];

/** The finish the slab at `index` of the deck is dealt. */
export const vaultFinishAt = (index: number): VaultFinish =>
  VAULT_FINISH_CYCLE[((index % VAULT_FINISH_CYCLE.length) + VAULT_FINISH_CYCLE.length) % VAULT_FINISH_CYCLE.length];

/** A slab as authored: everything but the finish, which the plan above deals out. */
type SlabSource = Omit<SlabCard, 'style' | 'subFinish' | 'price'>;

/** One entry per slab: real art panels extracted from cards.zip. */
const slabSource: SlabSource[] = [
  {
    "id": "001",
    "art": "/cards/Gpo4KaoWUAAhtXw.jpg",
    "title": "APE REUNION #100",
    "collection": "Bored Ape Yacht Club",
    "type": "batch",
    "grade": "10",
    "serial": "1/500",
    "handle": "@nemoshop",
    "color": "#1E5A8A",
    "color2": "#123A5A",
    "year": "2023",
    "frame": "light",
    "back": "rainbow"
  },
  {
    "id": "002",
    "art": "/cards/Gfq0PT6W8AEZ1qU.jpg",
    "title": "AZUKI #237",
    "collection": "Azuki",
    "type": "1/1",
    "grade": "10",
    "serial": "212/1000",
    "handle": "@nemo.eth",
    "color": "#7A1F2B",
    "color2": "#4E131C",
    "year": "2024",
    "frame": "dark",
    "back": "veefriends"
  },
  {
    "id": "003",
    "art": "/cards/IMG_20261007_124052.jpg",
    "title": "DOODLES #374",
    "collection": "Doodles",
    "type": "1/1",
    "grade": "9.5",
    "serial": "423/500",
    "handle": "@vaultkeeper",
    "color": "#0E0E10",
    "color2": "#1C1C22",
    "year": "2023",
    "frame": "dark",
    "back": "crocky"
  },
  {
    "id": "004",
    "art": "/cards/Gpo4KaxWAAAPcEH.jpg",
    "title": "CLONE X #511",
    "collection": "CloneX",
    "type": "batch",
    "grade": "9",
    "serial": "634/1000",
    "handle": "@ape2087",
    "color": "#2E1A47",
    "color2": "#1A0F2B",
    "year": "2024",
    "frame": "dark",
    "back": "rainbow"
  },
  {
    "id": "005",
    "art": "/cards/card_26.jpg",
    "title": "PUDGY PENGUIN #648",
    "collection": "Pudgy Penguins",
    "type": "1/1",
    "grade": "10",
    "serial": "845/500",
    "handle": "@zenft",
    "color": "#8A4B12",
    "color2": "#5A2F0B",
    "year": "2023",
    "frame": "dark",
    "back": "veefriends"
  },
  {
    "id": "006",
    "art": "/cards/IMG_20261007_124537.jpg",
    "title": "MOONBIRD #785",
    "collection": "Moonbirds",
    "type": "1/1",
    "grade": "10",
    "serial": "156/1000",
    "handle": "@chimpermaxi",
    "color": "#134E3A",
    "color2": "#0B3326",
    "year": "2024",
    "frame": "light",
    "back": "crocky"
  },
  {
    "id": "007",
    "art": "/cards/card_18.jpg",
    "title": "CHIMPERS #922",
    "collection": "Chimpers",
    "type": "batch",
    "grade": "10",
    "serial": "367/500",
    "handle": "@0xgraded",
    "color": "#B03060",
    "color2": "#6E1C3B",
    "year": "2023",
    "frame": "dark",
    "back": "rainbow"
  },
  {
    "id": "008",
    "art": "/cards/card_22.jpg",
    "title": "MILADY #1059",
    "collection": "Milady Maker",
    "type": "1/1",
    "grade": "9.5",
    "serial": "578/1000",
    "handle": "@slabgoblin",
    "color": "#4A4A52",
    "color2": "#2A2A30",
    "year": "2024",
    "frame": "dark",
    "back": "veefriends"
  },
  {
    "id": "009",
    "art": "/cards/GgYa2zVXUAMyfBl.jpg",
    "title": "KANPAI PANDA #1196",
    "collection": "Kanpai Pandas",
    "type": "1/1",
    "grade": "9",
    "serial": "789/500",
    "handle": "@nemoshop",
    "color": "#1E5A8A",
    "color2": "#123A5A",
    "year": "2023",
    "frame": "dark",
    "back": "crocky"
  },
  {
    "id": "010",
    "art": "/cards/IMG_20261007_124006.jpg",
    "title": "DEGODS #1333",
    "collection": "DeGods",
    "type": "batch",
    "grade": "10",
    "serial": "100/1000",
    "handle": "@nemo.eth",
    "color": "#7A1F2B",
    "color2": "#4E131C",
    "year": "2024",
    "frame": "dark",
    "back": "rainbow"
  },
  {
    "id": "011",
    "art": "/cards/card_20.jpg",
    "title": "CAPTAINZ #1470",
    "collection": "Memeland",
    "type": "1/1",
    "grade": "10",
    "serial": "311/500",
    "handle": "@vaultkeeper",
    "color": "#0E0E10",
    "color2": "#1C1C22",
    "year": "2023",
    "frame": "light",
    "back": "veefriends"
  },
  {
    "id": "012",
    "art": "/cards/card_31.jpg",
    "title": "CRYPTOPUNK #1607",
    "collection": "CryptoPunks",
    "type": "1/1",
    "grade": "10",
    "serial": "522/1000",
    "handle": "@ape2087",
    "color": "#2E1A47",
    "color2": "#1A0F2B",
    "year": "2024",
    "frame": "dark",
    "back": "crocky"
  },
  {
    "id": "013",
    "art": "/cards/IMG_20261007_124116.jpg",
    "title": "VEEFRIEND #1744",
    "collection": "VeeFriends",
    "type": "batch",
    "grade": "9.5",
    "serial": "733/500",
    "handle": "@zenft",
    "color": "#8A4B12",
    "color2": "#5A2F0B",
    "year": "2023",
    "frame": "dark",
    "back": "rainbow"
  },
  {
    "id": "014",
    "art": "/cards/card_24.jpg",
    "title": "GHOST LAB #1881",
    "collection": "Ghost Lab",
    "type": "1/1",
    "grade": "9",
    "serial": "44/1000",
    "handle": "@chimpermaxi",
    "color": "#134E3A",
    "color2": "#0B3326",
    "year": "2024",
    "frame": "dark",
    "back": "veefriends"
  },
  {
    "id": "015",
    "art": "/cards/card_14.jpg",
    "title": "APE REUNION #2018",
    "collection": "Bored Ape Yacht Club",
    "type": "1/1",
    "grade": "10",
    "serial": "255/500",
    "handle": "@0xgraded",
    "color": "#B03060",
    "color2": "#6E1C3B",
    "year": "2023",
    "frame": "dark",
    "back": "crocky"
  },
  {
    "id": "016",
    "art": "/cards/card_21.jpg",
    "title": "AZUKI #2155",
    "collection": "Azuki",
    "type": "batch",
    "grade": "10",
    "serial": "466/1000",
    "handle": "@slabgoblin",
    "color": "#4A4A52",
    "color2": "#2A2A30",
    "year": "2024",
    "frame": "light",
    "back": "rainbow"
  },
  {
    "id": "017",
    "art": "/cards/card_25.jpg",
    "title": "DOODLES #2292",
    "collection": "Doodles",
    "type": "1/1",
    "grade": "10",
    "serial": "677/500",
    "handle": "@nemoshop",
    "color": "#1E5A8A",
    "color2": "#123A5A",
    "year": "2023",
    "frame": "dark",
    "back": "veefriends"
  },
  {
    "id": "018",
    "art": "/cards/Go6luCPWEAA4F2A.jpg",
    "title": "CLONE X #2429",
    "collection": "CloneX",
    "type": "1/1",
    "grade": "9.5",
    "serial": "888/1000",
    "handle": "@nemo.eth",
    "color": "#7A1F2B",
    "color2": "#4E131C",
    "year": "2024",
    "frame": "dark",
    "back": "crocky"
  },
  {
    "id": "019",
    "art": "/cards/card_33.jpg",
    "title": "PUDGY PENGUIN #2566",
    "collection": "Pudgy Penguins",
    "type": "batch",
    "grade": "9",
    "serial": "199/500",
    "handle": "@vaultkeeper",
    "color": "#0E0E10",
    "color2": "#1C1C22",
    "year": "2023",
    "frame": "dark",
    "back": "rainbow"
  },
  {
    "id": "020",
    "art": "/cards/IMG_20261007_124201.jpg",
    "title": "MOONBIRD #2703",
    "collection": "Moonbirds",
    "type": "1/1",
    "grade": "10",
    "serial": "410/1000",
    "handle": "@ape2087",
    "color": "#2E1A47",
    "color2": "#1A0F2B",
    "year": "2024",
    "frame": "dark",
    "back": "veefriends"
  },
  {
    "id": "021",
    "art": "/cards/Gpo4KagWkAEXZg7.jpg",
    "title": "CHIMPERS #2840",
    "collection": "Chimpers",
    "type": "1/1",
    "grade": "10",
    "serial": "621/500",
    "handle": "@zenft",
    "color": "#8A4B12",
    "color2": "#5A2F0B",
    "year": "2023",
    "frame": "light",
    "back": "crocky"
  },
  {
    "id": "022",
    "art": "/cards/IMG_20261007_124557.jpg",
    "title": "MILADY #2977",
    "collection": "Milady Maker",
    "type": "batch",
    "grade": "10",
    "serial": "832/1000",
    "handle": "@chimpermaxi",
    "color": "#134E3A",
    "color2": "#0B3326",
    "year": "2024",
    "frame": "dark",
    "back": "rainbow"
  },
  {
    "id": "023",
    "art": "/cards/card_16.jpg",
    "title": "KANPAI PANDA #3114",
    "collection": "Kanpai Pandas",
    "type": "1/1",
    "grade": "9.5",
    "serial": "143/500",
    "handle": "@0xgraded",
    "color": "#B03060",
    "color2": "#6E1C3B",
    "year": "2023",
    "frame": "dark",
    "back": "veefriends"
  },
  {
    "id": "024",
    "art": "/cards/card_05.jpg",
    "title": "DEGODS #3251",
    "collection": "DeGods",
    "type": "1/1",
    "grade": "9",
    "serial": "354/1000",
    "handle": "@slabgoblin",
    "color": "#4A4A52",
    "color2": "#2A2A30",
    "year": "2024",
    "frame": "dark",
    "back": "crocky"
  },
  {
    "id": "025",
    "art": "/cards/IMG_20261007_124025.jpg",
    "title": "CAPTAINZ #3388",
    "collection": "Memeland",
    "type": "batch",
    "grade": "10",
    "serial": "565/500",
    "handle": "@nemoshop",
    "color": "#1E5A8A",
    "color2": "#123A5A",
    "year": "2023",
    "frame": "dark",
    "back": "rainbow"
  },
  {
    "id": "026",
    "art": "/cards/card_06.jpg",
    "title": "CRYPTOPUNK #3525",
    "collection": "CryptoPunks",
    "type": "1/1",
    "grade": "10",
    "serial": "776/1000",
    "handle": "@nemo.eth",
    "color": "#7A1F2B",
    "color2": "#4E131C",
    "year": "2024",
    "frame": "light",
    "back": "veefriends"
  },
  {
    "id": "027",
    "art": "/cards/IMG_20261007_130410.jpg",
    "title": "VEEFRIEND #3662",
    "collection": "VeeFriends",
    "type": "1/1",
    "grade": "10",
    "serial": "87/500",
    "handle": "@vaultkeeper",
    "color": "#0E0E10",
    "color2": "#1C1C22",
    "year": "2023",
    "frame": "dark",
    "back": "crocky"
  },
  {
    "id": "028",
    "art": "/cards/IMG_20261007_130431.jpg",
    "title": "GHOST LAB #3799",
    "collection": "Ghost Lab",
    "type": "batch",
    "grade": "9.5",
    "serial": "298/1000",
    "handle": "@ape2087",
    "color": "#2E1A47",
    "color2": "#1A0F2B",
    "year": "2024",
    "frame": "dark",
    "back": "rainbow"
  },
  {
    "id": "029",
    "art": "/cards/GiEdRNdWgAAOrVO.jpg",
    "title": "APE REUNION #3936",
    "collection": "Bored Ape Yacht Club",
    "type": "1/1",
    "grade": "9",
    "serial": "509/500",
    "handle": "@zenft",
    "color": "#8A4B12",
    "color2": "#5A2F0B",
    "year": "2023",
    "frame": "dark",
    "back": "veefriends"
  },
  {
    "id": "030",
    "art": "/cards/Gpo4KaiWYAA7sLK.jpg",
    "title": "AZUKI #4073",
    "collection": "Azuki",
    "type": "1/1",
    "grade": "10",
    "serial": "720/1000",
    "handle": "@chimpermaxi",
    "color": "#134E3A",
    "color2": "#0B3326",
    "year": "2024",
    "frame": "dark",
    "back": "crocky"
  },
  {
    "id": "031",
    "art": "/cards/card_07.jpg",
    "title": "DOODLES #4210",
    "collection": "Doodles",
    "type": "batch",
    "grade": "10",
    "serial": "31/500",
    "handle": "@0xgraded",
    "color": "#B03060",
    "color2": "#6E1C3B",
    "year": "2023",
    "frame": "light",
    "back": "rainbow"
  },
  {
    "id": "032",
    "art": "/cards/card_15.jpg",
    "title": "CLONE X #4347",
    "collection": "CloneX",
    "type": "1/1",
    "grade": "10",
    "serial": "242/1000",
    "handle": "@slabgoblin",
    "color": "#4A4A52",
    "color2": "#2A2A30",
    "year": "2024",
    "frame": "dark",
    "back": "veefriends"
  },
  {
    "id": "033",
    "art": "/cards/IMG_20261007_124410.jpg",
    "title": "PUDGY PENGUIN #4484",
    "collection": "Pudgy Penguins",
    "type": "1/1",
    "grade": "9.5",
    "serial": "453/500",
    "handle": "@nemoshop",
    "color": "#1E5A8A",
    "color2": "#123A5A",
    "year": "2023",
    "frame": "dark",
    "back": "crocky"
  },
  {
    "id": "034",
    "art": "/cards/card_17.jpg",
    "title": "MOONBIRD #4621",
    "collection": "Moonbirds",
    "type": "batch",
    "grade": "9",
    "serial": "664/1000",
    "handle": "@nemo.eth",
    "color": "#7A1F2B",
    "color2": "#4E131C",
    "year": "2024",
    "frame": "dark",
    "back": "rainbow"
  },
  {
    "id": "035",
    "art": "/cards/IMG_20261007_124614.jpg",
    "title": "CHIMPERS #4758",
    "collection": "Chimpers",
    "type": "1/1",
    "grade": "10",
    "serial": "875/500",
    "handle": "@vaultkeeper",
    "color": "#0E0E10",
    "color2": "#1C1C22",
    "year": "2023",
    "frame": "dark",
    "back": "veefriends"
  },
  {
    "id": "036",
    "art": "/cards/card_02.jpg",
    "title": "MILADY #4895",
    "collection": "Milady Maker",
    "type": "1/1",
    "grade": "10",
    "serial": "186/1000",
    "handle": "@ape2087",
    "color": "#2E1A47",
    "color2": "#1A0F2B",
    "year": "2024",
    "frame": "light",
    "back": "crocky"
  },
  {
    "id": "037",
    "art": "/cards/Gjw0CRRXoAMjU8i.jpg",
    "title": "KANPAI PANDA #5032",
    "collection": "Kanpai Pandas",
    "type": "batch",
    "grade": "10",
    "serial": "397/500",
    "handle": "@zenft",
    "color": "#8A4B12",
    "color2": "#5A2F0B",
    "year": "2023",
    "frame": "dark",
    "back": "rainbow"
  },
  {
    "id": "038",
    "art": "/cards/card_29.jpg",
    "title": "DEGODS #5169",
    "collection": "DeGods",
    "type": "1/1",
    "grade": "9.5",
    "serial": "608/1000",
    "handle": "@chimpermaxi",
    "color": "#134E3A",
    "color2": "#0B3326",
    "year": "2024",
    "frame": "dark",
    "back": "veefriends"
  },
  {
    "id": "039",
    "art": "/cards/IMG_20261007_124431.jpg",
    "title": "CAPTAINZ #5306",
    "collection": "Memeland",
    "type": "1/1",
    "grade": "9",
    "serial": "819/500",
    "handle": "@0xgraded",
    "color": "#B03060",
    "color2": "#6E1C3B",
    "year": "2023",
    "frame": "dark",
    "back": "crocky"
  },
  {
    "id": "040",
    "art": "/cards/card_30.jpg",
    "title": "CRYPTOPUNK #5443",
    "collection": "CryptoPunks",
    "type": "batch",
    "grade": "10",
    "serial": "130/1000",
    "handle": "@slabgoblin",
    "color": "#4A4A52",
    "color2": "#2A2A30",
    "year": "2024",
    "frame": "dark",
    "back": "rainbow"
  },
  {
    "id": "041",
    "art": "/cards/IMG_20261007_124139.jpg",
    "title": "VEEFRIEND #5580",
    "collection": "VeeFriends",
    "type": "1/1",
    "grade": "10",
    "serial": "341/500",
    "handle": "@nemoshop",
    "color": "#1E5A8A",
    "color2": "#123A5A",
    "year": "2023",
    "frame": "light",
    "back": "veefriends"
  },
  {
    "id": "042",
    "art": "/cards/IMG_20261007_124636.jpg",
    "title": "GHOST LAB #5717",
    "collection": "Ghost Lab",
    "type": "1/1",
    "grade": "10",
    "serial": "552/1000",
    "handle": "@nemo.eth",
    "color": "#7A1F2B",
    "color2": "#4E131C",
    "year": "2024",
    "frame": "dark",
    "back": "crocky"
  }
];

/** The vault's deck: the authored slabs, each dealt its finish from VAULT_FINISH_CYCLE. */
export const slabCards: SlabCard[] = slabSource.map((card, index) => ({ ...card, ...vaultFinishAt(index) }));

export const backStyles = ['rainbow', 'veefriends', 'crocky'] as const;
export type BackStyle = (typeof backStyles)[number];

/**
 * Wrap an externally loaded NFT (Alchemy fetch or a local upload) as a slab so
 * the Forge can render it through the same layered model.
 */
export function cardFromNft(
  nft: { image: string | null; name: string; collection: string; tokenId: string; contract: string },
  style: FinishName
): SlabCard {
  const base = slabCards[0];
  const image = nft.image;
  return {
    ...base,
    id: `nft-${nft.tokenId}`,
    art: image ?? base.art,
    title: `${(nft.name || 'Unknown').toUpperCase()}`,
    collection: nft.collection || 'Custom',
    style,
    subFinish: 'plain',
    grade: '10',
    serial: `${nft.tokenId}/—`,
    handle: nft.contract ? `${nft.contract.slice(0, 6)}…${nft.contract.slice(-4)}` : '@owner',
  };
}

/** The slab the Forge opens with. */
const REFERENCE_SOURCE = slabCards.find((card) => card.art === '/cards/Gjw0CRRXoAMjU8i.jpg') ?? slabCards[0];

/** The supplied reference image is the default Forge subject, not the first gallery card. */
export const DEFAULT_SLAB: SlabCard = {
  ...REFERENCE_SOURCE,
  id: 'reference',
  title: 'GHOST LAB #7389',
  collection: 'Ghost Lab',
  style: 'base',
  subFinish: 'plain',
  type: 'batch',
  grade: '10',
  serial: '7389/8900',
  handle: '@jeremyRysnyder',
  color: '#352334',
  color2: '#352334',
};
