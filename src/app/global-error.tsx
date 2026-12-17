"use client";

/**
 * Last-resort boundary: catches failures in the ROOT layout itself (where `error.tsx` cannot help
 * because it renders inside that layout). It must ship its own <html>/<body> and cannot use the
 * app's fonts or Tailwind theme variables, so the styling is inline and self-contained.
 */
export default function GlobalError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <html lang="en">
      <body
        style={{
          margin: 0,
          minHeight: "100vh",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          background: "#080808",
          color: "#F5F3EF",
          fontFamily: "ui-sans-serif, system-ui, -apple-system, Segoe UI, Roboto, sans-serif",
          padding: "24px",
        }}
      >
        <div style={{ maxWidth: 520, border: "1px solid #2A2A2A", background: "#0F0F0F", padding: 40 }}>
          <p style={{ margin: 0, fontFamily: "ui-monospace, monospace", fontSize: 10, letterSpacing: "0.18em", textTransform: "uppercase", color: "#FF4D00" }}>
            Offline
          </p>
          <h1 style={{ margin: "16px 0 12px", fontSize: 28, lineHeight: 1.05, textTransform: "uppercase", letterSpacing: "-0.02em" }}>
            The shop couldn&apos;t load
          </h1>
          <p style={{ margin: 0, fontSize: 14, lineHeight: 1.7, color: "rgba(245,243,239,0.6)" }}>
            Something failed before the page could render. Reload, and if it persists write to{" "}
            <a href="mailto:support@nemoscardshop.us" style={{ color: "#FF4D00" }}>support@nemoscardshop.us</a>.
          </p>
          {error.digest ? (
            <p style={{ marginTop: 16, fontFamily: "ui-monospace, monospace", fontSize: 10, letterSpacing: "0.16em", textTransform: "uppercase", color: "rgba(245,243,239,0.35)" }}>
              Reference {error.digest}
            </p>
          ) : null}
          <button
            type="button"
            onClick={reset}
            style={{
              marginTop: 28,
              padding: "12px 20px",
              background: "#FF4D00",
              color: "#080808",
              border: "none",
              fontFamily: "ui-monospace, monospace",
              fontSize: 11,
              letterSpacing: "0.18em",
              textTransform: "uppercase",
              cursor: "pointer",
            }}
          >
            Reload
          </button>
        </div>
      </body>
    </html>
  );
}
