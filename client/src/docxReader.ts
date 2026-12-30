/**
 * Zero-dependency browser .docx reader using Web DecompressionStream('deflate-raw') + DOMParser.
 * Preserves Word paragraphs and converts Word tables (<w:tbl>) into Markdown pipe tables.
 */
export async function readUploadedRequirementFile(file: File): Promise<string> {
  const lower = file.name.toLowerCase();
  if (lower.endsWith('.pdf') || lower.endsWith('.doc')) {
    throw new Error(
      'Direct .pdf / legacy .doc binary parsing is not supported without external libraries. Save as .docx / .md / .txt / .csv or paste the text.',
    );
  }
  if (!lower.endsWith('.docx')) {
    return file.text();
  }

  const buf = new Uint8Array(await file.arrayBuffer());
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);

  // Locate End of Central Directory (0x06054b50)
  let eocd = buf.length - 22;
  while (eocd >= 0 && view.getUint32(eocd, true) !== 0x06054b50) eocd -= 1;
  if (eocd < 0) throw new Error('Invalid .docx archive (missing ZIP central directory).');

  const totalEntries = view.getUint16(eocd + 10, true);
  let cdOffset = view.getUint32(eocd + 16, true);
  const decoder = new TextDecoder('utf-8');

  let xmlText = '';
  for (let i = 0; i < totalEntries; i += 1) {
    if (view.getUint32(cdOffset, true) !== 0x02014b50) break;
    const method = view.getUint16(cdOffset + 10, true);
    const compressedSize = view.getUint32(cdOffset + 20, true);
    const nameLen = view.getUint16(cdOffset + 28, true);
    const extraLen = view.getUint16(cdOffset + 30, true);
    const commentLen = view.getUint16(cdOffset + 32, true);
    const localOffset = view.getUint32(cdOffset + 42, true);
    const entryName = decoder.decode(buf.subarray(cdOffset + 46, cdOffset + 46 + nameLen));
    cdOffset += 46 + nameLen + extraLen + commentLen;

    if (entryName !== 'word/document.xml') continue;
    const localNameLen = view.getUint16(localOffset + 26, true);
    const localExtraLen = view.getUint16(localOffset + 28, true);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    const compressedSlice = buf.subarray(dataStart, dataStart + compressedSize);

    if (method === 0) {
      xmlText = decoder.decode(compressedSlice);
    } else if (method === 8) {
      const ds = new DecompressionStream('deflate-raw');
      const writer = ds.writable.getWriter();
      void writer.write(compressedSlice);
      void writer.close();
      const decompressedBuf = await new Response(ds.readable).arrayBuffer();
      xmlText = decoder.decode(decompressedBuf);
    } else {
      throw new Error(`Unsupported .docx compression method (${method}).`);
    }
    break;
  }

  if (!xmlText) throw new Error('Could not find word/document.xml inside .docx file.');

  const xmlDoc = new DOMParser().parseFromString(xmlText, 'application/xml');
  const body = xmlDoc.getElementsByTagName('w:body')[0] || xmlDoc.documentElement;
  const outLines: string[] = [];

  const readParagraphText = (p: Element): string => {
    const texts = Array.from(p.getElementsByTagName('w:t')).map((t) => t.textContent || '');
    return texts.join('').replace(/\s+/g, ' ').trim();
  };

  for (const child of Array.from(body.children)) {
    if (child.tagName === 'w:p') {
      const pStyle = child.getElementsByTagName('w:pStyle')[0]?.getAttribute('w:val') || '';
      const txt = readParagraphText(child);
      if (!txt) continue;
      if (/^Heading[1-4]$/i.test(pStyle)) {
        const lvl = Number(pStyle.slice(-1)) || 2;
        outLines.push(`${'#'.repeat(lvl)} ${txt}`);
      } else {
        const isList = child.getElementsByTagName('w:numPr').length > 0;
        outLines.push(isList && !/^(\d+[.)]|[-*•])\s/.test(txt) ? `- ${txt}` : txt);
      }
    } else if (child.tagName === 'w:tbl') {
      const trs = Array.from(child.getElementsByTagName('w:tr'));
      trs.forEach((tr, rIdx) => {
        const cells = Array.from(tr.children)
          .filter((c) => c.tagName === 'w:tc')
          .map((tc) =>
            Array.from(tc.getElementsByTagName('w:p'))
              .map(readParagraphText)
              .filter(Boolean)
              .join(' ')
              .replace(/\|/g, '/'),
          );
        if (cells.length > 0 && cells.some(Boolean)) {
          outLines.push(`| ${cells.join(' | ')} |`);
          if (rIdx === 0) {
            outLines.push(`| ${cells.map(() => '---').join(' | ')} |`);
          }
        }
      });
      outLines.push('');
    }
  }

  return outLines.join('\n').trim();
}
