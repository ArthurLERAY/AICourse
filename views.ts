// All HTML lives here. Every UI string comes from `fr`, every interpolated value goes through esc().
import type { Credential, Identity } from "./auth.ts";
import { NAMES } from "./names.ts";

const fr = {
  brand: "Formation IA",
  nav: { live: "En direct", cast: "Participants" },
  logout: "Se déconnecter",
  login: {
    title: "Connexion",
    lead: "Entre l'identifiant et le mot de passe que t'a donnés le formateur.",
    username: "Identifiant",
    password: "Mot de passe",
    submit: "Se connecter",
    failed: "Identifiant ou mot de passe incorrect.",
  },
  consent: {
    eyebrow: "Autorisation",
    title: "Brancher Claude ?",
    body: "demande à utiliser les outils de la formation avec ton compte.",
    approve: "Autoriser",
    deny: "Refuser",
  },
  invalid: {
    title: "Demande invalide",
    body: "Cette demande est invalide ou a expiré. Relance l'ajout du connecteur depuis Claude.",
  },
  live: {
    eyebrow: "Formateur",
    title: "En direct",
    lead: "Chaque appel du connecteur apparaît ici au moment où Claude le fait.",
    empty: "En attente du premier appel…",
  },
  cast: {
    eyebrow: "Formateur",
    title: "Participants",
    lead: "Chacun choisit un personnage et se connecte avec son mot de passe.",
    address: "Adresse du connecteur",
    count: "Comptes à créer",
    create: "Créer",
    empty: "Aucun compte pour l'instant. Crée les premiers ci-dessus.",
    remove: "Supprimer",
    confirmRemove: "Supprimer ce compte ?",
  },
  home: {
    eyebrow: "Participant",
    hello: "Bienvenue,",
    lead: "Trois étapes pour brancher Claude aux outils de la formation.",
    steps: [
      ["Ouvre les connecteurs", "Dans Claude : Personnaliser, puis Connecteurs, puis Ajouter un connecteur personnalisé."],
      ["Colle l'adresse", "Elle est juste en dessous, avec un bouton pour la copier."],
      ["Connecte-toi et autorise", "Une page s'ouvre. Entre ton identifiant et ton mot de passe, puis clique sur Autoriser."],
    ],
  },
  copy: "Copier",
  copied: "Copié",
  notices: {
    created: "Comptes créés.",
    partial: "Certains comptes n'ont pas pu être créés. Réessaie.",
    not_enough_names: "Il ne reste pas assez de noms disponibles.",
    deleted: "Compte supprimé.",
    delete_failed: "Ce compte n'a pas pu être supprimé.",
    invalid_count: `Le nombre doit être compris entre 1 et ${NAMES.length}.`,
  },
} as const;

export type Notice = keyof typeof fr.notices;
export const isNotice = (key: string): key is Notice => Object.hasOwn(fr.notices, key);

const esc = (s: string): string => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

type Section = keyof typeof fr.nav;
const PATHS: Record<Section, string> = { live: "/", cast: "/participants" };

function layout(title: string, who: Identity | null, current: Section | null, body: string): string {
  const nav =
    who?.role === "trainer"
      ? `<nav aria-label="Navigation">${(Object.keys(PATHS) as Section[])
          .map((s) => `<a href="${PATHS[s]}"${s === current ? ' aria-current="page"' : ""}>${fr.nav[s]}</a>`)
          .join("")}</nav>`
      : "";
  const me =
    who === null
      ? ""
      : `<div class="me"><span>${esc(who.username)}</span><form method="post" action="/logout"><button class="quiet small">${fr.logout}</button></form></div>`;
  return `<!doctype html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)} · ${fr.brand}</title><link rel="stylesheet" href="/app.css"></head><body>
<header class="top"><a class="brand" href="/">${fr.brand}</a>${nav}${me}</header>
<main${who === null ? ' class="narrow"' : ""}>${body}</main></body></html>`;
}

const addressBox = (mcpUrl: string): string =>
  `<div class="address"><span>${fr.cast.address}</span><code id="mcp-url">${esc(mcpUrl)}</code>
<button type="button" class="quiet small" id="copy">${fr.copy}</button></div>
<script>
document.getElementById("copy").addEventListener("click", async (e) => {
  await navigator.clipboard.writeText(document.getElementById("mcp-url").textContent);
  e.currentTarget.textContent = ${JSON.stringify(fr.copied)};
});
</script>`;

export const loginPage = (next: string, failed: boolean): string =>
  layout(
    fr.login.title,
    null,
    null,
    `<p class="eyebrow">${fr.brand}</p><h1>${fr.login.title}</h1><p class="lead">${fr.login.lead}</p>
<form class="card" method="post" action="/login"><input type="hidden" name="next" value="${esc(next)}">
${failed ? `<p class="notice" role="alert">${fr.login.failed}</p>` : ""}
<p class="field"><label>${fr.login.username}<input name="username" autocomplete="username" autocapitalize="none" spellcheck="false" required autofocus></label></p>
<p class="field"><label>${fr.login.password}<input name="password" type="password" autocomplete="current-password" required></label></p>
<button class="wide">${fr.login.submit}</button></form>`,
  );

export const consentPage = (authorizationId: string, client: string): string =>
  layout(
    fr.consent.title,
    null,
    null,
    `<p class="eyebrow">${fr.consent.eyebrow}</p><h1>${fr.consent.title}</h1>
<form class="card" method="post" action="/oauth/consent"><input type="hidden" name="authorization_id" value="${esc(authorizationId)}">
<p><strong>${esc(client)}</strong> ${fr.consent.body}</p>
<div class="actions"><button name="decision" value="approve">${fr.consent.approve}</button>
<button class="quiet" name="decision" value="deny">${fr.consent.deny}</button></div></form>`,
  );

export const invalidPage = (): string =>
  layout(fr.invalid.title, null, null, `<h1>${fr.invalid.title}</h1><p class="lead">${fr.invalid.body}</p>`);

export const livePage = (who: Identity): string =>
  layout(
    fr.live.title,
    who,
    "live",
    `<p class="eyebrow">${fr.live.eyebrow}</p><h1><span class="live-dot" aria-hidden="true"></span>${fr.live.title}</h1>
<p class="lead">${fr.live.lead}</p>
<p class="empty" id="empty">${fr.live.empty}</p><ol class="feed" id="feed" aria-live="polite"></ol>
<script>
const feed = document.getElementById("feed"), empty = document.getElementById("empty");
const el = (tag, cls, text) => { const n = document.createElement(tag); n.className = cls; n.textContent = text; return n; };
new EventSource("/events").onmessage = (m) => {
  const e = JSON.parse(m.data), li = document.createElement("li"), what = el("span", "what", " " + JSON.stringify(e.args));
  what.prepend(el("b", "", e.tool));
  li.append(el("time", "", new Date(e.at).toLocaleTimeString("fr-FR")), el("span", "who", e.who), what);
  feed.prepend(li);
  empty.hidden = true;
};
</script>`,
  );

export const castPage = (who: Identity, participants: Credential[], notice: Notice | null, mcpUrl: string): string =>
  layout(
    fr.cast.title,
    who,
    "cast",
    `<div class="head"><div><p class="eyebrow">${fr.cast.eyebrow}</p><h1>${fr.cast.title} <em>${participants.length}</em></h1>
<p class="lead">${fr.cast.lead}</p></div>
<form class="inline" method="post" action="/participants"><label>${fr.cast.count}
<input name="count" type="number" min="1" max="${NAMES.length}" value="5" required></label><button>${fr.cast.create}</button></form></div>
${notice === null ? "" : `<p class="notice" role="status">${fr.notices[notice]}</p>`}
${addressBox(mcpUrl)}
${
  participants.length === 0
    ? `<p class="empty">${fr.cast.empty}</p>`
    : `<ul class="cast">${participants
        .map((p, i) => `<li style="--i:${i}"><span class="name">${esc(p.username)}</span><span class="pass">${esc(p.password)}</span>
<form method="post" action="/participants/delete" data-confirm="${fr.cast.confirmRemove} ${esc(p.username)}"><input type="hidden" name="username" value="${esc(p.username)}">
<button class="quiet small" aria-label="${fr.cast.remove} ${esc(p.username)}">${fr.cast.remove}</button></form></li>`)
        .join("")}</ul>
<script>
for (const f of document.querySelectorAll("form[data-confirm]")) f.addEventListener("submit", (e) => { if (!confirm(f.dataset.confirm)) e.preventDefault(); });
</script>`
}`,
  );

export const homePage = (who: Identity, mcpUrl: string): string =>
  layout(
    fr.home.hello,
    who,
    null,
    `<p class="eyebrow">${fr.home.eyebrow}</p><h1>${fr.home.hello} <em>${esc(who.username)}</em></h1>
<p class="lead">${fr.home.lead}</p>
<ol class="steps">${fr.home.steps
      .map(([title, text]) => `<li><div><strong>${title}</strong><p>${text}</p></div></li>`)
      .join("")}</ol>
${addressBox(mcpUrl)}`,
  );
