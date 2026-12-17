import type { Metadata } from "next";
import { NotFoundView } from "@/components/notfound/NotFoundView";

export const metadata: Metadata = {
  title: "Not found: Nemo's Card Shop",
  robots: { index: false, follow: false },
};

/**
 * 404 for the whole site (Next renders this, with a real 404 status, for every unmatched path and every `notFound()`).
 * It lives inside the root layout, so the grain, cursor, sound toggle and smooth scroll behave exactly as they do on
 * every other page; the hero scene and the home preloader belong to "/" only and are not involved here.
 * The page itself is a client component: the countdown and the cursor ring need the browser.
 */
export default function NotFound() {
  return <NotFoundView />;
}
