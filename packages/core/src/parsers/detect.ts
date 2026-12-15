import { decodeText, isEfergyCsv } from "./efergy-csv.ts";
import { isEspiXml } from "./espi.ts";

export type FileKind = "efergy_csv" | "xlsx" | "espi_xml" | "unknown";

/** Detect a file's kind from its content (never only the filename: people rename files). */
export function detectFileKind(bytes: Uint8Array): FileKind {
  if (bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04) {
    return "xlsx"; // ZIP container; xlsx is the only zip format we accept
  }
  const text = decodeText(bytes.subarray(0, 65536));
  if (isEfergyCsv(text)) return "efergy_csv";
  if (isEspiXml(text)) return "espi_xml";
  return "unknown";
}
