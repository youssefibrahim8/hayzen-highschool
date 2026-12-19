// Synthetic PDF with a physical stream order different from page-tree order. Page 2
// is blank; page 3 paints a Form with Identity-H text and an explicit ToUnicode map.
export function pageTreeFixture(): Buffer {
  const stream = (s: string, dict = "") =>
    `<< ${dict} /Length ${Buffer.byteLength(s, "ascii")} >>\nstream\n${s}\nendstream`;
  const cmap = `/CIDInit /ProcSet findresource begin
12 dict begin begincmap
/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def
/CMapName /Demo-UCS def /CMapType 2 def
1 begincodespacerange <0000> <ffff> endcodespacerange
3 beginbfchar <0001> <03A9> <0002> <03C0> <0003> <03BB> endbfchar
endcmap CMapName currentdict /CMap defineresource pop end end`;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [4 0 R 3 0 R 5 0 R] /Count 3 /MediaBox [0 0 612 792] >>",
    "<< /Type /Page /Parent 2 0 R /Resources << >> >>",
    "<< /Type /Page /Parent 2 0 R /Resources << /Font << /F 9 0 R >> >> /Contents [8 0 R 7 0 R] >>",
    "<< /Type /Page /Parent 2 0 R /Resources << /XObject << /Slide 11 0 R >> >> /Contents 6 0 R >>",
    stream("q /Slide Do Q"),
    stream("BT /F 12 Tf 40 680 Td (Exam structure) Tj ET"),
    stream("BT /F 12 Tf 40 720 Td (Linear algebra) Tj ET"),
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    stream("BT /F 12 Tf 40 720 Td (Unreferenced ghost) Tj ET"),
    stream(
      "BT /CID 12 Tf 40 720 Td <000100020003> Tj ET",
      "/Type /XObject /Subtype /Form /BBox [0 0 612 792] /Resources << /Font << /CID 12 0 R >> >>",
    ),
    "<< /Type /Font /Subtype /Type0 /BaseFont /ABCDEF+Example /Encoding /Identity-H /DescendantFonts [13 0 R] /ToUnicode 14 0 R >>",
    "<< /Type /Font /Subtype /CIDFontType2 /BaseFont /ABCDEF+Example /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /DW 500 /CIDToGIDMap /Identity >>",
    stream(cmap),
  ];
  const offsets = [0];
  let pdf = "%PDF-1.7\n";
  for (const [index, object] of objects.entries()) {
    offsets.push(pdf.length);
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
  }
  const xref = pdf.length;
  pdf += `xref\n0 ${offsets.length}\n0000000000 65535 f \n`;
  for (const offset of offsets.slice(1)) pdf += `${String(offset).padStart(10, "0")} 00000 n \n`;
  return Buffer.from(
    pdf + `trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`,
    "ascii",
  );
}
