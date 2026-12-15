import { crc32 } from "node:zlib";

export const imageByteLimit = 5 * 1024 * 1024;
export const imagePixelLimit = 4_000_000;
const edgeLimit = 2600;
const pngMagic = Buffer.from("89504e470d0a1a0a", "hex");
const jpegFrames = new Set([0xc0, 0xc1, 0xc2]);

function dimensions(width: number, height: number) {
  if (width < 1 || height < 1 || width > edgeLimit || height > edgeLimit || width * height > imagePixelLimit)
    throw new Error("Image dimensions exceed the OCR budget");
  return { width, height };
}

function png(bytes: Buffer) {
  if (bytes.length < 45 || !bytes.subarray(0, 8).equals(pngMagic) ||
    bytes.readUInt32BE(8) !== 13 || bytes.toString("ascii", 12, 16) !== "IHDR")
    throw new Error("Invalid PNG header");
  const size = dimensions(bytes.readUInt32BE(16), bytes.readUInt32BE(20));
  // Reject ancillary compressed metadata and animation before native decoding.
  const allowed = new Set(["IHDR", "PLTE", "tRNS", "IDAT", "IEND", "gAMA", "cHRM", "sRGB", "pHYs", "sBIT"]);
  let data = false;
  let dataEnded = false;
  let chunks = 0;
  for (let pos = 8; pos + 12 <= bytes.length;) {
    const length = bytes.readUInt32BE(pos);
    const end = pos + length + 12;
    const kind = bytes.toString("ascii", pos + 4, pos + 8);
    if (++chunks > 1024 || end > bytes.length || !allowed.has(kind) || (kind !== "IDAT" && length > 768) || (kind === "IHDR" && pos !== 8) ||
      crc32(bytes.subarray(pos + 4, end - 4)) !== bytes.readUInt32BE(end - 4))
      throw new Error("Invalid PNG chunk");
    if (kind === "IDAT") {
      if (dataEnded) throw new Error("PNG data must be contiguous");
      data = true;
    } else if (data) dataEnded = true;
    if (kind === "IEND" && data && length === 0 && end === bytes.length) return size;
    pos = end;
  }
  throw new Error("Incomplete PNG");
}

function jpeg(bytes: Buffer) {
  if (bytes.length < 12 || bytes.readUInt16BE(0) !== 0xffd8 || bytes.readUInt16BE(bytes.length - 2) !== 0xffd9)
    throw new Error("Invalid JPEG boundary");
  let size: ReturnType<typeof dimensions> | undefined;
  for (let pos = 2, segments = 0; pos + 4 <= bytes.length && ++segments <= 256;) {
    if (bytes[pos++] !== 0xff) break;
    while (bytes[pos] === 0xff) pos++;
    const kind = bytes[pos++];
    if (pos + 2 > bytes.length) break;
    const length = bytes.readUInt16BE(pos);
    if (length < 2 || pos + length > bytes.length - 2) break;
    if (jpegFrames.has(kind)) {
      if (size || length < 11 || bytes[pos + 2] !== 8 || ![1, 3].includes(bytes[pos + 7])) break;
      size = dimensions(bytes.readUInt16BE(pos + 5), bytes.readUInt16BE(pos + 3));
    }
    if (kind === 0xda && size) return size;
    pos += length;
  }
  throw new Error("JPEG has no supported image frame");
}

export function checkedImage(bytes: Buffer, mime: string) {
  if (bytes.length > imageByteLimit) throw new Error("Image exceeds the OCR byte budget");
  if (mime === "image/png") return png(bytes);
  if (mime === "image/jpeg") return jpeg(bytes);
  throw new Error("Unsupported image content type");
}
