# Getting Started

> Part of the [Ythril User Guide](../userguide.md).

## Getting Started

## Logging in

Open your instance URL in a browser (e.g. `http://localhost:3200`). Enter your access token — the one you received during setup — and click **Sign in**.

If your organisation uses single sign-on (SSO), you will be redirected to your identity provider automatically. After authenticating there you land back in Ythril already logged in.

To sign in with a token when SSO is active, go to `/login?local`.

**First run:** on a brand-new instance the login page shows a **Run first-time setup** link (`/setup`) that walks you through creating the admin account and your first access token.

Clicking **Sign out** in the topbar clears the session. (In embedded mode — see below — the topbar and its Sign out button are hidden.)

---

## Navigation

The left sidebar is the main navigation. It is divided into two sections:

### Workspace

- **Brain** — store, browse, and search everything you know. Graph and Files are *tabs inside Brain*, not separate pages — there are no `/graph` or `/files` routes (those URLs just redirect to Brain).
- **Schema Library** — reusable data definitions shared across spaces
- **Conflicts** — appears only when file conflicts are waiting to be resolved, with a red count badge showing how many.

### Admin (admin tokens only)

- **Settings** → Tokens, Spaces, Metrics, Networks, Preferences, Logs, Database, Webhooks,
  Media Processing, Embedding, Help, About

  > **Five of these were named by an older label and two were missing.** Storage is now **Metrics**,
  > Audit Log is **Logs**, Data is **Database**, Models is **Media Processing** — and **Webhooks** and
  > **Embedding** were absent from the list entirely. **Duplicates** was listed and is not a sidebar
  > entry: it is a tab inside the Brain, and the old settings URL redirects there. The body text on
  > [Storage, data and audit](05-storage-data-and-audit.md) already used the current names, so this
  > list was the only page still on the old ones.

Most pages carry a small **Help** link in their top-right corner. It opens the guide at the *section*
that documents that page — not the top of it. Pages with no section yet show no link, so an empty-handed
control never pretends to be an answer.

**Settings → Help** is this documentation, readable *inside* the instance. Every guide that ships with
Ythril — this user guide, the integration guide, the use-case examples, **the decisions log**, workstation
mode, network types, the sync protocol, **the UI primitives reference**, dependencies and licences, and
the dev guide — is bundled with the application and rendered in place. It needs no internet connection, which is the point: the installs that most need the
documentation are often the ones with no route to the outside. Each guide has its own link
(`/settings/help?doc=userguide`), so a page can point at the guide that explains it.

**Leaving a page with unsaved changes asks first.** If you have typed into a form and not yet saved it (a new memory, a change to a record,
a network's sync schedule, a space's settings), clicking another page in the sidebar, going Back, switching the Brain's tab or space,
reloading or closing the browser tab asks before discarding it. So does everything that leaves the details of a file you are editing: another
file, the preview, **Extract** and the close button. Choose **Keep editing** to go back to the form.

There is no global space selector in the sidebar. Space switching happens per page — the Brain page shows a row of space chips **above the tab strip**, and every tab inside it, the Graph included, follows that choice. Everything you see is scoped to the space you pick there.

> The Graph tab has no space picker of its own: its bar holds the kind pills (Entities, Memories, Chrono, Files), **Search**, the **Types** and **Edges** menus, the depth buttons that appear with a picked record, **Pull**, **Direction**, **Labels**, and the **Reset view** and **Zoom to fit** icons; **Whole cloud** sits in the stage's corner and the counts at its foot. The space is the one the chips above the tab strip chose. See [Graph](02b-graph.md#graph).

**Embedded mode:** loading the app with `?embedded=1` on the URL hides the topbar (logo and **Sign out**) so Ythril can sit cleanly inside a host portal's own chrome. Navigation is unaffected — it lives in the sidebar. A host page can also make help explanations start open with `?help=shown` (see [Help explanations from the host](../integration-guide/15-about-and-embedding.md#help-explanations-from-the-host)). Trusted host origins that may iframe Ythril, push theme tokens and set the help default are listed in `embed.allowedOrigins` in the config; empty or absent means same-origin only.

Since 3.2.0 a host page can also go one step further and have Ythril's cards, dialogs and modals pick up its own decoration — translucent surfaces with a lit top edge, so the app looks like part of the page rather than a panel cut into it. It is opt-in from the host's side and invisible otherwise: an instance that is not embedded in such a page renders exactly as before. See [Theme API](../integration-guide/15-about-and-embedding.md#decoration-inks-making-our-surfaces-sit-in-your-page-320).

---

## Spaces — what they are

A **space** is a completely separate container of data — facts, entities, edges, chrono entries, and files. Think of it as a project folder or a context boundary.

The `general` space is created automatically on first run. Admins can create additional spaces in **Settings → Spaces**. Your access token determines which spaces you can see; if a space is not in your token's scope it is invisible to you.

---
