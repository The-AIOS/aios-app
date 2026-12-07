/**
 * Can the editor hold this note byte for byte? A textarea and CodeMirror both rewrite what they cannot represent, so a note
 * with mixed line endings, a lone CR, or bytes that are not valid UTF-8 would change lines the operator never touched on
 * the first save. Such a note opens read-only (RFC live-preview § 4.2). Pure: the bytes in, the verdict out.
 */
export type Holdable = { ok: true } | { ok: false; reason: 'lineEndings' | 'encoding' };

export function holdable(bytes: Uint8Array): Holdable {
  const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // Buffer keeps a leading BOM as U+FEFF (a default TextDecoder would strip it), so a BOM survives the round trip.
  const text = buf.toString('utf8');
  if (!Buffer.from(text, 'utf8').equals(buf)) return { ok: false, reason: 'encoding' };
  // One scan: notes run to megabytes, so no regex pass over the whole text.
  let crlf = 0, bareLf = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c === 13) {
      if (text.charCodeAt(i + 1) !== 10) return { ok: false, reason: 'lineEndings' };   // a lone CR
      crlf++; i++;
    } else if (c === 10) bareLf++;
    if (crlf > 0 && bareLf > 0) return { ok: false, reason: 'lineEndings' };
  }
  return { ok: true };
}
