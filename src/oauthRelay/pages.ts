export type PageOutcome = "connected" | "cancelled" | "error" | "expired" | "invalid";
export type Lang = "en" | "fr";

export const SECURITY_HEADERS: Readonly<Record<string, string>> = Object.freeze({
  "content-security-policy":
    "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  "cache-control": "no-store",
  "referrer-policy": "no-referrer",
  "x-frame-options": "DENY",
  "x-content-type-options": "nosniff",
});

interface PageCopy {
  title: string;
  paragraph: string;
}

const OUTCOMES: readonly PageOutcome[] = ["connected", "cancelled", "error", "expired", "invalid"];
const LANGS: readonly Lang[] = ["en", "fr"];
const REFRESH_OUTCOMES: ReadonlySet<PageOutcome> = new Set(["connected", "cancelled", "error"]);

const BUTTON_LABEL: Record<Lang, string> = { en: "Back to Slack", fr: "Retour à Slack" };

const COPY: Record<Lang, Record<PageOutcome, PageCopy>> = {
  en: {
    connected: {
      title: "Connected",
      paragraph: "You can go back to Slack. Clack is finishing the connection.",
    },
    cancelled: {
      title: "Connection cancelled",
      paragraph: "Nothing was connected. Go back to Slack to try again.",
    },
    error: {
      title: "Connection failed",
      paragraph: "The provider returned an error. Go back to Slack to try again.",
    },
    expired: {
      title: "Link expired",
      paragraph: "This link has expired or was already used. Start again from Slack.",
    },
    invalid: {
      title: "Invalid link",
      paragraph: "This link is not valid. Start again from Slack.",
    },
  },
  fr: {
    connected: {
      title: "Connexion réussie",
      paragraph: "Vous pouvez retourner dans Slack. Clack termine la connexion.",
    },
    cancelled: {
      title: "Connexion annulée",
      paragraph: "Aucun compte n'a été connecté. Retournez dans Slack pour réessayer.",
    },
    error: {
      title: "Échec de la connexion",
      paragraph: "Le fournisseur a renvoyé une erreur. Retournez dans Slack pour réessayer.",
    },
    expired: {
      title: "Lien expiré",
      paragraph: "Ce lien a expiré ou a déjà été utilisé. Recommencez depuis Slack.",
    },
    invalid: {
      title: "Lien invalide",
      paragraph: "Ce lien n'est pas valide. Recommencez depuis Slack.",
    },
  },
};

const STYLE = [
  "body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;",
  "font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;background:#f8f8f8;color:#1d1c1d}",
  "main{max-width:28rem;padding:2rem;text-align:center}",
  "h1{font-size:1.5rem;margin:0 0 .75rem}",
  "p{margin:0 0 1.5rem;line-height:1.5}",
  "a{display:inline-block;padding:.6rem 1.2rem;border-radius:.4rem;background:#4a154b;color:#fff;text-decoration:none;font-weight:600}",
].join("");

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export function pickLang(acceptLanguage: string | undefined): Lang {
  if (acceptLanguage === undefined) return "en";
  for (const part of acceptLanguage.split(",")) {
    const primary = part.split(";")[0]?.trim().split("-")[0]?.toLowerCase();
    if (primary === "fr") return "fr";
    if (primary === "en") return "en";
  }
  return "en";
}

export function createPages({
  teamId,
  appId,
}: {
  teamId: string;
  appId: string;
}): (outcome: PageOutcome, lang: Lang) => string {
  const team = encodeURIComponent(teamId);
  const app = encodeURIComponent(appId);
  const fallbackHref = escapeHtml(`https://slack.com/app_redirect?app=${app}&team=${team}`);
  const deepLink = escapeHtml(`slack://app?team=${team}&id=${app}&tab=home`);

  const render = (outcome: PageOutcome, lang: Lang): string => {
    const copy = COPY[lang][outcome];
    const refresh = REFRESH_OUTCOMES.has(outcome)
      ? `<meta http-equiv="refresh" content="0;url=${deepLink}">`
      : "";
    return [
      "<!doctype html>",
      `<html lang="${lang}">`,
      "<head>",
      '<meta charset="utf-8">',
      '<meta name="viewport" content="width=device-width, initial-scale=1">',
      refresh,
      `<title>${escapeHtml(copy.title)}</title>`,
      `<style>${STYLE}</style>`,
      "</head>",
      "<body>",
      "<main>",
      `<h1>${escapeHtml(copy.title)}</h1>`,
      `<p>${escapeHtml(copy.paragraph)}</p>`,
      `<a href="${fallbackHref}">${escapeHtml(BUTTON_LABEL[lang])}</a>`,
      "</main>",
      "</body>",
      "</html>",
    ]
      .filter((line) => line !== "")
      .join("\n");
  };

  const cache = new Map<string, string>();
  for (const lang of LANGS) {
    for (const outcome of OUTCOMES) cache.set(`${lang}:${outcome}`, render(outcome, lang));
  }
  return (outcome, lang) => cache.get(`${lang}:${outcome}`) ?? render(outcome, lang);
}
