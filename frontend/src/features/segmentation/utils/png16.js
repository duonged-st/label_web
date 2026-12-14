import { decode as decodePng } from 'fast-png';

export async function decodeMaskPng16(arrayBuffer) {
  if (!arrayBuffer) {
    throw new Error('Dữ liệu PNG trống.');
  }
  const bytes = arrayBuffer instanceof Uint8Array ? arrayBuffer : new Uint8Array(arrayBuffer);
  const decoded = decodePng(bytes);
  if (decoded.depth !== 16 || decoded.channels !== 1) {
    throw new Error(`PNG phải là grayscale 16-bit (depth=${decoded.depth}, channels=${decoded.channels}).`);
  }
  const pixels = decoded.data instanceof Uint16Array ? decoded.data : new Uint16Array(decoded.data);
  if (pixels.length !== decoded.width * decoded.height) {
    throw new Error('Kích thước dữ liệu PNG không khớp IHDR.');
  }
  return {
    width: decoded.width,
    height: decoded.height,
    bitDepth: 16,
    colorType: 0,
    pixels
  };
}
