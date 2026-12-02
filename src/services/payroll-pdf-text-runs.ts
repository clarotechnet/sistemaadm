import type { PDFPageProxy } from "pdfjs-dist";
import type { PayrollPdfTextRun } from "../modules/payroll/pdf-parser";

export async function readPayrollPdfTextRuns(
  page: PDFPageProxy,
  viewportTransform: number[],
  { OPS, Util }: Pick<typeof import("pdfjs-dist"), "OPS" | "Util">,
): Promise<PayrollPdfTextRun[]> {
  const operators = await page.getOperatorList();
  const identity = [1, 0, 0, 1, 0, 0];
  const stack: number[][] = [];
  const runs: PayrollPdfTextRun[] = [];
  let transform = identity;
  let textMatrix: ArrayLike<number> | null = null;

  for (const [index, operation] of operators.fnArray.entries()) {
    const args = operators.argsArray[index];
    switch (operation) {
      case OPS.save:
      case OPS.paintFormXObjectBegin:
        stack.push(transform);
        if (operation === OPS.paintFormXObjectBegin && args?.[0]) transform = Util.transform(transform, args[0]);
        break;
      case OPS.restore:
      case OPS.paintFormXObjectEnd:
        transform = stack.pop() ?? identity;
        textMatrix = null;
        break;
      case OPS.transform:
        transform = Util.transform(transform, args);
        break;
      case OPS.setTextMatrix:
        textMatrix = args[0];
        break;
      case OPS.beginText:
      case OPS.endText:
      case OPS.moveText:
      case OPS.setLeadingMoveText:
      case OPS.nextLine:
        textMatrix = null;
        break;
      case OPS.showText: {
        if (!textMatrix) break;
        const glyphs: (number | { unicode: string } | null)[] = args[0];
        const text = glyphs.map(glyph => glyph && typeof glyph === "object" ? glyph.unicode : "").join("").trim();
        const [, , , , x, y] = Util.transform(viewportTransform, Util.transform(transform, textMatrix));
        if (text) runs.push({ text, x, y });
        // A following run needs its own position before it can establish a column.
        textMatrix = null;
        break;
      }
    }
  }
  return runs;
}
