# Settings — Preferences and MFA

> Part of the [Ythril User Guide](../userguide.md).

## Settings — Preferences

**Settings → Preferences** holds the choices that belong to you in this browser rather than to the instance:
the interface language, how dates and times are shown, whether help explanations start open, and your second
factor (see the next section). The first three are kept in this browser only — another browser, or a private
window, starts from the defaults.

### Language

English, Deutsch or Polski. The switch takes effect without a reload, as soon as the language's words have
loaded; until then the page stays in the language it was in, and the button you clicked shows a dashed border.
If the words cannot be loaded, the page falls back to English. Dates that follow the language (see below) switch
with it.

### Date and time

Every date and time Ythril shows — a table's created column, a record's Created and Updated fields, a token's
last use and expiry, a network member's last sync, a change note, a shortened search's download expiry — is shown
in the format you pick here. What is **stored** does not change: every timestamp is kept, sent and synced as
ISO 8601 in UTC, and this setting only decides how it reads on your screen.

- **Format**
  - **Automatic** (the default) — your locale decides the order and the clock. It is your browser's locale when
    your browser speaks the interface language (English in a `en-GB` browser reads day first), and the interface
    language itself when it does not: switch the interface to Deutsch in an English browser and dates read the
    German way, `29.09.2026`. The option names the locale it is using.
  - **ISO 8601** — `2026-09-29 07:59:03`, year first and a 24-hour clock, the same in every language.
  - **Day.month.year, 24-hour** — `29.09.2026 07:59:03`.
- **Time zone** — **Local time** shows your browser's zone (the option names it, for example `Europe/Berlin`);
  **UTC** shows UTC and says so after the time.

Each format option shows the current moment in that format, in the zone you have chosen, so you can see what
picking it does before you pick it. **Hover over any date** to see its exact value, as the ISO 8601 UTC timestamp
that is stored.

### Help explanations

Many fields and sections carry a question-mark button that opens a short explanation. This card decides how
they start:

- **Default** — closed. When Ythril is embedded in another page, that page may open them instead; the card then
  says so.
- **Start open** — every explanation starts open, wherever Ythril runs.
- **Start closed** — every explanation starts closed, even when the embedding page asks for them open.

An explanation you open or close by hand stays that way until the start state changes between open and closed;
such a change resets every open explanation on the screen. The rights matrix in the token dialogs is the one
exception: its column headers keep one explanation open at a time, because several open at once would push the
table off the screen.

---

## Multi-factor authentication (MFA)

MFA adds a one-time code requirement for admin actions (creating tokens, managing spaces). Normal data operations are not affected. There is no separate "MFA" page — the MFA panel lives inside **Settings → Preferences**, under the **Security** heading (the language switcher, the date and time settings and the help explanations card sit above it).

**The switch is instance-wide, and that is the whole model.** It applies to admin actions, not to normal data
operations, so a script or scheduler doing ordinary reads and writes is unaffected by turning it on. There is
no per-token second-factor setting in the interface.

### Enrolling

1. Open **Settings → Preferences** and click **Enable MFA**.
2. Scan the QR code with an authenticator app (Google Authenticator, Authy, 1Password, Bitwarden, etc.).
3. Enter the 6-digit code shown in the app and click **Confirm**.

The TOTP secret is generated **on the server** and returned to your browser so it can be shown as the QR code / setup key. Your authenticator and the server then share that secret to verify future codes.

### Day-to-day use

When you perform an admin action, the UI prompts for a 6-digit code. **Each code is accepted once.** The page keeps the code you typed for 15 minutes and sends it first on your next admin action; the server refuses it as already used (that never counts against you) and the page asks for the new code your authenticator shows by then. So expect a prompt after each code's 30 seconds, not one per session. **The lockout: 5 wrong codes inside 15 minutes lock your token.** From the sixth attempt on, even the right code is refused, and the page says so with the wait ("Too many wrong codes: this token is locked for the second factor. Do not send another code; try again in N minutes"). Each wrong code stops counting 15 minutes after you typed it, so the lock lifts one code at a time. **Do not keep typing:** a code typed into a lock is not checked and cannot open it. Only a wrong code counts; a code you already used, an old code from a few minutes ago and a request with no code are refused but never counted, so a page that resends yesterday's code does not lock you out. This includes **confirming a new enrolment**: five mistyped confirmation codes lock the token for that long, and with it the **Disable MFA** button, which also needs a code. If several people share one address behind a proxy configured for it (`TRUST_PROXY`), five wrong codes from that address lock it for all of them; your administrator sees a lock as an `mfa.locked` row in the audit log. The lock is kept in the server's memory, so an operator who restarts the server clears it.

### Disabling

Click **Disable MFA**. This **requires a current 6-digit code** — you cannot turn MFA off without your authenticator, which is deliberate: a stolen admin token must not be able to silently remove the second factor. While every administrator token that counts is set to always ask for a code, MFA stays on: let one of them not ask for it first ([which tokens count](../integration-guide/07-tokens-api.md#revoke-a-token)).

**Lost your authenticator?** Because disabling needs a code, recovery is an operator action on the host: remove the `totpSecret` entry from `secrets.json` in the instance's config directory and restart. MFA is then disabled and you can re-enrol.
