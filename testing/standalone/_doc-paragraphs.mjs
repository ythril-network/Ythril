/**
 * What a doc gate reads a Markdown file as: its paragraphs, and whether a paragraph names a field by its literal name (Q-1067).
 *
 * ## What it prevents
 *
 * Two gates ask "does a paragraph that enumerates fields of a class name every one of them": the local-only fields
 * (`the-docs-name-every-local-only-field`) and the write guards (`a-docs-paragraph-naming-two-write-guards-names-all-of-them`). Each
 * deciding for itself what a paragraph is, or what "names" means, is how one of them comes to find `embedding` inside `embeddingModel`,
 * or to split a CRLF file into one paragraph and see every list as complete.
 *
 * - A paragraph is the text between blank lines; a line holding only spaces or tabs is blank, and a CRLF file splits as an LF one.
 * - A field is named when its literal name stands as a whole word: no word character and no `$` on either side. Prose such as "the write
 *   guards" names nothing, since it is exactly what a reader cannot grep.
 */

/** The paragraphs of a Markdown text: the runs of lines between blank lines, CRLF or LF alike. */
export const docParagraphs = (text) => String(text).split(/\r?\n[ \t]*\r?\n/);

/** Does `text` name `field` as a whole word (`embedding` is not named inside `embeddingModel`)? */
export const namesField = (text, field) =>
  new RegExp(String.raw`(?<![\w$])${field.replace(/[$]/g, String.raw`\$`)}(?![\w$])`).test(text);
